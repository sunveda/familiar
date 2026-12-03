import { isAuditTime } from './audit-time';
import { isExternalSourceRef, type AuditEvent } from '../../../packages/shared/src/index';
import { currentLessonConsent } from './prepare-demo-review';
import type { ReviewStore } from './store';

interface ApprovedLesson {
  jobId: string;
  sourceRef: string;
  approvedAt: string;
}

function approvalInstant(timestamp: string) {
  // The schema already validated the date and clock fields. Convert just the
  // local minute to UTC so that second 60 stays between :59 and the next :00.
  const midnight = Date.parse(timestamp.slice(0, 10) + 'T00:00:00Z') / 60_000;
  const localMinute =
    midnight + Number(timestamp.slice(11, 13)) * 60 + Number(timestamp.slice(14, 16));
  const zone = /([+-])(\d{2})(?::?(\d{2}))?$/.exec(timestamp);
  const offset = zone
    ? (zone[1] === '-' ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3] ?? 0))
    : 0;
  // Omitted fractional places and trailing zeroes have equal value. Compare the
  // significant digits as text so precision does not depend on a float or Date.
  const fraction = /\.(\d*[1-9])/.exec(timestamp)?.[1] ?? '';
  return { utcMinute: localMinute - offset, second: Number(timestamp.slice(17, 19)), fraction };
}

type ApprovalPosition = { jobId: string; instant: ReturnType<typeof approvalInstant> };

function compareApprovals(a: ApprovalPosition, b: ApprovalPosition): number {
  const time = b.instant.utcMinute - a.instant.utcMinute || b.instant.second - a.instant.second;
  if (time !== 0) return time;
  if (a.instant.fraction !== b.instant.fraction)
    return a.instant.fraction > b.instant.fraction ? -1 : 1;
  return a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0;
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
export function approvedLessons(store: ReviewStore, familyId: string, after?: ApprovalPosition) {
  const lessons = new Map<string, ApprovedLesson>();
  for (const event of store.listAuditsByFamily(familyId)) {
    if (!isGuardianApproval(event)) continue;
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
  const ordered = [...lessons.values()]
    .map((lesson) => ({
      lesson,
      jobId: lesson.jobId,
      instant: approvalInstant(lesson.approvedAt),
    }))
    .filter((row) => !after || compareApprovals(row, after) > 0)
    .sort(compareApprovals);
  return { familyId, lessons: ordered.map((row) => row.lesson), media: 'not_served' };
}

function approvalCursor(familyId: string, approvedAt: string, jobId: string): string {
  return Buffer.from(JSON.stringify([familyId, approvedAt, jobId])).toString('base64url');
}

function readCursor(
  store: ReviewStore,
  familyId: string,
  token: string,
): ApprovalPosition | undefined {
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
  return known ? { jobId, instant: approvalInstant(approvedAt) } : undefined;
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
