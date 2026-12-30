/**
 * Guardian review stubs: list, preview-ready, approve/reject, revoke/delete,
 * consent grant/revoke. No media bytes. Audit events append to the shared
 * in-memory AuditLog (process lifetime; not durable).
 */

import {
  convertJobMayRun,
  createAuditEvent,
  deleteEnrollment,
  grantConsent,
  revokeConsent,
  revokeEnrollment,
  type AuditEvent,
  type ConsentRecord,
  type Enrollment,
  type FamilyId,
  type GuardianId,
  type IsoTimestamp,
  type Job,
} from '../../../packages/shared/src/index';

import { eligibleLessons, reviewEvidence } from './approved-lessons';
import { currentLessonConsent, refuseChangedLesson } from './prepare-demo-review';
import type { ReviewStore } from './store';

export type GuardianJobView = Job & {
  previewReady: boolean;
  media: 'not_served';
  decisionAuditId?: string;
  catalogStatus?: 'listed' | 'not_listed';
  canPrepareDemoReview?: true;
  requesterCancelOnly?: true;
  approvalSuspended?: true;
};

export type FlowErrorCode =
  | 'not_found'
  | 'illegal_job_status'
  | 'illegal_transition'
  | 'already_deleted'
  | 'wrong_family'
  | 'consent_revoked'
  | 'family_suspended'
  | 'convert_refused'
  | 'consent_not_bound'
  | 'missing_enrollment_scopes'
  | 'missing_required_field'
  | 'artifact_cleanup_failed';

export type FlowResult<T> = { ok: true; value: T } | { ok: false; errorCode: FlowErrorCode };

export function toJobView(job: Job, store?: ReviewStore): GuardianJobView {
  return {
    ...job,
    previewReady: job.status === 'needs_review',
    ...(job.status === 'needs_review' && store?.isFamilySuspended(job.familyId)
      ? { approvalSuspended: true as const }
      : {}),
    ...(job.status === 'queued' && store?.isQueuedLesson(job)
      ? currentLessonConsent(store, job)
        ? { canPrepareDemoReview: true as const }
        : { requesterCancelOnly: true as const }
      : {}),
    media: 'not_served',
  };
}

export function listFamilyJobs(store: ReviewStore, familyId: FamilyId): GuardianJobView[] {
  return store.listJobs(familyId).map((job) => toJobView(job, store));
}

function intendedAudit(
  kind: AuditEvent['kind'],
  jobOrEnrollment: { id: string; familyId: FamilyId },
  actorGuardianId: GuardianId | null,
  at: IsoTimestamp,
  metadata: AuditEvent['metadata'],
): AuditEvent {
  return createAuditEvent({
    kind,
    familyId: jobOrEnrollment.familyId,
    actorGuardianId,
    at,
    subjectRef: jobOrEnrollment.id,
    metadata,
  });
}

function fail(errorCode: FlowErrorCode): FlowResult<never> {
  return { ok: false, errorCode };
}

export function getFamilyJob(
  store: ReviewStore,
  jobId: string,
  familyId?: FamilyId,
): FlowResult<GuardianJobView> {
  const job = store.getJob(jobId);
  if (!job) {
    return fail('not_found');
  }
  if (familyId !== undefined && job.familyId !== familyId) {
    return fail('wrong_family');
  }
  const view = toJobView(job, store);
  if (job.status === 'approved' || job.status === 'rejected') {
    const { decision, lesson } = reviewEvidence(store, job, store.listAuditsByJob(job.id));
    if (decision) view.decisionAuditId = decision.id;
    if (job.kind === 'convert' && job.status === 'approved') {
      view.catalogStatus = lesson ? 'listed' : 'not_listed';
    }
  }
  return { ok: true, value: view };
}

