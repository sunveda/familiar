"""In-memory ingest stub store. Not production persistence. No media bytes."""

from __future__ import annotations

from itertools import islice
from threading import Lock
from typing import Any
from uuid import uuid4

from familiar_ingest.audit import AuditLog

Job = dict[str, Any]
Enrollment = dict[str, Any]
Consent = dict[str, Any]
KidProfile = dict[str, Any]
AuditEvent = dict[str, Any]


class IngestStore:
    """Family-scoped job/enrollment maps. Staging never writes files here."""

    def __init__(
        self,
        *,
        jobs: list[Job] | None = None,
        enrollments: list[Enrollment] | None = None,
        consents: list[Consent] | None = None,
        kid_profiles: list[KidProfile] | None = None,
    ) -> None:
        self._jobs: dict[str, Job] = {}
        self._enrollments: dict[str, Enrollment] = {}
        self._consents: dict[str, Consent] = {}
        self._kid_profiles: dict[str, KidProfile] = {}
        self._audit = AuditLog()
        self._seq = 0
        self._jobs_lock = Lock()
        self._registrations: dict[tuple[str, str, str], str] = {}

        for job in jobs or []:
            self._jobs[str(job["id"])] = dict(job)
        for enrollment in enrollments or []:
            self._enrollments[str(enrollment["id"])] = dict(enrollment)
        for consent in consents or []:
            self._consents[str(consent["id"])] = dict(consent)
        for kid in kid_profiles or []:
            self._kid_profiles[str(kid["id"])] = dict(kid)

    def next_id(self, prefix: str) -> str:
        with self._jobs_lock:
            self._seq += 1
            candidate = f"{prefix}_{self._seq}"
            while candidate in self._jobs:
                self._seq += 1
                candidate = f"{prefix}_{self._seq}"
            return candidate

    def register_source(self, job: Job, request_key: str | None) -> tuple[Job, bool]:
        """Atomically remember a registration and replay its current job on retry."""
        with self._jobs_lock:
            scope = (job["familyId"], job["requestedByGuardianId"], request_key) if request_key else None
            if scope and scope in self._registrations:
                return dict(self._jobs[self._registrations[scope]]), False
            # A browser can outlive this process. A stale stage button must not
            # address an unrelated registration after the demo service restarts.
            job = {**job, "id": job["id"] or f"ingest_{uuid4().hex}"}
            self._jobs[job["id"]] = dict(job)
            if scope:
                self._registrations[scope] = job["id"]
            return dict(job), True

    def registration_receipt(self, family_id: str, guardian_id: str, key: str) -> Job | None:
        """Read the current job for this caller's registration without replaying a write."""
        with self._jobs_lock:
            job_id = self._registrations.get((family_id, guardian_id, key))
            job = self._jobs.get(job_id) if job_id else None
            if (not job or job.get("familyId") != family_id or job.get("kind") != "ingest"
                    or job.get("requestedByGuardianId") != guardian_id):
                return None
            return dict(job)

    def list_jobs(self, family_id: str, *, kind: str | None = None) -> list[Job]:
        out: list[Job] = []
        with self._jobs_lock:
            jobs = list(self._jobs.values())
        for job in jobs:
            if job.get("familyId") != family_id:
                continue
            if kind is not None and job.get("kind") != kind:
                continue
            out.append(dict(job))
        return out

    def page_ingest_jobs(
        self, family_id: str, limit: int, cursor: str | None, status: str | None = None
    ) -> tuple[list[Job], str | None] | None:
        """Return older registrations after the family's anchor, or None for an unknown anchor."""
        with self._jobs_lock:
            # Replacing a row during staging leaves its dict insertion position intact.
            rows = (
                job for job in reversed(self._jobs.values())
                if job.get("familyId") == family_id and job.get("kind") == "ingest"
            )
            if cursor is not None and not any(job["id"] == cursor for job in rows):
                return None
            # The anchor may have left the selected state since the previous read.
            if status is not None:
                rows = (job for job in rows if job.get("status") == status)
            page = [dict(job) for job in islice(rows, limit)]
            next_cursor = page[-1]["id"] if next(rows, None) is not None else None
            return page, next_cursor

    def get_job(self, job_id: str) -> Job | None:
        job = self._jobs.get(job_id)
        return dict(job) if job else None

    def put_job(self, job: Job) -> None:
        with self._jobs_lock:
            self._jobs[str(job["id"])] = dict(job)

    def get_enrollment(self, enrollment_id: str) -> Enrollment | None:
        row = self._enrollments.get(enrollment_id)
        return dict(row) if row else None

    def put_enrollment(self, enrollment: Enrollment) -> None:
        self._enrollments[str(enrollment["id"])] = dict(enrollment)

    def get_consent(self, consent_id: str) -> Consent | None:
        row = self._consents.get(consent_id)
        return dict(row) if row else None

    def put_consent(self, consent: Consent) -> None:
        self._consents[str(consent["id"])] = dict(consent)

    def get_kid_profile(self, kid_profile_id: str) -> KidProfile | None:
        row = self._kid_profiles.get(kid_profile_id)
        return dict(row) if row else None

    def put_kid_profile(self, kid: KidProfile) -> None:
        self._kid_profiles[str(kid["id"])] = dict(kid)

    def record_intended_audit(self, event: AuditEvent) -> dict[str, Any]:
        return self._audit.append(event)

    def intended_audits(self) -> list[AuditEvent]:
        return self._audit.list_all()

    def list_audits_by_family(self, family_id: str) -> list[AuditEvent]:
        return self._audit.list_by_family(family_id)

    def list_audits_by_job(self, job_id: str) -> list[AuditEvent]:
        return self._audit.list_by_job(job_id)


def create_memory_store(**seed: Any) -> IngestStore:
    return IngestStore(**seed)
