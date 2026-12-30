import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReviewPage } from './ReviewPage';
import { I18nProvider } from '../i18n';
import { SettingsProvider } from '../settings-context';
import { saveSettings } from '../api/settings';
import type { FetchLike } from '../api/client';

const queuePath = '/api/v1/families/family/jobs';
const pendingPath = queuePath + '?status=needs_review&limit=25';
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
function rejectionAudit(id: string) {
  return {
    id,
    familyId: job.familyId,
    actorGuardianId: 'guardian',
    subjectRef: job.id,
    kind: 'review_rejected',
    at: job.updatedAt,
    metadata: { previousStatus: 'needs_review', newStatus: 'rejected' },
  };
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

function mount(fetchImpl: FetchLike, locale: 'en' | 'ja' = 'en') {
  saveSettings({ familyId: 'family', guardianId: 'guardian', baseUrl: '/api' });
  render(
    <I18nProvider initial={locale}>
      <SettingsProvider fetchImpl={fetchImpl}>
        <ReviewPage />
      </SettingsProvider>
    </I18nProvider>,
  );
}

describe('guardian review', () => {
  it('retains the exact reference when history changes and clears it on queue switch', async () => {
    const approved = { ...job, status: 'approved', previewReady: false };
    const other = { ...approved, id: 'case', sourceRef: 'library:Sample' };
    const reads: string[] = [];
    mount(async (url) => {
      reads.push(url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath)
        return json({ familyId: 'family', jobs: reads.length === 2 ? [approved, other] : [other] });
      if (url === queuePath + '/job%2Fa') return json({ ...approved, sourceRef: other.sourceRef });
      throw Error(url);
    });
    const view = () => screen.getByLabelText('Show jobs');
    const exact = () => screen.findByLabelText('Exact source reference');
    await userEvent.selectOptions(view(), 'decided');
    await userEvent.selectOptions(await exact(), job.sourceRef);
    expect(screen.queryByRole('button', { name: other.id })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: job.id }));
    expect(await screen.findByRole('alert')).toHaveTextContent('different job');
    await userEvent.click(screen.getByRole('button', { name: 'Back to past decisions' }));
    await screen.findByText(/No .*match this search/);
    expect(await exact()).toHaveValue(job.sourceRef);
    expect(screen.queryByRole('button', { name: other.id })).toBeNull();
    expect(reads).toEqual([pendingPath, queuePath, queuePath + '/job%2Fa', queuePath]);
    await userEvent.selectOptions(view(), 'pending');
    await userEvent.selectOptions(view(), 'decided');
    expect(await exact()).toHaveValue('');
    expect(await screen.findByRole('button', { name: other.id })).toBeVisible();
  });

  it.each([
    { sourceRef: 'library:other' },
    { targetEnrollmentId: 'different' },
    { requestedByGuardianId: 'another' },
    { createdAt: '2026-11-28T01:00:01Z' },
  ])('withholds a replaced job on an unfiltered page and retry (%j)', async (changed) => {
    const reads: string[] = [];
    mount(async (url) => {
      reads.push(url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
      if (url.endsWith('/job%2Fa')) return json({ ...job, ...changed });
      throw Error('Unexpected request');
    });
    await userEvent.click(await screen.findByRole('button', { name: job.id }));
    expect(await screen.findByRole('alert')).toHaveTextContent('different job');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('different job');
    expect(screen.queryByText('library:other')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).toBeNull();
    expect(reads).toEqual([pendingPath, queuePath + '/job%2Fa', queuePath + '/job%2Fa']);
  });

  it.each(['en', 'ja'] as const)(
    'narrows pending reviews to an exact enrollment and keeps a vanished selection in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const label = ja ? '対象の登録ID（完全一致）' : 'Exact enrollment ID';
      const near = { ...job, id: 'similar', targetEnrollmentId: 'enrollment-10' };
      let reads = 0;
      const calls: string[] = [];
      mount(async (url, init) => {
        calls.push((init?.method ?? 'GET') + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
        if (url === queuePath)
          return json({ familyId: 'family', jobs: ++reads === 1 ? [job, near] : [near] });
        if (url === queuePath + '/job%2Fa')
          return json({ ...job, targetEnrollmentId: near.targetEnrollmentId });
        throw Error(url);
      }, locale);
      const click = async (name: string) =>
        userEvent.click(await screen.findByRole('button', { name }));
      const enrollment = () => screen.getByRole('combobox', { name: label });
      await click(ja ? 'レビュー待ちをすべて検索' : 'Search all pending reviews');
      await screen.findByRole('button', { name: 'similar' });
      await userEvent.selectOptions(enrollment(), 'enrollment-1');
      expect(screen.queryByRole('button', { name: 'similar' })).toBeNull();
      await click(job.id);
      await screen.findByRole('alert');
      expect(screen.queryByText(near.targetEnrollmentId)).toBeNull();
      expect(calls.filter((c) => c.includes('/job%2Fa'))).toEqual([
        'GET ' + queuePath + '/job%2Fa',
      ]);
      await click(ja ? '一覧に戻る' : 'Back to queue');
      await screen.findByText(
        ja
          ? '検索条件に一致するレビュー待ちのジョブはありません。'
          : 'No pending reviews match this search.',
      );
      expect(enrollment()).toHaveValue('enrollment-1');
      await userEvent.selectOptions(enrollment(), '');
      await screen.findByRole('button', { name: 'similar' });
      expect(reads).toBe(2);
      expect(calls.every((c) => c.startsWith('GET ') && !c.includes('enrollment'))).toBe(true);
    },
  );

  it.each([
    ['decided', 'approved', 'rejected', 'Review decision', 'Back to past decisions'],
    ['stopped', 'failed', 'cancelled', 'Conversion outcome', 'Back to stopped conversions'],
  ] as const)(
    'filters %s history locally by inclusive UTC update date',
    async (view, first, second, label, back) => {
      const recent = {
        ...job,
        previewReady: false,
        status: first,
        id: 'recent',
        updatedAt: '2026-11-30T00:00:00Z',
      };
      const selected = { ...recent, id: 'offset', updatedAt: '2026-11-30T08:59:59.999999+09:00' };
      const rows = [
        recent,
        selected,
        { ...selected, status: second, id: 'other' },
        { ...selected, id: 'other-profile', targetEnrollmentId: 'enrollment-10' },
        { ...selected, id: 'older', updatedAt: '2026-11-28T23:59:59Z' },
      ];
      const reads: string[] = [];
      mount(async (url) => {
        reads.push(url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: rows });
        if (url === queuePath + '/offset') return json(selected);
        throw Error('Unexpected read');
      });
      const change = (which: string, value: string) =>
        fireEvent.change(screen.getByLabelText(which), { target: { value } });
      await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
      await screen.findByRole('button', { name: 'recent' });
      const calls = reads.length;
      change('Updated from (UTC)', '2026-11-29');
      expect(screen.queryByText('older')).toBeNull();
      change('Updated through (UTC)', '2026-11-29');
      expect(screen.queryByText('recent')).toBeNull();
      expect(screen.getByText('other')).toBeVisible();
      await userEvent.selectOptions(screen.getByLabelText('Exact enrollment ID'), 'enrollment-1');
      expect(screen.queryByText('other-profile')).toBeNull();
      await userEvent.selectOptions(screen.getByLabelText(label), first);
      expect(screen.queryByText('other')).toBeNull();
      await userEvent.type(screen.getByRole('searchbox'), 'off');
      change('Updated from (UTC)', '2026-11-30');
      expect(screen.queryByRole('button', { name: /Jump to results/ })).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent('Start date');
      expect(screen.queryByText('offset')).toBeNull();
      change('Updated from (UTC)', '2026-11-29');
      expect(reads).toHaveLength(calls);
      await userEvent.click(screen.getByRole('button', { name: 'offset' }));
      await userEvent.click(await screen.findByRole('button', { name: back }));
      expect(await screen.findByRole('button', { name: 'offset' })).toHaveFocus();
      expect(screen.getByLabelText('Exact enrollment ID')).toHaveValue('enrollment-1');
      expect(screen.getByLabelText('Updated through (UTC)')).toHaveValue('2026-11-29');
      await userEvent.click(screen.getByRole('button', { name: 'Clear dates' }));
      expect(screen.getByLabelText('Updated from (UTC)')).toHaveFocus();
      expect(screen.getByRole('searchbox')).toHaveValue('off');
      expect(screen.getByLabelText(label)).toHaveValue(first);
      change('Updated through (UTC)', '2026-11-28');
      expect(screen.getByText('No jobs match this search and outcome.')).toBeVisible();
      await userEvent.selectOptions(
        screen.getByLabelText('Show jobs'),
        view === 'stopped' ? 'decided' : 'stopped',
      );
      expect(screen.getByLabelText('Updated through (UTC)')).toHaveValue('');
      await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'pending');
      expect(screen.queryByLabelText('Updated through (UTC)')).toBeNull();
    },
  );
  it('keeps the pending page on return, and can go back or refresh after the queue changes', async () => {
    const first = Array.from({ length: 25 }, (_, i) => ({ ...job, id: 'review/' + i }));
    const cursor = first[24]!.id;
    const second = pendingPath + '&cursor=review%2F24';
    const reads: string[] = [];
    let decided = false;
    mount(async (url) => {
      reads.push(url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: first, nextCursor: cursor });
      if (url === second)
        return json({ familyId: 'family', jobs: decided ? [] : [job], nextCursor: null });
      if (url === queuePath + '/job%2Fa') {
        decided = true;
        return json({ ...job, status: 'approved', previewReady: false });
      }
      throw Error(url);
    });
    const nextPage = await screen.findByRole('button', { name: 'Next reviews' });
    expect(screen.queryByRole('button', { name: /Jump to results/ })).toBeNull();
    await userEvent.click(nextPage);
    await userEvent.click(await screen.findByRole('button', { name: job.id }));
    await screen.findByText('Approved');
    await userEvent.click(screen.getByRole('button', { name: 'Back to queue' }));
    await screen.findByText('No jobs on this page are waiting for review.');
    expect(screen.getByLabelText('Show jobs')).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Previous reviews' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Next reviews' }));
    await screen.findByText('No jobs on this page are waiting for review.');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await screen.findByRole('button', { name: 'review/0' });
    expect(reads).toEqual([
      pendingPath,
      second,
      queuePath + '/job%2Fa',
      second,
      pendingPath,
      second,
      pendingPath,
    ]);
  });

  it.each([true, false])(
    'returns focus after a fresh job read while respecting keyboard navigation (%s)',
    async (moveAway) => {
      let reads = 0;
      let finish!: (r: Response) => void;
      const queue = { familyId: 'family', jobs: [job], nextCursor: null };
      mount(async (url) => {
        if (url === pendingPath)
          return ++reads === 1
            ? json(queue)
            : new Promise((resolve) => {
                finish = resolve;
              });
        if (url === queuePath + '/job%2Fa') return json(job);
        if (url.endsWith('/preview'))
          return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
        throw Error(url);
      });
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      await userEvent.click(await screen.findByRole('button', { name: 'Back to queue' }));
      expect(screen.getByLabelText('Show jobs')).toHaveFocus();
      expect(screen.queryByRole('button', { name: job.id })).toBeNull();
      if (moveAway) {
        await userEvent.tab();
        expect(screen.getByRole('button', { name: 'Search all pending reviews' })).toHaveFocus();
        await userEvent.tab();
      }
      const refresh = screen.getByRole('button', { name: 'Refresh status' });
      await act(async () => finish(json(queue)));
      const reopened = await screen.findByRole('button', { name: job.id });
      expect(moveAway ? refresh : reopened).toHaveFocus();
    },
  );

  it.each(['Retry this page', 'Refresh status'])(
    'keeps the return target only for a same-page retry (%s)',
    async (action) => {
      const first = Array.from({ length: 25 }, (_, i) => ({ ...job, id: 'job-' + i }));
      let secondReads = 0;
      let rootReads = 0;
      mount(async (url) => {
        if (url === pendingPath)
          return ++rootReads === 1
            ? json({ familyId: 'family', jobs: first, nextCursor: first[24]!.id })
            : json({ familyId: 'family', jobs: [job], nextCursor: null });
        if (url.startsWith(pendingPath + '&cursor='))
          return ++secondReads === 2
            ? json({}, 503)
            : json({ familyId: 'family', jobs: [job], nextCursor: null });
        if (url === queuePath + '/job%2Fa') return json(job);
        if (url.endsWith('/preview'))
          return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
        throw Error(url);
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Next reviews' }));
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      await userEvent.click(await screen.findByRole('button', { name: 'Back to queue' }));
      await screen.findByRole('alert');
      await userEvent.click(screen.getByRole('button', { name: action }));
      const row = await screen.findByRole('button', { name: job.id });
      expect(action === 'Retry this page' ? row : screen.getByLabelText('Show jobs')).toHaveFocus();
    },
  );

  it.each([
    {
      locale: 'en' as const,
      next: 'Next reviews',
      retry: 'Retry this page',
      previous: 'Previous reviews',
      retired: 'This review page is unavailable.',
      failure: 503,
    },
    {
      locale: 'ja' as const,
      next: '次のページ',
      retry: 'このページを再試行',
      previous: '前のページ',
      retired: 'このレビューページは利用できません。',
      failure: 0,
    },
  ])(
    'retries the same pending page in $locale and recovers from a retired cursor',
    async ({ locale, next, retry, previous, retired, failure }) => {
      const first = Array.from({ length: 25 }, (_, i) => ({ ...job, id: '審査/' + i }));
      const cursor = first[24]!.id;
      const second = pendingPath + '&' + new URLSearchParams({ cursor });
      const reads: string[] = [];
      mount(async (url, init) => {
        expect(init?.method).toBe('GET');
        reads.push(url);
        if (url === pendingPath)
          return json({ familyId: 'family', jobs: first, nextCursor: cursor });
        expect(url).toBe(second);
        if (reads.length === 2) {
          if (failure === 0) throw new TypeError('connection interrupted');
          return json({ error: 'temporarily_unavailable' }, failure);
        }
        if (reads.length === 3) return json({ familyId: 'family', jobs: [job], nextCursor: null });
        return json({ error: 'invalid_job_cursor' }, 400);
      }, locale);
      await userEvent.click(await screen.findByRole('button', { name: next }));
      await screen.findByRole('alert');
      expect(screen.queryByRole('listitem')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: retry }));
      await screen.findByRole('button', { name: job.id });
      expect(screen.getByRole('combobox')).toHaveFocus();
      expect(screen.queryByRole('button', { name: retry })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: previous }));
      await userEvent.click(await screen.findByRole('button', { name: next }));
      expect(await screen.findByRole('alert')).toHaveTextContent(retired);
      expect(screen.queryByRole('button', { name: retry })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: previous }));
      await screen.findByRole('button', { name: first[0]!.id });
      expect(reads).toEqual([pendingPath, second, second, pendingPath, second, pendingPath]);
    },
  );

  it.each([
    [408, true],
    [429, true],
    [403, false],
    [501, false],
  ] as const)(
    'offers a same-page retry for HTTP %i only when recoverable',
    async (status, retryable) => {
      const first = Array.from({ length: 25 }, (_, i) => ({ ...job, id: 'job-' + i }));
      mount(async (url) =>
        url === pendingPath
          ? json({ familyId: 'family', jobs: first, nextCursor: first[24]!.id })
          : json({}, status),
      );
      await userEvent.click(await screen.findByRole('button', { name: 'Next reviews' }));
      await screen.findByRole('alert');
      expect(Boolean(screen.queryByRole('button', { name: 'Retry this page' }))).toBe(retryable);
    },
  );

  it('withholds overlapping reviews across pages and accepts changed pages on back or refresh', async () => {
    const batch = (prefix: string) =>
      Array.from({ length: 25 }, (_, i) => ({ ...job, id: prefix + '/' + i }));
    const first = batch('first');
    const middle = batch('middle');
    const last = { ...job, id: 'last' };
    const list = (jobs: typeof first, more: boolean) =>
      json({ familyId: 'family', jobs, nextCursor: more ? jobs.at(-1)!.id : null });
    let lastReads = 0;
    let middleReads = 0;
    let firstReads = 0;
    mount(async (url) => {
      const cursor = new URL(url, 'http://example.test').searchParams.get('cursor');
      if (cursor === null) return ++firstReads === 1 ? list(first, true) : list([last], false);
      if (cursor === first.at(-1)!.id) {
        return ++middleReads === 1 ? list(middle, true) : list([middle[0]!, last], false);
      }
      if (cursor === middle.at(-1)!.id)
        return ++lastReads === 1 ? list([last, first[1]!], false) : list([last], false);
      throw Error(url);
    });
    for (let i = 0; i < 2; i++)
      await userEvent.click(await screen.findByRole('button', { name: 'Next reviews' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('listitem')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Retry this page' }));
    await screen.findByRole('button', { name: last.id });
    await userEvent.click(screen.getByRole('button', { name: 'Previous reviews' }));
    await screen.findByRole('button', { name: middle[0]!.id });
    expect(screen.getByRole('button', { name: last.id })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await screen.findByRole('button', { name: last.id });
    expect(screen.queryByRole('button', { name: 'Previous reviews' })).toBeNull();
  });

  it('ignores a pending response that arrives after switching to history', async () => {
    let finish!: (response: Response) => void;
    mount(async (url) => {
      if (url === pendingPath)
        return new Promise((resolve) => {
          finish = resolve;
        });
      if (url === queuePath)
        return json({
          familyId: 'family',
          jobs: [{ ...job, status: 'approved', previewReady: false }],
        });
      throw Error(url);
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'decided');
    await screen.findByRole('button', { name: job.id });
    await act(async () => finish(json({ familyId: 'family', jobs: [], nextCursor: null })));
    expect(screen.getByRole('button', { name: job.id })).toBeInTheDocument();
  });

  it.each([
    { jobs: [{ ...job, status: 'queued', previewReady: false }], nextCursor: null },
    { jobs: [job], nextCursor: 'unknown' },
    { jobs: [job], nextCursor: undefined },
    { jobs: [job, job], nextCursor: null },
    { jobs: Array.from({ length: 26 }, (_, i) => ({ ...job, id: 'row-' + i })), nextCursor: null },
  ])('withholds rows for an invalid pending page', async (page) => {
    mount(async () => json({ familyId: 'family', ...page }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next reviews' })).not.toBeInTheDocument();
  });

  it.each([
    ['en', 'WITHDRAWN', 'private diagnostic'],
    ['ja', '撤回', 'private diagnostic'],
  ] as const)(
    'searches only displayed cancellation reasons in %s',
    async (locale, term, privateTerm) => {
      let reads = 0;
      mount(async (url) => {
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url !== queuePath) throw Error(url);
        reads++;
        const stopped = { ...job, status: 'cancelled', previewReady: false };
        return json({
          familyId: 'family',
          jobs: [
            { ...stopped, id: 'job-1', errorCode: 'consent_revoked' },
            { ...stopped, id: 'job-2', errorCode: 'enrollment_revoked' },
            { ...stopped, id: 'job-3', errorCode: privateTerm },
            { ...stopped, id: 'job-4', status: 'failed', errorCode: 'consent_revoked' },
          ],
        });
      }, locale);
      await userEvent.selectOptions(screen.getByRole('combobox'), 'stopped');
      await screen.findByRole('button', { name: 'job-1' });
      const search = screen.getByRole('searchbox');
      await userEvent.type(search, term);
      expect(screen.getAllByRole('listitem')).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'job-1' })).toBeInTheDocument();
      await userEvent.clear(search);
      await userEvent.type(search, privateTerm);
      expect(screen.queryByRole('listitem')).toBeNull();
      expect(reads).toBe(1);
    },
  );

  it('sorts by UTC calendar days apart, then the selected timestamp and ID, on full lists only', async () => {
    const sample = { ...job, status: 'cancelled', previewReady: false };
    let calls = 0;
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url !== queuePath) throw Error(url);
      calls++;
      return json({
        familyId: 'family',
        jobs: [
          {
            ...sample,
            id: 'recent',
            createdAt: '2026-11-28T00:00:00Z',
            updatedAt: '2026-11-28T23:59:59Z',
          },
          {
            ...sample,
            id: 'older',
            createdAt: '2024-02-28T23:59:59Z',
            updatedAt: '2024-03-01T00:00:00Z',
          },
          {
            ...sample,
            id: 'z',
            createdAt: '2026-11-28T08:59:59.999999+09:00',
            updatedAt: '2026-11-28T09:00:00+09:00',
          },
          {
            ...sample,
            id: 'a',
            createdAt: '2026-11-27T23:59:59.999999Z',
            updatedAt: '2026-11-28T00:00:00Z',
          },
          {
            ...sample,
            id: 'early',
            createdAt: '2026-11-27T01:00:00Z',
            updatedAt: '2026-11-28T01:00:00Z',
          },
        ],
      });
    });
    const option = 'Most UTC days apart first';
    expect(screen.queryByRole('option', { name: option })).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'stopped');
    await screen.findByRole('button', { name: 'recent' });
    await userEvent.selectOptions(
      screen.getByLabelText('Sort by last status update'),
      screen.getByRole('option', { name: option }),
    );
    const rows = () =>
      screen
        .getAllByRole('button', { name: /^(recent|older|z|a|early)$/ })
        .map((el) => el.textContent);
    expect(rows()).toEqual(['older', 'early', 'a', 'z', 'recent']);
    expect(screen.getByText('UTC calendar day gap · 2')).toBeVisible();
    expect(screen.getByText('UTC calendar day gap · 0')).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText('Filter and sort by'), 'createdAt');
    expect(rows()).toEqual(['older', 'a', 'z', 'early', 'recent']);
    await userEvent.selectOptions(
      screen.getByLabelText('Request and last update (UTC)'),
      'different',
    );
    expect(rows()).toEqual(['older', 'a', 'z', 'early']);
    await userEvent.selectOptions(screen.getByLabelText('Sort by request time'), 'newest');
    expect(screen.queryByText(/UTC calendar day gap/)).toBeNull();
    const day = screen.getByLabelText('Request and last update (UTC)');
    expect(within(day).queryByRole('option', { name: /At least 1 UTC/ })).toBeNull();
    await userEvent.selectOptions(
      day,
      within(day).getByRole('option', { name: 'At least 2 UTC days apart' }),
    );
    expect(rows()).toEqual(['older']);
    expect(screen.getByText('UTC calendar day gap · 2')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Requested from (UTC)'), {
      target: { value: '2024-03-01' },
    });
    expect(
      screen.getByText(
        'In this UTC range · Requested 0 · Updated 1 · In both lists 0 · Distinct jobs 1',
      ),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Show jobs by status update' }));
    expect(rows()).toEqual(['older']);
    expect(day).toHaveValue('2');
    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(day).toHaveValue('all');
    expect(rows()).toHaveLength(5);
    expect(calls).toBe(1);
  });

  it('filters by UTC day change before comparing dates, without filtering individual pages', async () => {
    const sample = { ...job, status: 'cancelled', previewReady: false };
    let calls = 0;
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url !== queuePath) throw Error(url);
      calls++;
      return json({
        familyId: 'family',
        jobs: [
          {
            ...sample,
            id: 'same-utc',
            createdAt: '2026-11-27T23:55:00+09:00',
            updatedAt: '2026-11-28T00:05:00+09:00',
          },
          {
            ...sample,
            id: 'crosses',
            createdAt: '2026-11-28T08:59:59.999999+09:00',
            updatedAt: '2026-11-28T09:00:00+09:00',
          },
          {
            ...sample,
            id: 'unchanged',
            createdAt: '2026-11-28T10:00:00Z',
            updatedAt: '2026-11-28T10:00:00Z',
          },
        ],
      });
    });
    const label = 'Request and last update (UTC)';
    expect(screen.queryByLabelText(label)).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'stopped');
    await screen.findByRole('button', { name: 'same-utc' });
    const day = screen.getByLabelText(label);
    const button = (name: string) => screen.queryByRole('button', { name });
    await userEvent.selectOptions(day, 'different');
    expect(button('crosses')).toBeVisible();
    expect(button('same-utc')).toBeNull();
    expect(button('unchanged')).toBeNull();
    expect(screen.getByText('2026-11-28T08:59:59.999999+09:00')).toBeVisible();
    expect(button('Clear all filters')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Updated from (UTC)'), {
      target: { value: '2026-11-28' },
    });
    expect(
      screen.getByText(
        'In this UTC range · Requested 0 · Updated 1 · In both lists 0 · Distinct jobs 1',
      ),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Show jobs by request time' }));
    expect(button('crosses')).toBeNull();
    expect(day).toHaveValue('different');
    await userEvent.selectOptions(day, 'same');
    expect(
      screen.getByText(
        'In this UTC range · Requested 1 · Updated 1 · In both lists 1 · Distinct jobs 1',
      ),
    ).toBeVisible();
    expect(button('unchanged')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(day).toHaveValue('all');
    await userEvent.selectOptions(day, 'same');
    expect(button('same-utc')).toBeVisible();
    expect(button('unchanged')).toBeVisible();
    expect(button('crosses')).toBeNull();
    expect(calls).toBe(1);
  });

  it('jumps only between differences in the current sort order without opening a job', async () => {
    const sample = {
      ...job,
      status: 'cancelled',
      previewReady: false,
      createdAt: '2026-11-27T12:00:00Z',
    };
    const jobs = [
      { ...sample, id: 'early', updatedAt: '2026-11-28T08:00:00Z' },
      {
        ...sample,
        id: 'shared',
        createdAt: '2026-11-28T09:00:00Z',
        updatedAt: '2026-11-28T10:00:00Z',
      },
      { ...sample, id: 'late', updatedAt: '2026-11-28T12:00:00Z' },
    ];
    let calls = 0;
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url !== queuePath) throw Error(url);
      calls++;
      return json({ familyId: 'family', jobs });
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'stopped');
    const button = (name: string) => screen.getByRole('button', { name });
    await screen.findByRole('button', { name: 'late' });
    const from = screen.getByLabelText('Updated from (UTC)');
    fireEvent.change(from, { target: { value: '2026-11-28' } });
    const unique = screen.getByRole('checkbox', {
      name: 'Show only jobs unique to this date list',
    });
    unique.focus();
    await userEvent.keyboard(' ');
    expect(screen.queryByRole('button', { name: 'shared' })).toBeNull();
    expect(button('late')).toBeVisible();
    await userEvent.click(button('Show jobs by request time'));
    expect(unique).toBeChecked();
    expect(screen.getByText('All matching jobs also appear in the other date list.')).toBeVisible();
    await userEvent.click(button('Jump to update-only jobs (2)'));
    expect(button('late')).toHaveFocus();
    expect(unique).toBeChecked();
    await userEvent.click(unique);
    expect(button('shared')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /Continue with (request|update)-only/ }),
    ).toBeNull();
    const first = button('Jump to jobs only in this list (2)');
    first.focus();
    await userEvent.keyboard('{Enter}');
    expect(button('late')).toHaveFocus();
    expect(button('late')).toHaveAccessibleDescription(
      'Only in status update results Requested before the first UTC day.',
    );
    await userEvent.keyboard('{Tab}{Enter}');
    expect(button('early')).toHaveFocus();
    await userEvent.keyboard('{Tab}{Enter}');
    expect(first).toHaveFocus();
    await userEvent.selectOptions(screen.getByLabelText('Sort by last status update'), 'oldest');
    await userEvent.click(first);
    expect(button('early')).toHaveFocus();
    await userEvent.click(button('Show jobs by request time'));
    expect(screen.queryByText(/only in this list/)).toBeNull();
    expect(button('shared')).not.toHaveAttribute('aria-describedby');
    const across = button('Jump to update-only jobs (2)');
    across.focus();
    await userEvent.keyboard('{Enter}');
    expect(button('early')).toHaveFocus();
    expect(screen.queryByText(/Jump to request-only/)).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Sort by last status update'), 'newest');
    await userEvent.click(button('Show jobs by request time'));
    await userEvent.click(button('Jump to update-only jobs (2)'));
    expect(button('late')).toHaveFocus();
    await userEvent.click(unique);
    fireEvent.change(from, { target: { value: '' } });
    expect(button('shared')).toBeVisible();
    expect(screen.queryByText(/only in this list/)).toBeNull();
    fireEvent.change(from, { target: { value: '2026-11-28' } });
    expect(
      screen.getByRole('checkbox', { name: 'Show only jobs unique to this date list' }),
    ).not.toBeChecked();
    fireEvent.change(from, { target: { value: '' } });
    expect(button('late')).not.toHaveAttribute('aria-describedby');
    expect(calls).toBe(1);
  });

  it('previews both lists including intervening jobs and refreshes counts after a filter edit', async () => {
    const sample = { ...job, status: 'cancelled', previewReady: false };
    const jobs = [
      { ...sample, id: 'keep-a', createdAt: '2026-11-23T03:00:00Z' },
      { ...sample, id: 'keep-b', createdAt: '2026-11-26T03:00:00Z' },
      {
        ...sample,
        id: 'middle',
        createdAt: '2026-11-25T01:00:00Z',
        updatedAt: '2026-11-25T04:00:00Z',
      },
      {
        ...sample,
        id: 'request',
        createdAt: '2026-11-25T02:00:00Z',
        updatedAt: '2026-11-30T04:00:00Z',
      },
    ];
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url !== queuePath) throw Error(url);
      return json({ familyId: 'family', jobs });
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'stopped');
    await screen.findByRole('button', { name: 'middle' });
    for (const name of ['Updated from (UTC)', 'Updated through (UTC)'])
      fireEvent.change(screen.getByLabelText(name), { target: { value: '2026-11-28' } });
    const name = 'Include 2 earlier request days · UTC start 2026-11-23';
    const expand = () => screen.getByRole('button', { name });
    expect(expand()).toHaveAccessibleDescription(
      'After expanding · Requested 4 · Updated 3 · In both lists 3 · Distinct jobs 4',
    );
    expect(screen.queryByRole('button', { name: 'middle' })).toBeNull();
    const filter = screen.getByRole('searchbox');
    await userEvent.type(filter, 'keep-');
    expect(expand()).toHaveAccessibleDescription(
      'After expanding · Requested 2 · Updated 2 · In both lists 2 · Distinct jobs 2',
    );
    await userEvent.clear(filter);
    await userEvent.click(expand());
    expect(
      screen.getByText(
        'In this UTC range · Requested 4 · Updated 3 · In both lists 3 · Distinct jobs 4',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'middle' })).toBeVisible();
    expect(screen.queryByText(/After expanding/)).toBeNull();
  });

  it('combines distinct visible UTC days once, preserving the original boundaries and ignoring other guardians', async () => {
    const sample = { ...job, status: 'cancelled', previewReady: false };
    const jobs = [
      { ...sample, id: 'one', createdAt: '2026-11-27T00:01:00+09:00' },
      { ...sample, id: 'two', createdAt: '2026-11-27T03:00:00Z' },
      { ...sample, id: 'same-day', createdAt: '2026-11-26T07:15:00Z' },
      {
        ...sample,
        id: 'excluded',
        requestedByGuardianId: 'other',
        createdAt: '2026-11-20T00:00:00Z',
      },
      { ...sample, id: 'later', updatedAt: '2026-11-29T21:15:00-05:00' },
      { ...sample, id: 'last', updatedAt: '2026-11-29T05:00:00Z' },
    ];
    let calls = 0;
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url !== queuePath) throw Error(url);
      calls++;
      return json({ familyId: 'family', jobs });
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'stopped');
    await screen.findByRole('button', { name: 'one' });
    await userEvent.selectOptions(
      screen.getByLabelText('Exact requesting guardian ID'),
      'guardian',
    );
    for (const name of ['Updated from (UTC)', 'Updated through (UTC)'])
      fireEvent.change(screen.getByLabelText(name), { target: { value: '2026-11-28' } });
    const button = (name: string) => screen.getByRole('button', { name });
    const both = 'Expand both UTC dates · 2026-11-26 – 2026-11-30';
    expect(button(both)).toHaveAccessibleDescription(
      'After expanding · Requested 5 · Updated 5 · In both lists 5 · Distinct jobs 5',
    );
    button(both).focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByLabelText('Filter and sort by')).toHaveFocus();
    expect(screen.getByLabelText('Updated from (UTC)')).toHaveValue('2026-11-26');
    expect(screen.getByLabelText('Updated through (UTC)')).toHaveValue('2026-11-30');
    expect(screen.getAllByText('In both lists')).toHaveLength(5);
    expect(screen.queryByRole('button', { name: both })).toBeNull();
    expect(screen.queryByRole('button', { name: 'excluded' })).toBeNull();
    await userEvent.click(button('Show jobs by request time'));
    await userEvent.click(button('Restore original UTC dates · 2026-11-28 – 2026-11-28'));
    expect(button(both)).toBeVisible();
    await userEvent.click(button('Show jobs by status update'));
    const earlier = 'Include 2 earlier request days · UTC start 2026-11-26';
    button(earlier).focus();
    expect(button(earlier)).toHaveAccessibleDescription(
      'After expanding · Requested 5 · Updated 3 · In both lists 3 · Distinct jobs 5',
    );
    await userEvent.keyboard('{Enter}');
    expect(screen.getByLabelText('Filter and sort by')).toHaveFocus();
    expect(screen.getByLabelText('Updated from (UTC)')).toHaveValue('2026-11-26');
    expect(screen.getByLabelText('Updated through (UTC)')).toHaveValue('2026-11-28');
    expect(screen.queryByRole('button', { name: earlier })).toBeNull();
    expect(screen.getAllByText('In both lists')).toHaveLength(3);
    await userEvent.click(button('Show jobs by request time'));
    expect(screen.queryByRole('button', { name: /Expand both UTC dates/ })).toBeNull();
    const later = button('Include 2 later update days · UTC end 2026-11-30');
    expect(later).toHaveAccessibleDescription(
      'After expanding · Requested 5 · Updated 5 · In both lists 5 · Distinct jobs 5',
    );
    await userEvent.click(later);
    expect(screen.getByLabelText('Requested from (UTC)')).toHaveValue('2026-11-26');
    expect(screen.getByLabelText('Requested through (UTC)')).toHaveValue('2026-11-30');
    expect(screen.getAllByText('In both lists')).toHaveLength(5);
    expect(screen.queryByRole('button', { name: 'excluded' })).toBeNull();
    const restore = button('Restore original UTC dates · 2026-11-28 – 2026-11-28');
    expect(restore).toHaveAccessibleDescription(
      'After restoring · Requested 2 · Updated 3 · In both lists 0 · Distinct jobs 5',
    );
    await userEvent.click(restore);
    expect(screen.queryByText(/After restoring/)).toBeNull();
    expect(
      screen.getByText(
        'In this UTC range · Requested 2 · Updated 3 · In both lists 0 · Distinct jobs 5',
      ),
    ).toBeVisible();
    expect(screen.getByLabelText('Requested from (UTC)')).toHaveValue('2026-11-28');
    expect(screen.getByLabelText('Requested through (UTC)')).toHaveValue('2026-11-28');
    expect(calls).toBe(1);
  });

  it('restores an open UTC range and forgets the shortcut after manual changes or a reset', async () => {
    const early = {
      ...job,
      id: 'early',
      status: 'cancelled',
      previewReady: false,
      createdAt: '2026-11-27T01:00:00Z',
    };
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url !== queuePath) throw Error(url);
      return json({ familyId: 'family', jobs: [early] });
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'stopped');
    await screen.findByRole('button', { name: 'early' });
    const start = screen.getByLabelText('Updated from (UTC)');
    const end = screen.getByLabelText('Updated through (UTC)');
    const restore = () => screen.queryByRole('button', { name: /Restore original UTC/ });
    const widen = () =>
      userEvent.click(screen.getByRole('button', { name: /Include request day/ }));
    const setStart = () => fireEvent.change(start, { target: { value: '2026-11-28' } });
    setStart();
    await widen();
    expect(restore()).toHaveTextContent('Restore original UTC start · 2026-11-28');
    expect(restore()).toHaveAccessibleDescription(
      'After restoring · Requested 0 · Updated 1 · In both lists 0 · Distinct jobs 1',
    );
    const search = screen.getByRole('searchbox');
    await userEvent.type(search, 'missing');
    expect(restore()).toHaveAccessibleDescription(
      'After restoring · Requested 0 · Updated 0 · In both lists 0 · Distinct jobs 0',
    );
    await userEvent.clear(search);
    expect(restore()).toHaveAccessibleDescription(
      'After restoring · Requested 0 · Updated 1 · In both lists 0 · Distinct jobs 1',
    );
    await userEvent.click(restore()!);
    expect(start).toHaveValue('2026-11-28');
    expect(end).toHaveValue('');
    await widen();
    fireEvent.change(end, { target: { value: '2026-11-30' } });
    expect(restore()).toBeNull();
    setStart();
    await widen();
    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    setStart();
    expect(restore()).toBeNull();
  });

  it('widens one UTC boundary to the other job day without changing the list or opening a job', async () => {
    const sample = { ...job, status: 'cancelled', previewReady: false };
    const jobs = [
      { ...sample, id: 'early', createdAt: '2026-11-28T00:01:00+09:00' },
      { ...sample, id: 'late', updatedAt: '2026-11-28T21:15:00-05:00' },
      { ...sample, id: 'different', requestedByGuardianId: 'other' },
    ];
    let calls = 0;
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url !== queuePath) throw Error(url);
      calls++;
      return json({ familyId: 'family', jobs });
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'stopped');
    await screen.findByRole('button', { name: 'early' });
    await userEvent.selectOptions(
      screen.getByLabelText('Exact requesting guardian ID'),
      'guardian',
    );
    const button = (name: string) => screen.getByRole('button', { name });
    for (const field of ['Updated from (UTC)', 'Updated through (UTC)'])
      fireEvent.change(screen.getByLabelText(field), { target: { value: '2026-11-28' } });
    const extend = 'Include request day (UTC) · 2026-11-27 · early';
    const preview = button('Preview counts · 2026-11-27 · early');
    expect(preview).toHaveAttribute('aria-expanded', 'false');
    expect(button(extend)).not.toHaveAttribute('aria-describedby');
    preview.focus();
    await userEvent.keyboard('{Enter}');
    expect(preview).toHaveFocus();
    expect(preview).toHaveAttribute('aria-expanded', 'true');
    expect(button(extend)).toHaveAccessibleDescription(
      'After expanding · Requested 2 · Updated 1 · In both lists 1 · Distinct jobs 2',
    );
    expect(screen.getByLabelText('Updated from (UTC)')).toHaveValue('2026-11-28');
    await userEvent.type(screen.getByRole('searchbox'), 'early');
    expect(button(extend)).toHaveAccessibleDescription(
      'After expanding · Requested 1 · Updated 1 · In both lists 1 · Distinct jobs 1',
    );
    await userEvent.clear(screen.getByRole('searchbox'));
    await userEvent.click(preview);
    expect(button(extend)).not.toHaveAttribute('aria-describedby');
    button(extend).focus();
    await userEvent.keyboard('{Enter}');
    expect(button('early')).toHaveFocus();
    expect(screen.getByLabelText('Updated from (UTC)')).toHaveValue('2026-11-27');
    expect(screen.getByLabelText('Updated through (UTC)')).toHaveValue('2026-11-28');
    expect(screen.queryByRole('button', { name: extend })).toBeNull();
    await userEvent.click(button('Show jobs by request time'));
    const later = button('Include update day (UTC) · 2026-11-29 · late');
    await userEvent.click(button('Preview counts · 2026-11-29 · late'));
    expect(later).toHaveAccessibleDescription(
      'After expanding · Requested 2 · Updated 2 · In both lists 2 · Distinct jobs 2',
    );
    await userEvent.click(later);
    expect(screen.queryByRole('button', { name: /Preview counts/ })).toBeNull();
    expect(button('late')).toHaveFocus();
    expect(screen.getByLabelText('Requested from (UTC)')).toHaveValue('2026-11-27');
    expect(screen.getByLabelText('Requested through (UTC)')).toHaveValue('2026-11-29');
    expect(screen.getByLabelText('Exact requesting guardian ID')).toHaveValue('guardian');
    expect(screen.queryByRole('button', { name: 'different' })).toBeNull();
    expect(screen.getAllByText('In both lists')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Include (request|update) day/ })).toBeNull();
    const restore = 'Restore original UTC dates · 2026-11-28 – 2026-11-28';
    button(restore).focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByLabelText('Filter and sort by')).toHaveFocus();
    expect(screen.getByLabelText('Requested from (UTC)')).toHaveValue('2026-11-28');
    expect(screen.getByLabelText('Requested through (UTC)')).toHaveValue('2026-11-28');
    expect(screen.getByLabelText('Exact requesting guardian ID')).toHaveValue('guardian');
    expect(screen.queryByRole('button', { name: 'early' })).toBeNull();
    expect(screen.queryByRole('button', { name: restore })).toBeNull();
    expect(button('Include update day (UTC) · 2026-11-29 · late')).toBeVisible();
    expect(calls).toBe(1);
  });

  it('distinguishes equal date counts with different jobs after reason and requester filters', async () => {
    const sample = {
      ...job,
      status: 'cancelled',
      previewReady: false,
      errorCode: 'consent_revoked',
    };
    const before = '2026-11-27T23:59:59Z';
    const after = '2026-11-29T09:00:00+09:00';
    let calls = 0;
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url !== queuePath) throw Error(url);
      calls++;
      return json({
        familyId: 'family',
        jobs: [
          { ...sample, id: 'request-only', updatedAt: after },
          { ...sample, id: 'update-only', createdAt: before },
          { ...sample, id: 'shared' },
          { ...sample, id: 'other-parent', requestedByGuardianId: 'other' },
          { ...sample, id: 'other-reason', errorCode: 'enrollment_revoked' },
        ],
      });
    });
    const choose = (name: string, value: string) =>
      userEvent.selectOptions(screen.getByLabelText(name), value);
    await choose('Show jobs', 'stopped');
    await screen.findByRole('button', { name: 'shared' });
    await choose('Conversion outcome', 'cancelled');
    await choose('Filter cancellations by reason', 'consent_revoked');
    await choose('Exact requesting guardian ID', 'guardian');
    expect(screen.queryByText(/In this UTC range/)).toBeNull();
    const change = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    change('Updated from (UTC)', '2026-11-28');
    expect(
      screen.getByText(
        'In this UTC range · Requested 2 · Updated 3 · In both lists 2 · Distinct jobs 3',
      ),
    ).toBeVisible();
    change('Updated through (UTC)', '2026-11-28');
    const summary =
      'In this UTC range · Requested 2 · Updated 2 · In both lists 1 · Distinct jobs 3';
    expect(screen.getByText(summary)).toBeVisible();
    const row = (name: string) => within(screen.getByRole('button', { name }).closest('li')!);
    expect(row('shared').getByText('In both lists')).toBeVisible();
    expect(row('update-only').getByText('Only in status update results')).toBeVisible();
    expect(row('update-only').getByText(before)).toHaveAttribute('datetime', before);
    expect(screen.queryByRole('button', { name: 'request-only' })).toBeNull();
    expect(row('update-only').queryByRole('button', { name: /Find in/ })).toBeNull();
    row('shared').getByRole('button', { name: 'Find in request list · shared' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'shared' })).toHaveFocus();
    expect(screen.getByLabelText('Requested through (UTC)')).toHaveValue('2026-11-28');
    expect(screen.getByText(summary)).toBeVisible();
    row('shared').getByRole('button', { name: 'Find in update list · shared' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'shared' })).toHaveFocus();
    expect(screen.getByLabelText('Updated from (UTC)')).toHaveValue('2026-11-28');
    const switchDates = screen.getByRole('button', { name: 'Show jobs by request time' });
    switchDates.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Show jobs by status update' })).toHaveFocus();
    expect(screen.getByText(summary)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'update-only' })).toBeNull();
    expect(row('shared').getByText('In both lists')).toBeVisible();
    expect(row('request-only').getByText('Only in request results')).toBeVisible();
    expect(row('request-only').getByText(after)).toHaveAttribute('datetime', after);
    expect(screen.getByRole('button', { name: 'request-only' })).toHaveAccessibleDescription(
      'Only in request results Updated after the last UTC day.',
    );
    expect(row('shared').queryByText(/UTC day/)).toBeNull();
    expect(row('shared').queryByRole('button', { name: /Continue with/ })).toBeNull();
    const forward = row('request-only').getByRole('button', {
      name: 'Continue with update-only jobs (1)',
    });
    forward.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'update-only' })).toHaveFocus();
    expect(screen.getByText(summary)).toBeVisible();
    const unique = screen.getByRole('checkbox', {
      name: 'Show only jobs unique to this date list',
    });
    await userEvent.click(unique);
    row('update-only').getByRole('button', { name: 'Continue with request-only jobs (1)' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'request-only' })).toHaveFocus();
    expect(unique).toBeChecked();
    expect(screen.queryByRole('button', { name: 'shared' })).toBeNull();
    await userEvent.click(unique);
    await userEvent.click(screen.getByRole('button', { name: 'Jump to update-only jobs (1)' }));
    expect(screen.getByRole('button', { name: 'update-only' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Jump to request-only jobs (1)' }));
    expect(screen.getByRole('button', { name: 'request-only' })).toHaveFocus();
    expect(screen.getByText(summary)).toBeVisible();
    expect(screen.getByLabelText('Requested from (UTC)')).toHaveValue('2026-11-28');
    change('Requested through (UTC)', '2026-11-27');
    expect(screen.queryByText(/In this UTC range/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show jobs by status update' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(screen.queryByText(/In this UTC range/)).toBeNull();
    expect(screen.queryByText('In both lists')).toBeNull();
    expect(screen.queryByText('Only in request results')).toBeNull();
    expect(row('request-only').queryByText(after)).toBeNull();
    expect(calls).toBe(1);
  });

  it('reloads both histories for an exact pair, retaining dates and requester but clearing decision-specific filters', async () => {
    const stop = {
      ...job,
      id: 'stop',
      status: 'cancelled',
      errorCode: 'consent_revoked',
      previewReady: false,
    };
    const yes = { ...job, id: 'decision', status: 'approved', previewReady: false };
    let reads = 0;
    mount(async (url, init) => {
      expect(init?.method).toBe('GET');
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url !== queuePath) throw Error(url);
      reads++;
      return json({
        familyId: 'family',
        jobs: [
          ...(reads === 1 ? [stop] : []),
          yes,
          { ...yes, id: 'wrong-day', updatedAt: '2026-11-29T00:00:00Z' },
          { ...yes, id: 'wrong-parent', requestedByGuardianId: 'guardian-2' },
          { ...yes, id: 'wrong-source', sourceRef: 'library:sample2' },
          { ...yes, id: 'wrong-target', targetEnrollmentId: 'enrollment-10' },
        ],
      });
    });
    const choose = (name: string, value: string) =>
      userEvent.selectOptions(screen.getByLabelText(name), value);
    await choose('Show jobs', 'stopped');
    await screen.findByRole('button', { name: 'stop' });
    await choose('Exact source reference', job.sourceRef);
    expect(screen.queryByRole('button', { name: /for this pair/ })).toBeNull();
    await choose('Exact enrollment ID', job.targetEnrollmentId);
    await choose('Exact requesting guardian ID', 'guardian');
    await choose('Sort by last status update', 'oldest');
    fireEvent.change(screen.getByLabelText('Updated through (UTC)'), {
      target: { value: '2026-11-28' },
    });
    await choose('Conversion outcome', 'cancelled');
    await choose('Filter cancellations by reason', 'consent_revoked');
    await userEvent.type(screen.getByRole('searchbox'), 'stop');
    await userEvent.click(
      screen.getByRole('button', { name: 'Check past decisions for this pair' }),
    );
    await screen.findByRole('button', { name: 'decision' });
    expect(screen.getByLabelText('Show jobs')).toHaveFocus();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByLabelText('Review decision')).toHaveValue('all');
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByLabelText('Sort by last status update')).toHaveValue('oldest');
    await choose('Review decision', 'approved');
    await userEvent.click(
      screen.getByRole('button', { name: 'Check stopped conversions for this pair' }),
    );
    await screen.findByText('No jobs match this search and outcome.');
    expect(screen.getByLabelText('Conversion outcome')).toHaveValue('all');
    expect(screen.getByLabelText('Exact enrollment ID')).toHaveValue(job.targetEnrollmentId);
    expect(screen.getByLabelText('Exact source reference')).toHaveValue(job.sourceRef);
    expect(screen.getByLabelText('Exact requesting guardian ID')).toHaveValue('guardian');
    await userEvent.click(screen.getByRole('button', { name: 'Clear only source and enrollment' }));
    expect(screen.getByRole('searchbox')).toHaveFocus();
    // No stopped jobs remain, so the cleared selectors have no options.
    expect(screen.queryByLabelText('Exact enrollment ID')).toBeNull();
    expect(screen.queryByLabelText('Exact source reference')).toBeNull();
    expect(screen.getByLabelText('Exact requesting guardian ID')).toHaveValue('guardian');
    expect(screen.getByLabelText('Sort by last status update')).toHaveValue('oldest');
    expect(screen.getByLabelText('Updated through (UTC)')).toHaveValue('2026-11-28');
    expect(reads).toBe(3);
  });

  it.each(['en', 'ja'] as const)(
    'compares only mixed decisions for an exact pair in the filtered family list (%s)',
    async (locale) => {
      const en = locale === 'en';
      const yes = { ...job, previewReady: false, status: 'approved' };
      const no = { ...yes, status: 'rejected' };
      const jobs = [
        { ...yes, id: 'a' },
        { ...no, id: 'b' },
        { ...yes, id: 'extra', requestedByGuardianId: 'guardian-2' },
        { ...no, id: 'other-source', sourceRef: job.sourceRef + '2' },
        { ...no, id: 'other-enrollment', targetEnrollmentId: 'enrollment-10' },
        { ...yes, id: 'missing', sourceRef: null },
        { ...no, id: 'missing-too', sourceRef: null },
      ];
      let reads = 0;
      mount(async (url, init) => {
        expect(init?.method).toBe('GET');
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url !== queuePath) throw Error(url);
        reads++;
        return json({ familyId: 'family', jobs });
      }, locale);
      await userEvent.selectOptions(screen.getByRole('combobox'), 'decided');
      await screen.findByRole('button', { name: 'a' });
      const compare = (n: number) =>
        screen.getByRole('button', {
          name: en
            ? `Compare decisions for this source and enrollment (${n} approved, 1 rejected) · a`
            : `同じ参照元・登録IDの判断を比較（承認${n}件、却下1件） · a`,
        });
      const buttons = () =>
        screen.queryAllByRole('button', { name: /Compare decisions|判断を比較/ });
      expect(buttons()).toHaveLength(3);
      expect(compare(2)).toBeVisible();
      const decision = screen.getByLabelText(en ? 'Review decision' : '審査結果');
      await userEvent.selectOptions(decision, 'approved');
      expect(buttons()).toHaveLength(0);
      await userEvent.selectOptions(decision, 'all');
      await userEvent.selectOptions(
        screen.getByLabelText(
          en ? 'Exact requesting guardian ID' : '依頼した保護者のID（完全一致）',
        ),
        'guardian',
      );
      expect(buttons()).toHaveLength(2);
      await userEvent.click(compare(1));
      expect(document.activeElement?.tagName).toBe('H3');
      expect(buttons()).toHaveLength(0);
      expect(screen.getAllByRole('listitem')).toHaveLength(2);
      expect(screen.getByRole('button', { name: 'b' })).toBeVisible();
      await userEvent.selectOptions(decision, 'rejected');
      await userEvent.type(screen.getByRole('searchbox'), 'library:sample');
      const label = en ? 'Clear only source and enrollment' : '参照元と登録IDのみ解除';
      await userEvent.click(screen.getByRole('button', { name: label }));
      expect(screen.getByRole('searchbox')).toHaveFocus();
      expect(screen.getByRole('searchbox')).toHaveValue('library:sample');
      expect(decision).toHaveValue('rejected');
      expect(screen.getAllByRole('listitem')).toHaveLength(3);
      expect(screen.queryByRole('button', { name: label })).toBeNull();
      await userEvent.click(
        screen.getByRole('button', { name: en ? 'Clear all filters' : '絞り込みをすべて解除' }),
      );
      expect(compare(2)).toBeVisible();
      expect(reads).toBe(1);
    },
  );

  it.each(['en', 'ja'] as const)(
    'compares repeated stopped jobs within both exact identifiers (%s)',
    async (locale) => {
      const en = locale === 'en';
      const stopped = {
        ...job,
        status: 'cancelled',
        previewReady: false,
        errorCode: 'consent_revoked',
      };
      const jobs = [
        { ...stopped, id: 'first' },
        { ...stopped, id: 'second' },
        { ...stopped, id: 'failed', status: 'failed', errorCode: 'stub_failed' },
        { ...stopped, id: 'other-source', sourceRef: 'library:sample2' },
        { ...stopped, id: 'other-enrollment', targetEnrollmentId: 'enrollment-10' },
        { ...stopped, id: 'missing-ref', sourceRef: null },
        { ...stopped, id: 'also-missing', sourceRef: null },
        { ...stopped, id: 'other-requester', requestedByGuardianId: 'guardian-2' },
      ];
      let calls = 0;
      mount(async (url, init) => {
        expect(init?.method).toBe('GET');
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url !== queuePath) throw Error(url);
        calls++;
        return json({ familyId: 'family', jobs });
      }, locale);
      await userEvent.selectOptions(screen.getByRole('combobox'), 'stopped');
      await screen.findByRole('button', { name: 'first' });
      const compare = (n: number) =>
        screen.getByRole('button', {
          name: en
            ? `Compare stops for this source and enrollment (${n}) · first`
            : `同じ参照元・登録IDの失敗と取り消しを比較（${n}件） · first`,
        });
      const all = () =>
        screen.queryAllByRole('button', { name: /Compare stops|失敗と取り消しを比較/ });
      expect(all()).toHaveLength(4);
      expect(compare(4)).toBeVisible();
      await userEvent.selectOptions(
        screen.getByLabelText(en ? 'Conversion outcome' : '変換の結果'),
        'cancelled',
      );
      expect(compare(3)).toBeVisible();
      await userEvent.selectOptions(
        screen.getByLabelText(
          en ? 'Exact requesting guardian ID' : '依頼した保護者のID（完全一致）',
        ),
        'guardian',
      );
      await userEvent.click(compare(2));
      expect(document.activeElement?.tagName).toBe('H3');
      expect(screen.getAllByRole('listitem')).toHaveLength(2);
      expect(all()).toHaveLength(0);
      expect(screen.getByLabelText(en ? 'Exact source reference' : '参照先の完全一致')).toHaveValue(
        job.sourceRef,
      );
      expect(
        screen.getByLabelText(en ? 'Exact enrollment ID' : '対象の登録ID（完全一致）'),
      ).toHaveValue(job.targetEnrollmentId);
      await userEvent.click(
        screen.getByRole('button', { name: en ? 'Clear all filters' : '絞り込みをすべて解除' }),
      );
      expect(compare(4)).toBeVisible();
      expect(calls).toBe(1);
    },
  );

  it.each(['en', 'ja'] as const)(
    'filters exact cancellation reasons within the other history filters (%s)',
    async (locale) => {
      const en = locale === 'en';
      const stopped = { ...job, status: 'cancelled', previewReady: false };
      const list = [
        'requester_cancelled',
        'consent_revoked',
        'enrollment_revoked',
        'enrollment_deletion_requested',
        'private diagnostic',
        'constructor',
        null,
      ].map((errorCode, i) => ({
        ...stopped,
        id: 'stop-' + i,
        errorCode,
        targetEnrollmentId: i === 5 ? 'sibling' : 'enrollment-1',
      }));
      let reads = 0;
      mount(async (url, init) => {
        expect(init?.method).toBe('GET');
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath + '/stop-2') return json(list[2]);
        if (url !== queuePath) throw Error(url);
        reads++;
        return json({
          familyId: 'family',
          jobs: [
            ...list,
            { ...list[0], id: 'failed', status: 'failed', errorCode: 'consent_revoked' },
          ],
        });
      }, locale);
      await userEvent.selectOptions(screen.getByRole('combobox'), 'stopped');
      await screen.findByRole('button', { name: 'stop-2' });
      const outcome = () => screen.getByLabelText(en ? 'Conversion outcome' : '変換の結果');
      const reason = () =>
        screen.getByLabelText(en ? 'Filter cancellations by reason' : '取り消し理由で絞り込む');
      await userEvent.selectOptions(outcome(), 'cancelled');
      expect(
        [...reason().querySelectorAll('option')].map((o) => o.textContent?.match(/\(\d+\)$/)?.[0]),
      ).toEqual(['(7)', '(1)', '(1)', '(1)', '(1)', '(3)']);
      await userEvent.selectOptions(reason(), 'unknown');
      expect(screen.getAllByRole('listitem')).toHaveLength(3);
      expect(document.body.textContent).not.toMatch(/private diagnostic|constructor/);
      await userEvent.selectOptions(
        screen.getByLabelText(en ? 'Exact enrollment ID' : '対象の登録ID（完全一致）'),
        'enrollment-1',
      );
      expect(screen.getAllByRole('listitem')).toHaveLength(2);
      expect(reason().querySelector('option[value=unknown]')).toHaveTextContent('(2)');
      for (const [i, item] of list.slice(0, 4).entries()) {
        await userEvent.selectOptions(reason(), item.errorCode!);
        expect(screen.getAllByRole('listitem')).toHaveLength(1);
        expect(screen.getByRole('button', { name: 'stop-' + i })).toBeVisible();
      }
      expect(reads).toBe(1);
      await userEvent.selectOptions(reason(), 'enrollment_revoked');
      await userEvent.click(screen.getByRole('button', { name: 'stop-2' }));
      await userEvent.click(
        await screen.findByRole('button', {
          name: en ? 'Back to stopped conversions' : '失敗・取り消しになった変換の一覧に戻る',
        }),
      );
      await screen.findByRole('button', { name: 'stop-2' });
      expect(reason()).toHaveValue('enrollment_revoked');
      expect(screen.getAllByRole('listitem')).toHaveLength(1);
      await userEvent.selectOptions(outcome(), 'failed');
      expect(screen.getByRole('button', { name: 'failed' })).toBeVisible();
      await userEvent.selectOptions(outcome(), 'cancelled');
      expect(reason()).toHaveValue('all');
      await userEvent.selectOptions(reason(), 'consent_revoked');
      await userEvent.click(
        screen.getByRole('button', { name: en ? 'Clear all filters' : '絞り込みをすべて解除' }),
      );
      expect(screen.getAllByRole('listitem')).toHaveLength(8);
      expect(reads).toBe(2);
    },
  );

  it.each([
    ['consent_revoked', 'Consent was withdrawn.'],
    ['enrollment_revoked', 'The enrollment was revoked.'],
    ['enrollment_deletion_requested', 'Enrollment deletion was requested.'],
  ])('inspects a cancelled conversion and its recorded cause (%s)', async (errorCode, reason) => {
    const stopped = { ...job, status: 'cancelled', previewReady: false, errorCode };
    const failed = {
      ...stopped,
      id: 'failed-job',
      status: 'failed',
      errorCode: 'private diagnostic',
    };
    const requests: string[] = [];
    mount(async (url, init) => {
      requests.push(init?.method + ' ' + url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath)
        return json({
          familyId: 'family',
          jobs: [
            stopped,
            failed,
            { ...stopped, id: 'other-cancelled', errorCode: 'unknown cancellation detail' },
            { ...failed, kind: 'ingest', id: 'ingest' },
            { ...job, id: 'pending' },
          ],
        });
      if (url === queuePath + '/job%2Fa') return json(stopped);
      if (url === queuePath + '/failed-job') return json(failed);
      if (url.endsWith('/activity'))
        return json({
          familyId: 'family',
          jobId: job.id,
          events: [{ id: 'event-1', kind: 'convert_queued', at: job.createdAt }],
        });
      throw Error(url);
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'stopped');
    const stoppedButton = await screen.findByRole('button', { name: job.id });
    expect(within(stoppedButton.closest('li')!).getByText(reason)).toBeInTheDocument();
    expect(screen.queryByText(failed.errorCode)).toBeNull();
    expect(screen.queryByText('unknown cancellation detail')).toBeNull();
    await userEvent.click(stoppedButton);
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByText(job.updatedAt)).toHaveAttribute('datetime', job.updatedAt);
    await userEvent.click(screen.getByRole('button', { name: 'Show job activity' }));
    await screen.findByText(/event-1/);
    await userEvent.click(screen.getByRole('button', { name: 'Back to stopped conversions' }));
    await screen.findByRole('button', { name: job.id });
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: failed.id }));
    await screen.findByText('Failed');
    expect(screen.queryByText(failed.errorCode)).toBeNull();
    expect(requests.every((path) => path.startsWith('GET ') && !path.endsWith('/preview'))).toBe(
      true,
    );
  });

  it.each([
    ['decided', 'Review decision', 'approved', 'Back to past decisions', false],
    ['decided', 'Review decision', 'approved', 'Back to past decisions', true],
    ['stopped', 'Conversion outcome', 'cancelled', 'Back to stopped conversions', false],
  ] as const)(
    'restores focus only for the original history filter (case %#)',
    async (view, label, status, back, changed) => {
      const past = { ...job, status, previewReady: false };
      let reads = 0;
      mount(async (url) => {
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath)
          return ++reads === 2 ? json({}, 503) : json({ familyId: 'family', jobs: [past] });
        if (url === queuePath + '/job%2Fa') return json(past);
        throw Error(url);
      });
      await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
      await userEvent.selectOptions(screen.getByLabelText(label), status);
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      await userEvent.click(await screen.findByRole('button', { name: back }));
      await screen.findByRole('alert');
      if (changed) await userEvent.selectOptions(screen.getByLabelText(label), 'all');
      await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
      const row = await screen.findByRole('button', { name: job.id });
      expect(changed ? screen.getByLabelText('Show jobs') : row).toHaveFocus();
      expect(screen.getByLabelText(label)).toHaveValue(changed ? 'all' : status);
    },
  );

  it.each([
    ['decided', 'approved', 'rejected', 'Review decision', 'Back to past decisions'],
    ['stopped', 'failed', 'cancelled', 'Conversion outcome', 'Back to stopped conversions'],
  ] as const)(
    'finds a %s job by ID, source or enrollment within its selected outcome',
    async (view, first, second, label, back) => {
      const rows = [
        {
          ...job,
          status: first,
          previewReady: false,
          id: 'lesson-A',
          sourceRef: 'source:ABC',
          targetEnrollmentId: 'guardian:enr-R7',
        },
        {
          ...job,
          status: second,
          previewReady: false,
          id: 'lesson-B',
          sourceRef: 'source:ABC',
          targetEnrollmentId: 'guardian:enr-R7',
        },
        {
          ...job,
          status: first,
          previewReady: false,
          id: 'lesson-C',
          sourceRef: null,
          targetEnrollmentId: null,
        },
      ];
      let reads = 0;
      mount(async (url) => {
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) {
          reads++;
          return json({ familyId: 'family', jobs: rows });
        }
        if (url === queuePath + '/lesson-A') return json(rows[0]);
        throw Error('Unexpected read ' + url);
      });
      await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
      await screen.findByRole('button', { name: 'lesson-C' });
      const search = () =>
        screen.getByRole('searchbox', {
          name:
            view === 'stopped'
              ? 'Job ID, source reference, enrollment ID or cancellation reason'
              : 'Job ID, source reference or enrollment ID',
        });
      await userEvent.type(search(), ' ABC ');
      expect(screen.queryByRole('button', { name: 'lesson-C' })).toBeNull();
      await userEvent.selectOptions(screen.getByLabelText(label), first);
      expect(screen.queryByRole('button', { name: 'lesson-B' })).toBeNull();
      expect(reads).toBe(1);
      await userEvent.clear(search());
      await userEvent.type(search(), ' enr-R7 ');
      expect(screen.getByRole('button', { name: 'lesson-A' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'lesson-B' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'lesson-C' })).toBeNull();
      expect(reads).toBe(1);
      await userEvent.click(screen.getByRole('button', { name: 'lesson-A' }));
      await userEvent.click(await screen.findByRole('button', { name: back }));
      expect(await screen.findByRole('button', { name: 'lesson-A' })).toHaveFocus();
      expect(search()).toHaveValue(' enr-R7 ');
      await userEvent.clear(search());
      await userEvent.type(search(), 'lesson-C');
      expect(screen.getByRole('button', { name: 'lesson-C' })).toBeInTheDocument();
      await userEvent.type(search(), '-missing');
      expect(screen.getByRole('status')).toHaveTextContent('No jobs match this search');
      await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'pending');
      expect(screen.queryByRole('searchbox')).toBeNull();
      await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
      expect(search()).toHaveValue('');
    },
  );

  it.each(['decided', 'stopped'] as const)(
    'orders %s history by the recorded status instant',
    async (view) => {
      const status = view === 'stopped' ? 'cancelled' : 'approved';
      const rows = [
        {
          ...job,
          id: 'older',
          sourceRef: null,
          status,
          previewReady: false,
          updatedAt: '2026-11-28T12:00:00.0001+09:00',
        },
        { ...job, id: 'b', status, previewReady: false, updatedAt: '2026-11-28T03:00:00.0002Z' },
        {
          ...job,
          id: 'a',
          status,
          previewReady: false,
          updatedAt: '2026-11-28T12:00:00.00020+09:00',
        },
      ];
      mount(async (url) =>
        url === pendingPath
          ? json({ familyId: 'family', jobs: [], nextCursor: null })
          : json({ familyId: 'family', jobs: rows }),
      );
      await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
      await screen.findByRole('button', { name: 'older' });
      const entries = screen.getAllByRole('listitem');
      expect(
        entries.map(
          (entry) => within(entry).getByRole('button', { name: /^(a|b|older)$/ }).textContent,
        ),
      ).toEqual(['a', 'b', 'older']);
      expect(entries[0]).toHaveTextContent('Source · library:sample');
      expect(entries[2]).not.toHaveTextContent('Source ·');
      expect(entries[0]?.querySelector('time')).toHaveAttribute('datetime', rows[2]!.updatedAt);
    },
  );

  it('filters stopped conversions locally and keeps the outcome when returning to the list', async () => {
    const failed = { ...job, id: 'failed-1', status: 'failed', previewReady: false };
    const cancelled = { ...failed, id: 'cancelled-1', status: 'cancelled' };
    let reads = 0;
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath) {
        reads++;
        return json({ familyId: 'family', jobs: reads === 1 ? [failed, cancelled] : [failed] });
      }
      if (url === queuePath + '/cancelled-1') return json(cancelled);
      throw Error(url);
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'stopped');
    await screen.findByRole('button', { name: failed.id });
    const filter = screen.getByLabelText('Conversion outcome');
    await userEvent.selectOptions(filter, 'failed');
    expect(screen.queryByRole('button', { name: cancelled.id })).toBeNull();
    await userEvent.selectOptions(filter, 'cancelled');
    expect(screen.queryByRole('button', { name: failed.id })).toBeNull();
    expect(reads).toBe(1);
    await userEvent.click(screen.getByRole('button', { name: cancelled.id }));
    await screen.findByText('Cancelled');
    await userEvent.click(screen.getByRole('button', { name: 'Back to stopped conversions' }));
    await screen.findByText('No cancelled conversions.');
    expect(screen.getByLabelText('Conversion outcome')).toHaveValue('cancelled');
    await userEvent.selectOptions(screen.getByLabelText('Conversion outcome'), 'all');
    expect(screen.getByRole('button', { name: failed.id })).toBeInTheDocument();
    expect(reads).toBe(2);
  });

  it('keeps a stopped conversion detail read-only when the service returns another status', async () => {
    const stopped = { ...job, status: 'cancelled', previewReady: false };
    const reads: string[] = [];
    mount(async (url) => {
      reads.push(url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath) return json({ familyId: 'family', jobs: [stopped] });
      return json(job);
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'stopped');
    await userEvent.click(await screen.findByRole('button', { name: job.id }));
    await screen.findByText('Awaiting review');
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).toBeNull();
    expect(reads).toEqual([pendingPath, queuePath, queuePath + '/job%2Fa']);
  });

  it.each(['en', 'ja'] as const)(
    'opens the next search match only after an explicit decision and a new read in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const next = { ...job, id: 'lesson/next', createdAt: '2026-11-28T01:00:00.000001Z' };
      const other = { ...job, id: 'other', sourceRef: 'library:other' };
      const similar = { ...job, id: 'similar', sourceRef: 'library:sample-2' };
      const near = { ...job, id: 'near', targetEnrollmentId: 'enrollment-10' };
      const earlier = { ...job, id: 'earlier', createdAt: '2026-11-27T23:59:59Z' };
      const differentParent = { ...job, id: 'different', requestedByGuardianId: 'guardian-2' };
      const calls: string[] = [];
      let decided = false;
      mount(async (url, init) => {
        calls.push((init?.method ?? 'GET') + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
        if (url === queuePath)
          return json({
            familyId: 'family',
            jobs: decided
              ? [other, similar, near, earlier, differentParent, next]
              : [next, similar, other, near, earlier, differentParent, job],
          });
        if (url.endsWith('/job%2Fa')) return json(job);
        if (url.endsWith('/job%2Fa/preview'))
          return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
        if (url.endsWith('/job%2Fa/reject') && init?.method === 'POST') {
          decided = true;
          return json({
            job: { ...job, status: 'rejected', previewReady: false },
            intendedAudit: rejectionAudit('audit-42'),
          });
        }
        if (url.endsWith('/lesson%2Fnext'))
          return json({
            ...next,
            status: 'cancelled',
            previewReady: false,
            errorCode: 'consent_revoked',
          });
        throw Error('unexpected read');
      }, locale);
      const button = (name: string) => screen.findByRole('button', { name });
      const orderLabel = ja ? '依頼日時で並べ替え' : 'Sort by request time';
      const advance = ja ? '次の検索結果を開く（lesson/next）' : 'Open next match (lesson/next)';
      await userEvent.click(
        await button(ja ? 'レビュー待ちをすべて検索' : 'Search all pending reviews'),
      );
      await userEvent.type(await screen.findByRole('searchbox'), 'library:sample');
      const exactLabel = ja ? '対象の登録ID（完全一致）' : 'Exact enrollment ID';
      const sourceLabel = ja ? '参照先の完全一致' : 'Exact source reference';
      expect(await button(similar.id)).toBeVisible();
      const requester = ja ? '依頼した保護者のID（完全一致）' : 'Exact requesting guardian ID';
      expect(await button(differentParent.id)).toBeVisible();
      await userEvent.selectOptions(screen.getByLabelText(requester), job.requestedByGuardianId);
      expect(screen.queryByRole('button', { name: differentParent.id })).toBeNull();
      await userEvent.selectOptions(screen.getByLabelText(sourceLabel), job.sourceRef);
      expect(screen.queryByRole('button', { name: similar.id })).toBeNull();
      await userEvent.selectOptions(await screen.findByLabelText(exactLabel), 'enrollment-1');
      expect(screen.queryByRole('button', { name: near.id })).toBeNull();
      fireEvent.change(screen.getByLabelText(ja ? '依頼日（開始・UTC）' : 'Requested from (UTC)'), {
        target: { value: '2026-11-28' },
      });
      expect(screen.queryByRole('button', { name: earlier.id })).toBeNull();
      await userEvent.selectOptions(screen.getByLabelText(orderLabel), 'oldest');
      await userEvent.click(await button(job.id));
      await userEvent.click(await button(ja ? 'デモジョブを却下' : 'Reject demo job'));
      expect(screen.queryByRole('button', { name: advance })).toBeNull();
      await userEvent.click(await button(ja ? '判断を確定' : 'Confirm decision'));
      const forward = await button(advance);
      expect(calls.some((url) => url.includes('lesson%2Fnext'))).toBe(false);
      await userEvent.click(forward);
      expect(await screen.findByRole('heading', { name: next.id })).toHaveFocus();
      await screen.findByText(ja ? '取り消し済み' : 'Cancelled');
      expect(screen.queryByText(/audit-42/)).toBeNull();
      expect(
        screen.queryByRole('button', { name: ja ? 'デモジョブを却下' : 'Reject demo job' }),
      ).toBeNull();
      expect(calls.filter((url) => url.includes('lesson%2Fnext'))).toEqual([
        'GET ' + queuePath + '/lesson%2Fnext',
      ]);
      expect(calls.filter((url) => url.startsWith('POST'))).toEqual([
        'POST ' + queuePath + '/job%2Fa/reject',
      ]);
      await userEvent.click(await button(ja ? '一覧に戻る' : 'Back to queue'));
      expect(await button(next.id)).toHaveFocus();
      expect(screen.getByLabelText(orderLabel)).toHaveValue('oldest');
      expect(screen.getByRole('searchbox')).toHaveValue('library:sample');
      expect(screen.getByLabelText(exactLabel)).toHaveValue('enrollment-1');
      expect(screen.getByLabelText(requester)).toHaveValue(job.requestedByGuardianId);
      expect(screen.queryByRole('button', { name: differentParent.id })).toBeNull();
      expect(calls.some((url) => url.includes('guardian'))).toBe(false);
      expect(screen.getByLabelText(sourceLabel)).toHaveValue(job.sourceRef);
      expect(screen.queryByRole('button', { name: similar.id })).toBeNull();
      expect(screen.queryByRole('button', { name: other.id })).toBeNull();
    },
  );

  it.each(['valid', 'wrong subject', 'changed receipt', 'changed next job'])(
    'checks the receipt and the next page entry before continuing (%s)',
    async (scenario) => {
      const next = { ...job, id: 'another' };
      const writes: string[] = [];
      const previews: string[] = [];
      mount(async (url, init) => {
        if (url === pendingPath)
          return json({ familyId: 'family', jobs: [job, next], nextCursor: null });
        if (url === queuePath + '/job%2Fa') return json(job);
        if (url === queuePath + '/another')
          return json(
            scenario === 'changed next job' ? { ...next, sourceRef: 'library:other' } : next,
          );
        if (url.endsWith('/preview')) previews.push(url);
        if (url.endsWith('/preview'))
          return json(
            {
              error: 'not_implemented',
              media: 'not_served',
              jobId: url.includes('/another/') ? next.id : job.id,
            },
            501,
          );
        if (init?.method === 'POST' && url.endsWith('/reject')) {
          writes.push(url);
          return json({
            job: {
              ...job,
              status: 'rejected',
              previewReady: false,
              ...(scenario === 'changed receipt' && { sourceRef: 'library:other' }),
            },
            intendedAudit: {
              ...rejectionAudit('audit-42'),
              subjectRef: scenario === 'wrong subject' ? next.id : job.id,
            },
          });
        }
        throw Error(url);
      });
      const click = async (name: string) =>
        userEvent.click(await screen.findByRole('button', { name }));
      await click(job.id);
      await click('Reject demo job');
      await click('Confirm decision');
      const advance = 'Open next review on this page (another)';
      if (scenario === 'valid') {
        await click(advance);
        await screen.findByRole('button', { name: 'Approve demo job' });
        expect(screen.queryByRole('button', { name: 'Confirm decision' })).toBeNull();
        expect(screen.queryByText(/audit-42/)).toBeNull();
        expect(screen.getByRole('heading', { name: next.id })).toHaveFocus();
      } else {
        if (scenario === 'changed next job') await click(advance);
        await screen.findByRole('alert');
        expect(previews).toHaveLength(1);
        expect(screen.queryByText('library:other')).toBeNull();
        expect(screen.queryByText(/audit-42/)).toBeNull();
        expect(screen.queryByRole('button', { name: advance })).toBeNull();
      }
      expect(writes).toEqual([queuePath + '/job%2Fa/reject']);
    },
  );

  it.each(['en', 'ja'] as const)(
    'confirms the reviewed lesson and restores focus on cancellation in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const selected = {
        ...job,
        requestedByGuardianId: 'another-guardian',
        sourceRef: 'library:lesson-A',
      };
      const writes: string[] = [];
      mount(async (url, init) => {
        if (init?.method === 'POST') writes.push(url);
        if (url === pendingPath)
          return json({ familyId: 'family', jobs: [selected], nextCursor: null });
        if (url.endsWith('/job%2Fa')) return json(selected);
        if (url.endsWith('/preview'))
          return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
        throw Error(url);
      }, locale);
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      for (const [action, prompt] of [
        [ja ? 'デモジョブを承認' : 'Approve demo job', ja ? /の承認を記録/ : /Record approval/],
        [ja ? 'デモジョブを却下' : 'Reject demo job', ja ? /の却下を記録/ : /Record rejection/],
      ] as const) {
        await userEvent.click(await screen.findByRole('button', { name: action }));
        const group = within(screen.getByRole('group', { name: prompt }));
        const question = group.getByRole('heading', { name: prompt });
        expect(question).toHaveFocus();
        expect(question).toHaveAccessibleDescription(
          /library:lesson-A.*enrollment-1.*another-guardian/,
        );
        expect(group.getByText(ja ? '依頼した保護者のID' : 'Requested by')).toBeVisible();
        for (const value of [
          selected.sourceRef,
          selected.targetEnrollmentId,
          selected.requestedByGuardianId,
          selected.createdAt,
          selected.updatedAt,
        ])
          expect(group.getByText(value)).toBeVisible();
        await userEvent.click(group.getByRole('button', { name: ja ? 'キャンセル' : 'Cancel' }));
        expect(screen.getByRole('button', { name: action })).toHaveFocus();
        expect(question).not.toBeInTheDocument();
      }
      expect(writes).toHaveLength(0);
    },
  );

  it('uses the latest suspension state and keeps rejection behind confirmation', async () => {
    const writes: string[] = [];
    mount(async (url, init) => {
      if (init?.method === 'POST') writes.push(url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
      if (url.endsWith('/job%2Fa')) return json({ ...job, approvalSuspended: true });
      if (url.endsWith('/preview'))
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      if (url.endsWith('/reject'))
        return json({
          job: { ...job, status: 'rejected', previewReady: false },
          intendedAudit: rejectionAudit('audit-42'),
        });
      throw Error(url);
    });
    await userEvent.click(await screen.findByRole('button', { name: 'job/a' }));
    const reject = await screen.findByRole('button', { name: 'Reject demo job' });
    expect(screen.getByText(/Approval is unavailable/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).toBeNull();
    await userEvent.click(reject);
    expect(writes).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Confirm decision' }));
    expect(await screen.findByText(/audit-42/)).toBeInTheDocument();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/\/reject$/);
    expect(screen.queryByText(/Approval is unavailable/)).toBeNull();
  });
  it('opens a pending job, cancels and records only the confirmed choice', async () => {
    const posts: RequestInit[] = [];
    mount(async (url, init) => {
      if (url === pendingPath)
        return json({ familyId: 'family', jobs: posts.length ? [] : [job], nextCursor: null });
      if (url.endsWith('/job%2Fa')) return json(job);
      if (url.endsWith('/preview'))
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      if (url.endsWith('/reject') && init?.method === 'POST') {
        posts.push(init);
        return json({
          job: { ...job, status: 'rejected', previewReady: false },
          intendedAudit: rejectionAudit('audit-42'),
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
    expect(new Headers(posts[0]?.headers).get('X-Reviewed-Job-SHA256')).toBe(
      createHash('sha256')
        .update(
          JSON.stringify([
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
          ]),
        )
        .digest('hex'),
    );
    expect(posts[0]?.body).toBeUndefined();
    await userEvent.click(screen.getByRole('button', { name: 'Back to queue' }));
    expect(await screen.findByText('No jobs are waiting for review.')).toBeInTheDocument();
  });

  it('requires another read after a changed approval and never sends the raw source', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
      if (url.endsWith('/job%2Fa')) return json(job);
      if (url.endsWith('/preview'))
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      if (url.endsWith('/approve') && init?.method === 'POST') {
        writes++;
        expect(new Headers(init.headers).get('X-Reviewed-Job-SHA256')).toMatch(/^[a-f0-9]{64}$/);
        expect(JSON.stringify(init)).not.toContain(job.sourceRef);
        return json({ error: 'review_selection_changed' }, 409);
      }
      throw Error(url);
    });
    await userEvent.click(await screen.findByRole('button', { name: job.id }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve demo job' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm decision' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('different job');
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject demo job' })).toBeNull();
    expect(writes).toBe(1);
  });

  it('withholds an unverified decision receipt and recovers by reading the current job', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
      if (url.endsWith('/preview'))
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      const decided = { ...job, status: 'rejected', previewReady: false };
      if (url.endsWith('/reject') && init?.method === 'POST') {
        writes++;
        return json({
          job: { ...decided, familyId: 'other', sourceRef: 'foreign-reference' },
          intendedAudit: rejectionAudit('unverified-audit'),
        });
      }
      if (url.endsWith('/job%2Fa'))
        return json(writes ? { ...decided, decisionAuditId: 'recorded-audit' } : job);
      throw Error(url);
    });
    await userEvent.click(await screen.findByRole('button', { name: job.id }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reject demo job' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm decision' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'decision receipt could not be verified',
    );
    expect(screen.queryByText('foreign-reference')).not.toBeInTheDocument();
    expect(screen.queryByText(/unverified-audit/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm decision' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByText(/recorded-audit/)).toBeInTheDocument();
    expect(screen.getByText('Rejected')).toBeInTheDocument();
    expect(writes).toBe(1);
  });

  it('withholds every row of an unverified family response and recovers on refresh', async () => {
    let reads = 0;
    mount(async (url, init) => {
      expect(url).toBe(pendingPath);
      expect(init?.method).toBe('GET');
      reads++;
      return json({
        familyId: 'family',
        nextCursor: null,
        jobs: reads === 1 ? [job, { ...job, id: 'foreign-job', familyId: 'other' }] : [job],
      });
    });
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: job.id })).not.toBeInTheDocument();
    expect(screen.queryByText('foreign-job')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await screen.findByRole('button', { name: job.id });
    expect(reads).toBe(2);
  });

  it('reopens approved and rejected decisions without requesting a preview or writing a decision', async () => {
    const actions: string[] = [];
    let listed = true;
    const refreshedAt = '2026-11-28T14:10:20.123456+09:00';
    const history = [
      { ...job, id: 'approved-job', status: 'approved', previewReady: false },
      { ...job, id: 'rejected-job', status: 'rejected', previewReady: false },
    ];
    mount(async (url, init) => {
      actions.push((init?.method ?? 'GET') + ' ' + url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
      if (url === queuePath)
        return json({
          familyId: 'family',
          jobs: [job, ...history, { ...job, id: 'future', status: 'queued', previewReady: false }],
        });
      if (url.endsWith('/approved-job'))
        return json({
          ...history[0],
          updatedAt: refreshedAt,
          decisionAuditId: 'audit-previous',
          catalogStatus: listed ? 'listed' : 'not_listed',
        });
      if (url.endsWith('/rejected-job')) return json(history[1]);
      throw Error(url);
    });
    await screen.findByRole('button', { name: job.id });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'decided');
    expect(screen.queryByRole('button', { name: job.id })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'future' })).not.toBeInTheDocument();
    const outcome = screen.getByLabelText('Review decision');
    await userEvent.selectOptions(outcome, 'approved');
    expect(screen.queryByRole('button', { name: 'rejected-job' })).not.toBeInTheDocument();
    expect(actions.filter((action) => action === 'GET ' + queuePath)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'approved-job' }));
    expect(await screen.findByText(/audit-previous/)).toBeInTheDocument();
    expect(screen.getByText(refreshedAt)).toHaveAttribute('datetime', refreshedAt);
    expect(screen.getByText(/was in the approved catalog/)).toBeInTheDocument();
    listed = false;
    await userEvent.click(screen.getByRole('button', { name: 'Check catalog status again' }));
    await screen.findByText(/was absent from the approved catalog/);
    expect(screen.queryByText(/was in the approved catalog/)).toBeNull();
    expect(screen.getByText(/audit-previous/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to past decisions' }));
    await screen.findByRole('button', { name: 'approved-job' });
    expect(screen.getByLabelText('Review decision')).toHaveValue('approved');
    await userEvent.selectOptions(screen.getByLabelText('Review decision'), 'rejected');
    expect(screen.queryByRole('button', { name: 'approved-job' })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'rejected-job' }));
    expect(await screen.findByText('Rejected')).toBeInTheDocument();
    expect(screen.getByText(job.updatedAt)).toHaveAttribute('datetime', job.updatedAt);
    expect(screen.queryByText(/Audit ID/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
    expect(
      actions.every((action) => action.startsWith('GET ') && !action.endsWith('/preview')),
    ).toBe(true);
  });

  it('requires a fresh read after a consent refusal during approval', async () => {
    let approvals = 0;
    let previews = 0;
    mount(async (url, init) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
      if (url.endsWith('/preview')) {
        previews++;
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      }
      if (init?.method === 'POST') {
        approvals++;
        return json({ error: 'convert_refused', jobId: job.id }, 403);
      }
      return json(
        approvals
          ? { ...job, status: 'cancelled', previewReady: false, errorCode: 'convert_refused' }
          : job,
      );
    });
    await userEvent.click(await screen.findByRole('button', { name: 'job/a' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve demo job' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm decision' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('current consent');
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
    expect(approvals).toBe(1);
    expect(previews).toBe(1);
  });

  it('requires refreshing after a lost response and shows a remotely approved job', async () => {
    let posted = 0;
    mount(async (url, init) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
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
      if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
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
    expect(requests).toEqual(['GET ' + pendingPath, 'GET ' + detailPath, 'GET ' + detailPath]);
  });

  it('requires the stub preview descriptor for the selected job', async () => {
    mount(async (url) =>
      url === pendingPath
        ? json({ familyId: 'family', jobs: [job], nextCursor: null })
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
      url === pendingPath
        ? json({ familyId: 'family', jobs: [job], nextCursor: null })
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
  it.each(['en', 'ja'] as const)(
    'searches eligible queued lessons locally in %s and rechecks access on return',
    async (locale) => {
      const ja = locale === 'ja';
      const label = ja ? '表示するジョブ' : 'Show jobs';
      const query = ja
        ? 'ジョブID、ソース参照、または登録ID'
        : 'Job ID, source reference or enrollment ID';
      const noMatch = ja
        ? '検索条件に一致する予約済みの教材はありません。'
        : 'No eligible queued lessons match this search.';
      const selected = {
        ...queued,
        id: 'math-lesson',
        sourceRef: 'library:算数',
        targetEnrollmentId: 'parent-2',
      };
      const requests: string[] = [];
      let cancelled = false;
      mount(async (url, init) => {
        requests.push((init?.method ?? 'GET') + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath)
          return json({
            familyId: 'family',
            jobs: [
              queued,
              cancelled
                ? { ...selected, status: 'cancelled', canPrepareDemoReview: undefined }
                : selected,
              { ...selected, id: 'unavailable', canPrepareDemoReview: undefined },
            ],
          });
        if (url === queuePath + '/math-lesson') return json(selected);
        throw new Error('Unexpected request');
      }, locale);
      await userEvent.selectOptions(screen.getByLabelText(label), 'queued');
      await screen.findByRole('button', { name: selected.id });
      const input = screen.getByRole('searchbox', { name: query });
      for (const text of ['math-', 'parent-2', ' 算数 ']) {
        await userEvent.clear(input);
        await userEvent.type(input, text);
        expect(screen.getAllByRole('listitem')).toHaveLength(1);
        expect(screen.getByRole('listitem')).toHaveTextContent('library:算数');
        expect(screen.getByRole('listitem')).toHaveTextContent('parent-2');
        expect(screen.queryByRole('button', { name: 'unavailable' })).toBeNull();
      }
      expect(requests).toEqual(['GET ' + pendingPath, 'GET ' + queuePath]);
      await userEvent.click(screen.getByRole('button', { name: selected.id }));
      await screen.findByText(selected.sourceRef);
      cancelled = true;
      await userEvent.click(
        screen.getByRole('button', { name: ja ? '一覧に戻る' : 'Back to queue' }),
      );
      await screen.findByText(noMatch);
      expect(screen.getByRole('searchbox', { name: query })).toHaveValue(' 算数 ');
      expect(screen.queryByRole('listitem')).toBeNull();
      await userEvent.selectOptions(screen.getByLabelText(label), 'pending');
      expect(screen.queryByRole('searchbox')).toBeNull();
      await userEvent.selectOptions(screen.getByLabelText(label), 'queued');
      await screen.findByRole('button', { name: queued.id });
      expect(screen.getByRole('searchbox', { name: query })).toHaveValue('');
      expect(requests.slice(2)).toEqual([
        'GET ' + queuePath + '/math-lesson',
        'GET ' + queuePath,
        'GET ' + pendingPath,
        'GET ' + queuePath,
      ]);
    },
  );

  it('offers only eligible queued lessons and enters the existing review without recording a decision', async () => {
    const posts: string[] = [];
    let previews = 0;
    mount(async (url, init) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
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

  it.each([
    'lost',
    'mismatched',
    'requester',
    'creation',
    'invalid time',
    'extra field',
    'refused',
    'worker offline',
  ])('recovers the current status after a preparation error (%s)', async (result) => {
    let writes = 0;
    let previews = 0;
    mount(async (url, init) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath) return json({ familyId: 'family', jobs: [queued] });
      if (init?.method === 'POST') {
        writes++;
        if (result === 'lost') throw Error('lost response');
        if (result === 'mismatched')
          return json({ job: { ...ready, targetEnrollmentId: 'other' } });
        if (result === 'requester')
          return json({ job: { ...ready, requestedByGuardianId: 'other' } });
        if (result === 'creation')
          return json({ job: { ...ready, createdAt: '2026-11-28T01:15:00Z' } });
        if (result === 'worker offline') return json({ error: 'worker_unavailable' }, 503);
        if (result === 'invalid time') return json({ job: { ...ready, updatedAt: 'unknown' } });
        if (result === 'extra field') return json({ job: { ...ready, unexpected: 'other' } });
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
    const alert = await screen.findByRole('alert');
    if (result === 'worker offline')
      expect(alert).toHaveTextContent('The demo worker is unavailable');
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
  });
});

describe('recorded job activity', () => {
  const activityPath = '/api/v1/families/family/jobs/job%2Fa/activity';
  const receipt = (events: unknown[]) => json({ familyId: 'family', jobId: job.id, events });
  const audit = { id: 'audit-1', kind: 'convert_refused', at: '2026-11-30T00:05:00Z' };
  it.each(['en', 'ja'] as const)(
    'explains a missing receipt and rechecks the decision without writing in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const decided = { ...job, status: ja ? 'rejected' : 'approved', previewReady: false };
      let reads = 0;
      const requests: string[] = [];
      mount(async (url, init) => {
        requests.push((init?.method ?? 'GET') + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [decided] });
        if (url.endsWith('/job%2Fa')) {
          reads++;
          return json({
            ...decided,
            ...(!ja && { catalogStatus: 'not_listed' }),
            ...(reads === 3 && { decisionAuditId: 'verified-receipt' }),
          });
        }
        throw Error(url);
      }, locale);
      await userEvent.selectOptions(
        screen.getByLabelText(ja ? '表示するジョブ' : 'Show jobs'),
        'decided',
      );
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      const missing = ja ? /判断の記録を確認できません/ : /No verified receipt is available/;
      for (let i = 0; i < 2; i++) {
        expect(await screen.findByText(missing)).toBeVisible();
        expect(
          screen.queryByText(/original approval stays|承認の記録は履歴に残ります/),
        ).not.toBeInTheDocument();
        expect(screen.queryByText(/Audit ID|監査ID/)).not.toBeInTheDocument();
        await userEvent.click(
          screen.getByRole('button', {
            name: ja ? '判断の記録を再確認' : 'Check decision receipt again',
          }),
        );
      }
      expect(await screen.findByText(/verified-receipt/)).toBeVisible();
      expect(screen.queryByText(missing)).not.toBeInTheDocument();
      expect(reads).toBe(3);
      expect(
        requests.every(
          (path) =>
            path.startsWith('GET ') && !path.endsWith('/preview') && !path.endsWith('/activity'),
        ),
      ).toBe(true);
    },
  );

  it.each(['en', 'ja'] as const)(
    'matches one decision receipt and warns on conflicting history in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const status = ja ? 'rejected' : 'approved';
      const decided = { ...job, status, previewReady: false };
      const event = {
        id: 'decision-6',
        kind: ja ? 'review_rejected' : 'review_approved',
        at: job.updatedAt,
      };
      const history = [
        [],
        [{ ...event, id: 'other' }],
        [{ ...event, at: '2026-11-28T02:00:01Z' }],
        [{ ...event, kind: ja ? 'review_approved' : 'review_rejected' }],
        [event, event],
        [event, { ...audit, id: event.id }],
        [event, { ...event, id: 'other' }],
        [
          event,
          {
            ...event,
            id: 'opposite',
            at: '2026-11-28T11:00:00.000+09:00',
            kind: ja ? 'review_approved' : 'review_rejected',
          },
        ],
        [audit, event, { ...event, id: 'later', at: '2026-11-28T11:00:00.000000001+09:00' }],
      ];
      const requests: string[] = [];
      mount(async (url, init) => {
        requests.push(init?.method + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [decided] });
        if (url.endsWith('/job%2Fa')) return json({ ...decided, decisionAuditId: event.id });
        if (url === activityPath) return receipt(history.shift()!);
        throw Error(url);
      }, locale);
      await userEvent.selectOptions(
        screen.getByLabelText(ja ? '表示するジョブ' : 'Show jobs'),
        'decided',
      );
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      const show = await screen.findByRole('button', {
        name: ja ? 'ジョブの履歴を表示' : 'Show job activity',
      });
      const initial = requests.length;
      const matched = ja ? '判断の記録と一致' : 'Matches decision receipt';
      await userEvent.click(show);
      const area = within(
        screen.getByRole('region', { name: ja ? 'ジョブの記録' : 'Recorded job activity' }),
      );
      for (let attempt = 0; attempt < 8; attempt++) {
        expect(await area.findByRole('alert')).toHaveTextContent(
          ja ? '判断の記録を照合できません' : 'Could not match the decision receipt',
        );
        expect(area.queryByText(matched)).toBeNull();
        expect(
          area.queryByRole('button', { name: ja ? /一致した判断へ/ : /Go to matched decision/ }),
        ).toBeNull();
        if (attempt === 4) expect(area.getAllByRole('listitem')).toHaveLength(2);
        await userEvent.click(
          area.getByRole('button', { name: ja ? '履歴を再取得' : 'Retry activity' }),
        );
      }
      const mark = await area.findByText(matched);
      expect(mark.closest('li')).toHaveTextContent(event.id);
      await userEvent.click(
        area.getByRole('button', {
          name: ja ? '一致した判断へ（全3件中2件目）' : 'Go to matched decision (2 of 3)',
        }),
      );
      expect(mark.closest('li')).toHaveFocus();
      expect(area.getAllByRole('listitem')[0]).toHaveTextContent(audit.id);
      expect(area.queryByRole('alert')).toBeNull();
      expect(requests.slice(initial)).toEqual(Array(9).fill('GET ' + activityPath));
    },
  );

  it.each(['en', 'ja'] as const)(
    'distinguishes a recorded hide from ambiguous or absent history in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const decided = { ...job, status: 'approved', previewReady: false };
      const approval = { id: 'approval', kind: 'review_approved', at: job.updatedAt };
      const hide = {
        id: 'hidden',
        kind: 'lesson_hidden',
        at: '2026-11-28T11:00:00.000000001+09:00',
      };
      const history = [
        [approval],
        [hide, approval],
        [approval, { ...hide, at: '2026-11-28T11:00:00.000+09:00' }],
        [approval, { ...hide, at: '2026-11-28T10:59:59+09:00' }],
        [approval, hide, { ...hide, id: 'twice' }],
        [{ ...audit, id: hide.id }, approval, hide],
        [approval, hide, { ...approval, id: 'second', at: '2026-11-29T00:00:00Z' }],
        [audit, approval, hide],
      ];
      const calls: string[] = [];
      mount(async (url, init) => {
        calls.push(init?.method + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [decided] });
        if (url.endsWith('/job%2Fa'))
          return json({ ...decided, decisionAuditId: approval.id, catalogStatus: 'not_listed' });
        if (url === activityPath) return receipt(history.shift()!);
        throw Error(url);
      }, locale);
      await userEvent.selectOptions(
        screen.getByLabelText(ja ? '表示するジョブ' : 'Show jobs'),
        'decided',
      );
      const click = async (name: string) =>
        userEvent.click(await screen.findByRole('button', { name }));
      await click(job.id);
      const show = ja ? 'ジョブの履歴を表示' : 'Show job activity';
      await click(show);
      await screen.findByText(ja ? /非表示の記録がありません/ : /contains no hide event/);
      await click(ja ? 'ジョブの履歴を閉じる' : 'Hide job activity');
      await click(show);
      const label = ja ? 'この承認後に非表示の操作を記録' : 'Hide recorded after this approval';
      for (let i = 0; i < 6; i++) {
        expect(await screen.findByRole('alert')).toHaveTextContent(
          ja ? /履歴から確認できません/ : /does not establish/,
        );
        expect(screen.queryByText(label)).toBeNull();
        expect(
          screen.queryByRole('button', {
            name: ja ? /非表示の記録へ/ : /Go to later hide event/,
          }),
        ).toBeNull();
        await click(ja ? '履歴を再取得' : 'Retry activity');
      }
      expect((await screen.findByText(label)).closest('li')).toHaveTextContent('hidden');
      await click(ja ? '非表示の記録へ（全3件中3件目）' : 'Go to later hide event (3 of 3)');
      expect(screen.getByText(label).closest('li')).toHaveFocus();
      await click(ja ? '一致した判断へ（全3件中2件目）' : 'Go to matched decision (2 of 3)');
      expect(
        screen.getByText(ja ? '判断の記録と一致' : 'Matches decision receipt').closest('li'),
      ).toHaveFocus();
      expect(calls.slice(3)).toEqual(Array(8).fill('GET ' + activityPath));
      expect(calls.every((call) => call.startsWith('GET '))).toBe(true);
    },
  );

  it.each(['en', 'ja'] as const)(
    'lets guardians inspect every shared ID without resolving ambiguous decisions in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const decision = { id: 'Decision', kind: 'review_approved', at: job.updatedAt };
      const decided = { ...job, status: 'approved', previewReady: false };
      const other = { ...audit, id: '__proto__' };
      const entries = [
        decision,
        other,
        { ...audit, id: 'decision' },
        { ...audit, id: decision.id },
        other,
        other,
      ];
      const calls: string[] = [];
      let reads = 0;
      mount(async (url, init) => {
        calls.push(init?.method + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [decided] });
        if (url.endsWith('/job%2Fa')) return json({ ...decided, decisionAuditId: decision.id });
        if (url === activityPath) return receipt(reads++ === 0 ? entries : entries.slice(0, 3));
        throw Error(url);
      }, locale);
      await userEvent.selectOptions(
        screen.getByLabelText(ja ? '表示するジョブ' : 'Show jobs'),
        'decided',
      );
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      await userEvent.click(
        await screen.findByRole('button', {
          name: ja ? 'ジョブの履歴を表示' : 'Show job activity',
        }),
      );
      const area = within(
        screen.getByRole('region', { name: ja ? 'ジョブの記録' : 'Recorded job activity' }),
      );
      const summary = await area.findByText(
        ja ? '重複するIDを確認（2件）' : 'Inspect duplicate IDs (2)',
      );
      const before = calls.length;
      const matched = ja ? '判断の記録と一致' : 'Matches decision receipt';
      const mark = ja ? /同じIDの記録あり/ : /Shared event ID/;
      const rows = area.getAllByRole('listitem');
      expect(rows).toHaveLength(6);
      expect(area.getAllByText(mark)).toHaveLength(5);
      expect(rows[2]).not.toHaveTextContent(mark);
      await userEvent.click(summary);
      for (const n of [1, 4, 2, 5, 6]) {
        await userEvent.click(
          area.getByRole('button', {
            name: ja ? '全6件中' + n + '件目へ' : 'Go to entry ' + n + ' of 6',
          }),
        );
        expect(rows[n - 1]).toHaveFocus();
        expect(rows[n - 1]).toHaveAttribute('aria-keyshortcuts', 'Escape');
        await userEvent.keyboard('{Escape}');
        expect(
          area.getByRole('button', {
            name: ja ? '全6件中' + n + '件目へ' : 'Go to entry ' + n + ' of 6',
          }),
        ).toHaveFocus();
        expect(area.getByRole('alert')).toBeVisible();
        expect(area.queryByText(matched)).toBeNull();
      }
      await userEvent.click(
        area.getByRole('button', { name: ja ? '全6件中4件目へ' : 'Go to entry 4 of 6' }),
      );
      await userEvent.click(summary);
      await userEvent.click(
        area.getByRole('button', { name: ja ? '直前の移動元に戻る' : 'Return to last shortcut' }),
      );
      expect(summary).toHaveFocus();
      expect(summary.closest('details')).not.toHaveAttribute('open');
      expect(calls).toHaveLength(before);
      await userEvent.click(
        area.getByRole('button', { name: ja ? '履歴を再取得' : 'Retry activity' }),
      );
      await area.findByText(matched);
      expect(area.queryByText(mark)).toBeNull();
      expect(summary).not.toBeInTheDocument();
      expect(area.getAllByRole('listitem')).toHaveLength(3);
      expect(calls.slice(before)).toEqual(['GET ' + activityPath]);
    },
  );
  it.each(['en', 'ja'] as const)(
    'compares adjacent instants without reordering or retaining stale warnings in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const calls: string[] = [];
      const decided = { ...job, status: 'approved', previewReady: false };
      const entries = [
        '2026-11-28T01:00:00.000001Z',
        '2026-11-28T10:00:00.0000010+09:00',
        '2026-11-28T01:00:00.0000009Z',
        '2026-11-28T01:00:00.000001Z',
      ].map((at, index) => ({ ...audit, id: 'event' + index, at }));
      let reads = 0;
      mount(async (url, init) => {
        calls.push(init?.method + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [decided] });
        if (url.endsWith('/job%2Fa')) return json(decided);
        if (url === activityPath) return receipt(reads++ ? entries.slice(2) : entries);
        throw Error(url);
      }, locale);
      await userEvent.selectOptions(
        screen.getByLabelText(ja ? '表示するジョブ' : 'Show jobs'),
        'decided',
      );
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      await userEvent.click(
        await screen.findByRole('button', {
          name: ja ? 'ジョブの履歴を表示' : 'Show job activity',
        }),
      );
      const area = within(
        screen.getByRole('region', { name: ja ? 'ジョブの記録' : 'Recorded job activity' }),
      );
      const summary = await area.findByText(
        ja ? '記録時刻を確認（2件）' : 'Check recorded times (2)',
      );
      const initial = calls.length;
      await userEvent.click(summary);
      const rows = area.getAllByRole('listitem');
      expect(rows).toHaveLength(4);
      rows.forEach((row, i) => expect(row).toHaveTextContent('event' + i));
      for (const [i, name] of [
        [1, ja ? '2件目へ · 直前の記録と同時刻' : 'Go to entry 2 · Same time as previous entry'],
        [
          2,
          ja ? '3件目へ · 直前の記録より前の時刻' : 'Go to entry 3 · Earlier than previous entry',
        ],
      ] as const) {
        const trigger = area.getByRole('button', { name });
        await userEvent.click(trigger);
        expect(rows[i]).toHaveFocus();
        expect(rows[i]).toHaveTextContent(name.split(' · ')[1]!);
        await userEvent.keyboard('{Escape}');
        expect(trigger).toHaveFocus();
      }
      expect(calls).toHaveLength(initial);
      await userEvent.click(
        area.getByRole('button', { name: ja ? '履歴を更新' : 'Refresh activity' }),
      );
      expect(await area.findAllByRole('listitem')).toHaveLength(2);
      expect(summary).not.toBeInTheDocument();
      expect(area.queryByText(ja ? /直前の記録/ : /previous entry/)).toBeNull();
      expect(calls.slice(initial)).toEqual(['GET ' + activityPath]);
    },
  );

  it.each(['en', 'ja'] as const)(
    'locates an exact event in the open history without sending or retaining the query in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const calls: string[] = [];
      const decided = { ...job, status: 'approved', previewReady: false };
      const target = { ...audit, id: 'id/Other#42' };
      mount(async (url, init) => {
        calls.push(init?.method + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [decided] });
        if (url.endsWith('/job%2Fa')) return json(decided);
        if (url === activityPath) return receipt([audit, target, audit]);
        throw Error(url);
      }, locale);
      await userEvent.selectOptions(
        screen.getByLabelText(ja ? '表示するジョブ' : 'Show jobs'),
        'decided',
      );
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      await userEvent.click(
        await screen.findByRole('button', {
          name: ja ? 'ジョブの履歴を表示' : 'Show job activity',
        }),
      );
      const area = within(
        screen.getByRole('region', { name: ja ? 'ジョブの記録' : 'Recorded job activity' }),
      );
      const label = ja ? 'イベントID（完全一致）' : 'Exact event ID';
      const input = await area.findByLabelText(label);
      expect(input).toHaveAttribute('autocomplete', 'off');
      expect(input).not.toHaveAttribute('name');
      const initial = calls.length;
      const go = area.getByRole('button', { name: ja ? '記録へ移動' : 'Go to event' });
      for (const value of ['', 'id/other#42', 'id/Other', audit.id]) {
        fireEvent.change(input, { target: { value } });
        await userEvent.click(go);
        expect(input).toHaveFocus();
        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(area.getByRole('status')).toHaveTextContent(
          !value
            ? ja
              ? /入力してください/
              : /Enter an event/
            : value === audit.id
              ? ja
                ? /複数/
                : /Multiple/
              : ja
                ? /一致する記録がありません/
                : /No exact/,
        );
      }
      fireEvent.change(input, { target: { value: target.id } });
      await userEvent.keyboard('{Enter}');
      expect(area.getAllByRole('listitem')[1]).toHaveFocus();
      expect(input).toHaveValue('');
      expect(input).toHaveAttribute('aria-invalid', 'false');
      await userEvent.keyboard('{Escape}');
      expect(input).toHaveFocus();
      expect(input).toHaveValue('');
      expect(calls).toHaveLength(initial);
      fireEvent.change(input, { target: { value: 'private' } });
      await userEvent.click(
        area.getByRole('button', { name: ja ? '履歴を更新' : 'Refresh activity' }),
      );
      expect(await area.findByLabelText(label)).toHaveValue('');
      expect(calls.slice(initial)).toEqual(['GET ' + activityPath]);
    },
  );
  it.each(['en', 'ja'] as const)(
    'compares all overlapping positions without keeping older values or treating a revision as an addition in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const current = [
        { ...audit, id: 'same', kind: 'convert_queued' },
        audit,
        { ...audit, id: 'third', at: '2026-11-28T00:00:00Z' },
        { ...audit, id: 'third', kind: 'convert_cancelled' },
        { ...audit, id: 'extra' },
      ];
      const previous = [
        { ...audit, id: 'same' },
        audit,
        { ...audit, id: 'third' },
        { ...audit, id: 'private-old', at: '2026-01-01T02:00:00Z' },
      ];
      const history = [receipt(previous), receipt(current), receipt(current.slice(0, 3))];
      const calls: string[] = [];
      const decided = { ...job, status: 'approved', previewReady: false };
      mount(async (url, init) => {
        calls.push(init?.method + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [decided] });
        if (url.endsWith('/job%2Fa')) return json(decided);
        if (url === activityPath) return history.shift()!;
        throw Error(url);
      }, locale);
      await userEvent.selectOptions(
        screen.getByLabelText(ja ? '表示するジョブ' : 'Show jobs'),
        'decided',
      );
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      await userEvent.click(
        await screen.findByRole('button', {
          name: ja ? 'ジョブの履歴を表示' : 'Show job activity',
        }),
      );
      const area = within(
        screen.getByRole('region', { name: ja ? 'ジョブの記録' : 'Recorded job activity' }),
      );
      const title = ja ? '違いのある位置を比較（3件）' : 'Compare changed positions (3)';
      const refresh = await area.findByRole('button', {
        name: ja ? '履歴を更新' : 'Refresh activity',
      });
      expect(area.queryByText(title)).toBeNull();
      const before = calls.length;
      await userEvent.click(refresh);
      const summary = await area.findByText(title);
      expect(
        area.queryByText(/private-old|2026-01-01|Added since last check|前回の確認後に追加/),
      ).toBeNull();
      await userEvent.click(summary);
      const controls = within(summary.closest('details')!).getAllByRole('button');
      expect(controls.map((b) => b.textContent)).toEqual(
        ja
          ? [
              '1件目を見る · 種類',
              '3件目を見る · 記録日時',
              '4件目を見る · イベントID · 種類 · 記録日時',
            ]
          : [
              'View position 1 · Event type',
              'View position 3 · Recorded time',
              'View position 4 · Event ID · Event type · Recorded time',
            ],
      );
      for (const [i, index] of [0, 2, 3].entries()) {
        controls[i]!.focus();
        await userEvent.keyboard('{Enter}');
        expect(area.getAllByRole('listitem')[index]).toHaveFocus();
      }
      expect(calls.slice(before)).toEqual(['GET ' + activityPath]);
      await userEvent.click(refresh);
      await area.findByText(ja ? /途中で履歴/ : /ends earlier/);
      expect(area.queryByText(title)).toBeNull();
      expect(area.getAllByRole('listitem')).toHaveLength(3);
    },
  );
  it.each(['en', 'ja'] as const)(
    'compares only consecutive successful activity reads in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const added = { ...audit, id: 'second' };
      const revised = { ...added, at: '2026-11-28T00:00:00Z' };
      const history = [
        receipt([]),
        receipt([audit]),
        receipt([audit, added]),
        receipt([audit, added]),
        receipt([audit, revised]),
        receipt([revised, audit]),
        receipt([revised]),
        receipt([]),
        receipt([audit]),
        receipt([audit, audit]),
        json({ error: 'not_found' }, 404),
        receipt([audit, added]),
        receipt([audit]),
      ];
      const calls: string[] = [];
      const decided = { ...job, status: 'approved', previewReady: false };
      mount(async (url, init) => {
        calls.push(init?.method + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [decided] });
        if (url.endsWith('/job%2Fa')) return json(decided);
        if (url === activityPath) return history.shift()!;
        throw Error(url);
      }, locale);
      await userEvent.selectOptions(
        screen.getByLabelText(ja ? '表示するジョブ' : 'Show jobs'),
        'decided',
      );
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      const show = await screen.findByRole('button', {
        name: ja ? 'ジョブの履歴を表示' : 'Show job activity',
      });
      const previous = calls.length;
      await userEvent.click(show);
      const area = within(
        screen.getByRole('region', { name: ja ? 'ジョブの記録' : 'Recorded job activity' }),
      );
      const refresh = await area.findByRole('button', {
        name: ja ? '履歴を更新' : 'Refresh activity',
      });
      const newRow = ja ? /前回の確認後に追加/ : /Added since last check/;
      const changed = ja ? /履歴が変わりました/ : /activity list changed/;
      const jump = ja ? '最初の追加記録へ（全2件中2件目）' : 'Go to first added record (2 of 2)';
      for (const id of ['audit-1', 'second']) {
        await userEvent.click(refresh);
        expect((await area.findByText(newRow)).closest('li')).toHaveTextContent(id);
        expect(refresh).toHaveFocus();
        if (id === 'second') {
          await userEvent.click(area.getByRole('button', { name: jump }));
          expect(area.getAllByRole('listitem')[1]).toHaveFocus();
          await userEvent.tab();
          expect(
            area.getByRole('button', {
              name: ja ? '履歴の操作に戻る' : 'Back to activity controls',
            }),
          ).toHaveFocus();
          await userEvent.keyboard('{Enter}');
          expect(refresh).toHaveFocus();
        } else {
          expect(area.queryByRole('button', { name: jump })).toBeNull();
        }
      }
      await userEvent.click(refresh);
      await area.findByText(ja ? /変更はありません/ : /No changes since/);
      expect(area.queryByText(newRow)).toBeNull();
      expect(area.queryByRole('button', { name: jump })).toBeNull();
      const revisedJump = ja ? /最初の違いへ/ : /Go to first difference/;
      for (const position of [2, 1]) {
        await userEvent.click(refresh);
        const message = await area.findByText(changed);
        expect(message).toHaveTextContent(
          ja ? '最初の違いは' + position + '件目です' : 'First difference at position ' + position,
        );
        expect(area.queryByText(newRow)).toBeNull();
        const before = calls.length;
        await userEvent.click(area.getByRole('button', { name: revisedJump }));
        const row = area.getAllByRole('listitem')[position - 1]!;
        expect(row).toHaveFocus();
        expect(row).toHaveTextContent('second');
        await userEvent.tab();
        await userEvent.keyboard('{Enter}');
        expect(refresh).toHaveFocus();
        expect(calls).toHaveLength(before);
      }
      for (const count of [1, 0]) {
        await userEvent.click(refresh);
        const shorter = await area.findByText(ja ? /途中で履歴/ : /ends earlier/);
        expect(shorter).toHaveTextContent(
          ja ? '今回は' + count + '件です' : 'Current count ' + count,
        );
        expect(area.queryByRole('button', { name: revisedJump })).toBeNull();
        expect(area.queryAllByRole('listitem')).toHaveLength(count);
      }
      await userEvent.click(refresh);
      await area.findByText(newRow);
      await userEvent.click(refresh);
      await area.findByText(ja ? /記録IDが重複/ : /Repeated event IDs/);
      expect(area.queryByText(newRow)).toBeNull();
      expect(area.queryByRole('button', { name: revisedJump })).toBeNull();
      await userEvent.click(refresh);
      await area.findByRole('alert');
      expect(area.queryAllByRole('listitem')).toHaveLength(0);
      await userEvent.click(
        area.getByRole('button', { name: ja ? '履歴を再取得' : 'Retry activity' }),
      );
      expect(await area.findAllByRole('listitem')).toHaveLength(2);
      expect(area.queryByText(newRow)).toBeNull();
      expect(area.queryByText(changed)).toBeNull();
      await userEvent.click(show);
      await userEvent.click(show);
      expect(await area.findAllByRole('listitem')).toHaveLength(1);
      expect(area.queryByText(changed)).toBeNull();
      expect(calls.slice(previous)).toEqual(Array(13).fill('GET ' + activityPath));
    },
  );
  it.each(['en', 'ja'] as const)(
    'navigates by event type in %s without changing the receipt or dropping duplicate rows',
    async (locale) => {
      const ja = locale === 'ja';
      const events = [
        audit,
        { ...audit, id: 'second', kind: 'convert_queued', at: '2026-11-30T08:59:59.999999+09:00' },
        audit,
        { ...audit, id: 'fourth', kind: 'review_approved' },
      ];
      const history = [receipt(events), receipt(events.slice(1))];
      const calls: string[] = [];
      const decided = { ...job, status: 'approved', previewReady: false };
      mount(async (url, init) => {
        calls.push(init?.method + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [decided] });
        if (url.endsWith('/job%2Fa')) return json(decided);
        if (url === activityPath) return history.shift()!;
        throw Error(url);
      }, locale);
      await userEvent.selectOptions(
        screen.getByLabelText(ja ? '表示するジョブ' : 'Show jobs'),
        'decided',
      );
      await userEvent.click(await screen.findByRole('button', { name: job.id }));
      await userEvent.click(
        await screen.findByRole('button', {
          name: ja ? 'ジョブの履歴を表示' : 'Show job activity',
        }),
      );
      const area = within(
        screen.getByRole('region', { name: ja ? 'ジョブの記録' : 'Recorded job activity' }),
      );
      const name = ja ? '種類から探す' : 'Find by event type';
      const kind = await area.findByRole('combobox', { name });
      const start = calls.length;
      const position = ja ? '履歴内の位置' : 'Position in history';
      const go = ja ? '選んだ記録へ' : 'Go to selected entry';
      expect(area.queryByRole('combobox', { name: position })).toBeNull();
      expect(
        within(kind).getByRole('option', { name: ja ? '変換拒否 (2)' : 'Conversion refused (2)' }),
      ).toBeVisible();
      await userEvent.selectOptions(kind, 'convert_refused');
      expect(
        area.getByText(
          ja ? /変換拒否 · 全4件中2件が該当/ : /Conversion refused · 2 of 4 entries match/,
        ),
      ).toBeVisible();
      const choose = area.getByRole('combobox', { name: position });
      expect(
        within(choose)
          .getAllByRole('option')
          .map((r) => r.textContent),
      ).toEqual(ja ? ['全4件中1件目', '全4件中3件目'] : ['1 of 4', '3 of 4']);
      await userEvent.selectOptions(choose, '1');
      await userEvent.click(area.getByRole('button', { name: go }));
      const rows = area.getAllByRole('listitem');
      expect(rows).toHaveLength(4);
      expect(rows[2]).toHaveFocus();
      expect(rows[2]).toHaveTextContent(ja ? '同じIDの記録あり' : 'Shared event ID');
      const back = ja ? '直前の移動元に戻る' : 'Return to last shortcut';
      await userEvent.keyboard('{Shift>}{Escape}{/Shift}');
      expect(rows[2]).toHaveFocus();
      await userEvent.click(area.getByRole('button', { name: back }));
      expect(area.getByRole('button', { name: go })).toHaveFocus();
      expect(choose).toHaveValue('1');
      expect(area.queryByRole('button', { name: back })).toBeNull();
      const from = area.getByLabelText(ja ? '記録開始日（UTC）' : 'Recorded from (UTC)');
      const through = area.getByLabelText(ja ? '記録終了日（UTC）' : 'Recorded through (UTC)');
      fireEvent.change(through, { target: { value: '2026-11-29' } });
      expect(area.getByText(ja ? /全4件中0件が該当/ : /0 of 4 entries match/)).toBeVisible();
      expect(area.queryByRole('button', { name: go })).toBeNull();
      expect(kind).toHaveValue('convert_refused');
      await userEvent.selectOptions(kind, '');
      fireEvent.change(from, { target: { value: '2026-11-29' } });
      const matches = area.getByRole('combobox', { name: position });
      expect(matches).toHaveValue('0');
      expect(matches).toHaveTextContent(ja ? '全4件中2件目' : '2 of 4');
      await userEvent.click(area.getByRole('button', { name: go }));
      expect(rows[1]).toHaveFocus();
      expect(rows[1]).toHaveTextContent('2026-11-29');
      expect(area.getAllByRole('listitem')).toHaveLength(4);
      fireEvent.change(from, { target: { value: '2026-11-30' } });
      expect(from).toHaveAttribute('aria-invalid', 'true');
      expect(area.queryByRole('combobox', { name: position })).toBeNull();
      await userEvent.click(
        area.getByRole('button', { name: ja ? '日付をクリア' : 'Clear dates' }),
      );
      expect(from).toHaveFocus();
      expect(through).toHaveValue('');
      fireEvent.change(from, { target: { value: '2026-11-30' } });
      await userEvent.selectOptions(kind, 'review_approved');
      await userEvent.click(area.getByRole('button', { name: go }));
      expect(rows[3]).toHaveFocus();
      expect(rows[3]).not.toHaveTextContent(ja ? '一致した判断' : 'Matches decision receipt');
      expect(calls).toHaveLength(start);
      await userEvent.click(
        area.getByRole('button', { name: ja ? '履歴を更新' : 'Refresh activity' }),
      );
      expect(await area.findByRole('combobox', { name })).toHaveValue('');
      expect(area.getByLabelText(ja ? '記録開始日（UTC）' : 'Recorded from (UTC)')).toHaveValue('');
      expect(area.queryByRole('combobox', { name: position })).toBeNull();
      expect(area.queryByRole('button', { name: go })).toBeNull();
      expect(area.queryByRole('button', { name: back })).toBeNull();
      expect(calls.slice(start)).toEqual(['GET ' + activityPath]);
    },
  );
  it('loads historical activity on demand, tolerates an unavailable endpoint and retries only the activity read', async () => {
    const actions: string[] = [];
    let attempts = 0;
    mount(async (url, init) => {
      actions.push(init?.method + ' ' + url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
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
      'Shared event ID · Conversion refused · 2026-11-30T00:05:00Z · Event ID audit-1',
      'Shared event ID · Same time as previous entry · Conversion refused · 2026-11-30T00:05:00Z · Event ID audit-1',
      'Earlier than previous entry · Review approved · 2026-11-29T00:00:00Z · Event ID decision-5',
    ]);
    expect(actions.slice(initial)).toEqual(Array(3).fill('GET ' + activityPath));
  });
  it('discards a late activity read when the guardian records a decision', async () => {
    let finish!: (data: Response) => void;
    let attempts = 0;
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
      if (url.endsWith('/job%2Fa')) return json(job);
      if (url.endsWith('/preview'))
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      if (url.endsWith('/reject'))
        return json({
          job: { ...job, status: 'rejected', previewReady: false },
          intendedAudit: rejectionAudit('decided'),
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

describe('search across pending review pages', () => {
  it.each(['en', 'ja'] as const)(
    'searches locally, rechecks a selected job and restores the previous page in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const button = (name: string) => screen.findByRole('button', { name });
      const first = Array.from({ length: 25 }, (_, i) => ({ ...job, id: 'lesson/' + i }));
      const wanted = {
        ...job,
        id: 'lesson/0',
        sourceRef: 'library:算数',
        targetEnrollmentId: 'target-A',
      };
      first[0] = wanted;
      const second = pendingPath + '&cursor=lesson%2F24';
      const calls: string[] = [];
      let decided = false;
      mount(async (url, init) => {
        calls.push((init?.method ?? 'GET') + ' ' + url);
        if (url === pendingPath)
          return json({ familyId: 'family', jobs: first, nextCursor: 'lesson/24' });
        if (url === second) return json({ familyId: 'family', jobs: [job], nextCursor: null });
        const done = { ...wanted, status: 'approved', previewReady: false };
        if (url === queuePath)
          return json({
            familyId: 'family',
            jobs: [decided ? done : wanted, ...first.slice(1), job, { ...done, id: 'closed' }],
          });
        if (url === queuePath + '/lesson%2F0') {
          decided = true;
          return json(done);
        }
        throw Error(url);
      }, locale);
      await userEvent.click(await button(ja ? '次のページ' : 'Next reviews'));
      await button(job.id);
      await userEvent.click(
        await button(ja ? 'レビュー待ちをすべて検索' : 'Search all pending reviews'),
      );
      const input = await screen.findByRole('searchbox');
      await userEvent.type(input, ' target-A ');
      await button(wanted.id);
      expect(screen.queryByRole('button', { name: job.id })).toBeNull();
      expect(screen.queryByRole('button', { name: 'closed' })).toBeNull();
      await userEvent.clear(input);
      await userEvent.type(input, 'job/a');
      await button(job.id);
      expect(screen.queryByRole('button', { name: wanted.id })).toBeNull();
      await userEvent.clear(input);
      await userEvent.type(input, '算数');
      await userEvent.click(await button(wanted.id));
      await userEvent.click(await button(ja ? '一覧に戻る' : 'Back to queue'));
      await screen.findByText(
        ja
          ? '検索条件に一致するレビュー待ちのジョブはありません。'
          : 'No pending reviews match this search.',
      );
      expect(screen.getByRole('searchbox')).toHaveValue('算数');
      await userEvent.click(
        await button(ja ? '検索を閉じて元のページに戻る' : 'Close search and return to page'),
      );
      await button(job.id);
      expect(screen.queryByRole('searchbox')).toBeNull();
      expect(calls).toEqual(
        [pendingPath, second, queuePath, queuePath + '/lesson%2F0', queuePath, second].map(
          (path) => 'GET ' + path,
        ),
      );
    },
  );

  it('does not show a partial result when a family response is invalid', async () => {
    mount(async (url) =>
      url === pendingPath
        ? json({ familyId: 'family', jobs: [job], nextCursor: null })
        : json({ familyId: 'family', jobs: [job, { ...job, id: 'outside', familyId: 'other' }] }),
    );
    await screen.findByRole('button', { name: job.id });
    await userEvent.click(screen.getByRole('button', { name: 'Search all pending reviews' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: job.id })).toBeNull();
    expect(screen.queryByRole('button', { name: 'outside' })).toBeNull();
  });

  it('discards a slow search response after leaving the pending queue', async () => {
    let finish!: (value: Response) => void;
    let count = 0;
    mount(async (url) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
      if (!count++)
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return json({ familyId: 'family', jobs: [] });
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Search all pending reviews' }),
    );
    await userEvent.type(screen.getByRole('searchbox'), 'local text');
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'queued');
    await screen.findByText('No queued lessons are available to prepare or cancel.');
    await act(async () => finish(json({ familyId: 'family', jobs: [queued] })));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.queryByRole('button', { name: queued.id })).toBeNull();
  });
});

describe('guardian request dates', () => {
  it.each(['pending', 'queued'] as const)(
    'filters %s by request instant without sending dates',
    async (view) => {
      const base = view === 'queued' ? queued : job;
      const match = {
        ...base,
        id: 'inside',
        createdAt: '2026-11-29T08:59:59.999999+09:00',
        updatedAt: '2026-12-01T05:00:00Z',
      };
      const rows = [
        { ...match, id: 'before', createdAt: '2026-11-28T08:59:59+09:00' },
        { ...match, id: 'start', createdAt: '2026-11-28T00:00:00Z' },
        match,
        { ...match, id: 'after', createdAt: '2026-11-29T00:00:00Z' },
        { ...match, id: 'other', targetEnrollmentId: 'other' },
      ];
      const reads: string[] = [];
      mount(async (url, init) => {
        reads.push((init?.method ?? 'GET') + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [job], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: rows });
        if (url === queuePath + '/inside') return json(match);
        throw Error(url);
      });
      await screen.findByRole('button', { name: job.id });
      const button = (name: string) => screen.getByRole('button', { name });
      const missing = (name: string) => expect(screen.queryByRole('button', { name })).toBeNull();
      const open = () => userEvent.click(button('Search all pending reviews'));
      if (view === 'queued')
        await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
      else await open();
      await screen.findByRole('button', { name: 'inside' });
      const change = (label: string, value: string) =>
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
      expect(screen.getAllByText('UTC date: 2026-11-28')).toHaveLength(2);
      expect(screen.getByText('UTC date: 2026-11-27')).toBeVisible();
      expect(screen.getAllByText(match.createdAt)[0]).toHaveAttribute('datetime', match.createdAt);
      const from = 'Requested from (UTC)';
      const through = 'Requested through (UTC)';
      change(from, '2026-11-28');
      change(through, '2026-11-28');
      missing('before');
      missing('after');
      expect(button('start')).toBeVisible();
      await userEvent.selectOptions(screen.getByLabelText('Exact enrollment ID'), 'enrollment-1');
      missing('other');
      change(from, '2026-11-29');
      expect(screen.getByRole('alert')).toHaveTextContent('Start date');
      missing('inside');
      change(from, '2026-11-28');
      await userEvent.type(screen.getByRole('searchbox'), 'inside');
      missing('start');
      expect(button('inside')).toBeVisible();
      expect(reads).toEqual(['GET ' + pendingPath, 'GET ' + queuePath]);
      if (view === 'pending') {
        await userEvent.click(button('inside'));
        await userEvent.click(await screen.findByRole('button', { name: 'Back to queue' }));
        await screen.findByRole('button', { name: 'inside' });
        expect(screen.getByLabelText(through)).toHaveValue('2026-11-28');
        await userEvent.click(button('Close search and return to page'));
        await screen.findByRole('button', { name: job.id });
        expect(screen.queryByLabelText(from)).toBeNull();
        await open();
        await screen.findByRole('button', { name: 'before' });
        expect(screen.getByLabelText(from)).toHaveValue('');
      } else {
        await userEvent.click(button('Clear dates'));
        expect(screen.getByLabelText(from)).toHaveFocus();
        expect(screen.getByRole('searchbox')).toHaveValue('inside');
      }
    },
  );
});

describe('catalog checks after approval', () => {
  const approved = { ...job, status: 'approved', previewReady: false };
  const detail = queuePath + '/job%2Fa';
  const readback = { ...approved, decisionAuditId: 'approval-712', catalogStatus: 'listed' };
  async function approve(results: unknown[], locale: 'en' | 'ja' = 'en') {
    const requests: string[] = [];
    let decided = false;
    mount(async (url, init) => {
      requests.push((init?.method ?? 'GET') + ' ' + url);
      if (url === pendingPath)
        return json({
          familyId: 'family',
          jobs: [job, { ...job, id: 'another' }],
          nextCursor: null,
        });
      if (url === detail) return json(decided ? results.shift() : job);
      if (url === detail + '/preview')
        return json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
      if (url === detail + '/approve' && init?.method === 'POST') {
        decided = true;
        return json({
          job: approved,
          intendedAudit: {
            ...rejectionAudit('approval-712'),
            kind: 'review_approved',
            metadata: { previousStatus: 'needs_review', newStatus: 'approved' },
          },
        });
      }
      throw Error('Unexpected request');
    }, locale);
    const ja = locale === 'ja';
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await click(job.id);
    await click(ja ? 'デモジョブを承認' : 'Approve demo job');
    await click(ja ? '判断を確定' : 'Confirm decision');
    await screen.findByText(/approval-712/);
    expect(requests.at(-1)).toBe('POST ' + detail + '/approve');
    return { requests, click };
  }
  it('hides approval details while away and rechecks the listing once on return', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get');
    try {
      const { requests, click } = await approve(
        [readback, { ...readback, catalogStatus: 'not_listed' }],
        'ja',
      );
      await click('一覧への掲載状況を確認');
      await screen.findByText(/一覧にありました/);
      hidden.mockReturnValue(true);
      fireEvent(document, new Event('visibilitychange'));
      expect(screen.queryByText(/一覧にありました|approval-712/)).toBeNull();
      fireEvent(window, new Event('pagehide'));
      hidden.mockReturnValue(false);
      fireEvent(document, new Event('visibilitychange'));
      expect(requests.filter((request) => request === 'GET ' + detail)).toHaveLength(2);
      fireEvent(window, new Event('pageshow'));
      await screen.findByText(/一覧にありませんでした/);
      expect(requests.slice(-3)).toEqual([
        'POST ' + detail + '/approve',
        'GET ' + detail,
        'GET ' + detail,
      ]);
      expect(screen.getByText(/approval-712/)).toBeVisible();
    } finally {
      hidden.mockRestore();
    }
  });

  it.each(['en', 'ja'] as const)(
    'checks the current listing without repeating approval or requesting a new preview in %s',
    async (locale) => {
      const ja = locale === 'ja';
      const { requests, click } = await approve(
        [readback, { ...readback, catalogStatus: 'not_listed' }],
        locale,
      );
      const listed = ja ? /一覧にありました/ : /was in the approved catalog/;
      expect(screen.queryByText(listed)).toBeNull();
      await click(ja ? '一覧への掲載状況を確認' : 'Check catalog status');
      await screen.findByText(listed);
      await click(ja ? '一覧への掲載状況を再確認' : 'Check catalog status again');
      await screen.findByText(
        ja ? /一覧にありませんでした/ : /was absent from the approved catalog/,
      );
      expect(screen.queryByText(listed)).toBeNull();
      expect(screen.getByText(/approval-712/)).toBeVisible();
      expect(requests.slice(-3)).toEqual([
        'POST ' + detail + '/approve',
        'GET ' + detail,
        'GET ' + detail,
      ]);
    },
  );
  it.each([
    { ...readback, updatedAt: '2026-11-28T02:00:00.001Z' },
    { ...readback, decisionAuditId: 'replacement' },
    { ...approved, catalogStatus: 'not_listed' },
    { ...approved, status: 'rejected', decisionAuditId: 'approval-712' },
    job,
  ])('requires the same decision on a read-only retry (%j)', async (changed) => {
    const { requests, click } = await approve([readback, changed, readback]);
    await click('Check catalog status');
    await screen.findByText(/was in the approved catalog/);
    await click('Check catalog status again');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'decision receipt could not be verified',
    );
    expect(screen.queryByText(/approved catalog/)).toBeNull();
    expect(screen.queryByText(/replacement/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Open next review/ })).toBeNull();
    await click('Refresh status');
    await screen.findByText(/was in the approved catalog/);
    expect(screen.getByRole('button', { name: /Open next review/ })).toBeVisible();
    expect(requests.slice(-4)).toEqual([
      'POST ' + detail + '/approve',
      ...Array(3).fill('GET ' + detail),
    ]);
  });
});

