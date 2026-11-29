import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReviewPage } from './ReviewPage';
import { I18nProvider } from '../i18n';
import { SettingsProvider } from '../settings-context';
import { saveSettings } from '../api/settings';
import type { FetchLike } from '../api/client';

const job = {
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
      if (url.endsWith('/jobs'))
        return json({ jobs: posts.length ? [] : [job, { ...job, id: 'old', status: 'approved' }] });
      if (url.endsWith('/job%2Fa')) return json(job);
      if (url.endsWith('/preview'))
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      if (url.endsWith('/reject') && init?.method === 'POST') {
        posts.push(init);
        return json({ job: { ...job, status: 'rejected' }, intendedAudit: { id: 'audit-42' } });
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

  it('requires refreshing after a lost response and shows a remotely approved job', async () => {
    let posted = 0;
    mount(async (url, init) => {
      if (url.endsWith('/jobs')) return json({ jobs: [job] });
      if (url.endsWith('/preview'))
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      if (init?.method === 'POST') {
        posted++;
        throw Error('lost');
      }
      return json({ ...job, status: posted ? 'approved' : 'needs_review' });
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

  it('requires the stub preview descriptor for the selected job', async () => {
    mount(async (url) =>
      url.endsWith('/jobs')
        ? json({ jobs: [job] })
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
      url.endsWith('/jobs')
        ? json({ jobs: [job] })
        : url.endsWith('/preview')
          ? json({ error: 'wrong_family' }, 403)
          : json(job),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'job/a' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('different family');
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
  });
});
