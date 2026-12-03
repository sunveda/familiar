import { describe, expect, it } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReviewPage } from './ReviewPage';
import { I18nProvider } from '../i18n';
import { SettingsProvider } from '../settings-context';
import { saveSettings } from '../api/settings';
import type { FetchLike } from '../api/client';

const queuePath = '/api/v1/families/family/jobs';
const job = {
  kind: 'convert',
  requestedByGuardianId: 'guardian',
  errorCode: null,
  createdAt: '2026-11-28T01:00:00Z',
  updatedAt: '2026-11-28T02:00:00Z',
  id: 'job/a',
  familyId: 'family',
  status: 'needs_review',
  previewReady: true,
  media: 'not_served',
  targetEnrollmentId: 'enrollment-1',
  sourceRef: 'library:sample',
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

function mount(fetchImpl: FetchLike) {
  saveSettings({ familyId: 'family', guardianId: 'guardian', baseUrl: '/api' });
  render(
    <I18nProvider initial="en">
      <SettingsProvider fetchImpl={fetchImpl}>
        <ReviewPage />
      </SettingsProvider>
    </I18nProvider>,
  );
}

describe('guardian review', () => {
  it('opens a pending job, cancels and records only the confirmed choice', async () => {
    const posts: RequestInit[] = [];
    mount(async (url, init) => {
      if (url === queuePath)
        return json({
          familyId: 'family',
          jobs: posts.length
            ? []
            : [job, { ...job, id: 'old', status: 'approved', previewReady: false }],
        });
      if (url.endsWith('/job%2Fa')) return json(job);
      if (url.endsWith('/preview'))
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      if (url.endsWith('/reject') && init?.method === 'POST') {
        posts.push(init);
        return json({
          job: { ...job, status: 'rejected', previewReady: false },
          intendedAudit: { id: 'audit-42' },
        });
      }
      throw Error(url);
    });
    await userEvent.click(await screen.findByRole('button', { name: 'job/a' }));
    expect(await screen.findByText('enrollment-1')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Approve demo job' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(posts).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Reject demo job' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm decision' }));
    expect(await screen.findByText(/audit-42/)).toBeInTheDocument();
    expect(screen.getByText('Rejected')).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(new Headers(posts[0]?.headers).get('Idempotency-Key')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Back to queue' }));
    expect(await screen.findByText('No jobs are waiting for review.')).toBeInTheDocument();
  });

  it('withholds every row of an unverified family response and recovers on refresh', async () => {
    let reads = 0;
    mount(async (url, init) => {
      expect(url).toBe(queuePath);
      expect(init?.method).toBe('GET');
      reads++;
      return json({
        familyId: 'family',
        jobs:
          reads === 1
            ? [
                job,
                {
                  ...job,
                  id: 'foreign-decision',
                  familyId: 'other',
                  status: 'approved',
                  previewReady: false,
                },
              ]
            : [{ ...job, id: 'family-decision', status: 'approved', previewReady: false }],
      });
    });
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: job.id })).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'decided');
    expect(screen.queryByText('foreign-decision')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await screen.findByRole('button', { name: 'family-decision' });
    expect(reads).toBe(2);
  });

  it('reopens approved and rejected decisions without requesting a preview or writing a decision', async () => {
    const actions: string[] = [];
    const history = [
      { ...job, id: 'approved-job', status: 'approved', previewReady: false },
      { ...job, id: 'rejected-job', status: 'rejected', previewReady: false },
    ];
    mount(async (url, init) => {
      actions.push((init?.method ?? 'GET') + ' ' + url);
      if (url === queuePath)
        return json({
          familyId: 'family',
          jobs: [job, ...history, { ...job, id: 'future', status: 'queued', previewReady: false }],
        });
      if (url.endsWith('/approved-job'))
        return json({ ...history[0], decisionAuditId: 'audit-previous' });
      if (url.endsWith('/rejected-job')) return json(history[1]);
      throw Error(url);
    });
    await screen.findByRole('button', { name: job.id });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'decided');
    expect(screen.queryByRole('button', { name: job.id })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'future' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'approved-job' }));
    expect(await screen.findByText(/audit-previous/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to past decisions' }));
    await userEvent.click(await screen.findByRole('button', { name: 'rejected-job' }));
    expect(await screen.findByText('Rejected')).toBeInTheDocument();
    expect(screen.queryByText(/Audit ID/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
    expect(
      actions.every((action) => action.startsWith('GET ') && !action.endsWith('/preview')),
    ).toBe(true);
  });

  it('requires refreshing after a lost response and shows a remotely approved job', async () => {
    let posted = 0;
    mount(async (url, init) => {
      if (url === queuePath) return json({ familyId: 'family', jobs: [job] });
      if (url.endsWith('/preview'))
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      if (init?.method === 'POST') {
        posted++;
        throw Error('lost');
      }
      return json({ ...job, status: posted ? 'approved' : 'needs_review', previewReady: !posted });
    });
    await userEvent.click(await screen.findByRole('button', { name: 'job/a' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve demo job' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm decision' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach the API');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByText('Approved')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
    expect(posted).toBe(1);
  });

  it('withholds another family’s detail and retries the selected job without using its preview', async () => {
    const detailPath = queuePath + '/job%2Fa';
    const requests: string[] = [];
    mount(async (url, init) => {
      requests.push(init?.method + ' ' + url);
      if (url === queuePath) return json({ familyId: 'family', jobs: [job] });
      if (url === detailPath && requests.length === 2)
        return json({ ...job, familyId: 'other-family', sourceRef: 'library:private' });
      if (url === detailPath) return json({ ...job, status: 'cancelled', previewReady: false });
      throw Error(url);
    });
    await userEvent.click(await screen.findByRole('button', { name: job.id }));
    await screen.findByRole('alert');
    expect(screen.queryByText('library:private')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await screen.findByText('Cancelled');
    expect(requests).toEqual(['GET ' + queuePath, 'GET ' + detailPath, 'GET ' + detailPath]);
  });

  it('requires the stub preview descriptor for the selected job', async () => {
    mount(async (url) =>
      url === queuePath
        ? json({ familyId: 'family', jobs: [job] })
        : url.endsWith('/preview')
          ? json({ error: 'not_implemented', media: 'not_served', jobId: 'other' }, 501)
          : json(job),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'job/a' }));
    await screen.findByText('Demo decisions are unavailable for this job.');
    expect(screen.queryByRole('button', { name: 'Reject demo job' })).not.toBeInTheDocument();
  });

  it('does not offer a decision when the preview request is refused', async () => {
    mount(async (url) =>
      url === queuePath
        ? json({ familyId: 'family', jobs: [job] })
        : url.endsWith('/preview')
          ? json({ error: 'wrong_family' }, 403)
          : json(job),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'job/a' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('different family');
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
  });
});

const queued = {
  ...job,
  kind: 'convert',
  status: 'queued',
  canPrepareDemoReview: true,
  previewReady: false,
};
const ready = {
  ...queued,
  status: 'needs_review',
  previewReady: true,
  canPrepareDemoReview: undefined,
};
async function openQueued() {
  await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'queued');
  await userEvent.click(await screen.findByRole('button', { name: queued.id }));
}

describe('prepare a queued demo for guardian review', () => {
  it('offers only eligible queued lessons and enters the existing review without recording a decision', async () => {
    const posts: string[] = [];
    let previews = 0;
    mount(async (url, init) => {
      if (url === queuePath)
        return json({
          familyId: 'family',
          jobs: [
            queued,
            { ...queued, id: 'legacy', canPrepareDemoReview: undefined },
            { ...queued, id: 'ingest', kind: 'ingest', canPrepareDemoReview: undefined },
            { ...queued, id: 'cancelled', status: 'cancelled', canPrepareDemoReview: undefined },
          ],
        });
      if (init?.method === 'POST') {
        posts.push(url);
        expect(init.body).toBeUndefined();
        expect(new Headers(init.headers).get('x-guardian-id')).toBe('guardian');
        return json({ job: ready });
      }
      if (url.endsWith('/preview')) {
        previews++;
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      }
      return json(posts.length ? ready : queued);
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'queued');
    await screen.findByRole('button', { name: queued.id });
    for (const id of ['legacy', 'ingest', 'cancelled'])
      expect(screen.queryByRole('button', { name: id })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: queued.id }));
    await screen.findByRole('button', { name: 'Prepare demo for review' });
    expect(previews).toBe(0);
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Prepare demo for review' }));
    await screen.findByRole('button', { name: 'Approve demo job' });
    expect(screen.getByText('Awaiting review')).toBeInTheDocument();
    expect(screen.getByText('library:sample')).toBeInTheDocument();
    expect(posts).toEqual(['/api/families/family/jobs/job%2Fa/prepare-demo-review']);
    expect(previews).toBe(1);
  });

  it.each(['lost', 'mismatched', 'refused'])(
    'recovers the current status after a %s preparation response',
    async (result) => {
      let writes = 0;
      let previews = 0;
      mount(async (url, init) => {
        if (url === queuePath) return json({ familyId: 'family', jobs: [queued] });
        if (init?.method === 'POST') {
          writes++;
          if (result === 'lost') throw Error('lost response');
          if (result === 'mismatched')
            return json({ job: { ...ready, targetEnrollmentId: 'other' } });
          return json({ error: 'convert_refused' }, 403);
        }
        if (url.endsWith('/preview')) {
          previews++;
          throw Error(url);
        }
        return json(
          writes ? { ...queued, status: 'cancelled', canPrepareDemoReview: undefined } : queued,
        );
      });
      await openQueued();
      await userEvent.click(await screen.findByRole('button', { name: 'Prepare demo for review' }));
      await screen.findByRole('alert');
      expect(
        screen.queryByRole('button', { name: 'Prepare demo for review' }),
      ).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
      await screen.findByText('Cancelled');
      expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Prepare demo for review' }),
      ).not.toBeInTheDocument();
      expect(writes).toBe(1);
      expect(previews).toBe(0);
    },
  );
});

describe('recorded job activity', () => {
  const activityPath = '/api/v1/families/family/jobs/job%2Fa/activity';
  const receipt = (events: unknown[]) => json({ familyId: 'family', jobId: job.id, events });
  const audit = { id: 'audit-1', kind: 'convert_refused', at: '2026-11-30T00:05:00Z' };
  it('loads historical activity on demand, tolerates an unavailable endpoint and retries only the activity read', async () => {
    const actions: string[] = [];
    let attempts = 0;
    mount(async (url, init) => {
      actions.push(init?.method + ' ' + url);
      if (url === queuePath)
        return json({
          familyId: 'family',
          jobs: [{ ...job, status: 'approved', previewReady: false }],
        });
      if (url.endsWith('/job%2Fa'))
        return json({ ...job, status: 'approved', previewReady: false });
      if (url === activityPath) {
        attempts++;
        if (attempts === 1) return json({ error: 'not_found' }, 404);
        if (attempts === 2) return receipt([]);
        return receipt([
          audit,
          audit,
          { id: 'decision-5', kind: 'review_approved', at: '2026-11-29T00:00:00Z' },
        ]);
      }
      throw Error(url);
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'decided');
    await userEvent.click(await screen.findByRole('button', { name: job.id }));
    const toggle = await screen.findByRole('button', { name: 'Show job activity' });
    const initial = actions.length;
    expect(attempts).toBe(0);
    await userEvent.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
    await userEvent.click(screen.getByRole('button', { name: 'Retry activity' }));
    await screen.findByText('No activity recorded for this job.');
    await userEvent.click(screen.getByRole('button', { name: 'Hide job activity' }));
    expect(screen.queryByRole('region', { name: 'Recorded job activity' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show job activity' }));
    const rows = await within(
      screen.getByRole('region', { name: 'Recorded job activity' }),
    ).findAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'Conversion refused · 2026-11-30T00:05:00Z · Event ID audit-1',
      'Conversion refused · 2026-11-30T00:05:00Z · Event ID audit-1',
      'Review approved · 2026-11-29T00:00:00Z · Event ID decision-5',
    ]);
    expect(actions.slice(initial)).toEqual(Array(3).fill('GET ' + activityPath));
  });
  it('discards a late activity read when the guardian records a decision', async () => {
    let finish!: (data: Response) => void;
    let attempts = 0;
    mount(async (url) => {
      if (url === queuePath) return json({ familyId: 'family', jobs: [job] });
      if (url.endsWith('/job%2Fa')) return json(job);
      if (url.endsWith('/preview'))
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      if (url.endsWith('/reject'))
        return json({
          job: { ...job, status: 'rejected', previewReady: false },
          intendedAudit: { id: 'decided' },
        });
      if (url === activityPath) {
        if (++attempts === 1)
          return new Promise((resolve) => {
            finish = resolve;
          });
        return receipt([{ id: 'decided', kind: 'review_rejected', at: audit.at }]);
      }
      throw Error(url);
    });
    await userEvent.click(await screen.findByRole('button', { name: job.id }));
    await userEvent.click(await screen.findByRole('button', { name: 'Show job activity' }));
    await screen.findByText('Loading job activity…');
    await userEvent.click(await screen.findByRole('button', { name: 'Reject demo job' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm decision' }));
    await screen.findByText('Rejected');
    await act(async () => finish(receipt([audit])));
    expect(screen.queryByText(/Event ID audit-1/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show job activity' }));
    expect(await screen.findByRole('listitem')).toHaveTextContent('Review rejected');
    expect(attempts).toBe(2);
  });
});