describe('returning to a guardian decision', () => {
  const detail = queuePath + '/job%2Fa';
  const queue = () => json({ familyId: 'family', jobs: [job], nextCursor: null });
  const preview = () => json({ error: 'not_implemented', media: 'not_served', jobId: job.id }, 501);
  const click = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  const hide = () => fireEvent(window, new Event('pagehide'));
  const show = () => fireEvent(window, new Event('pageshow'));

  it.each(['Approve demo job', 'Reject demo job'])(
    'discards an unsubmitted %s and checks eligibility again',
    async (action) => {
      const requests: string[] = [];
      let eligible = true;
      mount(async (url, init) => {
        requests.push((init?.method ?? 'GET') + ' ' + url);
        if (url === pendingPath) return queue();
        if (url === detail)
          return json(
            eligible
              ? job
              : { ...job, status: 'cancelled', errorCode: 'consent_revoked', previewReady: false },
          );
        if (url === detail + '/preview') return preview();
        throw Error('Unexpected request');
      });
      await click(job.id);
      await click(action);
      expect(screen.getByRole('button', { name: 'Confirm decision' })).toBeVisible();
      hide();
      expect(screen.queryByRole('button', { name: 'Confirm decision' })).toBeNull();
      expect(screen.queryByText(job.sourceRef)).toBeNull();
      eligible = false;
      show();
      show();
      expect(await screen.findByText('Cancelled')).toBeVisible();
      expect(screen.queryByRole('button', { name: action })).toBeNull();
      expect(requests).toEqual([
        'GET ' + pendingPath,
        'GET ' + detail,
        'GET ' + detail + '/preview',
        'GET ' + detail,
      ]);
    },
  );

  it('requires a new choice after another eligible preview', async () => {
    let resolve!: (response: Response) => void;
    const fresh = new Promise<Response>((done) => {
      resolve = done;
    });
    let previews = 0;
    mount(async (url) => {
      if (url === pendingPath) return queue();
      if (url === detail) return json(job);
      if (url === detail + '/preview') return ++previews === 1 ? preview() : fresh;
      throw Error('Unexpected request');
    });
    await click(job.id);
    await click('Approve demo job');
    hide();
    show();
    await screen.findByText(job.sourceRef);
    expect(screen.queryByRole('button', { name: 'Confirm decision' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).toBeNull();
    await act(async () => resolve(preview()));
    expect(await screen.findByRole('button', { name: 'Approve demo job' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Confirm decision' })).toBeNull();
    expect(previews).toBe(2);
  });

  it('ignores a preview that finishes after the next visit', async () => {
    let resolve!: (response: Response) => void;
    const stale = new Promise<Response>((done) => {
      resolve = done;
    });
    let previews = 0;
    mount(async (url) => {
      if (url === pendingPath) return queue();
      if (url === detail) return json(job);
      if (url === detail + '/preview') return ++previews === 1 ? stale : preview();
      throw Error('Unexpected request');
    });
    await click(job.id);
    await screen.findByText('library:sample');
    expect(previews).toBe(1);
    hide();
    show();
    await click('Approve demo job');
    await act(async () => resolve(json({ error: 'gone' }, 410)));
    expect(screen.getByRole('button', { name: 'Confirm decision' })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(previews).toBe(2);
  });

  it('does not request a preview when preparation finishes on a hidden page', async () => {
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>((done) => {
      resolve = done;
    });
    const requests: string[] = [];
    mount(async (url, init) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath) return json({ familyId: 'family', jobs: [queued] });
      requests.push((init?.method ?? 'GET') + ' ' + url);
      if (init?.method === 'POST') return pending;
      if (url === detail) return json(requests.length === 1 ? queued : ready);
      if (url === detail + '/preview') return preview();
      throw Error('Unexpected request');
    });
    await openQueued();
    await click('Prepare demo for review');
    hide();
    await act(async () => resolve(json({ job: ready })));
    expect(requests).toEqual([
      'GET ' + detail,
      'POST /api/families/family/jobs/job%2Fa/prepare-demo-review',
    ]);
    expect(screen.queryByText(job.sourceRef)).toBeNull();
    show();
    expect(await screen.findByRole('button', { name: 'Approve demo job' })).toBeVisible();
    expect(requests.slice(2)).toEqual(['GET ' + detail, 'GET ' + detail + '/preview']);
  });

  it('waits for an in-flight rejection and checks the same receipt without another POST', async () => {
    let resolve!: (response: Response) => void;
    const submitted = new Promise<Response>((done) => {
      resolve = done;
    });
    let reads = 0,
      writes = 0;
    const rejected = { ...job, status: 'rejected', previewReady: false };
    mount(async (url, init) => {
      if (url === pendingPath) return queue();
      if (url === detail)
        return json(
          ++reads === 1
            ? job
            : { ...rejected, decisionAuditId: reads === 2 ? 'different' : 'original' },
        );
      if (url === detail + '/preview') return preview();
      if (url === detail + '/reject' && init?.method === 'POST') {
        writes++;
        return submitted;
      }
      throw Error('Unexpected request');
    });
    await click(job.id);
    await click('Reject demo job');
    await click('Confirm decision');
    hide();
    show();
    expect(reads).toBe(1);
    expect(screen.queryByRole('button', { name: 'Confirm decision' })).toBeNull();
    await act(async () =>
      resolve(json({ job: rejected, intendedAudit: rejectionAudit('original') })),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'decision receipt could not be verified',
    );
    expect(screen.queryByText(/different/)).toBeNull();
    await click('Refresh status');
    await screen.findByText(/original/);
    expect(writes).toBe(1);
    expect(reads).toBe(3);
  });
});

it.each(['queued', 'decided', 'stopped'] as const)(
  'keeps an exact requester in the %s list until explicitly cleared or switching queues',
  async (view) => {
    const base =
      view === 'queued'
        ? queued
        : {
            ...job,
            status: view === 'decided' ? 'approved' : 'cancelled',
            previewReady: false,
          };
    const other = { ...base, id: 'other-job', requestedByGuardianId: 'Guardian' };
    const requests: string[] = [];
    let reads = 0;
    mount(async (url, init) => {
      requests.push((init?.method ?? 'GET') + ' ' + url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath)
        return json({ familyId: 'family', jobs: ++reads === 1 ? [base, other] : [other] });
      if (url === queuePath + '/job%2Fa')
        return json({ ...base, requestedByGuardianId: 'Guardian' });
      throw Error(url);
    });
    const label = 'Exact requesting guardian ID';
    const switchTo = (value: string) =>
      userEvent.selectOptions(screen.getByLabelText('Show jobs'), value);
    await switchTo(view);
    const requester = await screen.findByLabelText(label);
    await userEvent.selectOptions(requester, 'guardian');
    expect(screen.queryByRole('button', { name: other.id })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: job.id }));
    await screen.findByRole('alert');
    await userEvent.click(
      screen.getByRole('button', { name: /Back to (queue|past decisions|stopped conversions)/ }),
    );
    await screen.findByRole('option', { name: 'Guardian' });
    expect(screen.getByLabelText(label)).toHaveValue('guardian');
    expect(screen.queryByRole('listitem')).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText(label), '');
    expect(await screen.findByRole('button', { name: other.id })).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText(label), 'Guardian');
    await switchTo('pending');
    expect(screen.queryByLabelText(label)).toBeNull();
    await switchTo(view);
    expect(await screen.findByLabelText(label)).toHaveValue('');
    expect(requests.every((r) => r.startsWith('GET ') && !/guardian|preview/i.test(r))).toBe(true);
  },
);

