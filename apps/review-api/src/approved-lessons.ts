import { fullFormats } from 'ajv-formats/dist/formats.js';
import { isExternalSourceRef } from '../../../packages/shared/src/index';
import { currentLessonConsent } from './prepare-demo-review';
import type { ReviewStore } from './store';

const approvalTime = fullFormats['date-time'] as { validate: (value: string) => boolean };

interface ApprovedLesson {
  jobId: string;
  sourceRef: string;
  approvedAt: string;
}

function subMillisecondDigits(timestamp: string): string {
  // Capture through the last nonzero digit. Omitted places and trailing zeros
  // represent the same fraction, so the resulting strings compare lexically.
  return /\.\d{3}(\d*[1-9])/.exec(timestamp)?.[1] ?? '';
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
      !approvalTime.validate(event.at) ||
      !Number.isFinite(Date.parse(event.at))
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
  const sorted = [...lessons.values()].sort((a, b) => {
    const time = Date.parse(b.approvedAt) - Date.parse(a.approvedAt);
    if (time !== 0) return time;
    const aRemainder = subMillisecondDigits(a.approvedAt);
    const bRemainder = subMillisecondDigits(b.approvedAt);
    if (aRemainder !== bRemainder) return aRemainder > bRemainder ? -1 : 1;
    return a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0;
  });
  return { familyId, lessons: sorted, media: 'not_served' };
}