export function approveJob(
  store: ReviewStore,
  jobId: string,
  at: IsoTimestamp,
  actorGuardianId: GuardianId | null,
  familyId?: FamilyId,
): FlowResult<{ job: GuardianJobView; intendedAudit: AuditEvent }> {
  const job = store.getJob(jobId);
  if (!job) {
    return fail('not_found');
  }
  if (familyId !== undefined && job.familyId !== familyId) {
    return fail('wrong_family');
  }
  if (job.status !== 'needs_review') {
    return fail('illegal_job_status');
  }

  if (store.isFamilySuspended(job.familyId)) return fail('family_suspended');

  // The local queue records its original selection. A review may stay open
  // while the active profile or consent is replaced.
  if (store.queuedBinding(job.id) && !currentLessonConsent(store, job)) {
    refuseChangedLesson(store, job, actorGuardianId, at);
    return fail('convert_refused');
  }
  const next: Job = { ...job, status: 'approved', updatedAt: at };
  store.putJob(next);
  const event = intendedAudit('review_approved', next, actorGuardianId, at, {
    previousStatus: 'needs_review',
    newStatus: 'approved',
  });
  store.recordIntendedAudit(event);
  return { ok: true, value: { job: toJobView(next), intendedAudit: event } };
}

export function rejectJob(
  store: ReviewStore,
  jobId: string,
  at: IsoTimestamp,
  actorGuardianId: GuardianId | null,
  familyId?: FamilyId,
): FlowResult<{ job: GuardianJobView; intendedAudit: AuditEvent }> {
  const job = store.getJob(jobId);
  if (!job) {
    return fail('not_found');
  }
  if (familyId !== undefined && job.familyId !== familyId) {
    return fail('wrong_family');
  }
  if (job.status !== 'needs_review') {
    return fail('illegal_job_status');
  }

  const next: Job = { ...job, status: 'rejected', updatedAt: at };
  store.putJob(next);
  const event = intendedAudit('review_rejected', next, actorGuardianId, at, {
    previousStatus: 'needs_review',
    newStatus: 'rejected',
  });
  store.recordIntendedAudit(event);
  return { ok: true, value: { job: toJobView(next), intendedAudit: event } };
}

function convertProbeJob(enrollment: Enrollment): Job {
  return {
    id: 'convert_probe',
    familyId: enrollment.familyId,
    requestedByGuardianId: enrollment.guardianId,
    kind: 'convert',
    status: 'queued',
    targetEnrollmentId: enrollment.id,
    sourceRef: null,
    createdAt: enrollment.createdAt,
    updatedAt: enrollment.createdAt,
    errorCode: null,
  };
}

/**
 * Reuses canonical `convertJobMayRun`. Missing consent fails closed.
 */
export function convertMayRunAfterEnrollment(
  enrollment: Enrollment,
  consent: ConsentRecord | undefined,
): boolean {
  if (!consent) {
    return false;
  }
  return convertJobMayRun(convertProbeJob(enrollment), enrollment, consent);
}

function wouldCancel(
  job: Job,
  boundIds: ReadonlySet<string>,
): job is Job & { status: 'queued' | 'running' | 'needs_review' } {
  return (
    job.kind === 'convert' &&
    !!job.targetEnrollmentId &&
    boundIds.has(job.targetEnrollmentId) &&
    (job.status === 'queued' || job.status === 'running' || job.status === 'needs_review')
  );
}

// Call immediately before and after one synchronous withdrawal. No lesson IDs
// leave this process. Optional catalog evidence must never block revocation.
export function measureHiddenLessons(
  store: ReviewStore,
  familyId: FamilyId,
  consentId: string,
  enrollmentId?: string,
) {
  try {
    const bound = new Set(
      store
        .listEnrollmentsByConsent(consentId)
        .filter(
          (item) =>
            item.familyId === familyId && (enrollmentId === undefined || item.id === enrollmentId),
        )
        .map((item) => item.id),
    );
    const before = [...eligibleLessons(store, familyId).keys()].filter((id) => {
      const target = store.getJob(id)?.targetEnrollmentId;
      return target && bound.has(target);
    });
    return () => {
      try {
        const after = eligibleLessons(store, familyId);
        return before.filter((id) => !after.has(id)).length;
      } catch {
        return undefined;
      }
    };
  } catch {
    return undefined;
  }
}