it.each(['pending', 'queued', 'decided', 'stopped'] as const)(
  'projects my exact requests within the %s filters without another read',
  async (view) => {
    const base =
      view === 'pending'
        ? job
        : view === 'queued'
          ? queued
          : { ...job, status: view === 'decided' ? 'approved' : 'failed', previewReady: false };
    const other = { ...base, id: 'job/b', requestedByGuardianId: 'Guardian' };
    const reads: string[] = [];
    mount(async (url, init) => {
      reads.push((init?.method ?? 'GET') + ' ' + url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath)
        return json({ familyId: 'family', jobs: [base, other, { ...base, id: 'extra' }] });
      throw Error(url);
    });
    const mine = () => screen.getByRole('checkbox', { name: /Only lessons I requested/ });
    expect(screen.queryByRole('checkbox', { name: /Only lessons I requested/ })).toBeNull();
    if (view === 'pending')
      await userEvent.click(screen.getByRole('button', { name: 'Search all pending reviews' }));
    else await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
    const requester = await screen.findByLabelText('Exact requesting guardian ID');
    const before = [...reads];
    expect(mine()).toHaveAccessibleName('Only lessons I requested (2)');
    await userEvent.selectOptions(requester, 'Guardian');
    expect(mine()).not.toBeChecked();
    await userEvent.type(screen.getByRole('searchbox'), 'job/');
    expect(mine()).toHaveAccessibleName('Only lessons I requested (1)');
    await userEvent.click(mine());
    expect(requester).toHaveValue('guardian');
    expect(screen.getByRole('button', { name: job.id })).toBeVisible();
    expect(screen.queryByRole('button', { name: other.id })).toBeNull();
    await userEvent.type(screen.getByRole('searchbox'), 'b');
    expect(mine()).toHaveAccessibleName('Only lessons I requested (0)');
    expect(mine()).toBeChecked();
    expect(screen.queryByRole('listitem')).toBeNull();
    await userEvent.click(mine());
    expect(requester).toHaveValue('');
    expect(screen.getByRole('button', { name: other.id })).toBeVisible();
    await userEvent.selectOptions(requester, 'guardian');
    expect(mine()).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(mine()).not.toBeChecked();
    expect(reads).toEqual(before);
  },
);

