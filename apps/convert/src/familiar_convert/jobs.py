"""Family-scoped convert job stubs.

Queue uses the Python mirror of canonical TS `convertJobMayRun`
(`queue_convert_job`). Status transitions are metadata-only — no inference,
models, or media. Success lands in `needs_review` for guardian review-api.
"""

from __future__ import annotations

from typing import Any

from familiar_convert.auth import resolve_auth_context
from familiar_convert.pipeline import ConvertAbuseHook, ConvertRefused, ConvertRequest, queue_convert_job
from familiar_convert.store import ConvertStore, Job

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
        reason = _refusal_reason(store, convert_job, None)
        if reason:
            return _record_refusal(store, convert_job, reason, stamp)
        store.put_job(convert_job)
        event = _intended_audit(
            "convert_queued",
            convert_job,
            guardian_id,
            stamp,
            {"targetEnrollmentId": target},
        )
        store.record_intended_audit(event)
        return _ok({"job": convert_job, "intendedAudit": event})


def _refusal_reason(
    store: ConvertStore,
    job: Job,
    abuse_hook: ConvertAbuseHook | None,
) -> str | None:
    """Return None if the job may run, else a short refusal reason code."""
    target = str(job.get("targetEnrollmentId") or "").strip()
    if not target:
        return "missing_target_enrollment"
    if store.get_kid_profile(target) is not None:
        return "kid_profile_not_target"
    enrollment = store.get_enrollment(target)
    if enrollment is None or enrollment.get("id") != target:
        return "enrollment_missing"
    consent = store.get_consent(str(enrollment.get("consentRecordId") or ""))
    if consent is None:
        return "consent_missing"
    request = ConvertRequest(
        family_id=str(job["familyId"]),
        guardian_id=str(job["requestedByGuardianId"]),
        enrollment_id=str(enrollment["id"]),
        enrollment_family_id=str(enrollment["familyId"]),
        enrollment_status=str(enrollment["status"]),
        consent_id=str(consent["id"]),
        consent_family_id=str(consent["familyId"]),
        consent_revoked=consent.get("revokedAt") is not None,
        consent_scopes=tuple(consent.get("scopes") or ()),
        enrollment_consent_id=str(enrollment.get("consentRecordId") or ""),
    )
    try:
        queue_convert_job(request, abuse_hook=abuse_hook)
    except ConvertRefused:
        return "convertJobMayRun"
    return None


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
    # Consent and enrollment writes share this process-local lock. Release it before backend work.
    with store.lock:
        result = _as_convert_job(store, job_id, family_id)
        if not result["ok"]:
            return result
        job = result["value"]
        if job["status"] not in allowed:
            return _fail("illegal_job_status")
        stamp = _now(at)
        if check_consent:
            reason = _refusal_reason(store, job, abuse_hook)
            if reason:
                job.update(status="cancelled", errorCode="convert_refused", updatedAt=stamp)
                store.put_job(job)
                return _record_refusal(store, job, reason, stamp)
        if next_status is None:
            return result
        job.update(status=next_status, updatedAt=stamp)
        if error_code is not None:
            job["errorCode"] = error_code
        store.put_job(job)
        return _ok(job)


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