/** Advisory only. Never reuse this snapshot to execute a withdrawal. */
export function previewConsentWithdrawal(
  store: ReviewStore,
  consent: ConsentRecord,
  includeStages = false,
  includeTypes = false,
) {
  if (consent.revokedAt !== null) return;
  const boundIds = new Set<string>();
  let enrollments = 0;
  const enrollmentTypes = { voice: 0, face: 0, voice_and_face: 0, unknown: 0 };
  for (const item of store.listEnrollmentsByConsent(consent.id)) {
    if (item.familyId !== consent.familyId) continue;
    // Do not reveal another guardian's activity if a binding is inconsistent.
    if (item.guardianId !== consent.guardianId) return;
    boundIds.add(item.id);
    if (item.status !== 'active' && item.status !== 'pending') continue;
    enrollments++;
    if (includeTypes) {
      const type = item.modality;
      if (type === 'voice' || type === 'face' || type === 'voice_and_face') enrollmentTypes[type]++;
      else enrollmentTypes.unknown++;
    }
  }
  return {
    receiptId: consent.id,
    enrollments,
    ...(includeTypes && { enrollmentTypes }),
    ...affectedLessons(store, consent.familyId, boundIds, includeStages),
  };
}

export function previewEnrollmentImpact(
  store: ReviewStore,
  enrollment: Enrollment,
  includeStages = false,
) {
  return {
    enrollmentId: enrollment.id,
    ...affectedLessons(store, enrollment.familyId, new Set([enrollment.id]), includeStages),
  };
}

function affectedLessons(
  store: ReviewStore,
  familyId: FamilyId,
  boundIds: ReadonlySet<string>,
  includeStages: boolean,
) {
  const eligible = eligibleLessons(store, familyId);
  const conversionStages = { queued: 0, running: 0, needs_review: 0 };
  let approvedLessons = 0;
  for (const job of store.listJobs(familyId)) {
    if (wouldCancel(job, boundIds)) conversionStages[job.status]++;
    if (job.targetEnrollmentId && boundIds.has(job.targetEnrollmentId) && eligible.has(job.id))
      approvedLessons++;
  }
  return {
    conversions: conversionStages.queued + conversionStages.running + conversionStages.needs_review,
    approvedLessons,
    ...(includeStages && { conversionStages }),
  };
}

function cancelEnrollmentJobs(
  store: ReviewStore,
  familyId: FamilyId,
  boundIds: ReadonlySet<string>,
  at: IsoTimestamp,
  reason: 'consent_revoked' | 'enrollment_revoked' | 'enrollment_deletion_requested',
): string[] {
  const cancelledJobIds: string[] = [];
  for (const job of store.listJobs(familyId)) {
    if (!wouldCancel(job, boundIds)) continue;
    store.putJob({ ...job, status: 'cancelled', updatedAt: at, errorCode: reason });
    cancelledJobIds.push(job.id);
  }
  return cancelledJobIds;
}

export function revokeEnrollmentInStore(
  store: ReviewStore,
  enrollmentId: string,
  at: IsoTimestamp,
  actorGuardianId: GuardianId | null,
  familyId?: FamilyId,
  jobCancellationReason:
    'enrollment_revoked' | 'enrollment_deletion_requested' = 'enrollment_revoked',
): FlowResult<{
  enrollment: Enrollment;
  intendedAudit: AuditEvent;
  convertJobMayRun: boolean;
  convertJobs: 'fail_closed';
  conversionsCancelled: number;
}> {
  const current = store.getEnrollment(enrollmentId);
  if (!current) {
    return fail('not_found');
  }

  const result = revokeEnrollment(current, at, familyId !== undefined ? { familyId } : undefined);
  if (!result.ok) {
    return fail(result.errorCode);
  }

  store.putEnrollment(result.enrollment);
  const consent = store.getConsent(result.enrollment.consentRecordId);
  const mayRun = convertMayRunAfterEnrollment(result.enrollment, consent);
  const cancelledJobIds = cancelEnrollmentJobs(
    store,
    result.enrollment.familyId,
    new Set([enrollmentId]),
    at,
    jobCancellationReason,
  );
  const event = intendedAudit('enrollment_revoked', result.enrollment, actorGuardianId, at, {
    jobsCancelled: cancelledJobIds.length,
    previousStatus: current.status,
    newStatus: result.enrollment.status,
    convertJobMayRun: mayRun,
  });
  store.recordIntendedAudit(event);

  return {
    ok: true,
    value: {
      enrollment: result.enrollment,
      intendedAudit: event,
      convertJobMayRun: mayRun,
      convertJobs: 'fail_closed',
      conversionsCancelled: cancelledJobIds.length,
    },
  };
}

