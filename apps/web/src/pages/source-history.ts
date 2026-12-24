import type { IngestJob } from '../api/ingest';

export const matchStatuses = ['queued', 'staged', 'failed'] as const;
export const emptyCounts = {
  total: 0,
  queued: 0,
  staged: 0,
  failed: 0,
  mine: 0,
  others: 0,
  mine_queued: 0,
  mine_staged: 0,
  mine_failed: 0,
};

export function registrantOf(job: IngestJob, guardianId: string) {
  return job.requestedByGuardianId === guardianId ? 'mine' : 'others';
}

export function countRegistrations(jobs: IngestJob[], guardianId: string) {
  const counts = new Map<string, typeof emptyCounts>();
  for (const job of jobs) {
    const { sourceRef, status } = job;
    const entry = counts.get(sourceRef) ?? { ...emptyCounts };
    entry.total++;
    entry[status]++;
    const owner = registrantOf(job, guardianId);
    entry[owner]++;
    if (owner === 'mine') entry[`mine_${status}`]++;
    counts.set(sourceRef, entry);
  }
  return counts;
}

export function sourceHistory(
  jobs: IngestJob[],
  status: IngestJob['status'] | '',
  guardianId: string,
) {
  return {
    counts: countRegistrations(jobs, guardianId),
    jobs: jobs.filter((item) => !status || item.status === status).reverse(),
    nextCursor: null,
  };
}

export function registrationChanges(before = emptyCounts, now = emptyCounts) {
  return matchStatuses.flatMap((status) => {
    const mine = before[`mine_${status}`];
    const current = now[`mine_${status}`];
    return [
      { owner: 'mine', status, from: mine, to: current },
      { owner: 'others', status, from: before[status] - mine, to: now[status] - current },
    ].filter(({ from, to }) => from !== to);
  });
}