it.each(['pending', 'queued', 'decided', 'stopped'] as const)(
  'clears all %s filters locally and returns focus to the search box',
  async (view) => {
    const history = view === 'decided' || view === 'stopped';
    const base =
      view === 'pending'
        ? job
        : view === 'queued'
          ? queued
          : { ...job, status: view === 'decided' ? 'approved' : 'failed', previewReady: false };
    const requests: string[] = [];
    mount(async (url, init) => {
      requests.push((init?.method ?? 'GET') + ' ' + url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath) return json({ familyId: 'family', jobs: [base] });
      throw Error(url);
    });
    const clear = () => screen.queryByRole('button', { name: 'Clear all filters' });
    expect(clear()).toBeNull();
    if (view === 'pending')
      await userEvent.click(screen.getByRole('button', { name: 'Search all pending reviews' }));
    else await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
    await screen.findByRole('button', { name: base.id });
    const before = [...requests];
    const search = screen.getByRole('searchbox');
    const exact = ['Exact enrollment ID', 'Exact requesting guardian ID', 'Exact source reference'];
    const values = ['enrollment-1', 'guardian', 'library:sample'];
    const outcome = view === 'decided' ? 'Review decision' : 'Conversion outcome';
    const kind = history ? 'Updated' : 'Requested';
    const dates = [kind + ' from (UTC)', kind + ' through (UTC)'];
    expect(clear()).toBeNull();
    if (history)
      await userEvent.selectOptions(
        screen.getByLabelText(outcome),
        view === 'decided' ? 'rejected' : 'cancelled',
      );
    for (const [index, label] of exact.entries())
      await userEvent.selectOptions(screen.getByLabelText(label), values[index]!);
    await userEvent.type(search, 'unknown');
    for (const [index, label] of dates.entries())
      fireEvent.change(screen.getByLabelText(label), {
        target: { value: index ? '2026-11-19' : '2026-11-20' },
      });
    expect(screen.queryByRole('button', { name: base.id })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(search).toHaveFocus();
    expect(search).toHaveValue('');
    for (const label of [...dates, ...exact]) expect(screen.getByLabelText(label)).toHaveValue('');
    if (history) expect(screen.getByLabelText(outcome)).toHaveValue('all');
    expect(screen.getByLabelText('Show jobs')).toHaveValue(view);
    expect(screen.getByRole('button', { name: base.id })).toBeVisible();
    expect(clear()).toBeNull();
    expect(requests).toEqual(before);
  },
);

it.each(['pending', 'queued', 'decided', 'stopped'] as const)(
  'uses the chosen date for %s order and inclusive UTC bounds without reloading',
  async (view) => {
    const history = view === 'decided' || view === 'stopped';
    const base =
      view === 'pending'
        ? job
        : view === 'queued'
          ? queued
          : { ...job, status: view === 'decided' ? 'approved' : 'failed', previewReady: false };
    const jobs = [
      {
        ...base,
        id: 'first-request',
        createdAt: '2026-03-01T00:00:00Z',
        updatedAt: '2026-03-03T00:00:00Z',
      },
      {
        ...base,
        id: 'first-update',
        createdAt: '2026-03-02T00:00:00Z',
        updatedAt: '2026-03-03T08:59:59+09:00',
      },
    ];
    const requests: string[] = [];
    mount(async (url) => {
      requests.push(url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath) return json({ familyId: 'family', jobs });
      throw Error(url);
    });
    const selector = 'Filter and sort by';
    expect(screen.queryByLabelText(selector)).toBeNull();
    if (view === 'pending')
      await userEvent.click(screen.getByRole('button', { name: 'Search all pending reviews' }));
    else await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
    await screen.findByRole('button', { name: 'first-request' });
    const calls = [...requests];
    const basis = screen.getByLabelText(selector);
    expect(basis).toHaveValue(history ? 'updatedAt' : 'createdAt');
    const rows = () =>
      screen.getAllByRole('button', { name: /^first-/ }).map((row) => row.textContent);
    await userEvent.selectOptions(basis, 'createdAt');
    await userEvent.selectOptions(screen.getByLabelText('Sort by request time'), 'oldest');
    expect(rows()).toEqual(['first-request', 'first-update']);
    await userEvent.selectOptions(basis, 'updatedAt');
    expect(screen.getByLabelText('Sort by last status update')).toHaveValue('oldest');
    expect(rows()).toEqual(['first-update', 'first-request']);
    for (const label of ['Updated from (UTC)', 'Updated through (UTC)'])
      fireEvent.change(screen.getByLabelText(label), { target: { value: '2026-03-03' } });
    expect(rows()).toEqual(['first-request']);
    await userEvent.selectOptions(basis, 'createdAt');
    expect(screen.getByLabelText('Requested through (UTC)')).toHaveValue('2026-03-03');
    expect(screen.queryByRole('button', { name: /^first-/ })).toBeNull();
    await userEvent.selectOptions(basis, 'updatedAt');
    expect(rows()).toEqual(['first-request']);
    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(basis).toHaveValue('updatedAt');
    expect(rows()).toEqual(['first-update', 'first-request']);
    expect(requests).toEqual(calls);
    if (view === 'pending') {
      await userEvent.click(
        screen.getByRole('button', { name: 'Close search and return to page' }),
      );
      expect(screen.queryByLabelText(selector)).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Search all pending reviews' }));
      expect(await screen.findByLabelText(selector)).toHaveValue('createdAt');
    } else {
      if (!history) await userEvent.selectOptions(basis, 'createdAt');
      await userEvent.selectOptions(
        screen.getByLabelText('Show jobs'),
        history ? 'queued' : 'decided',
      );
      expect(await screen.findByLabelText(selector)).toHaveValue(
        history ? 'createdAt' : 'updatedAt',
      );
    }
  },
);

it.each(['pending', 'queued', 'decided', 'stopped'] as const)(
  'orders %s locally by exact recorded instants, keeping job IDs in order on ties',
  async (view) => {
    const history = view === 'decided' || view === 'stopped';
    const base =
      view === 'pending'
        ? job
        : view === 'queued'
          ? queued
          : { ...job, status: view === 'decided' ? 'approved' : 'failed', previewReady: false };
    const row = (id: string, at: string) => ({
      ...base,
      id,
      createdAt: history ? '2016-01-01T00:00:00Z' : at,
      updatedAt: history ? at : '2017-01-02T00:00:00Z',
    });
    const jobs = [
      row('z', '2017-01-01T09:00:00.000001+09:00'),
      row('last', '2017-01-01T00:00:00.000002Z'),
      row('a', '2017-01-01T00:00:00.0000010Z'),
      row('leap', '2016-12-31T23:59:60Z'),
    ];
    const requests: string[] = [];
    mount(async (url) => {
      requests.push(url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath) return json({ familyId: 'family', jobs });
      throw Error(url);
    });
    const label = history ? 'Sort by last status update' : 'Sort by request time';
    expect(screen.queryByLabelText(label)).toBeNull();
    if (view === 'pending')
      await userEvent.click(screen.getByRole('button', { name: 'Search all pending reviews' }));
    else await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
    await screen.findByRole('button', { name: 'last' });
    const calls = [...requests];
    const list = () =>
      screen
        .getAllByRole('listitem')
        .map((item) => within(item).getByRole('button', { name: /^(last|a|z|leap)$/ }).textContent);
    const order = screen.getByLabelText(label);
    expect(list()).toEqual(history ? ['last', 'a', 'z', 'leap'] : ['z', 'last', 'a', 'leap']);
    await userEvent.selectOptions(order, 'oldest');
    expect(list()).toEqual(['leap', 'a', 'z', 'last']);
    await userEvent.type(screen.getByRole('searchbox'), 'last');
    expect(list()).toEqual(['last']);
    await userEvent.click(screen.getByRole('button', { name: 'Jump to results (1 of 4)' }));
    const results = screen.getByRole('heading', { name: 'Showing 1 of 4 jobs' });
    expect(results).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'last' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Jump to results (1 of 4)' }));
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Back to filters' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByLabelText('Show jobs')).toHaveFocus();
    expect(screen.getByRole('searchbox')).toHaveValue('last');
    await userEvent.type(screen.getByRole('searchbox'), 'missing');
    expect(screen.queryByRole('button', { name: /Jump to results/ })).toBeNull();
    expect(results).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(screen.getByRole('button', { name: 'Jump to results (4 of 4)' })).toBeVisible();
    expect(order).toHaveValue('oldest');
    expect(list()).toEqual(['leap', 'a', 'z', 'last']);
    await userEvent.selectOptions(order, 'newest');
    expect(list()).toEqual(['last', 'a', 'z', 'leap']);
    expect(requests).toEqual(calls);
    if (view === 'pending') {
      await userEvent.click(
        screen.getByRole('button', { name: 'Close search and return to page' }),
      );
      expect(screen.queryByLabelText(label)).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Search all pending reviews' }));
      expect(await screen.findByLabelText(label)).toHaveValue('listed');
    }
  },
);

describe('rechecking review lists on return', () => {
  const hide = () => fireEvent(window, new Event('pagehide'));
  const show = () => fireEvent(window, new Event('pageshow'));
  it('clears pending rows and reloads the same cursor once after both visibility events', async () => {
    const first = Array.from({ length: 25 }, (_, i) => ({ ...job, id: 'review/' + i }));
    const cursor = first[24]!.id;
    const second = pendingPath + '&cursor=review%2F24';
    const requests: string[] = [];
    const hidden = vi.spyOn(document, 'hidden', 'get');
    try {
      mount(async (url) => {
        requests.push(url);
        if (url === pendingPath)
          return json({ familyId: 'family', jobs: first, nextCursor: cursor });
        if (url === second)
          return json({
            familyId: 'family',
            jobs: requests.length === 2 ? [job] : [{ ...job, id: 'replacement' }],
            nextCursor: null,
          });
        throw Error(url);
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Next reviews' }));
      await screen.findByRole('button', { name: job.id });
      hidden.mockReturnValue(true);
      fireEvent(document, new Event('visibilitychange'));
      expect(screen.queryByText(job.id)).toBeNull();
      hide();
      hidden.mockReturnValue(false);
      fireEvent(document, new Event('visibilitychange'));
      expect(requests).toEqual([pendingPath, second]);
      show();
      show();
      await screen.findByRole('button', { name: 'replacement' });
      expect(screen.queryByText(job.id)).toBeNull();
      expect(requests).toEqual([pendingPath, second, second]);
    } finally {
      hidden.mockRestore();
    }
  });
  it.each(['pending', 'queued', 'decided', 'stopped'] as const)(
    'keeps the %s filters and ignores older successes and errors',
    async (view) => {
      const requests: string[] = [];
      const base =
        view === 'pending'
          ? job
          : view === 'queued'
            ? queued
            : { ...job, status: view === 'decided' ? 'approved' : 'failed', previewReady: false };
      const full = (id: string) => json({ familyId: 'family', jobs: [{ ...base, id }] });
      let finish!: (result: Response) => void;
      let fail!: (result: Response) => void;
      const older = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      const failed = new Promise<Response>((resolve) => {
        fail = resolve;
      });
      const replies = [
        full('match-old'),
        older,
        failed,
        full('match-current'),
        json({ error: 'service_unavailable' }, 503),
        full('match-after'),
      ];
      mount(async (url) => {
        requests.push(url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return replies.shift()!;
        throw Error(url);
      });
      if (view === 'pending')
        await userEvent.click(screen.getByRole('button', { name: 'Search all pending reviews' }));
      else await userEvent.selectOptions(screen.getByLabelText('Show jobs'), view);
      await screen.findByRole('button', { name: 'match-old' });
      const order = screen.getByLabelText(/Sort by/);
      await userEvent.selectOptions(order, 'oldest');
      const search = screen.getByRole('searchbox');
      await userEvent.type(search, 'match');
      hide();
      expect(screen.queryByText('match-old')).toBeNull();
      expect(screen.queryByRole('button', { name: /Jump to results/ })).toBeNull();
      show();
      hide();
      show();
      hide();
      show();
      await screen.findByRole('button', { name: 'match-current' });
      await act(async () => {
        finish(full('match-stale'));
        fail(json({}, 503));
      });
      expect(screen.queryByText('match-stale')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText('match-current')).toBeVisible();
      expect(order).toHaveValue('oldest');
      expect(search).toHaveValue('match');
      expect(search).toHaveFocus();
      hide();
      show();
      await screen.findByRole('alert');
      expect(screen.queryByRole('listitem')).toBeNull();
      hide();
      show();
      await screen.findByRole('button', { name: 'match-after' });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(requests).toEqual([pendingPath, ...Array(6).fill(queuePath)]);
    },
  );
});

describe('cancel a queued lesson', () => {
  it('filters allowed actions after requester checks and keeps the filter on return', async () => {
    const blocked = {
      ...queued,
      id: 'blocked',
      canPrepareDemoReview: undefined,
      requesterCancelOnly: true,
    };
    const calls: string[] = [];
    mount(async (url, init) => {
      calls.push(init?.method + ' ' + url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath)
        return json({
          familyId: 'family',
          jobs: [queued, blocked, { ...blocked, id: 'private', requestedByGuardianId: 'other' }],
        });
      return json(blocked);
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'queued');
    await screen.findByText('Showing 2 of 2 jobs');
    const action = () => screen.getByLabelText('Available action');
    await userEvent.selectOptions(action(), 'cancelOnly');
    expect(screen.queryByText(queued.id)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'blocked' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Back to queue' }));
    await screen.findByText('Showing 1 of 2 jobs');
    expect(action()).toHaveValue('cancelOnly');
    await userEvent.type(screen.getByRole('searchbox'), 'job/a');
    expect(screen.queryByText('blocked')).toBeNull();
    await userEvent.selectOptions(action(), 'ready');
    expect(screen.getByText(queued.id)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(action()).toHaveValue('all');
    expect(screen.getByText('Showing 2 of 2 jobs')).toBeInTheDocument();
    expect(screen.queryByText('private')).toBeNull();
    expect(calls.every((call) => call.startsWith('GET '))).toBe(true);
    expect(calls.filter((call) => call === 'GET ' + queuePath)).toHaveLength(2);
  });

  it.each(['verified', 'changed lesson', 'stale receipt'] as const)(
    'opens the next filtered queued lesson only after a checked cancellation (%s)',
    async (mode) => {
      const first = { ...queued, canPrepareDemoReview: undefined, requesterCancelOnly: true };
      const next = { ...first, id: 'job/b' };
      const cancelled = {
        ...queued,
        canPrepareDemoReview: undefined,
        status: 'cancelled',
        errorCode: 'requester_cancelled',
      };
      const posts: string[] = [];
      const reads: string[] = [];
      mount(async (url, init) => {
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath)
          return json({
            familyId: 'family',
            jobs: [
              first,
              { ...queued, id: 'job/ready' },
              { ...first, id: 'job/other', requestedByGuardianId: 'other' },
              { ...first, id: 'filtered' },
              next,
            ],
          });
        if (init?.method === 'POST') {
          posts.push(url);
          return json({ job: cancelled });
        }
        reads.push(url);
        if (url.endsWith('/job%2Fb'))
          return json(mode === 'changed lesson' ? { ...next, sourceRef: 'library:other' } : next);
        return json(posts.length && mode !== 'stale receipt' ? cancelled : first);
      });
      await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'queued');
      await userEvent.selectOptions(await screen.findByLabelText('Available action'), 'cancelOnly');
      await userEvent.type(screen.getByRole('searchbox'), 'job/');
      await userEvent.click(await screen.findByRole('button', { name: queued.id }));
      const advance = /Open next queued lesson/;
      await userEvent.click(await screen.findByRole('button', { name: 'Cancel queued lesson' }));
      expect(screen.queryByRole('button', { name: advance })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Yes, cancel this lesson' }));
      if (mode === 'stale receipt') {
        await screen.findByRole('alert');
      } else {
        const button = await screen.findByRole('button', {
          name: 'Open next queued lesson (job/b)',
        });
        expect(reads.some((url) => url.endsWith('/job%2Fb'))).toBe(false);
        await userEvent.click(button);
        if (mode === 'changed lesson') {
          expect(await screen.findByRole('alert')).toHaveTextContent('different job');
          expect(screen.queryByRole('button', { name: 'Cancel queued lesson' })).toBeNull();
        } else {
          await screen.findByRole('button', { name: 'Cancel queued lesson' });
          expect(screen.queryByRole('button', { name: 'Yes, cancel this lesson' })).toBeNull();
          expect(screen.queryByRole('button', { name: 'Prepare demo for review' })).toBeNull();
        }
      }
      expect(screen.queryByRole('button', { name: advance })).toBeNull();
      expect(posts).toEqual(['/api/families/family/jobs/job%2Fa/cancel']);
    },
  );
  it('keeps only the requester’s blocked lesson cancellable without offering preparation', async () => {
    const blocked = { ...queued, canPrepareDemoReview: undefined, requesterCancelOnly: true };
    const cancelled = {
      ...queued,
      canPrepareDemoReview: undefined,
      status: 'cancelled',
      errorCode: 'requester_cancelled',
    };
    const posts: string[] = [];
    mount(async (url, init) => {
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath)
        return json({
          familyId: 'family',
          jobs: [blocked, { ...blocked, id: 'another-job', requestedByGuardianId: 'other' }],
        });
      if (init?.method === 'POST') {
        posts.push(url);
        return json({ job: cancelled });
      }
      return json(posts.length ? cancelled : blocked);
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'queued');
    const selected = await screen.findByRole('button', { name: queued.id });
    expect(screen.queryByRole('button', { name: 'another-job' })).toBeNull();
    await userEvent.click(selected);
    await screen.findByText(/Preparation is unavailable/);
    expect(screen.queryByRole('button', { name: 'Prepare demo for review' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel queued lesson' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep in queue' }));
    expect(posts).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel queued lesson' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, cancel this lesson' }));
    await screen.findByText('The requester cancelled this lesson.');
    expect(posts).toEqual(['/api/families/family/jobs/job%2Fa/cancel']);
  });
  it.each(['success', 'other guardian', 'wrong receipt', 'stale read'] as const)(
    'checks the requester, confirmation and terminal receipt (%s)',
    async (mode) => {
      const selected =
        mode === 'other guardian' ? { ...queued, requestedByGuardianId: 'other' } : queued;
      const cancelled = {
        ...queued,
        status: 'cancelled',
        errorCode: 'requester_cancelled',
        canPrepareDemoReview: undefined,
      };
      const posts: string[] = [];
      mount(async (url, init) => {
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [selected] });
        if (init?.method === 'POST') {
          posts.push(url);
          expect(init.body).toBeUndefined();
          return json({
            job:
              mode === 'wrong receipt' ? { ...cancelled, sourceRef: 'library:other' } : cancelled,
          });
        }
        return json(posts.length && mode !== 'stale read' ? cancelled : selected);
      });
      await openQueued();
      await screen.findByRole('button', { name: 'Prepare demo for review' });
      const action = () => screen.queryByRole('button', { name: 'Cancel queued lesson' });
      if (mode === 'other guardian') {
        expect(action()).not.toBeInTheDocument();
        return;
      }
      await userEvent.click(action()!);
      await userEvent.click(screen.getByRole('button', { name: 'Keep in queue' }));
      expect(posts).toEqual([]);
      await userEvent.click(action()!);
      await userEvent.click(screen.getByRole('button', { name: 'Yes, cancel this lesson' }));
      if (mode === 'success') await screen.findByText('The requester cancelled this lesson.');
      else
        expect(await screen.findByRole('alert')).toHaveTextContent(
          'Could not verify the cancellation',
        );
      expect(posts).toEqual(['/api/families/family/jobs/job%2Fa/cancel']);
      expect(action()).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Prepare demo for review' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Approve demo job' })).not.toBeInTheDocument();
    },
  );
});

