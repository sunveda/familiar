import type { Job } from './types';

// Encode the reviewed metadata in a fixed order, independent of JSON object key order.
// This is a change detector for the local demo, not a credential or consent check.
export function reviewSelection(job: Job): string {
  return JSON.stringify([
    job.id,
    job.familyId,
    job.kind,
    job.requestedByGuardianId,
    job.sourceRef,
    job.targetEnrollmentId,
    job.createdAt,
    job.updatedAt,
    job.status,
    job.errorCode,
  ]);
}

// Status and update time may advance while preparing a queued lesson.
export function sameJobIdentity(selected: Job, current: Job): boolean {
  return (
    selected.id === current.id &&
    selected.familyId === current.familyId &&
    selected.kind === current.kind &&
    selected.sourceRef === current.sourceRef &&
    selected.targetEnrollmentId === current.targetEnrollmentId &&
    selected.requestedByGuardianId === current.requestedByGuardianId &&
    selected.createdAt === current.createdAt
  );
}