export function deleteEnrollmentInStore(
  store: ReviewStore,
  enrollmentId: string,
  at: IsoTimestamp,
  actorGuardianId: GuardianId | null,
  familyId?: FamilyId,
): FlowResult<{
  enrollment: Enrollment;
  intendedAudit: AuditEvent;
  convertJobMayRun: boolean;
  convertJobs: 'fail_closed';
  conversionsCancelled: number;
}> {
  const current = store.getEnrollment(enrollmentId);
  if (!current) {
    return fail('not_found');
  }

  const result = deleteEnrollment(current, at, familyId !== undefined ? { familyId } : undefined);
  if (!result.ok) {
    return fail(result.errorCode);
  }

  if (actorGuardianId !== current.guardianId) return fail('not_found');

  // Revoke before touching storage. That transition also cancels and counts unfinished jobs.
  let previousStatus = current.status;
  let conversionsCancelled: number;
  if (current.artifactRef && current.status !== 'revoked' && current.status !== 'deleted') {
    const revoked = revokeEnrollmentInStore(
      store,
      current.id,
      at,
      actorGuardianId,
      current.familyId,
      'enrollment_deletion_requested',
    );
    if (!revoked.ok) return revoked;
    previousStatus = revoked.value.enrollment.status;
    conversionsCancelled = revoked.value.conversionsCancelled;
  } else {
    conversionsCancelled = cancelEnrollmentJobs(
      store,
      current.familyId,
      new Set([current.id]),
      at,
      'enrollment_deletion_requested',
    ).length;
  }
  if (current.artifactRef !== null) {
    try {
      const removed = store.artifacts?.delete(
        current.familyId,
        current.id,
        current.artifactRef,
        at,
        actorGuardianId,
      );
      if (!removed?.ok) return fail('artifact_cleanup_failed');
    } catch {
      return fail('artifact_cleanup_failed');
    }
  }
  store.putEnrollment(result.enrollment);
  const consent = store.getConsent(result.enrollment.consentRecordId);
  const mayRun = convertMayRunAfterEnrollment(result.enrollment, consent);
  const prior =
    current.status === 'deleted' && !current.artifactRef
      ? store
          .listAuditsByFamily(current.familyId)
          .find(
            (entry) =>
              entry.kind === 'enrollment_deleted' &&
              entry.subjectRef === current.id &&
              entry.metadata.artifactRefCleared === true,
          )
      : undefined;
  const event =
    prior ??
    intendedAudit('enrollment_deleted', result.enrollment, actorGuardianId, at, {
      previousStatus,
      newStatus: result.enrollment.status,
      artifactRefCleared: result.enrollment.artifactRef === null,
      convertJobMayRun: mayRun,
    });
  if (!prior) store.recordIntendedAudit(event);

  return {
    ok: true,
    value: {
      enrollment: result.enrollment,
      intendedAudit: event,
      convertJobMayRun: mayRun,
      convertJobs: 'fail_closed',
      conversionsCancelled,
    },
  };
}

export function grantConsentInStore(
  store: ReviewStore,
  input: {
    id: string;
    familyId: FamilyId;
    guardianId: GuardianId;
    policyVersion: string;
    scopes: ConsentRecord['scopes'];
    at: IsoTimestamp;
  },
  expectedFamilyId?: FamilyId,
): FlowResult<{ consent: ConsentRecord; intendedAudit: AuditEvent }> {
  if (expectedFamilyId !== undefined && input.familyId !== expectedFamilyId) {
    return fail('wrong_family');
  }
  const result = grantConsent(input);
  if (!result.ok) {
    return fail(result.errorCode);
  }
  store.putConsent(result.consent);
  store.recordIntendedAudit(result.intendedAudit);
  return { ok: true, value: { consent: result.consent, intendedAudit: result.intendedAudit } };
}

