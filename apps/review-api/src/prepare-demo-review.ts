import { runLessonWorker, type LessonWorker } from './lesson-worker';
import {
  cancelConvertJob,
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
  if (store.isFamilySuspended(job.familyId)) return false;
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

type Preparation = { ok: true; job: Job } | { ok: false; status: number; error: string };
const unavailable = { ok: false, status: 503, error: 'worker_unavailable' } as const;

// The queue assigns a fresh UUID and retains the original identity. A retry
// may acknowledge this action only, never a withdrawal or a worker refusal.
export function cancelQueuedLesson(
  store: ReviewStore,
  jobId: string,
  ctx: AuthContext,
): Preparation {
  const job = store.getJob(jobId);
  if (
    !job ||
    job.familyId !== ctx.familyId ||
    job.requestedByGuardianId !== ctx.guardianId ||
    !store.isQueuedLesson(job)
  )
    return { ok: false, status: 404, error: 'not_found' };
  if (job.status === 'cancelled' && job.errorCode === 'requester_cancelled')
    return { ok: true, job };
  const at = new Date().toISOString();
  const stopped = cancelConvertJob(job, at, ctx.familyId);
  if (job.status !== 'queued' || !stopped.ok)
    return { ok: false, status: 409, error: 'illegal_job_status' };
  const cancelled = { ...stopped.job, errorCode: 'requester_cancelled' };
  store.putJob(cancelled);
  store.recordIntendedAudit(
    createAuditEvent({
      kind: 'convert_cancelled',
      familyId: job.familyId,
      actorGuardianId: ctx.guardianId,
      at,
      subjectRef: job.id,
      metadata: { previousStatus: job.status },
    }),
  );
  return { ok: true, job: cancelled };
}

function check(store: ReviewStore, jobId: string, ctx: AuthContext): Preparation {
  const job = store.getJob(jobId);
  if (!job || job.familyId !== ctx.familyId || !store.isQueuedLesson(job))
    return { ok: false, status: 404, error: 'not_found' };
  if (job.status !== 'queued' && job.status !== 'needs_review')
    return { ok: false, status: 409, error: 'illegal_job_status' };
  if (store.isFamilySuspended(job.familyId))
    return { ok: false, status: 403, error: 'family_suspended' };
  if (!currentLessonConsent(store, job)) {
    refuseChangedLesson(store, job, ctx.guardianId, new Date().toISOString());
    return { ok: false, status: 403, error: 'convert_refused' };
  }
  return { ok: true, job };
}

export function createReviewPreparation(store: ReviewStore, run: LessonWorker = runLessonWorker) {
  const preparing = new Map<
    string,
    { result: Promise<boolean>; watch: ReturnType<ReviewStore['watchPreparation']> }
  >();
  return async (jobId: string, ctx: AuthContext): Promise<Preparation> => {
    const initial = check(store, jobId, ctx);
    if (!initial.ok || initial.job.status === 'needs_review') return initial;
    let attempt = preparing.get(jobId);
    if (!attempt) {
      if (preparing.size >= 4) return unavailable;
      const { enrollment, consent } = conversionProfile(store, initial.job.targetEnrollmentId);
      if (!enrollment || !consent) return unavailable;
      const watch = store.watchPreparation(initial.job.id, enrollment.id, consent.id);
      const execute = async () =>
        run(
          initial.job,
          enrollment,
          consent,
          () => {
            const latest = store.getJob(jobId);
            return (
              !watch.signal.aborted &&
              !!latest &&
              latest.familyId === ctx.familyId &&
              latest.status === 'queued' &&
              store.isQueuedLesson(latest) &&
              currentLessonConsent(store, latest)
            );
          },
          watch.signal,
        );
      attempt = { result: execute().catch(() => false), watch };
      preparing.set(jobId, attempt);
    }
    const finished = await attempt.result;
    // Hold a slot until the process closes, even after interruption.
    if (preparing.get(jobId) === attempt) {
      attempt.watch.release();
      preparing.delete(jobId);
    }
    const success = finished && !attempt.watch.signal.aborted;
    // Read consent again after the final stage and publish synchronously.
    // A concurrent withdrawal or an earlier successful retry wins.
    const current = check(store, jobId, ctx);
    if (!current.ok || current.job.status === 'needs_review') return current;
    if (!success) return unavailable;
    const at = new Date().toISOString();
    const running = startConvertJob(current.job, at, ctx.familyId);
    if (!running.ok) return { ok: false, status: 409, error: running.errorCode };
    const ready = completeConvertJob(running.job, at, ctx.familyId);
    if (!ready.ok) return { ok: false, status: 409, error: ready.errorCode };
    store.putJob(ready.job);
    return ready;
  };
}
