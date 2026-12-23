import type { Job } from './types';

export function isStoppedConversion(job: Pick<Job, 'kind' | 'status'>) {
  return job.kind === 'convert' && (job.status === 'failed' || job.status === 'cancelled');
}
