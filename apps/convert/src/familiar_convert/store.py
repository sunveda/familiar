"""In-memory convert stub store. Not production persistence. No media or models."""

from __future__ import annotations

from threading import RLock
from typing import Any, NamedTuple

from familiar_convert.audit import AuditLog

Job = dict[str, Any]
Enrollment = dict[str, Any]
Consent = dict[str, Any]
KidProfile = dict[str, Any]
AuditEvent = dict[str, Any]


class QueuedSelection(NamedTuple):
    """Original request and receipt identifiers. Never included in public job records."""

    family_id: str
    requester_id: str
    enrollment_id: str
    subject_id: str
    receipt_id: str
    source_ref: str | None


class ConvertStore:
    """Family-scoped job/enrollment maps. Convert never writes files here."""

    def __init__(
        self,
        *,
        jobs: list[Job] | None = None,
        enrollments: list[Enrollment] | None = None,
        consents: list[Consent] | None = None,
        kid_profiles: list[KidProfile] | None = None,
    ) -> None:
        self.lock = RLock()
        self._jobs: dict[str, Job] = {}
        self._selections: dict[str, QueuedSelection] = {}
        self._enrollments: dict[str, Enrollment] = {}
        self._consents: dict[str, Consent] = {}
        self._kid_profiles: dict[str, KidProfile] = {}
        self._audit = AuditLog()
        self._seq = 0

        for job in jobs or []:
            self._jobs[str(job["id"])] = dict(job)
        for enrollment in enrollments or []:
            self._enrollments[str(enrollment["id"])] = dict(enrollment)
        for consent in consents or []:
            self._consents[str(consent["id"])] = dict(consent)
        for kid in kid_profiles or []:
            self._kid_profiles[str(kid["id"])] = dict(kid)

    def next_id(self, prefix: str) -> str:
        with self.lock:
            while True:
                self._seq += 1
                key = f"{prefix}_{self._seq}"
                if key not in self._jobs:
                    return key

    def list_jobs(self, family_id: str, *, kind: str | None = None) -> list[Job]:
        out: list[Job] = []
        for job in self._jobs.values():
            if job.get("familyId") != family_id:
                continue
            if kind is not None and job.get("kind") != kind:
                continue
            out.append(dict(job))
        return out

    def get_job(self, job_id: str) -> Job | None:
        job = self._jobs.get(job_id)
        return dict(job) if job else None

    def insert_queued_job(self, job: Job, selection: QueuedSelection) -> bool:
        with self.lock:
            key = job["id"]
            if key in self._jobs or key in self._selections:
                return False
            self._jobs[key] = dict(job)
            self._selections[key] = selection
            return True

    def queued_selection(self, job_id: str) -> QueuedSelection | None:
        return self._selections.get(job_id)

    def put_job(self, job: Job) -> None:
        with self.lock:
            self._jobs[str(job["id"])] = dict(job)

    def get_enrollment(self, enrollment_id: str) -> Enrollment | None:
        row = self._enrollments.get(enrollment_id)
        return dict(row) if row else None

    def put_enrollment(self, enrollment: Enrollment) -> None:
        with self.lock:
            self._enrollments[str(enrollment["id"])] = dict(enrollment)

    def get_consent(self, consent_id: str) -> Consent | None:
        row = self._consents.get(consent_id)
        return dict(row) if row else None

    def put_consent(self, consent: Consent) -> None:
        with self.lock:
            self._consents[str(consent["id"])] = dict(consent)

    def get_kid_profile(self, kid_profile_id: str) -> KidProfile | None:
        row = self._kid_profiles.get(kid_profile_id)
        return dict(row) if row else None

    def put_kid_profile(self, kid: KidProfile) -> None:
        with self.lock:
            self._kid_profiles[str(kid["id"])] = dict(kid)

    def record_intended_audit(self, event: AuditEvent) -> dict[str, Any]:
        return self._audit.append(event)

    def intended_audits(self) -> list[AuditEvent]:
        return self._audit.list_all()

    def list_audits_by_family(self, family_id: str) -> list[AuditEvent]:
        return self._audit.list_by_family(family_id)

    def list_audits_by_job(self, job_id: str) -> list[AuditEvent]:
        return self._audit.list_by_job(job_id)


def create_memory_store(**seed: Any) -> ConvertStore:
    return ConvertStore(**seed)
