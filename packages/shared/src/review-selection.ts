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
