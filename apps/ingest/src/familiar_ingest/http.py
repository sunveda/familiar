"""HTTP stubs for ingest jobs. No media streaming or downloads.

Stub tenancy: shared `resolve_auth_context_from_headers` (x-family-id /
x-guardian-id). Production auth is blocked — not an IdP/OIDC/JWT verifier.
No secrets. Family isolation: assert_same_family (fail closed).
See docs/auth-tenancy.md.
"""

from __future__ import annotations

import json
import re
from http.server import BaseHTTPRequestHandler
from typing import Any
from urllib.parse import unquote, unquote_plus, urlparse

from familiar_ingest.auth import (
    AuthContext,
    assert_same_family,
    http_status_for_auth_error,
    resolve_auth_context_from_headers,
)
from familiar_ingest.jobs import (
    create_ingest_job_in_store,
    fail_ingest_job,
    get_family_job,
    list_family_ingest_jobs,
    queue_convert_from_ingest,
    stage_ingest_job,
)
from familiar_ingest.store import IngestStore


MAX_BODY_BYTES = 64 * 1024


def status_for_error(code: str) -> int:
    if code in {"missing_family", "missing_guardian"}:
        return http_status_for_auth_error(code)
    if code == "not_found":
        return 404
    if code == "wrong_family":
        return 403
    if code in {"illegal_job_status", "kid_profile_not_target", "idempotency_conflict"}:
        return 409
    if code in {
        "invalid_source_ref",
        "missing_target_enrollment",
        "convert_refused",
    }:
        return 400
    return 400


def _json(handler: BaseHTTPRequestHandler, status: int, body: Any) -> None:
    payload = json.dumps(body).encode("utf-8")
    handler.send_response(status)
    handler.send_header("content-type", "application/json")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("content-length", str(len(payload)))
    handler.end_headers()
    handler.wfile.write(payload)


def _read_json(handler: BaseHTTPRequestHandler) -> dict[str, Any]:
    length_raw = handler.headers.get("Content-Length", "0")
    try:
        length = int(length_raw)
    except ValueError:
        length = 0
    if length > MAX_BODY_BYTES:
        # Fail closed: do not read oversized bodies; routes then refuse the empty body.
        return {}
    raw = handler.rfile.read(length) if length > 0 else b""
    if not raw:
        return {}
    try:
        data = json.loads(raw.decode("utf-8"))
    except ValueError:
        # Malformed JSON / bad UTF-8 is treated as an empty body (routes refuse it).
        return {}
    if not isinstance(data, dict):
        return {}
    return data


def _require_stub_auth(handler: BaseHTTPRequestHandler) -> AuthContext | None:
    # Claimed headers only. No JWT/OIDC verification (production auth is blocked).
    result = resolve_auth_context_from_headers(handler.headers)
    if not result["ok"]:
        _json(handler, http_status_for_auth_error(str(result["errorCode"])), {"error": result["errorCode"]})
        return None
    ctx = result["context"]
    assert isinstance(ctx, AuthContext)
    return ctx


def _family_jobs_response(store: IngestStore, family_id: str, query: str) -> tuple[int, dict[str, Any]]:
    fields: dict[str, list[str]] = {}
    for field in query.split("&"):
        if field:
            name, _, raw_value = field.partition("=")
            fields.setdefault(unquote_plus(name), []).append(raw_value)

    result: dict[str, Any] = {"familyId": family_id, "jobs": [], "media": "not_stored"}
    options = {"limit", "cursor", "status"}
    if not fields.keys() & options:
        result["jobs"] = list_family_ingest_jobs(store, family_id)
        return 200, result
    if fields.keys() - options or any(len(values) != 1 for values in fields.values()):
        return 400, {"error": "invalid_ingest_query"}

    status = unquote_plus(fields["status"][0]) if "status" in fields else None
    if status is not None and status not in {"queued", "staged", "failed"}:
        return 400, {"error": "invalid_ingest_query"}

    raw_limit = unquote_plus(fields.get("limit", ["10"])[0])
    if not re.fullmatch(r"[1-9][0-9]?|100", raw_limit):
        return 400, {"error": "invalid_ingest_query"}

    cursor = None
    if "cursor" in fields:
        raw_cursor = fields["cursor"][0]
        if re.search(r"%(?![0-9A-Fa-f]{2})", raw_cursor):
            return 400, {"error": "invalid_ingest_cursor"}
        try:
            cursor = unquote_plus(raw_cursor, errors="strict")
        except UnicodeDecodeError:
            return 400, {"error": "invalid_ingest_cursor"}
        if not cursor.strip():
            return 400, {"error": "invalid_ingest_cursor"}

    page = store.page_ingest_jobs(family_id, int(raw_limit), cursor, status)
    if page is None:
        return 400, {"error": "invalid_ingest_cursor"}
    result["jobs"], result["nextCursor"] = page
    return 200, result


