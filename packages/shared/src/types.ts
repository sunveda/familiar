/**
 * Domain types for Familiar.
 *
 * These records describe family tenancy, consent, and jobs. They must not
 * hold raw biometric samples, embeddings, or secrets — those live in an
 * external enrollment store referenced by opaque keys.
 */

export type IsoTimestamp = string;

export type FamilyId = string;
export type GuardianId = string;
export type EnrollmentId = string;
export type ConsentRecordId = string;
export type JobId = string;
export type KidProfileId = string;
export type AuditEventId = string;

/** Family space. Jobs, enrollments, and consent are scoped to a family. */
export interface Family {
  id: FamilyId;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
  status: FamilyStatus;
}

export type FamilyStatus = 'active' | 'suspended' | 'deleted';

/**
 * Registered caregiver. Inference never targets a Guardian who is not
 * enrolled with unrevoked consent in this family.
 */
export interface Guardian {
  id: GuardianId;
  familyId: FamilyId;
  displayName: string;
  role: GuardianRole;
  createdAt: IsoTimestamp;
  enrollmentStatus: GuardianEnrollmentStatus;
}

export type GuardianRole = 'primary' | 'caregiver';

export type GuardianEnrollmentStatus = 'none' | 'pending_consent' | 'enrolled' | 'revoked';

export type ConsentScope =
  'voice_enrollment' | 'face_enrollment' | 'inference_on_family_content' | 'guardian_preview';

/**
 * Affirmative consent only. Account creation or video upload is not consent.
 */
export interface ConsentRecord {
  id: ConsentRecordId;
  familyId: FamilyId;
  guardianId: GuardianId;
  /** Version of the consent text the guardian affirmed. */
  policyVersion: string;
  grantedAt: IsoTimestamp;
  revokedAt: IsoTimestamp | null;
  affirmationMethod: 'explicit_ui';
  scopes: ConsentScope[];
}

export type EnrollmentModality = 'voice' | 'face' | 'voice_and_face';

export type EnrollmentStatus = 'pending' | 'active' | 'revoked' | 'deleted';

/**
 * Metadata for an enrolled parent identity. Artifact bytes are never stored
 * in git or in this object — only an opaque pointer to encrypted storage.
 *
 * Status machine: pending → active → revoked | deleted
 * (see `enrollment.ts`). KidProfile is never an Enrollment.
 */
export interface Enrollment {
  id: EnrollmentId;
  familyId: FamilyId;
  guardianId: GuardianId;
  consentRecordId: ConsentRecordId;
  modality: EnrollmentModality;
  status: EnrollmentStatus;
  artifactRef: EnrollmentArtifactRef | null;
  createdAt: IsoTimestamp;
  revokedAt: IsoTimestamp | null;
  /** Set when status becomes `deleted`. Distinct from `revokedAt`. */
  deletedAt: IsoTimestamp | null;
}

export interface EnrollmentArtifactRef {
  /** Opaque key in the enrollment store — not a repo path. */
  storageKey: string;
  contentType: string;
  createdAt: IsoTimestamp;
}

export type JobKind = 'ingest' | 'convert' | 'review';

/**
 * Ingest stubs use `queued` → `staged` | `failed` (no download).
 * Convert still starts `queued` after an explicit profile pick.
 */
