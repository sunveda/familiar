"""Placeholder convert gate.

Refuses jobs that lack family-scoped active enrollment and unrevoked consent.
Does not call ML, load weights, or read biometric files.

This is the **runtime mirror** of TypeScript `convertJobMayRun`
(packages/shared). Canonical rule + drift notes: docs/consent-gate.md.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping, Protocol
from unicodedata import category


class ConvertRefused(PermissionError):
    """Job cannot run: consent or enrollment check failed."""


@dataclass(frozen=True)
class ConvertRequest:
    family_id: str
    # Requester. Product lock: may differ from the enrollment subject when both
    # are in this family and enrollment_id is an explicit active consented target.
    guardian_id: str
    enrollment_id: str
    enrollment_family_id: str
    enrollment_status: str
    consent_id: str | None
    consent_family_id: str
    consent_revoked: bool
    consent_scopes: tuple[str, ...]
    enrollment_consent_id: str | None
    enrollment_guardian_id: str | None = None
    consent_guardian_id: str | None = None
    enrollment_removal_clear: bool = False

    @classmethod
    def from_records(
        cls, family_id: str, guardian_id: str, target: str,
        enrollment: Mapping[str, Any], consent: Mapping[str, Any],
    ) -> ConvertRequest:
        """Read stored metadata without inventing identity, scope, or revocation evidence."""
        scopes = consent.get("scopes")
        return cls(
            family_id=family_id,
            guardian_id=guardian_id,
            enrollment_id=target if _same_bound_id(target, enrollment.get("id")) else "",
            enrollment_family_id=enrollment.get("familyId"),
            enrollment_status=enrollment.get("status"),
            enrollment_removal_clear=all(
                key in enrollment and enrollment[key] is None for key in ("revokedAt", "deletedAt")
            ),
            consent_id=consent.get("id"),
            consent_family_id=consent.get("familyId"),
            consent_revoked="revokedAt" not in consent or consent["revokedAt"] is not None,
            consent_scopes=tuple(scopes) if isinstance(scopes, (list, tuple)) else (),
            enrollment_consent_id=enrollment.get("consentRecordId"),
            enrollment_guardian_id=enrollment.get("guardianId"),
            consent_guardian_id=consent.get("guardianId"),
        )


class ConvertAbuseHook(Protocol):
    """Thin rate-limit/abuse hook. Real detection is not implemented."""

    def allow_queue(self, request: ConvertRequest) -> bool:
        """Return True to continue after the consent gate has already passed."""


class DisabledConvertAbuseHook:
    """No-op / disabled stub. Must never override a consent refusal."""

    enabled = False

    def allow_queue(self, request: ConvertRequest) -> bool:
        return True


def _has_id(value: object) -> bool:
    return isinstance(value, str) and any(
        category(ch) not in {"Zs", "Zl", "Zp", "Cc", "Cf"} for ch in value
    )


def _same_bound_id(left: object, right: object) -> bool:
    return _has_id(left) and left == right


def queue_convert_job(
    request: ConvertRequest,
    *,
    abuse_hook: ConvertAbuseHook | None = None,
) -> dict[str, str]:
    """Return a queued convert descriptor or raise ConvertRefused.

    Consent/enrollment fail-closed runs first. An abuse hook cannot allow a
    job the consent gate refused.
    """
    # Fail-closed consent/enrollment — always before any abuse hook.
    if not _has_id(request.guardian_id):
        raise ConvertRefused("missing requesting guardian")
    if not _has_id(request.enrollment_id):
        raise ConvertRefused("inference requires an enrolled identity")
    if not _same_bound_id(request.family_id, request.enrollment_family_id):
        raise ConvertRefused("enrollment is not in this family")
    if request.family_id != request.consent_family_id:
        raise ConvertRefused("consent is not in this family")
    if not (
        _same_bound_id(request.consent_id, request.enrollment_consent_id)
        and _same_bound_id(request.consent_guardian_id, request.enrollment_guardian_id)
    ):
        raise ConvertRefused("enrollment is not bound to this consent record")
    if request.consent_revoked is not False:
        raise ConvertRefused("consent has been revoked")
    if request.enrollment_status != "active" or request.enrollment_removal_clear is not True:
        raise ConvertRefused("enrollment is not active (revoked or deleted)")
    if (
        not isinstance(request.consent_scopes, (list, tuple))
        or not all(isinstance(scope, str) for scope in request.consent_scopes)
        or "inference_on_family_content" not in request.consent_scopes
    ):
        raise ConvertRefused("consent does not include inference")

    hook: ConvertAbuseHook = abuse_hook if abuse_hook is not None else DisabledConvertAbuseHook()
    if not hook.allow_queue(request):
        raise ConvertRefused("abuse hook refused queue")

    return {
        "kind": "convert",
        "status": "queued",
        "familyId": request.family_id,
        "requestedByGuardianId": request.guardian_id,
        "targetEnrollmentId": request.enrollment_id,
    }
