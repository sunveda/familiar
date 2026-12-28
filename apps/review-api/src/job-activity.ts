import type { AuditEventKind } from '../../../packages/shared/src/index';
import { isAuditTime } from './audit-time';
import type { ReviewStore } from './store';

const jobEvents = new Set<AuditEventKind>([
  'convert_queued',
  'convert_refused',
  'convert_cancelled',
  'review_approved',
  'review_rejected',
  'lesson_hidden',
]);

export function jobActivity(store: ReviewStore, familyId: string, jobId: string) {
  try {
    const job = store.getJob(jobId);
    if (!job || job.familyId !== familyId) return { status: 404, body: { error: 'not_found' } };

    // Subject IDs share a namespace across audit kinds. Verify the job's family
    // as well as the subject and kind before exposing even the event ID.
    const events = store
      .listAuditsByJob(jobId)
      .filter(
        (event) =>
          event.familyId === familyId &&
          event.subjectRef === jobId &&
          jobEvents.has(event.kind) &&
          event.id.trim() &&
          isAuditTime(event.at),
      )
      .map(({ id, kind, at }) => ({ id, kind, at }));
    return { status: 200, body: { familyId, jobId, events } };
  } catch {
    return { status: 503, body: { error: 'activity_unavailable' } };
  }
}