describe('past approvals against the full catalog', () => {
  const approved = { ...job, id: 'approved-a', status: 'approved', previewReady: false };
  const omitted = { ...approved, id: 'approved-b', sourceRef: 'library:other' };
  const rejected = { ...approved, id: 'rejected', status: 'rejected' };
  const lesson = {
    jobId: approved.id,
    sourceRef: approved.sourceRef,
    approvedAt: approved.updatedAt,
  };
  const catalog = (lessons: (typeof lesson)[]) =>
    json({ familyId: 'family', media: 'not_served', lessons });
  async function history(
    read: () => Promise<Response>,
    detail?: () => object,
    jobs = [approved, omitted, rejected],
  ) {
    const calls: string[] = [];
    mount(async (url, init) => {
      calls.push((init?.method ?? 'GET') + ' ' + url);
      if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
      if (url === queuePath) return json({ familyId: 'family', jobs });
      if (url === '/api/v1/families/family/approved-lessons') return read();
      if (detail && (url === queuePath + '/approved-b' || url === queuePath + '/approved-a'))
        return json(detail());
      if (url === queuePath + '/approved-b')
        return json({ ...omitted, decisionAuditId: 'audit', catalogStatus: 'not_listed' });
      throw Error(url);
    });
    await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'decided');
    await screen.findByRole('button', { name: rejected.id });
    expect(calls).toHaveLength(2);
    return calls;
  }
  const select = (mode: string) =>
    userEvent.selectOptions(screen.getByLabelText('Review decision'), mode);
  const button = (name: string) => screen.findByRole('button', { name });
  it('rechecks which catalog groups share a source for each date field', async () => {
    const missing = { ...approved, id: 'not-in-catalog', createdAt: '2026-11-27T00:00:00Z' };
    const calls = await history(async () => catalog([lesson]), undefined, [
      approved,
      missing,
      rejected,
    ]);
    await select('listed');
    await userEvent.click(await screen.findByRole('checkbox', { name: /Only sources with both/ }));
    fireEvent.change(screen.getByLabelText('Updated from (UTC)'), {
      target: { value: '2026-11-28' },
    });
    const summary =
      'In this UTC range · Requested 0 · Updated 1 · In both lists 0 · Distinct jobs 1';
    // The listed approval itself fits both dates, but its absent counterpart does not.
    const reason =
      'Both dates fit. By request time, this source has no matching approval in the other catalog group.';
    expect(await button(approved.id)).toHaveAccessibleDescription(
      'Only in status update results ' + reason,
    );
    expect(screen.getByText(reason)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Include request day/ })).toBeNull();
    expect(screen.queryByText(/before the first UTC day/)).toBeNull();
    expect(screen.getByText('Only in status update results')).toBeVisible();
    expect(screen.getByText(summary)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Show jobs by request time' }));
    expect(screen.queryByRole('button', { name: approved.id })).toBeNull();
    expect(screen.getByText(summary)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Show jobs by status update' }));
    expect(await button(approved.id)).toBeVisible();
    await userEvent.click(await button('Show jobs by request time'));
    await userEvent.click(await button('Jump to update-only jobs (1)'));
    expect(await button(approved.id)).toHaveFocus();
    await userEvent.click(await button('Show approvals missing from catalog (1)'));
    expect(await button(missing.id)).toHaveAccessibleDescription(
      'Only in status update results Requested before the first UTC day.',
    );
    expect(screen.queryByText(reason)).toBeNull();
    expect(calls).toHaveLength(3);
  });

  it('explains a missing update pair at the UTC boundary and removes the reason when widened', async () => {
    const absent = { ...approved, id: 'next-day', updatedAt: '2026-11-28T19:00:00-05:00' };
    const calls = await history(async () => catalog([lesson]), undefined, [
      approved,
      absent,
      rejected,
    ]);
    await select('listed');
    await userEvent.click(await screen.findByRole('checkbox', { name: /Only sources with both/ }));
    fireEvent.change(screen.getByLabelText('Updated through (UTC)'), {
      target: { value: '2026-11-28' },
    });
    await userEvent.click(await button('Jump to request-only jobs (1)'));
    const match = await button(approved.id);
    expect(match).toHaveFocus();
    const reason =
      'Both dates fit. By update time, this source has no matching approval in the other catalog group.';
    expect(match).toHaveAccessibleDescription('Only in request results ' + reason);
    fireEvent.change(screen.getByLabelText('Requested through (UTC)'), {
      target: { value: '2026-11-29' },
    });
    expect(screen.getByText('In both lists')).toBeVisible();
    expect(match).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(reason)).toBeNull();
    expect(calls).toHaveLength(3);
  });

  it('matches exact source references on both sides after requester and search filters', async () => {
    const missing = { ...approved, id: 'elsewhere', requestedByGuardianId: 'other' };
    const similar = { ...missing, id: 'similar', sourceRef: 'library:Sample' };
    const second = { ...approved, id: 'also-listed' };
    const extra = { ...lesson, jobId: second.id };
    const calls = await history(
      async () => catalog([lesson, extra].sort((a, b) => a.jobId.localeCompare(b.jobId))),
      undefined,
      [approved, second, missing, similar, omitted, rejected],
    );
    await select('absent');
    const shared = () => screen.getByRole('checkbox', { name: /Only sources with both/ });
    await button(missing.id);
    expect(shared()).toHaveAccessibleName(/\(1\)/);
    await userEvent.click(shared());
    expect(screen.queryByRole('button', { name: similar.id })).toBeNull();
    expect(screen.queryByRole('button', { name: omitted.id })).toBeNull();
    await userEvent.click(await button('Show listed approvals (2)'));
    await button(approved.id);
    await button(second.id);
    const owner = screen.getByLabelText('Exact requesting guardian ID');
    await userEvent.selectOptions(owner, 'guardian');
    expect(shared()).toBeChecked();
    expect(shared()).toHaveAccessibleName(/\(0\)/);
    expect(screen.queryByRole('button', { name: approved.id })).toBeNull();
    await userEvent.selectOptions(owner, '');
    await button(approved.id);
    const search = screen.getByRole('searchbox');
    await userEvent.type(search, approved.id);
    expect(shared()).toHaveAccessibleName(/\(0\)/);
    expect(screen.queryByRole('button', { name: approved.id })).toBeNull();
    await userEvent.clear(search);
    await button(approved.id);
    expect(calls).toHaveLength(3);
    await select('approved');
    await select('absent');
    await button(omitted.id);
    expect(shared()).not.toBeChecked();
  });

  it('checks unlisted sources against the full catalog before filtering owners or job IDs', async () => {
    const listed = { ...approved, requestedByGuardianId: 'other' };
    const missing = { ...approved, id: 'same' };
    const similar = { ...approved, id: 'near', sourceRef: 'library:Sample' };
    const duplicate = { ...similar, id: 'also-near' };
    const calls = await history(async () => catalog([lesson]), undefined, [
      listed,
      missing,
      similar,
      duplicate,
      omitted,
      rejected,
    ]);
    await select('absent');
    await button(missing.id);
    const only = () => screen.getByRole('checkbox', { name: /Only sources with no lesson/ });
    expect(only()).toHaveAccessibleName(/\(2\)/);
    await userEvent.selectOptions(
      screen.getByLabelText('Exact requesting guardian ID'),
      'guardian',
    );
    await userEvent.click(only());
    await button(similar.id);
    await button(duplicate.id);
    await button(omitted.id);
    expect(screen.queryByRole('button', { name: missing.id })).toBeNull();
    expect(screen.queryByRole('button', { name: rejected.id })).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Sources with no listed lesson · Showing 3 of 6 jobs' }),
    ).toBeVisible();
    await userEvent.type(screen.getByRole('searchbox'), 'same');
    expect(only()).toBeChecked();
    expect(only()).toHaveAccessibleName(/\(0\)/);
    expect(screen.getByText(/No matching sources are missing/)).toBeVisible();
    await userEvent.click(only());
    expect(screen.getByRole('searchbox')).toHaveFocus();
    await button(missing.id);
    await userEvent.clear(screen.getByRole('searchbox'));
    await userEvent.click(only());
    await select('listed');
    await select('absent');
    await button(missing.id);
    expect(only()).not.toBeChecked();
    expect(calls).toHaveLength(3);
  });

  it('isolates repeated approvals for one unlisted source within the active filters', async () => {
    const first = { ...approved, id: 'first', sourceRef: 'library:Sample' };
    const other = { ...first, id: 'other-owner', requestedByGuardianId: 'other' };
    const calls = await history(async () => catalog([lesson]), undefined, [
      approved,
      first,
      { ...first, id: 'second' },
      other,
      omitted,
      rejected,
    ]);
    await select('absent');
    await button(first.id);
    const action = 'Show approvals for this source';
    expect(screen.queryByRole('button', { name: /Show approvals for this source/ })).toBeNull();
    const only = screen.getByRole('checkbox', { name: /Only sources with no lesson/ });
    await userEvent.click(only);
    await button(action + ' (3) · first');
    const requester = screen.getByLabelText('Exact requesting guardian ID');
    await userEvent.selectOptions(requester, 'guardian');
    expect(screen.getAllByRole('button', { name: /Show approvals for this source/ })).toHaveLength(
      2,
    );
    await userEvent.click(await button(action + ' (2) · second'));
    const heading = screen.getByRole('heading', {
      name: 'Sources with no listed lesson · library:Sample · Showing 2 of 6 jobs',
    });
    expect(heading).toHaveFocus();
    await button(first.id);
    await button('second');
    expect(screen.queryByRole('button', { name: omitted.id })).toBeNull();
    expect(screen.queryByRole('button', { name: /Show approvals for this source/ })).toBeNull();
    await userEvent.click(await button('Clear source filter'));
    expect(heading).toHaveFocus();
    expect(only).toBeChecked();
    expect(requester).toHaveValue('guardian');
    await button(omitted.id);
    await userEvent.type(screen.getByRole('searchbox'), 'first');
    expect(screen.queryByRole('button', { name: /Show approvals for this source/ })).toBeNull();
    expect(calls).toHaveLength(3);
  });

  it('announces the new group even if the total and source stay the same', async () => {
    const same = { ...approved, id: 'same' };
    const calls = await history(async () => catalog([lesson]), undefined, [
      approved,
      same,
      rejected,
    ]);
    await select('listed');
    await userEvent.click(await button('Missing for this source (1) · approved-a'));
    const suffix = ' · ' + approved.sourceRef + ' · Showing 1 of 3 jobs';
    const heading = screen.getByRole('heading', {
      name: 'Approved but absent from catalog' + suffix,
    });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAttribute('aria-atomic', 'true');
    await userEvent.click(await button('Show listed approvals (1)'));
    expect(heading).toHaveAccessibleName('Approved and listed' + suffix);
    expect(heading).toHaveFocus();
    await userEvent.click(await button('Clear source filter'));
    expect(heading).toHaveAccessibleName('Approved and listed · Showing 1 of 3 jobs');
    await select('approved');
    expect(heading).toHaveAccessibleName('Showing 2 of 3 jobs');
    expect(calls).toHaveLength(3);
  });

  it('opens only the exact counterpart group and clears just the source without new reads', async () => {
    const same = { ...approved, id: 'same' };
    const similar = { ...approved, id: 'similar', sourceRef: 'library:Sample' };
    const other = { ...same, id: 'other-owner', requestedByGuardianId: 'other' };
    const calls = await history(async () => catalog([lesson]), undefined, [
      approved,
      same,
      similar,
      other,
      omitted,
      rejected,
    ]);
    await select('listed');
    await button(approved.id);
    const owner = screen.getByLabelText('Exact requesting guardian ID');
    await userEvent.selectOptions(owner, 'guardian');
    await userEvent.click(await button('Missing for this source (1) · approved-a'));
    expect(
      screen.getByRole('heading', {
        name: 'Approved but absent from catalog · ' + approved.sourceRef + ' · Showing 1 of 6 jobs',
      }),
    ).toHaveFocus();
    expect(screen.getByLabelText('Exact source reference')).toHaveValue(approved.sourceRef);
    await button('same');
    expect(screen.queryByRole('button', { name: 'similar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'other-owner' })).toBeNull();
    await userEvent.click(await button('Clear source filter'));
    await button('similar');
    expect(owner).toHaveValue('guardian');
    expect(screen.queryByRole('button', { name: 'other-owner' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Listed for this source .*similar/ })).toBeNull();
    await userEvent.click(await button('Listed for this source (1) · same'));
    await button(approved.id);
    expect(screen.getByLabelText('Review decision')).toHaveValue('listed');
    expect(calls).toHaveLength(3);
  });

  it('switches catalog groups from empty results without relaxing filters or reading again', async () => {
    const calls = await history(async () => catalog([lesson]));
    const other = 'Show approvals missing from catalog (1)';
    await select('listed');
    await button(approved.id);
    await userEvent.selectOptions(
      screen.getByLabelText('Exact source reference'),
      omitted.sourceRef,
    );
    expect(screen.queryByRole('button', { name: approved.id })).toBeNull();
    await userEvent.click(await button(other));
    expect(
      screen.getByRole('heading', {
        name: 'Approved but absent from catalog · ' + omitted.sourceRef + ' · Showing 1 of 3 jobs',
      }),
    ).toHaveFocus();
    expect(screen.getByLabelText('Review decision')).toHaveValue('absent');
    expect(screen.getByLabelText('Exact source reference')).toHaveValue(omitted.sourceRef);
    await button(omitted.id);
    expect(screen.queryByRole('button', { name: /Show listed approvals/ })).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Exact source reference'), '');
    await userEvent.click(await button('Show listed approvals (1)'));
    await button(approved.id);
    expect(screen.queryByRole('button', { name: rejected.id })).toBeNull();
    expect(calls).toHaveLength(3);
  });

  it('shares a verified snapshot between both choices and clears it on reset', async () => {
    const calls = await history(async () => catalog([lesson]));
    await select('absent');
    await button(omitted.id);
    expect(screen.queryByRole('button', { name: approved.id })).toBeNull();
    expect(screen.queryByRole('button', { name: rejected.id })).toBeNull();
    await userEvent.selectOptions(
      screen.getByLabelText('Exact source reference'),
      omitted.sourceRef,
    );
    await select('listed');
    expect(screen.queryByRole('button', { name: omitted.id })).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Exact source reference'), '');
    await button(approved.id);
    await userEvent.click(await button('Clear all filters'));
    await button(rejected.id);
    expect(calls).toHaveLength(3);
    await select('listed');
    await button(approved.id);
    expect(calls).toHaveLength(4);
    expect(calls.every((row) => row.startsWith('GET '))).toBe(true);
  });

  it.each([
    { jobId: 'new' },
    { jobId: 'rejected' },
    { sourceRef: 'library:changed' },
    { approvedAt: '2026-11-29T02:00:00Z' },
  ])('withholds all results for inconsistent catalog entry %o', async (change) => {
    let stale = true;
    const calls = await history(async () => catalog([stale ? { ...lesson, ...change } : lesson]));
    await select('absent');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify the catalog');
    expect(screen.queryByRole('button', { name: omitted.id })).toBeNull();
    expect(screen.queryByRole('button', { name: /Show listed approvals/ })).toBeNull();
    stale = false;
    await userEvent.click(await button('Refresh status'));
    await button(omitted.id);
    expect(calls).toHaveLength(5);
  });

  it('discards a late response when the tab is hidden and rechecks both lists on return', async () => {
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let first = true;
    const calls = await history(async () => {
      if (first) {
        first = false;
        await wait;
        return catalog([]);
      }
      return catalog([lesson]);
    });
    await select('absent');
    expect(screen.queryByRole('button', { name: approved.id })).toBeNull();
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    await button(omitted.id);
    await act(async () => finish());
    expect(screen.queryByRole('button', { name: approved.id })).toBeNull();
    expect(calls).toHaveLength(5);
  });

  it.each(['absent', 'listed'])(
    'compares the latest listing to the selected %s result without another catalog call',
    async (mode) => {
      const row = mode === 'absent' ? omitted : approved;
      let status: string | undefined = mode === 'absent' ? 'listed' : 'not_listed';
      const calls = await history(
        async () => catalog([lesson]),
        () => ({
          ...row,
          decisionAuditId: 'audit',
          catalogStatus: status,
        }),
      );
      await select(mode);
      await userEvent.click(await button(row.id));
      const changed = /listing has changed since/;
      expect(await screen.findByText(changed)).toBeVisible();
      status = undefined;
      await userEvent.click(await button('Check catalog status again'));
      await screen.findByText(/current catalog listing has not been verified/);
      expect(screen.queryByText(changed)).toBeNull();
      status = mode === 'absent' ? 'not_listed' : 'listed';
      await userEvent.click(await button('Check catalog status'));
      await button('Check catalog status again');
      expect(screen.queryByText(changed)).toBeNull();
      expect(calls.filter((row) => row.endsWith('/approved-lessons'))).toHaveLength(1);
      expect(calls.every((row) => row.startsWith('GET '))).toBe(true);
    },
  );

  it.each([{ updatedAt: '2026-11-29T02:00:00Z' }, { status: 'rejected' }])(
    'withholds another decision for a catalog match %o',
    async (change) => {
      await history(
        async () => catalog([lesson]),
        () => ({ ...approved, ...change, decisionAuditId: 'wrong-receipt' }),
      );
      await select('listed');
      await userEvent.click(await button(approved.id));
      expect(await screen.findByRole('alert')).toHaveTextContent('different job');
      expect(screen.queryByText(/wrong-receipt|listing has changed since/)).toBeNull();
    },
  );

  it.each(['listed', 'absent'])(
    'moves only among the last %s matches and rechecks each decision',
    async (mode) => {
      const calls: string[] = [];
      const excluded = { ...approved, id: 'approved-aa' };
      const second = { ...omitted, id: 'approved-b' };
      const rows = [approved, excluded, second];
      let changed = false;
      mount(async (url, init) => {
        calls.push((init?.method ?? 'GET') + ' ' + url);
        if (url === pendingPath) return json({ familyId: 'family', jobs: [], nextCursor: null });
        if (url === queuePath) return json({ familyId: 'family', jobs: [...rows, rejected] });
        if (url.endsWith('/approved-lessons'))
          return catalog(
            (mode === 'listed' ? [approved, second] : [excluded]).map((row) => ({
              ...lesson,
              jobId: row.id,
              sourceRef: row.sourceRef,
            })),
          );
        const selected = rows.find((row) => url === queuePath + '/' + row.id);
        if (!selected) throw Error(url);
        return json({
          ...selected,
          decisionAuditId: 'receipt-' + selected.id,
          ...(changed && selected === second ? { sourceRef: 'library:changed' } : {}),
          catalogStatus: mode === 'listed' ? 'not_listed' : 'listed',
        });
      });
      await userEvent.selectOptions(screen.getByLabelText('Show jobs'), 'decided');
      await button(rejected.id);
      await select(mode);
      await screen.findByText(/Showing 2 of/);
      await userEvent.click(await button(approved.id));
      await screen.findByText('Approval 1 of 2 in the last catalog check');
      expect(screen.queryByText('Previous approval')).toBeNull();
      await userEvent.click(await button('Next approval'));
      await screen.findByText('Approval 2 of 2 in the last catalog check');
      expect(screen.getByRole('heading', { name: second.id })).toHaveFocus();
      expect(screen.queryByText('Next approval')).toBeNull();
      expect(screen.getByText(/listing has changed since/)).toBeVisible();
      await userEvent.click(await button('Previous approval'));
      await screen.findByText('Approval 1 of 2 in the last catalog check');
      changed = true;
      await userEvent.click(await button('Next approval'));
      expect(await screen.findByRole('alert')).toHaveTextContent('different job');
      expect(screen.queryByText(/Previous approval|Next approval|library:changed/)).toBeNull();
      expect(calls.slice(3)).toEqual(
        [approved, second, approved, second].map((row) => 'GET ' + queuePath + '/' + row.id),
      );
      await userEvent.click(await button('Back to past decisions'));
      expect(await button(second.id)).toHaveFocus();
      expect(calls.filter((call) => call.endsWith('/approved-lessons'))).toHaveLength(2);
      expect(calls.every((call) => call.startsWith('GET '))).toBe(true);
    },
  );

  it.each([false, true])(
    'respects focus while the return catalog is pending (moved %s)',
    async (moved) => {
      let resolve!: (response: Response) => void;
      const pending = new Promise<Response>((done) => {
        resolve = done;
      });
      let reads = 0;
      const calls = await history(async () => (++reads === 1 ? catalog([lesson]) : pending));
      await select('absent');
      await userEvent.click(await button(omitted.id));
      await userEvent.click(await button('Back to past decisions'));
      expect(screen.getByLabelText('Show jobs')).toHaveFocus();
      expect(screen.queryByRole('button', { name: omitted.id })).toBeNull();
      const alternate = screen.getByLabelText('Review decision');
      if (moved) alternate.focus();
      await act(async () => {
        resolve(catalog([lesson]));
      });
      const match = await button(omitted.id);
      expect(moved ? alternate : match).toHaveFocus();
      expect(calls).toHaveLength(6);
      expect(reads).toBe(2);
    },
  );

  it('rechecks the listing on return from a decision and restores keyboard focus', async () => {
    const calls = await history(async () => catalog([lesson]));
    await select('absent');
    await userEvent.click(await button(omitted.id));
    await userEvent.click(await button('Back to past decisions'));
    expect(await button(omitted.id)).toHaveFocus();
    expect(calls).toHaveLength(6);
    expect(calls.every((row) => row.startsWith('GET '))).toBe(true);
  });
});
