import type { Job } from './types';

export function isStoppedConversion(job: Pick<Job, 'kind' | 'status'>) {
  return job.kind === 'convert' && (job.status === 'failed' || job.status === 'cancelled');
}

/** A historical decision says nothing about current catalog eligibility. */
export function isPastDecision(job: Pick<Job, 'status'>) {
  return job.status === 'approved' || job.status === 'rejected';
}
