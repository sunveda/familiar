"""Family-scoped convert job stubs.

Queue uses the Python mirror of canonical TS `convertJobMayRun`
(`queue_convert_job`). Status transitions are metadata-only — no inference,
models, or media. Success lands in `needs_review` for guardian review-api.
"""

from __future__ import annotations

from typing import Any

from familiar_convert.auth import resolve_auth_context
from familiar_convert.pipeline import ConvertAbuseHook, ConvertRefused, ConvertRequest, queue_convert_job
from familiar_convert.store import ConvertStore, Job, QueuedSelection

JobResult = dict[str, Any]


def _fail(error_code: str) -> JobResult:
    return {"ok": False, "errorCode": error_code}


def _ok(value: Any) -> JobResult:
    return {"ok": True, "value": value}


def _now(at: str | None) -> str:
    return at if at is not None else "2026-01-01T00:00:00.000Z"


def _intended_audit(
    kind: str,
    job: Job,
    actor_guardian_id: str | None,
    at: str,
    metadata: dict[str, Any],
) -> dict[str, Any]:
    return {
        "id": f"audit_intended_{kind}_{job['id']}",
        "familyId": job["familyId"],
        "actorGuardianId": actor_guardian_id,
        "kind": kind,
        "at": at,
        "subjectRef": job["id"],
        "metadata": metadata,
    }


def _as_convert_job(store: ConvertStore, job_id: str, family_id: str | None) -> JobResult:
    job = store.get_job(job_id)
    if not job or job.get("kind") != "convert":
        return _fail("not_found")
    if family_id is not None and job["familyId"] != family_id:
        return _fail("wrong_family")
    return _ok(job)


def list_family_convert_jobs(store: ConvertStore, family_id: str) -> list[Job]:
    return store.list_jobs(family_id, kind="convert")


def get_family_job(store: ConvertStore, job_id: str, family_id: str | None = None) -> JobResult:
    return _as_convert_job(store, job_id, family_id)


def queue_convert_job_in_store(
    store: ConvertStore,
    *,
    family_id: str,
    guardian_id: str,
    target_enrollment_id: str | None,
    source_ref: str | None = None,
    at: str | None = None,
    job_id: str | None = None,
) -> JobResult:
    """Queue a convert job only with explicit targetEnrollmentId + gate pass.

    KidProfile ids are never enrollment targets. No ML.
    """
    auth = resolve_auth_context(guardian_id=guardian_id, family_id=family_id)
    if not auth["ok"]:
        return _fail(str(auth["errorCode"]))
    ctx = auth["context"]
    family_id = ctx.family_id
    guardian_id = ctx.guardian_id

    target = (target_enrollment_id or "").strip()
    if not target:
        return _fail("missing_target_enrollment")

    with store.lock:
        kid = store.get_kid_profile(target)
        if kid is not None:
            return _fail("kid_profile_not_target")

        stamp = _now(at)
        convert_id = job_id or store.next_id("convert")
        if store.get_job(convert_id) is not None:
            return _fail("job_already_exists")

        convert_job: Job = {
            "id": convert_id,
            "familyId": family_id,
            "requestedByGuardianId": guardian_id,
            "kind": "convert",
            "status": "queued",
            "targetEnrollmentId": target,
            "sourceRef": source_ref,
            "createdAt": stamp,
            "updatedAt": stamp,
            "errorCode": None,
        }
        checked = _checked_selection(store, convert_job)
        if isinstance(checked, str):
            return _record_refusal(store, convert_job, checked, stamp)
        selection, _ = checked
        if not store.insert_queued_job(convert_job, selection):
            return _fail("job_already_exists")
        event = _intended_audit(
            "convert_queued",
            convert_job,
            guardian_id,
            stamp,
            {"targetEnrollmentId": target},
        )
        store.record_intended_audit(event)
        return _ok({"job": convert_job, "intendedAudit": event})


def _checked_selection(
    store: ConvertStore, job: Job,
) -> tuple[QueuedSelection, ConvertRequest] | str:
    """Return the selection and its consent-checked request, or a refusal reason."""
    target = job.get("targetEnrollmentId")
    if not isinstance(target, str) or not target.strip():
        return "missing_target_enrollment"
    if store.get_kid_profile(target) is not None:
        return "kid_profile_not_target"
    enrollment = store.get_enrollment(target)
    if enrollment is None or enrollment.get("id") != target:
        return "enrollment_missing"
    consent = store.get_consent(str(enrollment.get("consentRecordId") or ""))
    if consent is None:
        return "consent_missing"
    request = ConvertRequest.from_records(
        job.get("familyId"), job.get("requestedByGuardianId"), target, enrollment, consent
    )
    try:
        queue_convert_job(request)
    except ConvertRefused:
        return "convertJobMayRun"
    source = job.get("sourceRef")
    if source is not None and not isinstance(source, str):
        return "invalid_source"
    return QueuedSelection(
        job["familyId"], job["requestedByGuardianId"], target,
        enrollment["guardianId"], consent["id"], source,
    ), request


