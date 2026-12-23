import {
  completeConvertJob,
  convertJobMayRun,
  createAuditEvent,
  startConvertJob,
  type AuthContext,
  type GuardianId,
  type Job,
} from '../../../packages/shared/src/index';
import type { ReviewStore } from './store';

export function conversionProfile(store: ReviewStore, targetId: string | null) {
  const enrollment = targetId ? store.getEnrollment(targetId) : undefined;
  const bound = enrollment && store.getConsent(enrollment.consentRecordId);
  const consent =
    bound?.affirmationMethod === 'explicit_ui' && bound.guardianId === enrollment?.guardianId
      ? bound
      : undefined;
  return { enrollment, consent };
}

export function currentLessonConsent(store: ReviewStore, job: Job): boolean {
  const { enrollment, consent } = conversionProfile(store, job.targetEnrollmentId);
  if (!enrollment || !consent || !convertJobMayRun(job, enrollment, consent)) return false;
  const original = store.queuedBinding(job.id);
  return (
    !original ||
    (store.isQueuedLesson(job) &&
      original.guardianId === enrollment.guardianId &&
      original.consentId === consent.id)
  );
}

export function refuseChangedLesson(
  store: ReviewStore,
  job: Job,
  actorGuardianId: GuardianId | null,
  at: string,
) {
  store.putJob({ ...job, status: 'cancelled', updatedAt: at, errorCode: 'convert_refused' });
  store.recordIntendedAudit(
    createAuditEvent({
      kind: 'convert_refused',
      familyId: job.familyId,
      actorGuardianId,
      at,
      subjectRef: job.id,
      metadata: { reason: 'current_consent', previousStatus: job.status },
    }),
  );
}

export function prepareDemoReview(
  store: ReviewStore,
  jobId: string,
  ctx: AuthContext,
  at: string,
): { ok: true; job: Job } | { ok: false; status: number; error: string } {
  const job = store.getJob(jobId);
  if (!job || job.familyId !== ctx.familyId || !store.isQueuedLesson(job))
    return { ok: false, status: 404, error: 'not_found' };
  if (job.status !== 'queued' && job.status !== 'needs_review')
    return { ok: false, status: 409, error: 'illegal_job_status' };

  if (!currentLessonConsent(store, job)) {
    refuseChangedLesson(store, job, ctx.guardianId, at);
    return { ok: false, status: 403, error: 'convert_refused' };
  }
  if (job.status === 'needs_review') return { ok: true, job };

  // Metadata only. Both transitions finish synchronously against the current
  // consent and the final job becomes visible to the existing review queue.
  const running = startConvertJob(job, at, ctx.familyId);
  if (!running.ok) return { ok: false, status: 409, error: running.errorCode };
  const ready = completeConvertJob(running.job, at, ctx.familyId);
  if (!ready.ok) return { ok: false, status: 409, error: ready.errorCode };
  store.putJob(ready.job);
  return ready;
}
