"""HTTP integration stubs for ingest. Never streams or writes media."""

from __future__ import annotations

import json
import sys
import threading
import unittest
from http.server import HTTPServer
from pathlib import Path
from typing import Any
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1] / "src"
CONVERT_SRC = Path(__file__).resolve().parents[2] / "convert" / "src"
sys.path.insert(0, str(CONVERT_SRC))
sys.path.insert(0, str(ROOT))

from familiar_ingest.http import create_handler  # noqa: E402
from familiar_ingest.store import create_memory_store  # noqa: E402

AT = "2026-01-01T00:00:00.000Z"
STUB_AUTH = {"x-family-id": "fam_1", "x-guardian-id": "grd_1"}


def _enrollment() -> dict[str, Any]:
    return {
        "id": "enr_1",
        "familyId": "fam_1",
        "guardianId": "grd_1",
        "consentRecordId": "cns_1",
        "modality": "voice_and_face",
        "status": "active",
        "artifactRef": None,
        "createdAt": AT,
        "revokedAt": None,
        "deletedAt": None,
    }


def _consent() -> dict[str, Any]:
    return {
        "id": "cns_1",
        "familyId": "fam_1",
        "guardianId": "grd_1",
        "policyVersion": "stub-0",
        "grantedAt": AT,
        "revokedAt": None,
        "affirmationMethod": "explicit_ui",
        "scopes": ["voice_enrollment", "face_enrollment", "inference_on_family_content"],
    }


