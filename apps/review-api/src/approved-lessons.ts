import {
  compareNewestFirst,
  isAuditTime,
  recordedPosition,
  type RecordedPosition,
} from './audit-time';
import { isExternalSourceRef, type AuditEvent } from '../../../packages/shared/src/index';
import { currentLessonConsent } from './prepare-demo-review';
import type { ReviewStore } from './store';

interface ApprovedLesson {
  jobId: string;
  sourceRef: string;
  approvedAt: string;
}

function isGuardianApproval(event: AuditEvent): event is AuditEvent & { subjectRef: string } {
  return (
    event.kind === 'review_approved' &&
    !!event.actorGuardianId?.trim() &&
    !!event.subjectRef?.trim() &&
    event.metadata.previousStatus === 'needs_review' &&
    event.metadata.newStatus === 'approved' &&
    isAuditTime(event.at)
  );
}

/** Family-facing metadata requires both a guardian's recorded decision and current consent. */
export function eligibleLessons(store: ReviewStore, familyId: string, jobId?: string) {
  const lessons = new Map<string, ApprovedLesson>();
  const audits =
    jobId === undefined ? store.listAuditsByFamily(familyId) : store.listAuditsByJob(jobId);
  for (const event of audits) {
    if (
      event.familyId !== familyId ||
      !isGuardianApproval(event) ||
      (jobId !== undefined && event.subjectRef !== jobId)
    )
      continue;
    const job = store.getJob(event.subjectRef);
    if (
      !job ||
      job.familyId !== familyId ||
      job.kind !== 'convert' ||
      job.status !== 'approved' ||
      job.updatedAt !== event.at ||
      !job.sourceRef ||
      !isExternalSourceRef(job.sourceRef) ||
      !currentLessonConsent(store, job)
    )
      continue;
    lessons.set(job.id, { jobId: job.id, sourceRef: job.sourceRef, approvedAt: event.at });
  }
  return lessons;
}

export function approvedLessons(store: ReviewStore, familyId: string, after?: RecordedPosition) {
  const ordered = [...eligibleLessons(store, familyId).values()]
    .map((lesson) => ({
      lesson,
      ...recordedPosition(lesson.jobId, lesson.approvedAt),
    }))
    .filter((row) => !after || compareNewestFirst(row, after) > 0)
    .sort(compareNewestFirst);
  return { familyId, lessons: ordered.map((row) => row.lesson), media: 'not_served' };
}

function approvalCursor(familyId: string, approvedAt: string, jobId: string): string {
  return Buffer.from(JSON.stringify([familyId, approvedAt, jobId])).toString('base64url');
}

function readCursor(
  store: ReviewStore,
  familyId: string,
  token: string,
): RecordedPosition | undefined {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    return;
  }
  if (!Array.isArray(value) || value.length !== 3) return;
  const [family, approvedAt, jobId] = value;
  if (
    family !== familyId ||
    typeof approvedAt !== 'string' ||
    typeof jobId !== 'string' ||
    approvalCursor(familyId, approvedAt, jobId) !== token
  )
    return;
  // A revoked lesson can still supply an anchor through its original decision.
  const known = store
    .listAuditsByJob(jobId)
    .some(
      (event) =>
        event.familyId === familyId &&
        event.subjectRef === jobId &&
        event.at === approvedAt &&
        isGuardianApproval(event),
    );
  return known ? recordedPosition(jobId, approvedAt) : undefined;
}

export function readApprovedLessons(store: ReviewStore, familyId: string, params: URLSearchParams) {
  if (!params.size) return { status: 200, body: approvedLessons(store, familyId) };
  const limit = params.get('limit') ?? '25';
  if (
    [...params.keys()].some(
      (key) => (key !== 'limit' && key !== 'cursor') || params.getAll(key).length !== 1,
    ) ||
    !/^(?:[1-9]\d?|100)$/.test(limit)
  ) {
    return { status: 400, body: { error: 'invalid_approved_lesson_query' } };
  }
  const cursor = params.get('cursor');
  const after = cursor === null ? undefined : readCursor(store, familyId, cursor);
  if (cursor !== null && !after)
    return { status: 400, body: { error: 'invalid_approved_lesson_cursor' } };

  const catalog = approvedLessons(store, familyId, after);
  const lessons = catalog.lessons.slice(0, Number(limit));
  const last = lessons.at(-1);
  const nextCursor =
    last && lessons.length < catalog.lessons.length
      ? approvalCursor(familyId, last.approvedAt, last.jobId)
      : null;
  return { status: 200, body: { ...catalog, lessons, nextCursor } };
}