def _record_refusal(store: ConvertStore, job: Job, reason: str, stamp: str) -> JobResult:
    event = _intended_audit(
        "convert_refused", job, str(job["requestedByGuardianId"]), stamp,
        {"reason": reason, "targetEnrollmentId": str(job.get("targetEnrollmentId") or "")},
    )
    store.record_intended_audit(event)
    return {**_fail("convert_refused"), "intendedAudit": event}


def _transition(
    store: ConvertStore, job_id: str, family_id: str | None, at: str | None,
    allowed: tuple[str, ...], next_status: str | None,
    *, check_consent: bool = False, abuse_hook: ConvertAbuseHook | None = None,
    error_code: str | None = None,
) -> JobResult:
    stamp = _now(at)
    # A callback can cancel the job or change consent. Never hold the store
    # lock across it, and never commit a transition from the pre-hook snapshot.
    hook_allowed: bool | None = None
    while True:
        request = None
        with store.lock:
            result = _as_convert_job(store, job_id, family_id)
            if not result["ok"]:
                return result
            job = result["value"]
            if job["status"] not in allowed:
                return _fail("illegal_job_status")
            if check_consent:
                original = store.queued_selection(job_id)
                checked = _checked_selection(store, job)
                if isinstance(checked, str):
                    reason = checked
                elif checked[0] != original:
                    reason = "selection_changed"
                elif hook_allowed is False:
                    reason = "convertJobMayRun"
                else:
                    request = checked[1]
                    reason = None
                if reason is not None:
                    job.update(status="cancelled", errorCode="convert_refused", updatedAt=stamp)
                    store.put_job(job)
                    # Attribute the refusal to the original requester and target.
                    if original is not None:
                        job = {**job, "familyId": original.family_id,
                               "requestedByGuardianId": original.requester_id,
                               "targetEnrollmentId": original.enrollment_id}
                    return _record_refusal(store, job, reason, stamp)
            if request is None or abuse_hook is None or hook_allowed is True:
                if next_status is None:
                    return result
                job.update(status=next_status, updatedAt=stamp)
                if error_code is not None:
                    job["errorCode"] = error_code
                store.put_job(job)
                return _ok(job)

        try:
            hook_allowed = abuse_hook.allow_queue(request) is True
        except Exception:  # Do not expose callback details in public results or audits.
            hook_allowed = False


def check_running_job(
    store: ConvertStore, job_id: str, family_id: str, at: str,
    abuse_hook: ConvertAbuseHook | None,
) -> JobResult:
    """Read the current job and its authorization before dispatching each stage."""
    return _transition(store, job_id, family_id, at, ("running",), None,
                       check_consent=True, abuse_hook=abuse_hook)


def start_convert_job(
    store: ConvertStore,
    job_id: str,
    *,
    family_id: str | None = None,
    abuse_hook: ConvertAbuseHook | None = None,
    at: str | None = None,
) -> JobResult:
    """queued → running. No inference."""
    return _transition(
        store, job_id, family_id, at, ("queued",), "running",
        check_consent=True, abuse_hook=abuse_hook,
    )


def complete_convert_job(
    store: ConvertStore,
    job_id: str,
    *,
    family_id: str | None = None,
    at: str | None = None,
) -> JobResult:
    """running → needs_review. Success stub for guardian review-api. No ML."""
    return _transition(store, job_id, family_id, at, ("running",), "needs_review", check_consent=True)


def fail_convert_job(
    store: ConvertStore,
    job_id: str,
    *,
    family_id: str | None = None,
    error_code: str = "convert_failed",
    at: str | None = None,
) -> JobResult:
    """running → failed. Stub failure path (no inference)."""
    return _transition(store, job_id, family_id, at, ("running",), "failed", error_code=error_code)


def cancel_convert_job(
    store: ConvertStore,
    job_id: str,
    *,
    family_id: str | None = None,
    at: str | None = None,
) -> JobResult:
    """queued | running → cancelled. Review/terminal statuses are not cancellable."""
    return _transition(store, job_id, family_id, at, ("queued", "running"), "cancelled")
