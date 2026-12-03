import { isAuditTime } from './audit-time';
import { isExternalSourceRef } from '../../../packages/shared/src/index';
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

/** Family-facing metadata requires both a guardian's recorded decision and current consent. */
export function approvedLessons(store: ReviewStore, familyId: string) {
  const lessons = new Map<string, ApprovedLesson>();
  for (const event of store.listAuditsByFamily(familyId)) {
    if (
      event.kind !== 'review_approved' ||
      !event.actorGuardianId?.trim() ||
      !event.subjectRef?.trim() ||
      event.metadata.previousStatus !== 'needs_review' ||
      event.metadata.newStatus !== 'approved' ||
      !isAuditTime(event.at)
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
  const sorted = [...lessons.values()].map((lesson) => ({
    lesson,
    instant: approvalInstant(lesson.approvedAt),
  }));
  sorted.sort((a, b) => {
    const time = b.instant.utcMinute - a.instant.utcMinute || b.instant.second - a.instant.second;
    if (time !== 0) return time;
    if (a.instant.fraction !== b.instant.fraction)
      return a.instant.fraction > b.instant.fraction ? -1 : 1;
    return a.lesson.jobId < b.lesson.jobId ? -1 : a.lesson.jobId > b.lesson.jobId ? 1 : 0;
  });
  return { familyId, lessons: sorted.map(({ lesson }) => lesson), media: 'not_served' };
}