/**
 * Withdraw consent and cascade to every enrollment bound to it (fail closed).
 *
 * - Family-scoped: only enrollments in the consent's family are touched; an
 *   enrollment in another family that points at this consent id is left alone
 *   (it already fails `convertJobMayRun` on `familyId` mismatch).
 * - Uses the existing `revokeEnrollment` semantics: status `revoked`,
 *   `revokedAt` set, `artifactRef` retained as an opaque pointer so the
 *   guardian-driven delete can still purge bytes. `deleted` is terminal and
 *   skipped. Revoked enrollments never pass the convert gate.
 * - Idempotent: repeating the call changes nothing further, but still repairs
 *   any enrollment bound to the consent that is somehow not yet revoked.
 * - All transitions are computed before any write; a failure writes nothing.
 * - Audit events are metadata only (no artifact keys).
 */
export function revokeConsentInStore(
  store: ReviewStore,
  consentId: string,
  at: IsoTimestamp,
  actorGuardianId: GuardianId | null,
  familyId?: FamilyId,
): FlowResult<{
  consent: ConsentRecord;
  intendedAudit: AuditEvent;
  revokedEnrollments: Enrollment[];
  cancelledJobIds: string[];
  enrollmentAudits: AuditEvent[];
  convertJobMayRun: boolean;
}> {
  const current = store.getConsent(consentId);
  if (!current) {
    return fail('not_found');
  }
  const result = revokeConsent(current, at, familyId !== undefined ? { familyId } : undefined);
  if (!result.ok) {
    return fail(result.errorCode);
  }

  const planned: { before: Enrollment; after: Enrollment }[] = [];
  const boundIds = new Set<string>();
  for (const enrollment of store.listEnrollmentsByConsent(consentId)) {
    if (enrollment.familyId !== result.consent.familyId) {
      continue;
    }
    boundIds.add(enrollment.id);
    if (enrollment.status === 'revoked' || enrollment.status === 'deleted') {
      continue;
    }
    const revoked = revokeEnrollment(enrollment, at, { familyId: result.consent.familyId });
    if (!revoked.ok) {
      return fail(revoked.errorCode);
    }
    planned.push({ before: enrollment, after: revoked.enrollment });
  }

  store.putConsent(result.consent);
  const revokedEnrollments: Enrollment[] = [];
  const enrollmentAudits: AuditEvent[] = [];
  for (const { before, after } of planned) {
    store.putEnrollment(after);
    revokedEnrollments.push(after);
    const audit = intendedAudit('enrollment_revoked', after, actorGuardianId, at, {
      previousStatus: before.status,
      newStatus: after.status,
      cause: 'consent_revoked',
      consentRecordId: result.consent.id,
      convertJobMayRun: false,
    });
    store.recordIntendedAudit(audit);
    enrollmentAudits.push(audit);
  }

  const cancelledJobIds = cancelEnrollmentJobs(
    store,
    result.consent.familyId,
    boundIds,
    at,
    'consent_revoked',
  );

  const event = createAuditEvent({
    kind: 'consent_revoked',
    familyId: result.consent.familyId,
    actorGuardianId,
    at,
    subjectRef: result.consent.id,
    metadata: {
      alreadyRevoked: current.revokedAt !== null,
      enrollmentsRevoked: revokedEnrollments.length,
      jobsCancelled: cancelledJobIds.length,
    },
  });
  store.recordIntendedAudit(event);
  return {
    ok: true,
    value: {
      consent: result.consent,
      intendedAudit: event,
      revokedEnrollments,
      cancelledJobIds,
      enrollmentAudits,
      // Revoked consent cannot pass convertJobMayRun (fail closed).
      convertJobMayRun: false,
    },
  };
}

export const mediaNotServedBody = {
  error: 'not_implemented',
  detail:
    'Preview bytes are not served. Auth is stub-only (see docs/auth-tenancy.md). Never stream media from this stub.',
  media: 'not_served',
} as const;
