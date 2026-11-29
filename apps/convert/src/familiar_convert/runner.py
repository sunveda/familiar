"""Convert runner: consent gate first, backend second.

`run_convert_job` re-evaluates the fail-closed gate (`queue_convert_job`, the
mirror of TS `convertJobMayRun`) against current store state **before every
backend call**, so a revoke between queue and run (or between stages) stops
the job. A refused gate cancels the job (queued|running -> cancelled), records
`convert_refused`, and never invokes the backend. No ML, no media.

Status flow stays: queued -> running -> needs_review | failed | cancelled.
"""

from __future__ import annotations

from typing import Any

from familiar_convert.backend import (
    ConvertBackend,
    StageContext,
    StageResult,
    validate_stage_result,
)
from familiar_convert.jobs import (
    JobResult,
    _fail,
    _now,
    _ok,
    check_running_job,
    complete_convert_job,
    fail_convert_job,
    start_convert_job,
)
from familiar_convert.pipeline import ConvertAbuseHook
from familiar_convert.store import ConvertStore


def run_convert_job(
    store: ConvertStore,
    job_id: str,
    backend: ConvertBackend,
    *,
    family_id: str,
    abuse_hook: ConvertAbuseHook | None = None,
    at: str | None = None,
) -> JobResult:
    """Run voice then face stage for a queued convert job, gate-first."""
    stamp = _now(at)
    started = start_convert_job(store, job_id, family_id=family_id, at=stamp, abuse_hook=abuse_hook)
    if not started["ok"]:
        return started

    results: list[StageResult] = []
    for stage in ("voice", "face"):
        # Re-check immediately before each backend call (revoke mid-run).
        checked = check_running_job(store, job_id, family_id, stamp, abuse_hook)
        if not checked["ok"]:
            return checked
        job = checked["value"]
        ctx = StageContext(
            job_id=str(job["id"]),
            family_id=str(job["familyId"]),
            enrollment_id=str(job["targetEnrollmentId"]),
            source_ref=job.get("sourceRef"),
            stage=stage,  # type: ignore[arg-type]
        )
        try:
            raw: Any = backend.voice_stage(ctx) if stage == "voice" else backend.face_stage(ctx)
            results.append(validate_stage_result(raw, stage))  # type: ignore[arg-type]
        except Exception:  # noqa: BLE001 - code only; never leak backend messages
            code = f"backend_{stage}_failed"
            fail_convert_job(store, job_id, family_id=family_id, error_code=code, at=stamp)
            return _fail(code)

    done = complete_convert_job(store, job_id, family_id=family_id, at=stamp)
    if not done["ok"]:
        return done
    return _ok({"job": done["value"], "stages": results})