class IngestHttpTests(unittest.TestCase):
    def setUp(self) -> None:
        self.store = create_memory_store(enrollments=[_enrollment()], consents=[_consent()])
        handler = create_handler(self.store)
        self.server = HTTPServer(("127.0.0.1", 0), handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        host, port = self.server.server_address[:2]
        self.base = f"http://{host}:{port}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def _json(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, Any]:
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = Request(f"{self.base}{path}", data=data, method=method)
        req.add_header("content-type", "application/json")
        for key, value in (headers or {}).items():
            req.add_header(key, value)
        try:
            with urlopen(req, timeout=5) as res:
                return res.status, json.loads(res.read().decode("utf-8"))
        except HTTPError as err:
            with err:
                return err.code, json.loads(err.read().decode("utf-8"))

    def test_lookup_receipt_without_creating_or_replaying_a_registration(self):
        path = "/registration-receipt"
        headers = {**STUB_AUTH, "Idempotency-Key": "original-request"}
        self.assertEqual(self._json("GET", path, headers=headers)[0], 404)
        self.assertEqual(self.store.list_jobs("fam_1"), [])
        data = {"sourceRef": "library:demo/lesson"}
        code, saved = self._json("POST", "/families/fam_1/jobs", data, headers)
        self.assertEqual(code, 201)
        job_id = saved["job"]["id"]
        self.assertEqual(self._json("POST", f"/jobs/{job_id}/stage", {}, headers)[0], 200)
        for _ in range(2):
            with urlopen(Request(self.base + path, headers=headers), timeout=5) as response:
                self.assertEqual(response.headers["Cache-Control"], "no-store")
                body = response.read().decode()
                self.assertNotIn("original-request", body)
                self.assertEqual(json.loads(body), {"job": {**saved["job"], "status": "staged"},
                                                    "media": "not_stored"})
        for changes in ({"x-family-id":"fam_2"}, {"x-guardian-id":"other"}, {"Idempotency-Key":"unknown"}):
            self.assertEqual(self._json("GET", path, headers={**headers, **changes}),
                             (404, {"error": "registration_not_found"}))
        self.assertEqual(len(self.store.list_jobs("fam_1")), 1)
        self.assertIsNone(create_memory_store().registration_receipt("fam_1", "grd_1", "original-request"))

    def test_lookup_requires_stub_auth_and_a_single_header_key(self):
        path = "/registration-receipt"
        self.assertEqual(self._json("GET", path)[0], 401)
        for key in (None, "", "x" * 129):
            headers = dict(STUB_AUTH)
            if key is not None:
                headers["Idempotency-Key"] = key
            self.assertEqual(self._json("GET", path, headers=headers)[0], 400)
        headers = {**STUB_AUTH, "Idempotency-Key": "example"}
        self.assertEqual(self._json("GET", path + "?ref=anything", headers=headers)[0], 400)
        self.assertEqual(self._json("POST", path, {}, headers)[0], 404)

    def test_restart_does_not_reassign_an_old_job_id(self):
        from familiar_ingest.jobs import create_ingest_job_in_store, stage_ingest_job

        def register(store):
            result = create_ingest_job_in_store(store, family_id="fam", guardian_id="guardian",
                                                source_ref="library:demo")
            return result["value"]["id"]

        old_id = register(self.store)
        restarted = create_memory_store()
        new_id = register(restarted)
        self.assertNotEqual(old_id, new_id)
        self.assertEqual(stage_ingest_job(restarted, old_id, family_id="fam")["errorCode"], "not_found")
        self.assertEqual(restarted.get_job(new_id)["status"], "queued")

    def test_concurrent_keyed_registrations_share_one_receipt(self):
        from concurrent.futures import ThreadPoolExecutor
        from familiar_ingest.jobs import create_ingest_job_in_store

        def register(_):
            return create_ingest_job_in_store(self.store, family_id="fam", guardian_id="guardian",
                                              source_ref="library:demo", request_key="concurrent")
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(register, range(32)))
        self.assertEqual(sum(not r.get("replayed") for r in results), 1)
        self.assertEqual(len({r["value"]["id"] for r in results}), 1)
        self.assertEqual(len(self.store.list_jobs("fam")), 1)

    def test_keyed_source_retry_returns_current_job_and_rejects_conflicting_input(self):
        headers = {"x-family-id": "demo family", "x-guardian-id": "guardian", "Idempotency-Key": "one"}
        path = "/families/demo%20family/jobs"
        data = {"sourceRef": "library:demo/lesson"}
        code, created = self._json("POST", path, data, headers)
        self.assertEqual(code, 201)
        job_id = created["job"]["id"]
        self.assertEqual(self._json("POST", f"/jobs/{job_id}/stage", {}, headers)[0], 200)
        code, replay = self._json("POST", path, data, headers)
        self.assertEqual((code, replay["job"]["id"], replay["job"]["status"]), (200, job_id, "staged"))
        self.assertEqual(self._json("POST", path, {"sourceRef": "library:different"}, headers)[0], 409)
        self.assertEqual(len(self._json("GET", path, headers=headers)[1]["jobs"]), 1)
        for update, target_path in [
            ({"x-guardian-id": "other"}, path),
            ({"x-family-id": "other"}, "/families/other/jobs"),
        ]:
            code, created = self._json("POST", target_path, data, {**headers, **update})
            self.assertEqual(code, 201)
            self.assertNotEqual(created["job"]["id"], job_id)
        self.assertEqual(self._json("POST", path, data, {**headers, "Idempotency-Key": "x" * 129})[0], 400)

    def test_health(self) -> None:
        status, body = self._json("GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(body["ml"], False)
        self.assertEqual(body["media"], "not_stored")

    def test_source_pages_stay_stable_across_registration_and_staging(self) -> None:
        path = "/families/fam_1/jobs"

        def register(ref: str) -> dict:
            status, result = self._json("POST", path, {"sourceRef": "library:" + ref}, STUB_AUTH)
            self.assertEqual(status, 201)
            return result["job"]

        oldest, middle, newest = [register(ref) for ref in ("oldest", "middle", "newest")]
        self.store.put_job({**newest, "id": "foreign", "familyId": "other"})
        self.store.put_job({**newest, "id": "converted", "kind": "convert"})
        metadata = {"familyId": "fam_1", "media": "not_stored"}
        for suffix in ("", "?existing-client-option=yes"):
            self.assertEqual(self._json("GET", path + suffix, headers=STUB_AUTH), (
                200, {**metadata, "jobs": [oldest, middle, newest]},
            ))
        code, first = self._json("GET", path + "?limit=2", headers=STUB_AUTH)
        self.assertEqual((code, first), (
            200, {**metadata, "jobs": [newest, middle], "nextCursor": middle["id"]},
        ))
        later = register("later")
        for job in (oldest, middle):
            code, staged = self._json("POST", f"/jobs/{job['id']}/stage", {}, STUB_AUTH)
            self.assertEqual(code, 200)
            self.assertEqual(staged["job"]["status"], "staged")

        query = urlencode({"cursor": first["nextCursor"], "limit": 1})
        code, final = self._json("GET", path + "?" + query, headers=STUB_AUTH)
        self.assertEqual(code, 200)
        self.assertEqual([(job["id"], job["status"]) for job in final["jobs"]], [(oldest["id"], "staged")])
        self.assertIsNone(final["nextCursor"])
        code, refreshed = self._json("GET", path + "?limit=1", headers=STUB_AUTH)
        self.assertEqual((code, refreshed["jobs"], refreshed["nextCursor"]), (200, [later], later["id"]))

    def test_cursor_only_uses_ten_rows_and_round_trips_an_opaque_id(self) -> None:
        path = "/families/fam_1/jobs"
        metadata = {"familyId": "fam_1", "media": "not_stored"}
        self.assertEqual(self._json("GET", path + "?limit=100", headers=STUB_AUTH), (
            200, {**metadata, "jobs": [], "nextCursor": None},
        ))
        code, created = self._json("POST", path, {"sourceRef": "library:demo"}, STUB_AUTH)
        self.assertEqual(code, 201)
        anchor = "lesson +%2F/同"
        rows = [created["job"]]
        for job_id in [str(i) for i in range(10)] + [anchor]:
            record = {**created["job"], "id": job_id}
            self.store.put_job(record)
            rows.append(record)
        _, first = self._json("GET", path + "?limit=1", headers=STUB_AUTH)
        self.assertEqual(first["nextCursor"], anchor)
        query = urlencode({"cursor": first["nextCursor"]})
        self.assertEqual(self._json("GET", path + "?" + query, headers=STUB_AUTH), (
            200, {**metadata, "jobs": list(reversed(rows[1:-1])), "nextCursor": rows[1]["id"]},
        ))
        self.assertEqual(self._json("GET", path + "?cursor=" + rows[0]["id"], headers=STUB_AUTH), (
            200, {**metadata, "jobs": [], "nextCursor": None},
        ))

    def test_paging_errors_keep_family_scope_and_validate_query_parameters(self) -> None:
        path = "/families/fam_1/jobs"
        code, created = self._json("POST", path, {"sourceRef": "library:demo"}, STUB_AUTH)
        self.assertEqual(code, 201)
        self.store.put_job({**created["job"], "id": "foreign", "familyId": "other"})
        self.store.put_job({**created["job"], "id": "converted", "kind": "convert"})
        self.assertEqual(self._json("GET", path + "?limit=nope")[0], 401)
        self.assertEqual(self._json("GET", "/families/other/jobs?limit=nope", headers=STUB_AUTH)[0], 403)
        invalid_queries = [
            "status=", "status=Queued", "status=staged&status=queued", "status=failed&offset=0",
            "limit=", "limit=0", "limit=-1", "limit=01", "limit=101", "limit=1.5",
            "limit=%2B2", "limit=1&limit=1", "cursor=a&cursor=b", "limit=1&offset=0",
        ]
        for query in invalid_queries:
            with self.subTest(query=query):
                self.assertEqual(self._json("GET", path + "?" + query, headers=STUB_AUTH), (
                    400, {"error": "invalid_ingest_query"},
                ))
        for cursor in ("", "   ", "missing", "foreign", "converted"):
            with self.subTest(cursor=cursor):
                query = urlencode({"cursor": cursor})
                self.assertEqual(self._json("GET", path + "?" + query, headers=STUB_AUTH), (
                    400, {"error": "invalid_ingest_cursor"},
                ))

    def test_status_is_applied_after_the_anchor_and_before_the_page_limit(self) -> None:
        path = "/families/fam_1/jobs"
        code, response = self._json("POST", path, {"sourceRef": "library:first"}, STUB_AUTH)
        self.assertEqual(code, 201)
        first = response["job"]
        for key, status in (("second", "staged"), ("third", "queued"), ("fourth", "failed")):
            self.store.put_job({**first, "id": key, "status": status})
        self.store.put_job({**first, "id": "foreign", "familyId": "other"})

        def read(query: str):
            code, page = self._json("GET", path + "?" + query, headers=STUB_AUTH)
            self.assertEqual(code, 200)
            return [job["id"] for job in page["jobs"]], page["nextCursor"]

        self.assertEqual(read("limit=1&status=queued"), (["third"], "third"))
        self.assertEqual(read("status=failed"), (["fourth"], None))
        self.assertEqual(self._json("POST", "/jobs/third/stage", {}, STUB_AUTH)[0], 200)
        self.store.put_job({**first, "id": "later"})
        self.assertEqual(read("status=staged"), (["third", "second"], None))
        self.assertEqual(read("cursor=third&limit=1&status=queued"), ([first["id"]], None))
        self.assertEqual(self._json("GET", path + "?status=queued&cursor=foreign", headers=STUB_AUTH),
                         (400, {"error": "invalid_ingest_cursor"}))

    def test_create_list_stage_family_scoped(self) -> None:
        status, created = self._json(
            "POST",
            "/families/fam_1/jobs",
            {"sourceRef": "library:demo"},
            STUB_AUTH,
        )
        self.assertEqual(status, 201)
        job_id = created["job"]["id"]
        self.assertEqual(created["job"]["status"], "queued")
        self.assertEqual(created["media"], "not_stored")

        status, listed = self._json("GET", "/families/fam_1/jobs", headers=STUB_AUTH)
        self.assertEqual(status, 200)
        self.assertEqual([job["id"] for job in listed["jobs"]], [job_id])
        self.assertEqual(listed["media"], "not_stored")

        status, other = self._json(
            "GET",
            "/families/fam_2/jobs",
            headers={"x-family-id": "fam_2", "x-guardian-id": "grd_2"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(other["jobs"], [])

        for method in ("GET", "POST"):
            status, crossed = self._json(method, "/families/other%20family/jobs", headers=STUB_AUTH)
            self.assertEqual(status, 403)
            self.assertEqual(crossed, {"error": "wrong_family", "familyId": "other family"})

        status, staged = self._json(
            "POST",
            f"/jobs/{job_id}/stage",
            {},
            STUB_AUTH,
        )
        self.assertEqual(status, 200)
        self.assertEqual(staged["job"]["status"], "staged")

    def test_job_routes_decode_the_matched_segment_once(self) -> None:
        job_id = "lesson /音%2F"
        self.store.put_job({
            "id": job_id, "familyId": "fam_1", "requestedByGuardianId": "grd_1",
            "kind": "ingest", "status": "queued", "targetEnrollmentId": None,
            "sourceRef": "library:lesson", "errorCode": None, "createdAt": AT, "updatedAt": AT,
        })
        path = "/jobs/" + quote(job_id, safe="")
        other = {**STUB_AUTH, "x-family-id": "other"}
        self.assertEqual(self._json("POST", path + "/stage", {}, other), (
            403, {"error": "wrong_family", "jobId": job_id},
        ))
        code, queued = self._json("GET", path, headers=STUB_AUTH)
        self.assertEqual((code, queued["id"], queued["status"]), (200, job_id, "queued"))
        code, staged = self._json("POST", path + "/stage", {}, STUB_AUTH)
        self.assertEqual((code, staged["job"]["id"], staged["job"]["status"]), (200, job_id, "staged"))
        self.assertEqual(self._json("GET", path, headers=STUB_AUTH), (200, staged["job"]))

    def test_missing_stub_headers(self) -> None:
        status, body = self._json("POST", "/families/fam_1/jobs", {"sourceRef": "library:demo"})
        self.assertEqual(status, 401)
        self.assertEqual(body["error"], "missing_guardian")

    def test_create_refuses_repo_path(self) -> None:
        status, body = self._json(
            "POST",
            "/families/fam_1/jobs",
            {"sourceRef": "./media/foo.mp4"},
            STUB_AUTH,
        )
        self.assertEqual(status, 400)
        self.assertEqual(body["error"], "invalid_source_ref")

    def test_get_wrong_family(self) -> None:
        _, created = self._json(
            "POST",
            "/families/fam_1/jobs",
            {"sourceRef": "library:demo"},
            STUB_AUTH,
        )
        job_id = created["job"]["id"]
        status, body = self._json(
            "GET",
            f"/jobs/{job_id}",
            headers={"x-family-id": "fam_other", "x-guardian-id": "grd_1"},
        )
        self.assertEqual(status, 403)
        self.assertEqual(body["error"], "wrong_family")

    def test_convert_requires_explicit_enrollment(self) -> None:
        _, created = self._json(
            "POST",
            "/families/fam_1/jobs",
            {"sourceRef": "s3://family-media/key"},
            STUB_AUTH,
        )
        job_id = created["job"]["id"]
        self._json("POST", f"/jobs/{job_id}/stage", {}, STUB_AUTH)

        status, missing = self._json(
            "POST",
            f"/jobs/{job_id}/convert",
            {},
            STUB_AUTH,
        )
        self.assertEqual(status, 400)
        self.assertEqual(missing["error"], "missing_target_enrollment")

        status, queued = self._json(
            "POST",
            f"/jobs/{job_id}/convert",
            {"targetEnrollmentId": "enr_1"},
            {"x-family-id": "fam_1", "x-guardian-id": "grd_a"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(queued["job"]["kind"], "convert")
        self.assertEqual(queued["job"]["targetEnrollmentId"], "enr_1")
        self.assertEqual(queued["intendedAudit"]["kind"], "convert_queued")


if __name__ == "__main__":
    unittest.main()
