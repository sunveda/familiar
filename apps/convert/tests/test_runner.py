"""Runner tests: the backend must never be invoked when the gate fails.

Synthetic ids only. No media, models, or embeddings.
"""

from __future__ import annotations

import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(ROOT))

from familiar_convert.backend import (  # noqa: E402
    ConvertBackend,
    MockBackend,
    StageContext,
    StageResult,
)
from familiar_convert.jobs import cancel_convert_job, queue_convert_job_in_store  # noqa: E402
from familiar_convert.runner import run_convert_job  # noqa: E402
from familiar_convert.store import create_memory_store  # noqa: E402

AT = "2026-01-01T00:00:00.000Z"


class ExplodingBackend:
    """Any call is a test failure: proves the gate ran first."""

    name = "exploding"

    def __init__(self) -> None:
        self.calls = 0

    def voice_stage(self, ctx: StageContext) -> StageResult:
        self.calls += 1
        raise AssertionError("backend invoked")

    def face_stage(self, ctx: StageContext) -> StageResult:
        self.calls += 1
        raise AssertionError("backend invoked")


class RaisingBackend(MockBackend):
    def face_stage(self, ctx: StageContext) -> StageResult:
        raise RuntimeError("secret detail that must not leak")


class BadMetadataBackend(MockBackend):
    def voice_stage(self, ctx: StageContext) -> StageResult:
        return StageResult(stage="voice", backend="bad", metadata={"embedding": "x"})


class RevokeAfterVoiceBackend(MockBackend):
    def __init__(self, store) -> None:  # type: ignore[no-untyped-def]
        super().__init__()
        self.store = store

    def voice_stage(self, ctx: StageContext) -> StageResult:
        result = super().voice_stage(ctx)
        consent = self.store.get_consent("cns_1")
        consent["revokedAt"] = AT
        self.store.put_consent(consent)
        return result


def _enrollment(**o: object) -> dict[str, object]:
    base: dict[str, object] = {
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
    base.update(o)
    return base


def _consent(**o: object) -> dict[str, object]:
    base: dict[str, object] = {
        "id": "cns_1",
        "familyId": "fam_1",
        "guardianId": "grd_1",
        "policyVersion": "stub-0",
        "grantedAt": AT,
        "revokedAt": None,
        "affirmationMethod": "explicit_ui",
        "scopes": ["voice_enrollment", "face_enrollment", "inference_on_family_content"],
    }
    base.update(o)
    return base


def _queued_store():  # type: ignore[no-untyped-def]
    store = create_memory_store(
        enrollments=[_enrollment()],
        consents=[_consent()],
        kid_profiles=[
            {
                "id": "kid_1",
                "familyId": "fam_1",
                "displayName": "K",
                "managedByGuardianId": "grd_1",
                "createdAt": AT,
                "updatedAt": AT,
                "status": "active",
            }
        ],
    )
    queued = queue_convert_job_in_store(
        store,
        family_id="fam_1",
        guardian_id="grd_a",
        target_enrollment_id="enr_1",
        source_ref="library:demo",
        at=AT,
        job_id="cvt_1",
    )
    assert queued["ok"]
    return store


class RunnerHappyPathTests(unittest.TestCase):
    def test_mock_backend_runs_voice_then_face_to_needs_review(self) -> None:
        store = _queued_store()
        backend = MockBackend()
        self.assertIsInstance(backend, ConvertBackend)
        result = run_convert_job(store, "cvt_1", backend, family_id="fam_1", at=AT)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["value"]["job"]["status"], "needs_review")
        self.assertEqual(backend.calls, [("voice", "cvt_1"), ("face", "cvt_1")])
        stages = result["value"]["stages"]
        self.assertEqual([s.stage for s in stages], ["voice", "face"])
        self.assertTrue(all(s.metadata["placeholder"] is True for s in stages))

    def test_mock_is_deterministic_and_metadata_only(self) -> None:
        a = run_convert_job(_queued_store(), "cvt_1", MockBackend(), family_id="fam_1", at=AT)
        b = run_convert_job(_queued_store(), "cvt_1", MockBackend(), family_id="fam_1", at=AT)
        self.assertEqual(a["value"]["stages"], b["value"]["stages"])
        for s in a["value"]["stages"]:
            for v in s.metadata.values():
                self.assertIsInstance(v, (str, int, float, bool, type(None)))
                self.assertNotIsInstance(v, (bytes, bytearray))