export const JOB_STATUSES = [
  'queued',
  'staged',
  'running',
  'needs_review',
  'approved',
  'rejected',
  'failed',
  'cancelled',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/**
 * Convert jobs MUST set targetEnrollmentId to the enrolled profile the user
 * **explicitly chose** for that job. A family may have many consented
 * voice+face enrollments; convert is not automatic pairing of family members.
 *
 * `requestedByGuardianId` may differ from `enrollment.guardianId` when both
 * are in the same family (`job.familyId`) and the chosen enrollment is
 * active with valid consent. Cross-family, revoked, or missing selection
 * fail closed. Kids are not enrollment targets in v1.
 */
export interface Job {
  id: JobId;
  familyId: FamilyId;
  requestedByGuardianId: GuardianId;
  kind: JobKind;
  status: JobStatus;
  /** Explicit per-job profile choice — never inferred from family membership. */
  targetEnrollmentId: EnrollmentId | null;
  /** Opaque external pointer (URL/storage placeholder). Never a repo media path. */
  sourceRef: string | null;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
  errorCode: string | null;
}

/**
 * Guardian-managed, family-scoped child profile.
 *
 * Kids are **not** enrollment targets in v1 (parent voice+face swap only).
 * Never bind `Job.targetEnrollmentId` to a KidProfile.
 */
export interface KidProfile {
  id: KidProfileId;
  familyId: FamilyId;
  /** Display name only — not an identity enrollment. */
  displayName: string;
  managedByGuardianId: GuardianId;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
  status: KidProfileStatus;
}

export type KidProfileStatus = 'active' | 'archived';

/**
 * Metadata-only audit event. In-memory process-lifetime log: `createAuditLog`
 * in `audit.ts`. Not durable; a production store is TBD.
 * Do not put samples, embeddings, media bytes, or secrets in metadata.
 *
 * Emit points (see docs/audit.md): consent grant/revoke, enrollment
 * revoke/delete, convert refuse/queue, review approve/reject.
 */
export type AuditEventKind =
  | 'consent_granted'
  | 'consent_revoked'
  | 'enrollment_created'
  | 'enrollment_revoked'
  | 'enrollment_deleted'
  | 'artifact_stored'
  | 'artifact_access_denied'
  | 'convert_refused'
  | 'convert_cancelled'
  | 'convert_queued'
  | 'review_approved'
  | 'review_rejected'
  | 'lesson_hidden';

export interface AuditEvent {
  id: AuditEventId;
  familyId: FamilyId;
  actorGuardianId: GuardianId | null;
  kind: AuditEventKind;
  at: IsoTimestamp;
  /** Opaque record id (consent, enrollment, job) — never a file path to biometrics. */
  subjectRef: string | null;
  metadata: Record<string, string | number | boolean | null>;
}

/**
 * Rate-limit / abuse detection hook. Real detection is not implemented.
 * Convert consent must fail closed even if a future hook would allow.
 */
export type ConvertAbuseHookStatus = 'disabled';

export interface ConvertAbuseHook {
  readonly status: ConvertAbuseHookStatus;
}

export const disabledConvertAbuseHook: ConvertAbuseHook = { status: 'disabled' };

export function consentIsActive(consent: ConsentRecord): boolean {
  return consent.revokedAt === null;
}

/** Keep ID equality exact. Separator, control and formatting characters alone identify nobody. */
function hasId(value: unknown): value is string {
  return typeof value === 'string' && /[^\p{Z}\p{Cc}\p{Cf}]/u.test(value);
}

function sameBoundId(left: unknown, right: unknown): boolean {
  return hasId(left) && left === right;
}

export function consentHasScopes(
  consent: ConsentRecord,
  required: readonly ConsentScope[],
): boolean {
  return (
    Array.isArray(consent.scopes) &&
    consent.scopes.every((scope) => typeof scope === 'string') &&
    required.every((scope) => consent.scopes.includes(scope))
  );
}

export function consentBindsEnrollment(enrollment: Enrollment, consent: ConsentRecord): boolean {
  return (
    sameBoundId(consent.id, enrollment.consentRecordId) &&
    sameBoundId(consent.guardianId, enrollment.guardianId)
  );
}

export function enrollmentRemovalFieldsClear(enrollment: Enrollment): boolean {
  return enrollment.revokedAt === null && enrollment.deletedAt === null;
}

export function enrollmentAllowsInference(enrollment: Enrollment): boolean {
  return enrollment.status === 'active' && enrollmentRemovalFieldsClear(enrollment);
}

/**
 * Canonical fail-closed convert gate. Python `queue_convert_job` is the
 * runtime mirror — keep them aligned via docs/consent-gate.md and
 * packages/shared/fixtures/convert-gate-cases.json.
 *
 * Product lock: requester may differ from the enrollment subject when they
 * share `familyId` and `targetEnrollmentId` is an explicit, active, consented
 * enrollment. Do not require `requestedByGuardianId === enrollment.guardianId`.
 *
 * A disabled abuse hook cannot override a false result from this function.
 */
export function convertJobMayRun(
  job: Pick<Job, 'kind' | 'familyId' | 'requestedByGuardianId' | 'targetEnrollmentId'>,
  enrollment: Enrollment,
  consent: ConsentRecord,
): boolean {
  if (job.kind !== 'convert') {
    return false;
  }
  if (!hasId(job.requestedByGuardianId) || !sameBoundId(job.targetEnrollmentId, enrollment.id)) {
    return false;
  }
  if (!sameBoundId(job.familyId, enrollment.familyId) || job.familyId !== consent.familyId) {
    return false;
  }
  if (!consentBindsEnrollment(enrollment, consent)) {
    return false;
  }
  if (!consentIsActive(consent) || !enrollmentAllowsInference(enrollment)) {
    return false;
  }
  return consentHasScopes(consent, ['inference_on_family_content']);
}