def create_handler(store: IngestStore) -> type[BaseHTTPRequestHandler]:
    class IngestHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

        def do_GET(self) -> None:  # noqa: N802
            path = urlparse(self.path).path.rstrip("/") or "/"

            if path == "/health":
                _json(
                    self,
                    200,
                    {"ok": True, "service": "ingest", "ml": False, "media": "not_stored"},
                )
                return

            ctx = _require_stub_auth(self)
            if ctx is None:
                return

            if path == "/registration-receipt":
                keys = self.headers.get_all("Idempotency-Key", [])
                if urlparse(self.path).query or len(keys) != 1 or not keys[0].strip() or len(keys[0]) > 128:
                    _json(self, 400, {"error": "invalid_receipt_request"})
                    return
                saved = store.registration_receipt(ctx.family_id, ctx.guardian_id, keys[0].strip())
                if saved is None:
                    _json(self, 404, {"error": "registration_not_found"})
                    return
                _json(self, 200, {"job": saved, "media": "not_stored"})
                return

            family_jobs = _match(path, "/families/", "/jobs")
            if family_jobs is not None:
                requested_family = family_jobs if family_jobs == ctx.family_id else unquote(family_jobs)
                same = assert_same_family(ctx, requested_family)
                if not same["ok"]:
                    _json(self, 403, {"error": "wrong_family", "familyId": requested_family})
                    return
                status, body = _family_jobs_response(store, ctx.family_id, urlparse(self.path).query)
                _json(self, status, body)
                return

            job_id = _match_job_id(path)
            if job_id is not None:
                result = get_family_job(store, job_id, ctx.family_id)
                if not result["ok"]:
                    _json(
                        self,
                        status_for_error(result["errorCode"]),
                        {"error": result["errorCode"], "jobId": job_id},
                    )
                    return
                _json(self, 200, result["value"])
                return

            _json(self, 404, {"error": "not_found"})

        def do_POST(self) -> None:  # noqa: N802
            path = urlparse(self.path).path.rstrip("/") or "/"
            ctx = _require_stub_auth(self)
            if ctx is None:
                return
            body = _read_json(self)

            family_create = _match(path, "/families/", "/jobs")
            if family_create is not None:
                requested_family = family_create if family_create == ctx.family_id else unquote(family_create)
                same = assert_same_family(ctx, requested_family)
                if not same["ok"]:
                    _json(self, 403, {"error": "wrong_family", "familyId": requested_family})
                    return
                keys = self.headers.get_all("Idempotency-Key", [])
                if keys and (len(keys) != 1 or not keys[0].strip() or len(keys[0]) > 128):
                    _json(self, 400, {"error": "invalid_idempotency_key"})
                    return
                source_ref = body.get("sourceRef")
                if not isinstance(source_ref, str):
                    _json(self, 400, {"error": "invalid_source_ref", "familyId": ctx.family_id})
                    return
                result = create_ingest_job_in_store(
                    store,
                    family_id=ctx.family_id,
                    guardian_id=ctx.guardian_id,
                    source_ref=source_ref,
                    request_key=keys[0].strip() if keys else None,
                )
                if not result["ok"]:
                    _json(
                        self,
                        status_for_error(result["errorCode"]),
                        {"error": result["errorCode"], "familyId": ctx.family_id},
                    )
                    return
                _json(self, 200 if result.get("replayed") else 201, {"job": result["value"], "media": "not_stored"})
                return

            stage_id = _match_job_id(path, "/stage")
            if stage_id is not None:
                result = stage_ingest_job(store, stage_id, family_id=ctx.family_id)
                if not result["ok"]:
                    _json(
                        self,
                        status_for_error(result["errorCode"]),
                        {"error": result["errorCode"], "jobId": stage_id},
                    )
                    return
                _json(self, 200, {"job": result["value"], "media": "not_stored"})
                return

            fail_id = _match_job_id(path, "/fail")
            if fail_id is not None:
                result = fail_ingest_job(
                    store,
                    fail_id,
                    family_id=ctx.family_id,
                    error_code=str(body.get("errorCode") or "staging_failed"),
                )
                if not result["ok"]:
                    _json(
                        self,
                        status_for_error(result["errorCode"]),
                        {"error": result["errorCode"], "jobId": fail_id},
                    )
                    return
                _json(self, 200, {"job": result["value"], "media": "not_stored"})
                return

            convert_id = _match_job_id(path, "/convert")
            if convert_id is not None:
                raw_target = body.get("targetEnrollmentId")
                target = None if raw_target is None else str(raw_target)
                result = queue_convert_from_ingest(
                    store,
                    convert_id,
                    target,
                    family_id=ctx.family_id,
                    actor_guardian_id=ctx.guardian_id,
                )
                if not result["ok"]:
                    payload: dict[str, Any] = {
                        "error": result["errorCode"],
                        "jobId": convert_id,
                    }
                    if "intendedAudit" in result:
                        payload["intendedAudit"] = result["intendedAudit"]
                    _json(self, status_for_error(result["errorCode"]), payload)
                    return
                _json(self, 200, result["value"])
                return

            _json(self, 404, {"error": "not_found"})

    return IngestHandler


def _match(path: str, prefix: str, suffix: str) -> str | None:
    if not path.startswith(prefix) or not path.endswith(suffix):
        return None
    mid = path[len(prefix) : len(path) - len(suffix)]
    if not mid or "/" in mid:
        return None
    return mid


def _match_job_id(path: str, suffix: str = "") -> str | None:
    encoded = _match(path, "/jobs/", suffix)
    return unquote(encoded) if encoded is not None else None