class GateBeforeBackendTests(unittest.TestCase):
    def _assert_refused(self, store, **run_kwargs) -> None:  # type: ignore[no-untyped-def]
        backend = ExplodingBackend()
        kwargs = {"family_id": "fam_1", "at": AT}
        kwargs.update(run_kwargs)
        result = run_convert_job(store, "cvt_1", backend, **kwargs)
        self.assertFalse(result["ok"], result)
        self.assertEqual(backend.calls, 0)
        self.assertEqual(result["errorCode"], "convert_refused")
        job = store.get_job("cvt_1")
        self.assertEqual(job["status"], "cancelled")
        self.assertEqual(job["errorCode"], "convert_refused")
        self.assertEqual(store.list_audits_by_job("cvt_1")[-1]["kind"], "convert_refused")

    def test_replacement_records_cannot_inherit_the_queued_choice(self) -> None:
        for change in ("receipt", "subject", "enrollment", "requester", "lesson"):
            with self.subTest(change=change):
                store = _queued_store()
                job = store.get_job("cvt_1")
                if change == "receipt":
                    store.put_consent(_consent(id="cns_new"))
                    store.put_enrollment(_enrollment(consentRecordId="cns_new"))
                elif change == "subject":
                    store.put_consent(_consent(guardianId="grd_new"))
                    store.put_enrollment(_enrollment(guardianId="grd_new"))
                elif change == "enrollment":
                    store.put_enrollment(_enrollment(id="enr_new"))
                    job["targetEnrollmentId"] = "enr_new"
                elif change == "requester":
                    job["requestedByGuardianId"] = "grd_new"
                else:
                    job["sourceRef"] = "library:other"
                store.put_job(job)
                self._assert_refused(store)
                event = store.list_audits_by_job("cvt_1")[-1]
                self.assertEqual(event["actorGuardianId"], "grd_a")
                self.assertEqual(event["metadata"]["targetEnrollmentId"], "enr_1")
                self.assertEqual(event["metadata"]["reason"], "selection_changed")

    def test_generated_id_skips_seeded_job_and_keeps_receipt_private(self) -> None:
        store = _queued_store()
        seed = {**store.get_job("cvt_1"), "id": "convert_1"}
        store.put_job(seed)
        result = queue_convert_job_in_store(
            store, family_id="fam_1", guardian_id="grd_a", target_enrollment_id="enr_1",
        )
        self.assertEqual(result["value"]["job"]["id"], "convert_2")
        self.assertEqual(store.get_job("convert_1"), seed)
        self.assertNotIn("cns_1", str(result))
        self.assertNotIn("cns_1", str(store.list_jobs("fam_1")))

    def test_existing_id_cannot_replace_the_original_job(self) -> None:
        store = _queued_store()
        before = store.get_job("cvt_1")
        repeated = queue_convert_job_in_store(
            store, family_id="fam_1", guardian_id="grd_a", target_enrollment_id="enr_1",
            source_ref="library:other", job_id="cvt_1",
        )
        self.assertFalse(repeated["ok"])
        self.assertEqual(store.get_job("cvt_1"), before)
        self.assertTrue(run_convert_job(store, "cvt_1", MockBackend(), family_id="fam_1")["ok"])

    def test_a_job_copy_without_queue_evidence_does_not_run(self) -> None:
        original = _queued_store()
        store = create_memory_store(jobs=[original.get_job("cvt_1")],
                                    enrollments=[_enrollment()], consents=[_consent()])
        self._assert_refused(store)

    def test_changed_selection_stops_the_next_stage_or_review(self) -> None:
        for stage in ("voice", "face"):
            with self.subTest(stage=stage):
                store = _queued_store()

                class ChangeSelection(MockBackend):
                    def _run(self, ctx: StageContext) -> StageResult:
                        result = super()._run(ctx)
                        if ctx.stage == stage:
                            store.put_consent(_consent(id="cns_new"))
                            store.put_enrollment(_enrollment(consentRecordId="cns_new"))
                        return result

                backend = ChangeSelection()
                result = run_convert_job(store, "cvt_1", backend, family_id="fam_1")
                self.assertEqual(result.get("errorCode"), "convert_refused")
                self.assertNotIn("value", result)
                self.assertEqual(len(backend.calls), 1 if stage == "voice" else 2)
                self.assertEqual(store.get_job("cvt_1")["status"], "cancelled")
                refusals = [a for a in store.list_audits_by_job("cvt_1") if a["kind"] == "convert_refused"]
                self.assertEqual(len(refusals), 1)
                self.assertNotIn("cns_new", str(refusals))

    def test_revoked_consent(self) -> None:
        store = _queued_store()
        store.put_consent(_consent(revokedAt=AT))
        self._assert_refused(store)

    def test_enrollment_revoked(self) -> None:
        store = _queued_store()
        store.put_enrollment(_enrollment(status="revoked", revokedAt=AT))
        self._assert_refused(store)

    def test_enrollment_deleted(self) -> None:
        store = _queued_store()
        store.put_enrollment(_enrollment(status="deleted", deletedAt=AT))
        self._assert_refused(store)

    def test_enrollment_pending(self) -> None:
        store = _queued_store()
        store.put_enrollment(_enrollment(status="pending"))
        self._assert_refused(store)

    def test_enrollment_other_family(self) -> None:
        store = _queued_store()
        store.put_enrollment(_enrollment(familyId="fam_other"))
        self._assert_refused(store)

    def test_consent_other_family(self) -> None:
        store = _queued_store()
        store.put_consent(_consent(familyId="fam_other"))
        self._assert_refused(store)

    def test_enrollment_not_bound_to_consent(self) -> None:
        store = _queued_store()
        # Stored consent row under key cns_1 carries a different id: not bound.
        store._consents["cns_1"]["id"] = "cns_other"  # noqa: SLF001
        self._assert_refused(store)

    def test_incomplete_receipt_or_replaced_target_after_queue(self) -> None:
        for change in ("missing_revocation", "scope_map", "target_changed"):
            with self.subTest(change=change):
                store = _queued_store()
                if change == "target_changed":
                    store._enrollments["enr_1"]["id"] = "enr_changed"
                else:
                    consent = _consent()
                    if change == "missing_revocation":
                        del consent["revokedAt"]
                    else:
                        consent["scopes"] = {"inference_on_family_content": True}
                    store.put_consent(consent)
                self._assert_refused(store)

    def test_consent_subject_changed_after_queue(self) -> None:
        store = _queued_store()
        store.put_consent(_consent(guardianId="grd_other"))
        self._assert_refused(store)

    def test_missing_inference_scope(self) -> None:
        store = _queued_store()
        store.put_consent(_consent(scopes=["voice_enrollment", "face_enrollment"]))
        self._assert_refused(store)

    def test_missing_target_enrollment_id(self) -> None:
        store = _queued_store()
        job = store.get_job("cvt_1")
        job["targetEnrollmentId"] = None
        store.put_job(job)
        self._assert_refused(store)

    def test_blank_target_enrollment_id(self) -> None:
        store = _queued_store()
        job = store.get_job("cvt_1")
        job["targetEnrollmentId"] = "  "
        store.put_job(job)
        self._assert_refused(store)

    def test_kid_profile_as_target(self) -> None:
        store = _queued_store()
        job = store.get_job("cvt_1")
        job["targetEnrollmentId"] = "kid_1"
        store.put_job(job)
        self._assert_refused(store)

    def test_enrollment_or_consent_missing(self) -> None:
        store = _queued_store()
        job = store.get_job("cvt_1")
        job["targetEnrollmentId"] = "enr_nope"
        store.put_job(job)
        self._assert_refused(store)
        store2 = _queued_store()
        store2.put_enrollment(_enrollment(consentRecordId="cns_nope"))
        self._assert_refused(store2)

    def test_removal_marker_on_still_active_target_stops_work(self) -> None:
        for field in ("revokedAt", "deletedAt"):
            with self.subTest(field=field):
                store = _queued_store()
                store.put_enrollment(_enrollment(**{field: AT}))
                self._assert_refused(store)

    def test_withdrawal_inside_hook_stops_the_pending_stage(self) -> None:
        for when, expected in ((1, []), (2, []), (3, [("voice", "cvt_1")])):
            with self.subTest(check=when):
                store = _queued_store()
                backend = MockBackend()

                class Withdraw:
                    calls = 0

                    def allow_queue(self, request) -> bool:
                        self.calls += 1
                        if self.calls == when:
                            store.put_consent(_consent(revokedAt=AT))
                        return True

                hook = Withdraw()
                result = run_convert_job(store, "cvt_1", backend, family_id="fam_1",
                                         abuse_hook=hook, at=AT)
                self.assertEqual(hook.calls, when)
                self.assertEqual(backend.calls, expected)
                self.assertEqual(result["errorCode"], "convert_refused")
                self.assertNotIn("value", result)
                self.assertEqual(store.get_job("cvt_1")["status"], "cancelled")
                self.assertEqual([e["kind"] for e in store.list_audits_by_job("cvt_1")],
                                 ["convert_queued", "convert_refused"])

    def test_hook_cannot_restart_a_cancelled_job(self) -> None:
        for when in (1, 2, 3):
            with self.subTest(check=when):
                store = _queued_store()
                backend = MockBackend()

                class Cancel:
                    calls = 0

                    def allow_queue(self, request) -> bool:
                        self.calls += 1
                        if self.calls == when:
                            cancel_convert_job(store, "cvt_1", family_id="fam_1", at=AT)
                        return True

                result = run_convert_job(store, "cvt_1", backend, family_id="fam_1",
                                         abuse_hook=Cancel(), at=AT)
                self.assertEqual(result, {"ok": False, "errorCode": "illegal_job_status"})
                self.assertEqual(backend.calls, [("voice", "cvt_1")] if when == 3 else [])
                self.assertEqual(store.get_job("cvt_1")["status"], "cancelled")
                self.assertEqual(len(store.list_audits_by_job("cvt_1")), 1)

    def test_another_thread_can_cancel_while_the_hook_waits(self) -> None:
        store = _queued_store()

        class WaitForCancellation:
            def allow_queue(self, request) -> bool:
                pending = pool.submit(cancel_convert_job, store, "cvt_1", family_id="fam_1")
                return pending.result(timeout=3)["ok"]

        backend = MockBackend()
        with ThreadPoolExecutor(max_workers=1) as pool:
            result = run_convert_job(store, "cvt_1", backend, family_id="fam_1",
                                     abuse_hook=WaitForCancellation(), at=AT)
        self.assertEqual(result, {"ok": False, "errorCode": "illegal_job_status"})
        self.assertEqual(backend.calls, [])
        self.assertEqual(store.get_job("cvt_1")["status"], "cancelled")

    def test_only_an_explicit_allow_can_continue_and_runs_once_per_check(self) -> None:
        class Policy:
            calls = 0

            def allow_queue(self, request) -> bool:
                self.calls += 1
                return True

        hook = Policy()
        result = run_convert_job(_queued_store(), "cvt_1", MockBackend(), family_id="fam_1",
                                 abuse_hook=hook, at=AT)
        self.assertTrue(result["ok"])
        self.assertEqual(hook.calls, 3)

        class Invalid:
            def allow_queue(self, request):
                return "allow"

        self._assert_refused(_queued_store(), abuse_hook=Invalid())

    def test_hook_cannot_replace_the_lesson_before_dispatch(self) -> None:
        store = _queued_store()

        class ChangeLesson:
            calls = 0

            def allow_queue(self, request) -> bool:
                self.calls += 1
                if self.calls == 2:
                    store.put_job({**store.get_job("cvt_1"), "sourceRef": "library:other"})
                return True

        self._assert_refused(store, abuse_hook=ChangeLesson())
        self.assertEqual(store.list_audits_by_job("cvt_1")[-1]["metadata"]["reason"],
                         "selection_changed")

    def test_hook_error_fails_closed_without_including_details(self) -> None:
        class Unavailable:
            def allow_queue(self, request) -> bool:
                raise RuntimeError("sensitive exception detail")

        store = _queued_store()
        self._assert_refused(store, abuse_hook=Unavailable())
        self.assertNotIn("sensitive", str(store.list_audits_by_job("cvt_1")))

    def test_abuse_hook_refusal_also_skips_backend(self) -> None:
        class Deny:
            def allow_queue(self, request) -> bool:  # type: ignore[no-untyped-def]
                return False

        self._assert_refused(_queued_store(), abuse_hook=Deny())

    def test_wrong_caller_family_never_reaches_backend(self) -> None:
        store = _queued_store()
        backend = ExplodingBackend()
        result = run_convert_job(store, "cvt_1", backend, family_id="fam_other", at=AT)
        self.assertEqual(result, {"ok": False, "errorCode": "wrong_family"})
        self.assertEqual(backend.calls, 0)
        self.assertEqual(store.get_job("cvt_1")["status"], "queued")

    def test_non_queued_job_never_reaches_backend(self) -> None:
        store = _queued_store()
        run_convert_job(store, "cvt_1", MockBackend(), family_id="fam_1", at=AT)
        backend = ExplodingBackend()
        result = run_convert_job(store, "cvt_1", backend, family_id="fam_1", at=AT)
        self.assertEqual(result, {"ok": False, "errorCode": "illegal_job_status"})
        self.assertEqual(backend.calls, 0)

    def test_unknown_job(self) -> None:
        backend = ExplodingBackend()
        result = run_convert_job(_queued_store(), "nope", backend, family_id="fam_1")
        self.assertEqual(result, {"ok": False, "errorCode": "not_found"})
        self.assertEqual(backend.calls, 0)

    def test_revoke_mid_run_blocks_face_stage(self) -> None:
        store = _queued_store()
        backend = RevokeAfterVoiceBackend(store)
        result = run_convert_job(store, "cvt_1", backend, family_id="fam_1", at=AT)
        self.assertFalse(result["ok"])
        self.assertEqual(backend.calls, [("voice", "cvt_1")])
        self.assertEqual(store.get_job("cvt_1")["status"], "cancelled")

    def test_changed_signer_during_dispatch_prevents_review(self) -> None:
        for stage in ("voice", "face"):
            with self.subTest(stage=stage):
                store = _queued_store()

                class ChangeSigner(MockBackend):
                    def voice_stage(self, ctx: StageContext) -> StageResult:
                        result = super().voice_stage(ctx)
                        if stage == "voice":
                            store.put_consent(_consent(guardianId="different"))
                        return result

                    def face_stage(self, ctx: StageContext) -> StageResult:
                        result = super().face_stage(ctx)
                        store.put_consent(_consent(guardianId="different"))
                        return result

                backend = ChangeSigner()
                result = run_convert_job(store, "cvt_1", backend, family_id="fam_1", at=AT)
                self.assertEqual(result["errorCode"], "convert_refused")
                self.assertEqual(store.get_job("cvt_1")["status"], "cancelled")
                self.assertEqual(backend.calls[-1], (stage, "cvt_1"))

    def test_revocation_during_face_discards_results_before_review(self) -> None:
        store = _queued_store()

        class RevokeDuringFace(MockBackend):
            def face_stage(self, ctx: StageContext) -> StageResult:
                result = super().face_stage(ctx)
                store.put_consent(_consent(revokedAt=AT))
                return result

        result = run_convert_job(store, "cvt_1", RevokeDuringFace(), family_id="fam_1", at=AT)
        self.assertEqual(result["errorCode"], "convert_refused")
        self.assertNotIn("value", result)
        self.assertEqual(store.get_job("cvt_1")["status"], "cancelled")

    def test_cancellation_during_voice_prevents_face_dispatch(self) -> None:
        store = _queued_store()

        class CancelDuringVoice(MockBackend):
            def voice_stage(self, ctx: StageContext) -> StageResult:
                result = super().voice_stage(ctx)
                cancel_convert_job(store, ctx.job_id, family_id=ctx.family_id)
                return result

        backend = CancelDuringVoice()
        result = run_convert_job(store, "cvt_1", backend, family_id="fam_1", at=AT)
        self.assertEqual(result, {"ok": False, "errorCode": "illegal_job_status"})
        self.assertEqual(backend.calls, [("voice", "cvt_1")])
        self.assertEqual(store.get_job("cvt_1")["status"], "cancelled")


class BackendFailureTests(unittest.TestCase):
    def test_backend_exception_fails_job_with_code_only(self) -> None:
        store = _queued_store()
        result = run_convert_job(store, "cvt_1", RaisingBackend(), family_id="fam_1", at=AT)
        self.assertEqual(result, {"ok": False, "errorCode": "backend_face_failed"})
        job = store.get_job("cvt_1")
        self.assertEqual(job["status"], "failed")
        self.assertEqual(job["errorCode"], "backend_face_failed")
        self.assertNotIn("secret", str(job))

    def test_backend_returning_forbidden_metadata_fails_job(self) -> None:
        store = _queued_store()
        run_convert_job(store, "cvt_1", BadMetadataBackend(), family_id="fam_1", at=AT)
        job = store.get_job("cvt_1")
        self.assertEqual(job["status"], "failed")
        self.assertEqual(job["errorCode"], "backend_voice_failed")


if __name__ == "__main__":
    unittest.main()
