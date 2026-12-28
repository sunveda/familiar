import {
  compareNewestFirst,
  isAuditTime,
  recordedPosition,
  sameRecordedInstant,
  type RecordedPosition,
} from './audit-time';
import {
  createAuditEvent,
  isExternalSourceRef,
  type AuditEvent,
  type Job,
} from '../../../packages/shared/src/index';
import { currentLessonConsent } from './prepare-demo-review';
import type { ReviewStore } from './store';

interface ApprovedLesson {
  jobId: string;
  sourceRef: string;
  approvedAt: string;
}

// Keep the first verified receipt for repeated approvals, but never choose
// between conflicting review outcomes by their order in the log.
function recordedDecision(
  job: Pick<Job, 'familyId' | 'id' | 'updatedAt' | 'status'>,
  events: AuditEvent[],
): AuditEvent | undefined {
  if (job.status !== 'approved' && job.status !== 'rejected') return;
  if (!job.id.trim() || !isAuditTime(job.updatedAt)) return;
  const expected = job.status === 'approved' ? 'review_approved' : 'review_rejected';
  let decision: AuditEvent | undefined;
  for (const event of events) {
    if (
      event.familyId !== job.familyId ||
      event.subjectRef !== job.id ||
      (event.kind !== 'review_approved' && event.kind !== 'review_rejected')
    )
      continue;
    // An equivalent clock reading can contradict a decision, but cannot
    // substitute for the exact timestamp required on its original receipt.
    if (event.kind !== expected) {
      if (isAuditTime(event.at) && sameRecordedInstant(event.at, job.updatedAt)) return;
      continue;
    }
    if (
      event.at === job.updatedAt &&
      event.id.trim() &&
      event.actorGuardianId?.trim() &&
      event.metadata.previousStatus === 'needs_review' &&
      event.metadata.newStatus === job.status
    )
      decision ??= event;
  }
  return decision;
}

function hidden(job: Job, events: AuditEvent[]) {
  return events.find(
    (event) =>
      event.familyId === job.familyId &&
      event.subjectRef === job.id &&
      event.kind === 'lesson_hidden',
  );
}

// A catalog removal never edits the review decision. The guardian must submit the
// exact row they saw, even on retry. There is no automatic relisting.
export function hideApprovedLesson(
  store: ReviewStore,
  familyId: string,
  guardianId: string,
  value: unknown,
) {
  const selected = value as Partial<ApprovedLesson> | null;
  if (
    typeof selected?.jobId !== 'string' ||
    !selected.jobId.trim() ||
    typeof selected.sourceRef !== 'string' ||
    !selected.sourceRef.trim() ||
    typeof selected.approvedAt !== 'string' ||
    !isAuditTime(selected.approvedAt) ||
    Object.keys(selected).length !== 3
  )
    return { status: 400, body: { error: 'invalid_lesson_selection' } };
  const job = store.getJob(selected.jobId);
  if (!job || job.familyId !== familyId || job.id !== selected.jobId)
    return { status: 404, body: { error: 'not_found' } };
  const events = store.listAuditsByJob(job.id);
  const prior = hidden(job, events);
  const { lesson, decision } = reviewEvidence(store, job, events);
  if (
    !decision ||
    job.kind !== 'convert' ||
    job.status !== 'approved' ||
    job.updatedAt !== selected.approvedAt ||
    job.sourceRef !== selected.sourceRef ||
    (!lesson && prior?.metadata.decisionId !== decision.id)
  )
    return { status: 409, body: { error: 'lesson_selection_changed' } };
  if (!prior) {
    const result = store.recordIntendedAudit(
      createAuditEvent({
        kind: 'lesson_hidden',
        familyId,
        actorGuardianId: guardianId,
        subjectRef: job.id,
        at: new Date().toISOString(),
        metadata: { decisionId: decision.id },
      }),
    );
    if (!result.ok) return { status: 503, body: { error: 'catalog_unavailable' } };
  }
  return {
    status: 200,
    body: { familyId, jobId: job.id, approvedAt: job.updatedAt, catalogStatus: 'not_listed' },
  };
}

/** Family-facing metadata requires both a guardian's recorded decision and current consent. */
export function reviewEvidence(store: ReviewStore, job: Job, events: AuditEvent[]) {
  const decision = recordedDecision(job, events);
  if (
    decision?.kind !== 'review_approved' ||
    job.kind !== 'convert' ||
    job.status !== 'approved' ||
    !job.sourceRef ||
    !isExternalSourceRef(job.sourceRef) ||
    hidden(job, events) ||
    !currentLessonConsent(store, job)
  )
    return { decision };
  return { decision, lesson: { jobId: job.id, sourceRef: job.sourceRef, approvedAt: decision.at } };
}

export function eligibleLessons(store: ReviewStore, familyId: string) {
  const lessons = new Map<string, ApprovedLesson>();
  const byJob = new Map<string, AuditEvent[]>();
  for (const event of store.listAuditsByFamily(familyId)) {
    if (
      event.familyId !== familyId ||
      !event.subjectRef?.trim() ||
      (event.kind !== 'review_approved' &&
        event.kind !== 'review_rejected' &&
        event.kind !== 'lesson_hidden')
    )
      continue;
    const events = byJob.get(event.subjectRef) ?? [];
    events.push(event);
    byJob.set(event.subjectRef, events);
  }
  for (const [id, events] of byJob) {
    const job = store.getJob(id);
    if (!job || job.familyId !== familyId || job.id !== id) continue;
    const { lesson } = reviewEvidence(store, job, events);
    if (lesson) lessons.set(job.id, lesson);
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
  const known = recordedDecision(
    { familyId, id: jobId, updatedAt: approvedAt, status: 'approved' },
    store.listAuditsByJob(jobId),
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
