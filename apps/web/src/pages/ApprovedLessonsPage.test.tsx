import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { FetchLike } from '../api/client';
import { saveSettings } from '../api/settings';
import { I18nProvider } from '../i18n';
import { SettingsProvider } from '../settings-context';

const familyId = 'family /first';
const guardianId = 'reader';
const newest = {
  jobId: 'recent',
  sourceRef: 'library:math',
  approvedAt: '2026-11-30T09:30:00+09:00',
};
const earlier = {
  jobId: 'older',
  sourceRef: 'https://example.invalid/lesson',
  approvedAt: '2026-11-29T08:00:00Z',
};
function endpoint(family: string, cursor?: string) {
  const query = new URLSearchParams({ limit: '25' });
  if (cursor !== undefined) query.set('cursor', cursor);
  return '/api/v1/families/' + encodeURIComponent(family) + '/approved-lessons?' + query;
}
const response = (family: string, lessons: (typeof newest)[], nextCursor: string | null = null) =>
  Response.json({ familyId: family, lessons, media: 'not_served', nextCursor });

function mount(fetchImpl: FetchLike) {
  saveSettings({ baseUrl: '/api', familyId, guardianId });
  render(
    <I18nProvider initial="en">
      <SettingsProvider fetchImpl={fetchImpl}>
        <App />
      </SettingsProvider>
    </I18nProvider>,
  );
}

it.each([{ sourceRef: 'library:other' }, { updatedAt: earlier.approvedAt }])(
  'withholds a different approval for the same job ID (%j)',
  async (changed) => {
    const calls: string[] = [];
    mount(async (url) => {
      calls.push(url);
      if (url === endpoint(familyId)) return response(familyId, [newest]);
      return Response.json({
        id: newest.jobId,
        familyId,
        requestedByGuardianId: guardianId,
        kind: 'convert',
        status: 'approved',
        targetEnrollmentId: 'enrollment',
        sourceRef: newest.sourceRef,
        media: 'not_served',
        previewReady: false,
        createdAt: '2026-11-28T01:00:00Z',
        updatedAt: newest.approvedAt,
        errorCode: null,
        decisionAuditId: 'audit-other',
        catalogStatus: 'listed',
        ...changed,
      });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
    const open = { name: 'View review decision for recent' };
    await userEvent.click(await screen.findByRole('button', open));
    expect(await screen.findByRole('alert')).toHaveTextContent('different job');
    expect(screen.queryByText(/audit-other|library:other/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show job activity' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Back to approved lessons' }));
    expect(await screen.findByRole('button', open)).toHaveFocus();
    expect(calls).toEqual([
      endpoint(familyId),
      '/api/v1/families/' + encodeURIComponent(familyId) + '/jobs/recent',
      endpoint(familyId),
    ]);
  },
);

it('shows approved metadata in order and clears unavailable approvals during a refresh', async () => {
  const requests: string[] = [];
  let finishRefresh!: (value: Response) => void;
  mount(async (url, init) => {
    requests.push(init?.method + ' ' + url);
    expect(new Headers(init?.headers).get('x-family-id')).toBe(familyId);
    expect(new Headers(init?.headers).get('x-guardian-id')).toBe(guardianId);
    if (requests.length === 1) return response(familyId, [newest, earlier]);
    if (requests.length === 2)
      return new Promise((resolve) => {
        finishRefresh = resolve;
      });
    return response(familyId, []);
  });
  await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
  const main = within(screen.getByRole('main'));
  const first = await main.findByText(newest.sourceRef);
  const second = main.getByText(earlier.sourceRef);
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(main.getByText(newest.jobId)).toBeInTheDocument();
  expect(document.querySelector('time')?.dateTime).toBe(newest.approvedAt);
  expect(main.queryByRole('link')).not.toBeInTheDocument();
  expect(document.querySelector('video, audio')).toBeNull();
  const refresh = main.getByRole('button', { name: 'Refresh' });
  expect(main.getAllByRole('button')).toEqual([
    refresh,
    main.getByRole('button', { name: 'Search all approved lessons' }),
    main.getByRole('button', { name: 'View review decision for ' + newest.jobId }),
    main.getByRole('button', { name: 'Hide lesson recent' }),
    main.getByRole('button', { name: 'View review decision for ' + earlier.jobId }),
    main.getByRole('button', { name: 'Hide lesson older' }),
  ]);
  await userEvent.click(refresh);
  expect(main.queryByText(earlier.sourceRef)).not.toBeInTheDocument();
  await act(async () => finishRefresh(Response.json({ error: 'wrong_family' }, { status: 403 })));
  await main.findByRole('alert');
  expect(main.queryByText(newest.sourceRef)).not.toBeInTheDocument();
  await userEvent.click(main.getByRole('button', { name: 'Refresh' }));
  await main.findByText('No approved lessons.');
  await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
  expect(main.getByText('承認済みの教材はありません。')).toBeInTheDocument();
  expect(requests).toEqual(Array(3).fill('GET ' + endpoint(familyId)));
});

it.each(['Retry this page', 'Newer lessons'])(
  'handles the interrupted return when the guardian chooses %s',
  async (action) => {
    const cursor = 'older';
    const first = Array.from({ length: 25 }, (_, i) => ({
      ...newest,
      jobId: 'first-' + String(i).padStart(2, '0'),
    }));
    let olderReads = 0;
    let firstReads = 0;
    mount(async (url) => {
      if (url === endpoint(familyId))
        return ++firstReads === 1
          ? response(familyId, first, cursor)
          : response(familyId, [earlier]);
      if (url === endpoint(familyId, cursor)) {
        if (++olderReads === 2) throw new TypeError('connection interrupted');
        return response(familyId, [earlier]);
      }
      return Response.json({ error: 'job_not_found' }, { status: 404 });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Older lessons' }));
    const decision = 'View review decision for ' + earlier.jobId;
    await userEvent.click(await screen.findByRole('button', { name: decision }));
    await userEvent.click(await screen.findByRole('button', { name: 'Back to approved lessons' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: decision })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: action }));
    const revalidated = await screen.findByRole('button', { name: decision });
    if (action === 'Retry this page') expect(revalidated).toHaveFocus();
    else expect(screen.getByRole('heading', { name: 'Approved lessons' })).toHaveFocus();
  },
);

it('preserves the guardian’s new focus while the return page is loading', async () => {
  let finishReturn!: (value: Response) => void;
  let catalogReads = 0;
  mount(async (url) => {
    if (url === endpoint(familyId)) {
      if (++catalogReads === 1) return response(familyId, [earlier]);
      return new Promise((resolve) => {
        finishReturn = resolve;
      });
    }
    return Response.json({ error: 'job_not_found' }, { status: 404 });
  });
  await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
  const decision = 'View review decision for ' + earlier.jobId;
  await userEvent.click(await screen.findByRole('button', { name: decision }));
  await userEvent.click(await screen.findByRole('button', { name: 'Back to approved lessons' }));
  const language = screen.getByLabelText('Language');
  await userEvent.click(language);
  await act(async () => finishReturn(response(familyId, [earlier])));
  expect(await screen.findByRole('button', { name: decision })).toBeInTheDocument();
  expect(language).toHaveFocus();
});

it('keeps a late result for a previous family out of the current catalog', async () => {
  const requests: string[] = [];
  let finishFirst!: (value: Response) => void;
  const secondFamily = 'other-family';
  mount(async (url, init) => {
    requests.push(init?.method + ' ' + url);
    if (url === endpoint(familyId))
      return new Promise((resolve) => {
        finishFirst = resolve;
      });
    expect(new Headers(init?.headers).get('x-family-id')).toBe(secondFamily);
    return response(secondFamily, []);
  });
  await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
  await userEvent.click(screen.getByRole('button', { name: 'Dev settings' }));
  const familyInput = screen.getByLabelText('Family id');
  await userEvent.clear(familyInput);
  await userEvent.type(familyInput, secondFamily);
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
  await screen.findByText('No approved lessons.');
  await act(async () => finishFirst(response(familyId, [newest])));
  expect(screen.queryByText(newest.sourceRef)).not.toBeInTheDocument();
  expect(screen.getByText('No approved lessons.')).toBeInTheDocument();
  expect(requests).toEqual(['GET ' + endpoint(familyId), 'GET ' + endpoint(secondFamily)]);
});

it.each([
  {
    language: 'en',
    cursor: undefined,
    older: 'Older lessons',
    newer: 'Newer lessons',
    current: 'approved',
    catalog: 'Approved lessons',
    open: 'View review decision for lesson /日本+%',
    section: 'Review',
    state: 'Approved',
    back: 'Back to approved lessons',
    empty: 'No approved lessons.',
  },
  {
    language: 'ja',
    cursor: 'earlier /日本+%',
    older: '以前の教材',
    newer: '新しい教材',
    current: 'needs_review',
    catalog: '承認済みの教材',
    open: 'ジョブ lesson /日本+% のレビュー結果を表示',
    section: 'レビュー',
    state: 'レビュー待ち',
    back: '承認済みの教材に戻る',
    empty: 'このページに承認済みの教材はありません。',
  },
])(
  'opens the selected job as read-only history in $language and checks eligibility on return',
  async ({
    language,
    current,
    catalog,
    open,
    section,
    state,
    back,
    empty,
    cursor,
    older,
    newer,
  }) => {
    const selected = { ...earlier, jobId: 'lesson /日本+%' };
    const detail =
      '/api/v1/families/' +
      encodeURIComponent(familyId) +
      '/jobs/' +
      encodeURIComponent(selected.jobId);
    const calls: string[] = [];
    let reads = 0;
    mount(async (url, init) => {
      calls.push(init?.method + ' ' + url);
      const headers = new Headers(init?.headers);
      expect(headers.get('x-family-id')).toBe(familyId);
      expect(headers.get('x-guardian-id')).toBe(guardianId);
      if (cursor && url === endpoint(familyId))
        return response(
          familyId,
          Array.from({ length: 25 }, (_, i) => ({
            ...newest,
            jobId: 'first-' + String(i).padStart(2, '0'),
          })),
          cursor,
        );
      if (url === endpoint(familyId, cursor))
        return response(
          familyId,
          ++reads === 1 ? [newest, selected] : current === 'approved' ? [selected] : [],
        );
      if (url === detail)
        return Response.json({
          id: selected.jobId,
          requestedByGuardianId: guardianId,
          createdAt: '2026-11-28T00:00:00Z',
          updatedAt: selected.approvedAt,
          errorCode: null,
          familyId,
          kind: 'convert',
          status: current,
          targetEnrollmentId: 'enrollment-7',
          sourceRef: selected.sourceRef,
          previewReady: current === 'needs_review',
          media: 'not_served',
          ...(current === 'approved' ? { decisionAuditId: 'audit-123' } : {}),
        });
      throw new Error('Unexpected request');
    });

    if (language === 'ja') await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    await userEvent.click(screen.getByRole('button', { name: catalog }));
    if (cursor) await userEvent.click(await screen.findByRole('button', { name: older }));
    await userEvent.click(await screen.findByRole('button', { name: open }));
    expect(screen.getByRole('button', { name: section, current: 'page' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: selected.jobId })).toHaveFocus();
    await screen.findByText(state);
    expect(screen.getByText('enrollment-7')).toBeInTheDocument();
    if (current === 'approved') expect(screen.getByText(/audit-123/)).toBeInTheDocument();
    const main = within(screen.getByRole('main'));
    const returnButton = main.getByRole('button', { name: back });
    expect(main.getAllByRole('button')).toEqual([
      returnButton,
      main.getByRole('button', {
        name: language === 'ja' ? 'ジョブの履歴を表示' : 'Show job activity',
      }),
    ]);
    expect(document.querySelector('video,audio')).toBeNull();
    await userEvent.click(returnButton);
    if (current === 'approved') {
      expect(await screen.findByRole('button', { name: open })).toHaveFocus();
      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await screen.findByText(selected.sourceRef);
      expect(screen.getByRole('heading', { name: catalog })).toHaveFocus();
    } else {
      await screen.findByText(empty);
      expect(screen.getByRole('heading', { name: catalog })).toHaveFocus();
      expect(screen.queryByText(selected.sourceRef)).not.toBeInTheDocument();
    }
    expect(calls).toEqual([
      ...(cursor ? ['GET ' + endpoint(familyId)] : []),
      'GET ' + endpoint(familyId, cursor),
      'GET ' + detail,
      'GET ' + endpoint(familyId, cursor),
      ...(current === 'approved' ? ['GET ' + endpoint(familyId)] : []),
    ]);
    if (cursor) {
      await userEvent.click(screen.getByRole('button', { name: newer }));
      await screen.findByText('first-00');
      expect(calls.at(-1)).toBe('GET ' + endpoint(familyId));
    }
  },
);

it('replaces pages and returns directly to the newest approval after eligibility changes', async () => {
  const firstAnchor = 'anchor /+%日本';
  const secondAnchor = 'later/anchor';
  const first = Array.from({ length: 25 }, (_, i) => ({
    ...newest,
    jobId: 'first-' + String(i).padStart(2, '0'),
  }));
  const middle = Array.from({ length: 25 }, (_, i) => ({
    ...earlier,
    jobId: 'middle-' + String(i).padStart(2, '0'),
  }));
  const requests: string[] = [];
  let fetchMiddle!: (r: Response) => void;
  let middleReads = 0;
  mount(async (url, init) => {
    requests.push((init?.method ?? 'GET') + ' ' + url);
    if (url === endpoint(familyId))
      return response(
        familyId,
        requests.length === 1 ? first : [newest],
        requests.length === 1 ? firstAnchor : null,
      );
    if (url === endpoint(familyId, firstAnchor)) {
      if (++middleReads === 1)
        return new Promise((resolve) => {
          fetchMiddle = resolve;
        });
      return response(familyId, [earlier]);
    }
    if (url === endpoint(familyId, secondAnchor)) return response(familyId, []);
    throw Error(url);
  });
  await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Older lessons' }));
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.queryByText('first-00')).not.toBeInTheDocument();
  await act(async () => fetchMiddle(response(familyId, middle, secondAnchor)));
  await screen.findByText('middle-00');
  expect(screen.queryByText('first-00')).not.toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
  await userEvent.click(screen.getByRole('button', { name: '以前の教材' }));
  await screen.findByText('このページに承認済みの教材はありません。');
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '新しい教材' }));
  await screen.findByText(earlier.jobId);
  expect(screen.queryByText('middle-00')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '最新の承認済み教材に戻る' }));
  await screen.findByText(newest.jobId);
  expect(screen.queryByRole('button', { name: '新しい教材' })).not.toBeInTheDocument();
  expect(requests).toEqual(
    [undefined, firstAnchor, secondAnchor, firstAnchor, undefined].map(
      (anchor) => 'GET ' + endpoint(familyId, anchor),
    ),
  );
});

it.each(['connection failure', 'incomplete page'])(
  'retries an older page after %s and recovers from a retired cursor',
  async (failure) => {
    const cursor = 'older / 日本';
    const calls: string[] = [];
    const page = Array.from({ length: 25 }, (_, i) => ({
      ...newest,
      jobId: 'new-' + String(i).padStart(2, '0'),
    }));
    mount(async (url) => {
      calls.push(url);
      if (url === endpoint(familyId)) return response(familyId, page, cursor);
      expect(url).toBe(endpoint(familyId, cursor));
      if (calls.length === 2) {
        if (failure === 'connection failure') throw new TypeError('network unavailable');
        return response(familyId, [earlier], 'unexpected continuation');
      }
      if (calls.length === 3) return response(familyId, [earlier]);
      return Response.json({ error: 'invalid_approved_lesson_cursor' }, { status: 400 });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Older lessons' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    await userEvent.click(screen.getByRole('button', { name: 'このページを再試行' }));
    await screen.findByText(earlier.jobId);
    expect(screen.getByRole('heading', { name: '承認済みの教材' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: '新しい教材' }));
    await userEvent.click(await screen.findByRole('button', { name: '以前の教材' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('最新の承認済み教材に戻る');
    expect(
      screen.queryByRole('button', { name: 'このページを再読み込み' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'このページを再試行' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '最新の承認済み教材に戻る' }));
    await screen.findByText('new-00');
    expect(calls).toEqual(
      [undefined, cursor, cursor, undefined, cursor, undefined].map((anchor) =>
        endpoint(familyId, anchor),
      ),
    );
  },
);

it('rechecks the last approval position when retrying an older page and returning from a decision', async () => {
  const cursor = 'opaque /日本';
  const first = Array.from({ length: 25 }, (_, i) => ({
    ...newest,
    jobId: 'job-' + String(i).padStart(2, '0'),
    approvedAt: '2017-01-01T08:59:60.000001+09:00',
  }));
  const tie = { ...newest, jobId: 'job-25', approvedAt: '2016-12-31T23:59:60.0000010Z' };
  const responses = [
    { ...tie, jobId: 'job-24' },
    { ...tie, jobId: 'job-03' },
    tie,
    { ...tie, approvedAt: '2016-12-31T23:59:60.0000011Z' },
    tie,
  ];
  mount(async (url) => {
    if (url === endpoint(familyId)) return response(familyId, first, cursor);
    if (url !== endpoint(familyId, cursor))
      return Response.json({ error: 'job_not_found' }, { status: 404 });
    const lesson = responses.shift();
    if (!lesson) throw new Error('Unexpected older page request');
    return response(familyId, [lesson]);
  });
  await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Older lessons' }));
  async function retryInvalidPage() {
    await screen.findByRole('alert');
    expect(screen.queryByRole('table')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Retry this page' }));
  }
  await retryInvalidPage();
  await retryInvalidPage();
  const decision = { name: 'View review decision for job-25' };
  await userEvent.click(await screen.findByRole('button', decision));
  await userEvent.click(await screen.findByRole('button', { name: 'Back to approved lessons' }));
  await retryInvalidPage();
  expect(await screen.findByRole('button', decision)).toHaveFocus();
  expect(responses).toHaveLength(0);
});

it('rechecks a deep page in place and clears unavailable lessons before showing fresh results', async () => {
  const calls: string[] = [];
  const fullPage = (prefix: string, lesson: typeof newest) =>
    Array.from({ length: 25 }, (_, i) => ({
      ...lesson,
      jobId: prefix + String(i).padStart(2, '0'),
    }));
  const third = { ...earlier, jobId: 'third', approvedAt: '2026-11-25T08:00:00Z' };
  const cursor = 'third /日本+%';
  let refresh!: (response: Response) => void;
  mount(async (url) => {
    calls.push(String(url));
    if (url === endpoint(familyId))
      return calls.length === 1
        ? response(familyId, fullPage('first-', newest), 'middle')
        : response(familyId, [{ ...newest, jobId: 'new approval' }]);
    if (url === endpoint(familyId, 'middle'))
      return response(familyId, fullPage('second-', earlier), cursor);
    if (url !== endpoint(familyId, cursor)) throw new Error('Unexpected request');
    if (calls.length === 3) return response(familyId, [third]);
    if (calls.length === 4)
      return new Promise((resolve) => {
        refresh = resolve;
      });
    return response(familyId, [{ ...third, jobId: 'replacement' }]);
  });
  await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
  await screen.findByText('first-00');
  expect(screen.queryByRole('button', { name: 'Refresh this page' })).toBeNull();
  for (let i = 0; i < 2; i++)
    await userEvent.click(await screen.findByRole('button', { name: 'Older lessons' }));
  await screen.findByText('third');
  await userEvent.click(screen.getByRole('button', { name: 'Refresh this page' }));
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Approved lessons' })).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Back to newest lessons' })).toBeDisabled();
  await act(async () => refresh(response(familyId, [])));
  await screen.findByText('No approved lessons on this page.');
  await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
  await userEvent.click(screen.getByRole('button', { name: 'このページを再読み込み' }));
  await screen.findByText('replacement');
  expect(screen.queryByText('third')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '最新の承認済み教材に戻る' }));
  await screen.findByText('new approval');
  expect(screen.queryByRole('button', { name: '新しい教材' })).toBeNull();
  expect(calls).toEqual(
    [undefined, 'middle', cursor, cursor, cursor, undefined].map((c) => endpoint(familyId, c)),
  );
});

it('withholds repeated jobs across distant pages even after a decision, retry or refresh', async () => {
  const page = (prefix: string, lesson: typeof newest) =>
    Array.from({ length: 25 }, (_, i) => ({
      ...lesson,
      jobId: prefix + String(i).padStart(2, '0'),
    }));
  const first = page('first-', newest);
  const second = page('second-', earlier);
  const last = { ...earlier, jobId: 'last', approvedAt: '2026-11-24T01:00:00Z' };
  const repeated = { ...last, jobId: 'first-09', sourceRef: 'library:stale' };
  let reads = 0;
  mount(async (url) => {
    if (url === endpoint(familyId)) return response(familyId, first, 'two');
    if (url === endpoint(familyId, 'two')) return response(familyId, second, 'three');
    if (url === endpoint(familyId, 'three')) {
      reads++;
      return response(familyId, reads % 2 ? [repeated, last] : [last]);
    }
    return Response.json({ error: 'job_not_found' }, { status: 404 });
  });
  await userEvent.click(screen.getByRole('button', { name: 'Approved lessons' }));
  for (let i = 0; i < 2; i++)
    await userEvent.click(await screen.findByRole('button', { name: 'Older lessons' }));
  async function retry() {
    await screen.findByRole('alert');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('library:stale')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Retry this page' }));
    return screen.findByRole('button', { name: 'View review decision for last' });
  }
  await userEvent.click(await retry());
  await userEvent.click(await screen.findByRole('button', { name: 'Back to approved lessons' }));
  expect(await retry()).toHaveFocus();
  await userEvent.click(screen.getByRole('button', { name: 'Refresh this page' }));
  await retry();
  expect(reads).toBe(6);
  await userEvent.click(screen.getByRole('button', { name: 'Newer lessons' }));
  await screen.findByText('second-00');
  await userEvent.click(screen.getByRole('button', { name: 'Back to newest lessons' }));
  await screen.findByText('first-09');
});

const allLessons = endpoint(familyId).split('?')[0];
const catalog = (lessons: (typeof newest)[]) =>
  Response.json({ familyId, lessons, media: 'not_served' });
const clickButton = async (name: string) =>
  userEvent.click(await screen.findByRole('button', { name }));

it('searches every eligible lesson locally from an older page and rechecks that page on close', async () => {
  const first = Array.from({ length: 25 }, (_, i) => ({
    ...newest,
    jobId: 'first-' + String(i).padStart(2, '0'),
  }));
  const calls: string[] = [];
  let olderReads = 0;
  mount(async (url, init) => {
    calls.push(init?.method + ' ' + url);
    if (url === endpoint(familyId)) return response(familyId, first, 'older');
    if (url === endpoint(familyId, 'older'))
      return response(familyId, ++olderReads === 1 ? [earlier] : []);
    if (url === allLessons) return catalog([...first, earlier]);
    throw new Error('Unexpected request');
  });
  await clickButton('Approved lessons');
  await clickButton('Older lessons');
  await screen.findByText(earlier.sourceRef);
  await clickButton('Search all approved lessons');
  const input = screen.getByRole('searchbox', { name: 'Job ID or source reference' });
  expect(input).toHaveFocus();
  await screen.findByText('Matching lessons: 26 of 26');
  await userEvent.type(input, ' first-09 ');
  expect(screen.getByText('first-09')).toBeInTheDocument();
  expect(screen.getByText('Matching lessons: 1 of 26')).toBeInTheDocument();
  await userEvent.clear(input);
  await userEvent.type(input, 'invalid/lesson');
  expect(screen.getByText(earlier.jobId)).toBeInTheDocument();
  expect(screen.queryByText('first-09')).toBeNull();
  await userEvent.type(input, 'private-query');
  expect(screen.getByText('No approved lessons match your search.')).toBeInTheDocument();
  expect(screen.queryByRole('table')).toBeNull();
  expect(JSON.stringify(localStorage)).not.toContain('private-query');
  await clickButton('Close search and return to page');
  await screen.findByRole('button', { name: 'Refresh this page' });
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.queryByRole('table')).toBeNull();
  expect(calls).toEqual(
    [endpoint(familyId), endpoint(familyId, 'older'), allLessons, endpoint(familyId, 'older')].map(
      (url) => 'GET ' + url,
    ),
  );
});

it('restores the search and focus on return and drops newly ineligible results', async () => {
  let reads = 0;
  mount(async (url) => {
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog(++reads === 3 ? [newest] : [newest, earlier]);
    return Response.json({ error: 'job_not_found' }, { status: 404 });
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await userEvent.type(screen.getByRole('searchbox'), 'older');
  const name = 'View review decision for older';
  for (const attempt of [1, 2]) {
    await clickButton(name);
    await clickButton('Back to approved lessons');
    expect(screen.getByRole('searchbox')).toHaveValue('older');
    if (attempt === 1) expect(await screen.findByRole('button', { name })).toHaveFocus();
  }
  await screen.findByText('No approved lessons match your search.');
  expect(screen.queryByRole('table')).toBeNull();
  expect(reads).toBe(3);
});

it('clears matches on refresh, rejects another family and ignores a late search after closing', async () => {
  let finish!: (response: Response) => void;
  let reads = 0;
  mount(async (url) => {
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (++reads === 1) return catalog([earlier]);
    if (reads === 2)
      return Response.json({ familyId: 'another', lessons: [earlier], media: 'not_served' });
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await screen.findByText(earlier.jobId);
  await clickButton('Refresh');
  await screen.findByRole('alert');
  expect(screen.queryByRole('table')).toBeNull();
  await clickButton('Refresh');
  await clickButton('Close search and return to page');
  await screen.findByText(newest.jobId);
  await act(async () => finish(catalog([earlier])));
  expect(screen.queryByText(earlier.jobId)).toBeNull();
  expect(screen.getByText(newest.jobId)).toBeInTheDocument();
});

it('filters the full catalog locally by inclusive UTC approval day across offsets and leap seconds', async () => {
  const calls: string[] = [];
  const results = [
    { ...newest, jobId: 'next', approvedAt: '2017-01-01T00:00:00Z' },
    { ...newest, jobId: 'leap', approvedAt: '2016-12-31T23:59:60.123456Z' },
    { ...earlier, jobId: 'offset', approvedAt: '2017-01-01T08:59:59.999999+09:00' },
    { ...earlier, jobId: 'midnight', approvedAt: '2016-12-30T19:00:00-05:00' },
    { ...newest, jobId: 'before', approvedAt: '2016-12-30T23:59:59Z' },
  ];
  mount(async (url) => {
    calls.push(url);
    return url === allLessons ? catalog(results) : response(familyId, [newest]);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await screen.findByText('Matching lessons: 5 of 5');
  const from = screen.getByLabelText('Approved from (UTC)');
  const through = screen.getByLabelText('Approved through (UTC)');
  fireEvent.change(through, { target: { value: '2016-12-31' } });
  expect(screen.getByText('Matching lessons: 4 of 5')).toBeVisible();
  fireEvent.change(from, { target: { value: '2016-12-31' } });
  expect(screen.getByText('Matching lessons: 3 of 5')).toBeVisible();
  for (const job of ['leap', 'offset', 'midnight']) expect(screen.getByText(job)).toBeVisible();
  for (const job of ['offset', 'midnight']) {
    const row = screen.getByText(job).closest('tr')!;
    expect(within(row).getByText('UTC date: 2016-12-31')).toBeVisible();
  }
  expect(screen.getAllByText(/UTC date:/)).toHaveLength(2);
  expect(screen.getByText('2016-12-31T23:59:60.123456Z')).toBeVisible();
  await userEvent.type(screen.getByRole('searchbox'), 'math');
  expect(screen.getByText('Matching lessons: 1 of 5')).toBeVisible();
  expect(screen.getByText('leap')).toBeVisible();
  fireEvent.change(from, { target: { value: '2017-01-01' } });
  expect(screen.getByRole('alert')).toHaveTextContent('Start date');
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.queryByText(/Matching lessons/)).toBeNull();
  await clickButton('Clear dates');
  expect(from).toHaveFocus();
  expect(screen.getByRole('searchbox')).toHaveValue('math');
  expect(screen.getByText('Matching lessons: 3 of 5')).toBeVisible();
  expect(calls).toEqual([endpoint(familyId), allLessons]);
});
it('retains dates across language, decision return and refresh, then drops them on closing search', async () => {
  let reads = 0;
  mount(async (url) => {
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog(++reads === 3 ? [earlier] : [newest, earlier]);
    return Response.json({ error: 'job_not_found' }, { status: 404 });
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  const input = screen.getByLabelText('Approved from (UTC)');
  fireEvent.change(input, { target: { value: '2026-11-30' } });
  await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
  expect(screen.getByLabelText('承認日（開始・UTC）')).toHaveValue('2026-11-30');
  await userEvent.selectOptions(screen.getByLabelText('言語'), 'en');
  const name = 'View review decision for recent';
  await clickButton(name);
  await clickButton('Back to approved lessons');
  expect(await screen.findByRole('button', { name })).toHaveFocus();
  expect(screen.getByLabelText('Approved from (UTC)')).toHaveValue('2026-11-30');
  expect(screen.queryByText('older')).toBeNull();
  await clickButton('Refresh');
  await screen.findByText('No approved lessons match your search.');
  expect(screen.queryByRole('table')).toBeNull();
  await clickButton('Close search and return to page');
  await clickButton('Search all approved lessons');
  expect(screen.getByLabelText('Approved from (UTC)')).toHaveValue('');
  await screen.findByText('Matching lessons: 2 of 2');
  expect(reads).toBe(4);
});

it.each([
  { searching: false, changed: { sourceRef: 'library:replacement' } },
  { searching: false, changed: { approvedAt: '2026-11-30T09:30:00.000001+09:00' } },
  { searching: true, changed: { sourceRef: 'library:replacement' } },
  { searching: true, changed: { approvedAt: '2026-11-30T09:30:00.000001+09:00' } },
])(
  'blocks a reused job ID on return until the selected approval is verified (%j)',
  async ({ searching, changed }) => {
    let reads = 0;
    mount(async (url, init) => {
      expect(init?.method ?? 'GET').toBe('GET');
      if (searching && url === endpoint(familyId)) return response(familyId, [newest]);
      if (url === (searching ? allLessons : endpoint(familyId))) {
        const current = ++reads === 1 || reads === 4 ? newest : { ...newest, ...changed };
        return searching ? catalog([current, earlier]) : response(familyId, [current, earlier]);
      }
      return Response.json({ error: 'job_not_found' }, { status: 404 });
    });
    await clickButton('Approved lessons');
    if (searching) {
      await clickButton('Search all approved lessons');
      await userEvent.type(screen.getByRole('searchbox'), 'math');
    }
    const action = 'View review decision for recent';
    await clickButton(action);
    await clickButton('Back to approved lessons');
    for (let retry = 0; retry < 2; retry++) {
      expect(await screen.findByRole('alert')).toHaveTextContent('approval no longer matches');
      expect(screen.queryByRole('table')).toBeNull();
      expect(screen.queryByText('library:replacement')).toBeNull();
      expect(screen.getByRole('heading', { name: 'Approved lessons' })).toHaveFocus();
      await clickButton('Refresh');
    }
    expect(await screen.findByRole('button', { name: action })).toHaveFocus();
    if (searching) expect(screen.getByRole('searchbox')).toHaveValue('math');
    expect(reads).toBe(4);
  },
);

afterEach(() => {
  vi.restoreAllMocks();
});

function visibility() {
  const hidden = vi.spyOn(document, 'hidden', 'get');
  return (value: boolean) => {
    hidden.mockReturnValue(value);
    fireEvent(document, new Event('visibilitychange'));
  };
}

it('clears an older page when hidden and checks the same cursor once on return', async () => {
  const hide = visibility();
  const calls: string[] = [];
  const first = Array.from({ length: 25 }, (_, i) => ({
    ...newest,
    jobId: 'first-' + String(i).padStart(2, '0'),
  }));
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, first, 'older');
    return response(familyId, calls.length === 2 ? [earlier] : []);
  });
  await clickButton('Approved lessons');
  await clickButton('Older lessons');
  await screen.findByText(earlier.sourceRef);
  hide(true);
  expect(screen.queryByRole('table')).toBeNull();
  expect(calls).toHaveLength(2);
  hide(false);
  hide(false);
  await screen.findByText('No approved lessons on this page.');
  expect(calls).toEqual([
    endpoint(familyId),
    endpoint(familyId, 'older'),
    endpoint(familyId, 'older'),
  ]);
});

it('does not let an older request restore withdrawn rows after the page is shown again', async () => {
  const hide = visibility();
  let finish!: (r: Response) => void;
  let calls = 0;
  mount(async () => {
    if (++calls === 1)
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    return response(familyId, []);
  });
  await clickButton('Approved lessons');
  fireEvent(window, new Event('pagehide'));
  hide(true);
  fireEvent(window, new Event('pageshow'));
  expect(calls).toBe(1);
  hide(false);
  await screen.findByText('No approved lessons.');
  await act(async () => finish(response(familyId, [newest])));
  expect(screen.queryByText(newest.sourceRef)).toBeNull();
  expect(calls).toBe(2);
});

it('keeps search filters through a failed return and retry without restoring stale matches', async () => {
  const hide = visibility();
  let reads = 0;
  mount(async (url) => {
    if (url !== allLessons) return response(familyId, [newest]);
    if (++reads === 2) throw new Error('offline');
    return catalog(reads === 1 ? [newest, earlier] : [earlier]);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  expect(within(await screen.findByRole('table')).getByText(newest.sourceRef)).toBeVisible();
  const box = screen.getByRole('searchbox');
  fireEvent.change(box, { target: { value: 'math' } });
  fireEvent.change(screen.getByLabelText('Approved from (UTC)'), {
    target: { value: '2026-11-30' },
  });
  hide(true);
  expect(screen.queryByText(newest.sourceRef)).toBeNull();
  hide(false);
  await screen.findByRole('alert');
  expect(screen.queryByRole('table')).toBeNull();
  await clickButton('Refresh');
  await screen.findByText('No approved lessons match your search.');
  expect(box).toHaveValue('math');
  expect(screen.getByLabelText('Approved from (UTC)')).toHaveValue('2026-11-30');
  expect(reads).toBe(3);
});

it('defers a hidden catalog read and stops checking when the guardian leaves it', async () => {
  const hide = visibility();
  let calls = 0;
  mount(async () => {
    calls++;
    return response(familyId, [newest]);
  });
  hide(true);
  await clickButton('Approved lessons');
  expect(calls).toBe(0);
  hide(false);
  await screen.findByText(newest.sourceRef);
  await clickButton('Home');
  hide(true);
  hide(false);
  expect(calls).toBe(1);
});

it('compares full refreshes before filters, including replacements with the same job ID', async () => {
  let lessons = [newest, earlier];
  mount(async (url) => (url === allLessons ? catalog(lessons) : response(familyId, [newest])));
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await screen.findByText(earlier.jobId);
  expect(screen.queryByText(/since the last check/)).toBeNull();
  await userEvent.type(screen.getByRole('searchbox'), newest.jobId);
  lessons = [newest, { ...earlier, sourceRef: 'library:other' }];
  await clickButton('Refresh');
  await screen.findByText('All lessons since the last check: 1 added, 1 removed.');
  expect(screen.queryByText('New to the list')).toBeNull();
  await clickButton('Clear all filters');
  expect(screen.getByText('New to the list').closest('tr')).toHaveTextContent('library:other');
  expect(screen.queryByText(earlier.sourceRef)).toBeNull();
  await clickButton('Refresh');
  await screen.findByText('All lessons since the last check: 0 added, 0 removed.');
  expect(screen.queryByText('New to the list')).toBeNull();
  lessons = [];
  await clickButton('Refresh');
  await screen.findByText('All lessons since the last check: 0 added, 2 removed.');
  expect(screen.queryByRole('table')).toBeNull();
});

it('narrows to new matches before grouping and resets the toggle with its snapshot', async () => {
  let lessons = [newest];
  let reads = 0;
  mount(async (url) => {
    if (url !== allLessons) return response(familyId, [newest]);
    reads++;
    return catalog(lessons);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await screen.findByText(newest.jobId);
  lessons = [newest, { ...earlier, sourceRef: newest.sourceRef }];
  await clickButton('Refresh');
  const toggle = 'Only newly listed approvals';
  await userEvent.click(await screen.findByLabelText('Newest match per source'));
  await clickButton(toggle);
  expect(screen.getByText(earlier.jobId)).toBeVisible();
  expect(screen.queryByText(newest.jobId)).toBeNull();
  expect(screen.getByRole('button', { name: toggle, pressed: true })).toBeVisible();
  expect(screen.queryByText(/matches for this source/)).toBeNull();
  await clickButton('Clear all filters');
  expect(screen.getByRole('button', { name: toggle, pressed: false })).toBeVisible();
  expect(screen.getByText(newest.jobId)).toBeVisible();
  await clickButton(toggle);
  await userEvent.type(screen.getByRole('searchbox'), newest.jobId);
  expect(screen.queryByRole('table')).toBeNull();
  expect(reads).toBe(2);
  await clickButton('Refresh');
  await screen.findByText(newest.jobId);
  expect(screen.queryByRole('button', { name: toggle })).toBeNull();
});

it('drops the last full comparison on visibility changes and failed refreshes', async () => {
  const hide = visibility();
  let lessons = [earlier];
  let failed = false;
  mount(async (url) => {
    if (url !== allLessons) return response(familyId, [newest]);
    return failed ? new Response(null, { status: 503 }) : catalog(lessons);
  });
  await clickButton('Approved lessons');
  await clickButton('Refresh');
  await screen.findByText(newest.jobId);
  expect(screen.queryByText(/since the last check/)).toBeNull();
  await clickButton('Search all approved lessons');
  await screen.findByText(earlier.jobId);
  lessons = [newest];
  await clickButton('Refresh');
  await screen.findByText('New to the list');
  hide(true);
  expect(screen.queryByText(/since the last check/)).toBeNull();
  hide(false);
  await screen.findByText(newest.jobId);
  expect(screen.queryByText(/since the last check/)).toBeNull();
  failed = true;
  await clickButton('Refresh');
  await screen.findByRole('alert');
  failed = false;
  lessons = [earlier];
  await clickButton('Refresh');
  await screen.findByText(earlier.jobId);
  expect(screen.queryByText(/since the last check/)).toBeNull();
});

it('retains an exact filter if its source disappears and resets all filters locally', async () => {
  const near = { ...earlier, sourceRef: 'library:maths' };
  const same = { ...newest, jobId: 'another', approvedAt: '2026-11-30T00:00:00Z' };
  const calls: string[] = [];
  let reads = 0;
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog(++reads === 1 ? [newest, same, near] : [near]);
    throw Error(url);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  const select = () => screen.getByLabelText('Exact source reference');
  await screen.findByText('Matching lessons: 3 of 3');
  await userEvent.selectOptions(select(), newest.sourceRef);
  expect(screen.getByText('Matching lessons: 2 of 3')).toBeVisible();
  expect(screen.queryByText('older')).toBeNull();
  await clickButton('Refresh');
  await screen.findByText('No approved lessons match your search.');
  expect(select()).toHaveDisplayValue('Selected reference no longer available');
  expect(screen.queryByRole('table')).toBeNull();
  await userEvent.type(screen.getByRole('searchbox'), 'recent');
  await userEvent.click(screen.getByRole('checkbox'));
  await userEvent.click(screen.getByLabelText('Newest match per source'));
  fireEvent.change(screen.getByLabelText('Approved from (UTC)'), {
    target: { value: '2026-11-30' },
  });
  await clickButton('Clear all filters');
  expect(screen.getByRole('searchbox')).toHaveFocus();
  expect(screen.getByRole('searchbox')).toHaveValue('');
  expect(select()).toHaveValue('');
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.getByLabelText('All matching approvals')).toBeChecked();
  expect(screen.getByLabelText('Approved from (UTC)')).toHaveValue('');
  expect(screen.getByText('older')).toBeVisible();
  expect(calls).toEqual([endpoint(familyId), allLessons, allLessons]);
});

it.each(['Oldest', 'Newest'])(
  'expands filtered matches from the %s group without losing ties or fetching',
  async (order) => {
    const sourceRef = newest.sourceRef;
    const first = { sourceRef, jobId: 'one', approvedAt: '2026-11-29T08:00:00.000001Z' };
    const tie = { sourceRef, jobId: 'two', approvedAt: '2026-11-29T17:00:00.000001+09:00' };
    const similar = { ...first, sourceRef: 'library:Math', jobId: 'other' };
    const calls: string[] = [];
    mount(async (url) => {
      calls.push(url);
      if (url === endpoint(familyId)) return response(familyId, [newest]);
      if (url === allLessons) return catalog([newest, first, similar, tie]);
      throw Error(url);
    });
    await clickButton('Approved lessons');
    await clickButton('Search all approved lessons');
    await screen.findByText('Matching lessons: 4 of 4');
    await userEvent.click(screen.getByLabelText(order + ' match per source'));
    expect(screen.getByText('Show 3 matches for this source')).toBeVisible();
    const through = screen.getByLabelText('Approved through (UTC)');
    fireEvent.change(through, { target: { value: '2026-11-29' } });
    expect(screen.getByText('3 approvals for this source')).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Compare with/ })).toBeNull();
    await userEvent.click(screen.getByRole('checkbox'));
    const expand = screen.getByText('Show 2 matches for this source');
    expand.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByLabelText('Exact source reference')).toHaveFocus();
    expect(screen.getByLabelText('Exact source reference')).toHaveValue(sourceRef);
    expect(screen.getByLabelText('All matching approvals')).toBeChecked();
    expect(through).toHaveValue('2026-11-29');
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByText('one')).toBeVisible();
    expect(screen.getByText('two')).toBeVisible();
    expect(screen.queryByText('other')).toBeNull();
    expect(screen.queryByText(newest.jobId)).toBeNull();
    expect(screen.queryByText(/matches for this source/)).toBeNull();
    await userEvent.click(screen.getByRole('checkbox'));
    const restore = screen.getByRole('button', { name: 'Back to grouped matches' });
    restore.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByLabelText('Exact source reference')).toHaveValue('');
    expect(screen.getByLabelText(order + ' match per source')).toBeChecked();
    expect(screen.getByLabelText(order + ' match per source')).toHaveFocus();
    expect(screen.getByText('other')).toBeVisible();
    expect(screen.queryByText('two')).toBeNull();
    expect(through).toHaveValue('2026-11-29');
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(calls).toEqual([endpoint(familyId), allLessons]);
  },
);

it.each(['Newest', 'Oldest'])(
  'shows filtered daily approval counts with ties and time zones in %s groups',
  async (mode) => {
    const calls: string[] = [];
    const prior = { ...earlier, sourceRef: newest.sourceRef };
    const tie = { ...prior, jobId: 'tie', approvedAt: '2026-11-29T17:00:00+09:00' };
    const offset = { ...prior, jobId: 'offset', approvedAt: '2026-11-30T01:00:00+09:00' };
    const before = { ...prior, jobId: 'before', approvedAt: '2026-11-01T00:00:00Z' };
    const near = {
      ...earlier,
      sourceRef: 'library:Math',
      jobId: 'near',
      approvedAt: '2026-11-29T13:00:00Z',
    };
    mount(async (url) => {
      calls.push(url);
      return url === allLessons
        ? catalog([newest, offset, near, prior, tie, before])
        : response(familyId, [newest]);
    });
    await clickButton('Approved lessons');
    await clickButton('Search all approved lessons');
    await screen.findByText('Matching lessons: 6 of 6');
    await userEvent.click(screen.getByLabelText(mode + ' match per source'));
    await clickButton('Only matches on multiple UTC dates');
    const label = 'Matching approvals by UTC date · library:math';
    const button = screen.getByRole('button', { name: label });
    const rows = () =>
      within(screen.getByRole('list', { name: label }))
        .getAllByRole('listitem')
        .map((row) => row.textContent);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list', { name: label })).toBeNull();
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(rows()).toEqual([
      '2026-11-30 · 1 approval',
      '2026-11-29 · 3 approvals',
      '2026-11-01 · 1 approval',
    ]);
    fireEvent.change(screen.getByLabelText('Approved from (UTC)'), {
      target: { value: '2026-11-29' },
    });
    const filtered = screen.getByRole('button', { name: label });
    if (filtered.getAttribute('aria-expanded') === 'false') await userEvent.click(filtered);
    expect(rows()).toEqual(['2026-11-30 · 1 approval', '2026-11-29 · 3 approvals']);
    await userEvent.click(filtered);
    expect(screen.queryByRole('list', { name: label })).toBeNull();
    expect(calls).toEqual([endpoint(familyId), allLessons]);
  },
);

it.each(['Newest', 'Oldest'])(
  'opens an exact UTC day from %s groups and restores the range and two-match requirement',
  async (mode) => {
    const calls: string[] = [];
    const prior = { ...earlier, sourceRef: newest.sourceRef };
    const offset = { ...prior, jobId: 'same', approvedAt: '2026-11-30T00:15:00+09:00' };
    const near = {
      ...prior,
      jobId: 'case',
      sourceRef: 'library:Math',
      approvedAt: '2026-11-29T07:00:00Z',
    };
    const first = { ...prior, jobId: 'first', approvedAt: '2026-11-11T00:00:00Z' };
    mount(async (url) => {
      calls.push(url);
      return url === allLessons
        ? catalog([newest, offset, prior, near, first])
        : response(familyId, [newest]);
    });
    await clickButton('Approved lessons');
    await clickButton('Search all approved lessons');
    await screen.findByText('Matching lessons: 5 of 5');
    const from = screen.getByLabelText('Approved from (UTC)');
    const through = screen.getByLabelText('Approved through (UTC)');
    fireEvent.change(from, { target: { value: '2026-11-10' } });
    fireEvent.change(through, { target: { value: '2026-12-01' } });
    await userEvent.click(screen.getByLabelText(mode + ' match per source'));
    await userEvent.click(screen.getByRole('checkbox'));
    const two = 'Require two matching approvals per source';
    await clickButton(two);
    await clickButton('Only matches on multiple UTC dates');
    await userEvent.selectOptions(screen.getByLabelText('Minimum matching UTC dates'), '3');
    for (const [date, text, ids] of [
      ['2026-11-29', '2 approvals', ['same', 'older']],
      ['2026-11-30', '1 approval', ['recent']],
    ] as const) {
      await clickButton('Matching approvals by UTC date · library:math');
      const day = screen.getByRole('button', { name: date + ' · ' + text + ' · library:math' });
      day.focus();
      await userEvent.keyboard('{Enter}');
      expect(screen.getByLabelText('Exact source reference')).toHaveFocus();
      expect(screen.getByLabelText('Exact source reference')).toHaveValue('library:math');
      expect(from).toHaveValue(date);
      expect(through).toHaveValue(date);
      expect(screen.getByRole('button', { name: two })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByText('Matching lessons: ' + ids.length + ' of 5')).toBeVisible();
      for (const id of ids) expect(screen.getByText(id)).toBeVisible();
      await clickButton('Back to grouped matches');
      expect(screen.getByLabelText(mode + ' match per source')).toHaveFocus();
      expect(screen.getByLabelText('Exact source reference')).toHaveValue('');
      expect(screen.getByLabelText('Minimum matching UTC dates')).toHaveValue('3');
      expect(screen.getByRole('button', { name: two })).toHaveAttribute('aria-pressed', 'true');
      expect(from).toHaveValue('2026-11-10');
      expect(through).toHaveValue('2026-12-01');
    }
    expect(calls).toEqual([endpoint(familyId), allLessons]);
  },
);

it.each(['Newest', 'Oldest'])(
  'steps across only the matching UTC dates in a %s source and returns to its original range',
  async (mode) => {
    const calls: string[] = [];
    const entry = (jobId: string, approvedAt: string, sourceRef = newest.sourceRef) => ({
      ...newest,
      jobId,
      approvedAt,
      sourceRef,
    });
    const rows = [
      entry('hit-1', '2026-11-30T19:00:00Z'),
      entry('hit-2', '2026-11-30T00:15:00+09:00'),
      entry('hit-3', '2026-11-29T08:00:00Z'),
      entry('hidden', '2026-11-26T08:00:00Z'),
      entry('hit-near', '2026-11-23T08:00:00Z', 'library:Math'),
      entry('hit-4', '2026-11-17T08:00:00Z'),
      entry('hit-5', '2026-11-10T08:00:00Z'),
    ];
    mount(async (url) => {
      calls.push(url);
      return url === allLessons ? catalog(rows) : response(familyId, [newest]);
    });
    await clickButton('Approved lessons');
    await clickButton('Search all approved lessons');
    await screen.findByText('Matching lessons: 7 of 7');
    const from = screen.getByLabelText('Approved from (UTC)'),
      through = screen.getByLabelText('Approved through (UTC)');
    fireEvent.change(from, { target: { value: '2026-11-11' } });
    fireEvent.change(through, { target: { value: '2026-11-30' } });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'hit' } });
    await userEvent.click(screen.getByLabelText(mode + ' match per source'));
    await clickButton('Only matches on multiple UTC dates');
    await clickButton('Matching approvals by UTC date · library:math');
    await clickButton('2026-11-29 · 2 approvals · library:math');
    const earlier = 'Earlier matching UTC day · ',
      later = 'Later matching UTC day · ';
    expect(screen.getByRole('button', { name: later + '2026-11-30' })).toBeVisible();
    const previous = screen.getByRole('button', { name: earlier + '2026-11-17' });
    previous.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByLabelText('Exact source reference')).toHaveFocus();
    expect(screen.getByText('hit-4')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Earlier matching UTC day/ })).toBeNull();
    await clickButton(later + '2026-11-29');
    expect(screen.getByText('hit-2')).toBeVisible();
    expect(screen.getByText('hit-3')).toBeVisible();
    await clickButton(later + '2026-11-30');
    expect(screen.queryByRole('button', { name: /Later matching UTC day/ })).toBeNull();
    expect(from).toHaveValue('2026-11-30');
    expect(through).toHaveValue('2026-11-30');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'hit-4' } });
    expect(screen.getByRole('button', { name: earlier + '2026-11-17' })).toBeVisible();
    fireEvent.change(from, { target: { value: '2026-11-15' } });
    expect(screen.queryByRole('button', { name: /Earlier matching UTC day/ })).toBeNull();
    await clickButton('Back to grouped matches');
    expect(screen.getByLabelText(mode + ' match per source')).toHaveFocus();
    expect(from).toHaveValue('2026-11-11');
    expect(through).toHaveValue('2026-11-30');
    expect(calls).toEqual([endpoint(familyId), allLessons]);
  },
);

it.each(['Newest', 'Oldest'])(
  'requires a minimum number of distinct matching UTC dates in %s groups',
  async (mode) => {
    const prior = { ...earlier, sourceRef: newest.sourceRef };
    const sameDay = { ...prior, jobId: 'same-day', approvedAt: '2026-11-30T01:00:00+09:00' };
    const before = { ...newest, jobId: 'first', approvedAt: '2026-11-01T00:00:00Z' };
    const near = {
      ...newest,
      jobId: 'other',
      sourceRef: 'library:Math',
      approvedAt: '2026-11-29T22:00:00Z',
    };
    const nearBefore = { ...near, jobId: 'other-first', approvedAt: '2026-11-02T00:00:00Z' };
    const calls: string[] = [];
    mount(async (url) => {
      calls.push(url);
      return url === allLessons
        ? catalog([newest, near, sameDay, prior, nearBefore, before])
        : response(familyId, [newest]);
    });
    await clickButton('Approved lessons');
    await clickButton('Search all approved lessons');
    await screen.findByText('Matching lessons: 6 of 6');
    await userEvent.click(screen.getByLabelText(mode + ' match per source'));
    const toggle = 'Only matches on multiple UTC dates';
    await clickButton(toggle);
    const minimum = () => screen.getByLabelText('Minimum matching UTC dates');
    expect(
      within(minimum())
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['2', '3']);
    expect(screen.getByText('Distinct matching dates: 3')).toBeVisible();
    expect(screen.getByText('Distinct matching dates: 2')).toBeVisible();
    await userEvent.selectOptions(minimum(), '3');
    expect(screen.getByText('Matching lessons: 1 of 6')).toBeVisible();
    await userEvent.click(screen.getByText('Show 4 matches for this source'));
    expect(screen.getByText('Matching lessons: 4 of 6')).toBeVisible();
    await clickButton('Back to grouped matches');
    expect(minimum()).toHaveValue('3');
    const from = screen.getByLabelText('Approved from (UTC)');
    fireEvent.change(from, { target: { value: '2026-11-29' } });
    expect(screen.getByText('No approved lessons match your search.')).toBeVisible();
    expect(minimum()).toHaveValue('3');
    await userEvent.selectOptions(minimum(), '2');
    expect(screen.getByRole('button', { name: toggle })).toHaveFocus();
    expect(screen.getByText('Matching lessons: 1 of 6')).toBeVisible();
    fireEvent.change(from, { target: { value: '' } });
    await userEvent.selectOptions(minimum(), '3');
    await clickButton(toggle);
    await clickButton(toggle);
    expect(minimum()).toHaveValue('2');
    expect(calls).toEqual([endpoint(familyId), allLessons]);
  },
);

it.each(['Newest', 'Oldest'])(
  'filters %s groups by matching UTC days, separately for each exact source',
  async (mode) => {
    const justBefore = {
      ...newest,
      jobId: 'before',
      approvedAt: '2026-11-30T08:59:59.999999+09:00',
    };
    const other = {
      ...newest,
      jobId: 'later',
      sourceRef: 'library:Math',
      approvedAt: '2026-11-30T01:30:00Z',
    };
    const earlierOther = { ...other, jobId: 'western', approvedAt: '2026-11-29T17:00:00-07:00' };
    const calls: string[] = [];
    mount(async (url) => {
      calls.push(url);
      return url === allLessons
        ? catalog([other, newest, earlierOther, justBefore])
        : response(familyId, [other]);
    });
    await clickButton('Approved lessons');
    await clickButton('Search all approved lessons');
    await screen.findByText('Matching lessons: 4 of 4');
    const toggle = 'Only matches on multiple UTC dates';
    expect(screen.queryByText(toggle)).toBeNull();
    await userEvent.click(screen.getByLabelText(mode + ' match per source'));
    await clickButton(toggle);
    expect(screen.getByText('Matching lessons: 1 of 4')).toBeVisible();
    expect(screen.getByText('Matching dates (UTC): 2026-11-29 – 2026-11-30')).toBeVisible();
    expect(screen.getByText(mode === 'Newest' ? 'recent' : 'before')).toBeVisible();
    await userEvent.click(screen.getByText('Show 2 matches for this source'));
    expect(screen.queryByText(toggle)).toBeNull();
    expect(screen.getByText('Matching lessons: 2 of 4')).toBeVisible();
    await clickButton('Back to grouped matches');
    expect(screen.getByText(toggle)).toHaveAttribute('aria-pressed', 'true');
    const from = screen.getByLabelText('Approved from (UTC)');
    fireEvent.change(from, { target: { value: '2026-11-30' } });
    expect(screen.getByText('No approved lessons match your search.')).toBeVisible();
    fireEvent.change(from, { target: { value: '' } });
    await clickButton('Clear all filters');
    await userEvent.click(screen.getByLabelText(mode + ' match per source'));
    expect(screen.getByText(toggle)).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('Matching lessons: 2 of 4')).toBeVisible();
    expect(calls).toEqual([endpoint(familyId), allLessons]);
  },
);

it.each(['Newest', 'Oldest'])(
  'orders %s groups by filtered matches and retains catalog order for ties',
  async (mode) => {
    const same = { ...earlier, sourceRef: newest.sourceRef };
    const second = { ...same, jobId: 'second' };
    const near = { ...newest, jobId: 'another', sourceRef: 'library:Math' };
    const calls: string[] = [];
    mount(async (url) => {
      calls.push(url);
      return url === allLessons
        ? catalog([near, newest, same, second])
        : response(familyId, [near]);
    });
    await clickButton('Approved lessons');
    await clickButton('Search all approved lessons');
    await screen.findByText('Matching lessons: 4 of 4');
    const sort = 'Most matching approvals first';
    const rows = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map(
          (row) =>
            within(row).getByRole('button', { name: /^View review decision for / }).textContent,
        );
    const chosen = mode === 'Newest' ? 'recent' : 'older';
    expect(screen.queryByText(sort)).toBeNull();
    await userEvent.click(screen.getByLabelText(mode + ' match per source'));
    expect(rows()).toEqual(['another', chosen]);
    await clickButton(sort);
    expect(rows()).toEqual([chosen, 'another']);
    await userEvent.click(screen.getByText('Show 3 matches for this source'));
    expect(screen.queryByText(sort)).toBeNull();
    expect(rows()).toEqual(['recent', 'older', 'second']);
    await clickButton('Back to grouped matches');
    expect(screen.getByText(sort)).toHaveAttribute('aria-pressed', 'true');
    expect(rows()).toEqual([chosen, 'another']);
    const from = screen.getByLabelText('Approved from (UTC)');
    fireEvent.change(from, { target: { value: '2026-11-30' } });
    expect(rows()).toEqual(['another', 'recent']);
    fireEvent.change(from, { target: { value: '' } });
    expect(rows()).toEqual([chosen, 'another']);
    await clickButton(sort);
    expect(rows()).toEqual(['another', chosen]);
    await clickButton(sort);
    await clickButton('Clear all filters');
    await userEvent.click(screen.getByLabelText(mode + ' match per source'));
    expect(screen.getByText(sort)).toHaveAttribute('aria-pressed', 'false');
    expect(calls).toEqual([endpoint(familyId), allLessons]);
  },
);

it('can require two current matches per source before grouping or expansion', async () => {
  const same = { ...earlier, sourceRef: newest.sourceRef };
  const twin = { ...same, jobId: 'twin' };
  const similar = { ...earlier, jobId: 'other', sourceRef: 'library:Math' };
  const calls: string[] = [];
  mount(async (url) => {
    calls.push(url);
    return url === allLessons
      ? catalog([newest, same, similar, twin])
      : response(familyId, [newest]);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await screen.findByText('Matching lessons: 4 of 4');
  const label = 'Require two matching approvals per source';
  const repeated = screen.getByRole('checkbox');
  expect(screen.queryByText(label)).toBeNull();
  await userEvent.click(repeated);
  const from = screen.getByLabelText('Approved from (UTC)');
  fireEvent.change(from, { target: { value: '2026-11-30' } });
  expect(screen.getByText('recent')).toBeVisible();
  await clickButton(label);
  expect(screen.getByText('No approved lessons match your search.')).toBeVisible();
  fireEvent.change(from, { target: { value: '' } });
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'recent' } });
  expect(screen.queryByRole('table')).toBeNull();
  fireEvent.change(search, { target: { value: 'library:' } });
  fireEvent.change(screen.getByLabelText('Approved through (UTC)'), {
    target: { value: '2026-11-29' },
  });
  expect(screen.getByText('Matching lessons: 2 of 4')).toBeVisible();
  await userEvent.click(screen.getByLabelText('Newest match per source'));
  expect(screen.getByText('Matching lessons: 1 of 4')).toBeVisible();
  await userEvent.click(screen.getByText('Show 2 matches for this source'));
  expect(screen.getByText('Matching lessons: 2 of 4')).toBeVisible();
  await clickButton('Back to grouped matches');
  expect(screen.getByText(label)).toHaveAttribute('aria-pressed', 'true');
  await userEvent.click(repeated);
  await userEvent.click(repeated);
  expect(screen.getByText(label)).toHaveAttribute('aria-pressed', 'false');
  await clickButton(label);
  await clickButton('Clear all filters');
  expect(screen.getByText('Matching lessons: 4 of 4')).toBeVisible();
  expect(screen.queryByText(label)).toBeNull();
  expect(calls).toEqual([endpoint(familyId), allLessons]);
});

it('returns to grouped matches with an exact reference and discards the shortcut after manual changes', async () => {
  const same = { ...earlier, sourceRef: newest.sourceRef };
  const near = { ...earlier, jobId: 'another', sourceRef: 'library:Math' };
  const calls: string[] = [];
  mount(async (url) => {
    calls.push(url);
    return url === allLessons ? catalog([newest, near, same]) : response(familyId, [newest]);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  const source = () => screen.getByLabelText('Exact source reference');
  await screen.findByText('Matching lessons: 3 of 3');
  await userEvent.selectOptions(source(), newest.sourceRef);
  await userEvent.click(screen.getByLabelText('Newest match per source'));
  const expand = () => userEvent.click(screen.getByText('Show 2 matches for this source'));
  const back = 'Back to grouped matches';
  await expand();
  await clickButton('Compare approvals for the source of recent');
  await clickButton('Back to my filters');
  await clickButton(back);
  expect(source()).toHaveValue(newest.sourceRef);
  expect(screen.queryByText('another')).toBeNull();
  await expand();
  await userEvent.selectOptions(source(), near.sourceRef);
  expect(screen.queryByText(back)).toBeNull();
  await userEvent.selectOptions(source(), newest.sourceRef);
  await userEvent.click(screen.getByLabelText('Oldest match per source'));
  await expand();
  await userEvent.click(screen.getByLabelText('Newest match per source'));
  expect(screen.queryByText(back)).toBeNull();
  await expand();
  await clickButton('Clear all filters');
  expect(screen.queryByText(back)).toBeNull();
  expect(calls).toEqual([endpoint(familyId), allLessons]);
});

it('keeps the oldest matching approval per exact source, retaining the lowest ID on a tie', async () => {
  const sourceRef = newest.sourceRef;
  const first = { sourceRef, jobId: 'first', approvedAt: '2026-11-29T08:00:00.000001Z' };
  const tie = { sourceRef, jobId: 'tie', approvedAt: '2026-11-29T17:00:00.000001+09:00' };
  const between = { sourceRef, jobId: 'between', approvedAt: '2026-11-29T08:00:00.000002Z' };
  const similar = {
    sourceRef: 'library:Math',
    jobId: 'similar',
    approvedAt: '2026-11-29T09:00:00Z',
  };
  const calls: string[] = [];
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog([newest, similar, between, first, tie]);
    throw Error(url);
  });
  await clickButton('Approved lessons');
  const oldest = () => screen.getByRole('radio', { name: 'Oldest match per source' });
  expect(screen.queryByLabelText('Oldest match per source')).toBeNull();
  await clickButton('Search all approved lessons');
  await screen.findByText('Matching lessons: 5 of 5');
  await userEvent.click(oldest());
  expect(screen.getByText('Matching lessons: 2 of 5')).toBeVisible();
  expect(screen.getByText('similar')).toBeVisible();
  expect(screen.getByText('first')).toBeVisible();
  for (const id of ['recent', 'between', 'tie']) expect(screen.queryByText(id)).toBeNull();
  await clickButton('Compare approvals for the source of first');
  expect(screen.getByText('tie')).toBeVisible();
  expect(screen.getByText('recent')).toBeVisible();
  await clickButton('Back to my filters');
  expect(oldest()).toBeChecked();
  await userEvent.type(screen.getByRole('searchbox'), 'between');
  expect(screen.getByText('between')).toBeVisible();
  await userEvent.clear(screen.getByRole('searchbox'));
  fireEvent.change(screen.getByLabelText('Approved from (UTC)'), {
    target: { value: '2026-11-30' },
  });
  expect(screen.getByText('recent')).toBeVisible();
  expect(screen.getByText('Matching lessons: 1 of 5')).toBeVisible();
  await clickButton('Clear all filters');
  expect(screen.getByRole('radio', { name: 'All matching approvals' })).toBeChecked();
  expect(screen.getByText('Matching lessons: 5 of 5')).toBeVisible();
  expect(calls).toEqual([endpoint(familyId), allLessons]);
});

it('keeps the newest matching approval per exact source after filtering and restores comparison context', async () => {
  const same = { ...earlier, sourceRef: newest.sourceRef };
  const near = {
    ...earlier,
    jobId: 'similar',
    sourceRef: 'library:Math',
    approvedAt: '2026-11-28T08:00:00Z',
  };
  const calls: string[] = [];
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog([newest, same, near]);
    throw Error(url);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await screen.findByText('Matching lessons: 3 of 3');
  const latest = () => screen.getByRole('radio', { name: 'Newest match per source' });
  await userEvent.click(latest());
  expect(screen.getByText('Matching lessons: 2 of 3')).toBeVisible();
  expect(screen.getByText('similar')).toBeVisible();
  expect(screen.queryByText('older')).toBeNull();
  await userEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByText('Matching lessons: 1 of 3')).toBeVisible();
  const through = () => screen.getByLabelText('Approved through (UTC)');
  fireEvent.change(through(), { target: { value: '2026-11-29' } });
  expect(screen.getByText('older')).toBeVisible();
  expect(screen.queryByText('recent')).toBeNull();
  await clickButton('Compare approvals for the source of older');
  expect(screen.getByText('recent')).toBeVisible();
  expect(screen.getByText('older')).toBeVisible();
  expect(screen.queryByText('similar')).toBeNull();
  await clickButton('Back to my filters');
  expect(latest()).toBeChecked();
  expect(through()).toHaveValue('2026-11-29');
  await clickButton('Clear dates');
  await userEvent.type(screen.getByRole('searchbox'), 'older');
  expect(screen.getByText('older')).toBeVisible();
  await userEvent.clear(screen.getByRole('searchbox'));
  await userEvent.click(screen.getByRole('radio', { name: 'All matching approvals' }));
  expect(screen.getByText('Matching lessons: 2 of 3')).toBeVisible();
  expect(calls).toEqual([endpoint(familyId), allLessons]);
});

it('counts exact eligible references before filtering by job and day, without another read', async () => {
  const same = { ...earlier, sourceRef: newest.sourceRef };
  const different = {
    ...earlier,
    jobId: 'solo',
    sourceRef: 'library:Math',
    approvedAt: '2026-11-28T08:00:00Z',
  };
  const calls: string[] = [];
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog([newest, same, different]);
    throw Error('Unexpected request');
  });
  await clickButton('Approved lessons');
  await screen.findByText(newest.jobId);
  expect(screen.queryByRole('checkbox')).toBeNull();
  await clickButton('Search all approved lessons');
  expect(await screen.findAllByText('2 approvals for this source')).toHaveLength(2);
  await userEvent.click(
    screen.getByRole('checkbox', { name: 'Only sources approved more than once' }),
  );
  expect(screen.queryByText('solo')).toBeNull();
  expect(screen.getByText('Matching lessons: 2 of 3')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Approved from (UTC)'), {
    target: { value: '2026-11-30' },
  });
  await userEvent.type(screen.getByRole('searchbox'), 'recent');
  expect(screen.getByText('2 approvals for this source')).toBeVisible();
  expect(screen.getByText('Matching lessons: 1 of 3')).toBeVisible();
  await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
  expect(screen.getByRole('checkbox', { name: '複数回承認された参照先のみ' })).toBeChecked();
  expect(screen.getByText('同じ参照先の承認数 2件')).toBeVisible();
  expect(calls).toEqual([endpoint(familyId), allLessons]);
});

it('recomputes repeated approvals on decision return and drops the filter on search close', async () => {
  let reads = 0;
  mount(async (url) => {
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons)
      return catalog(
        ++reads === 1 ? [newest, { ...earlier, sourceRef: newest.sourceRef }] : [newest],
      );
    return Response.json({ error: 'job_not_found' }, { status: 404 });
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await userEvent.click(screen.getByRole('checkbox'));
  await clickButton('View review decision for recent');
  await clickButton('Back to approved lessons');
  await screen.findByText('No approved lessons match your search.');
  expect(screen.getByRole('checkbox')).toBeChecked();
  expect(screen.queryByRole('table')).toBeNull();
  await clickButton('Close search and return to page');
  await screen.findByText(newest.jobId);
  await clickButton('Search all approved lessons');
  await screen.findByText(newest.jobId);
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.queryByText('2 approvals for this source')).toBeNull();
});

it('compares an exact source outside search dates and restores the local filters', async () => {
  const same = { ...earlier, sourceRef: newest.sourceRef };
  const near = {
    jobId: 'library:math',
    sourceRef: 'library:maths',
    approvedAt: '2026-11-28T08:00:00Z',
  };
  const calls: string[] = [];
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog([newest, same, near]);
    throw Error('Unexpected request');
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await userEvent.type(screen.getByRole('searchbox'), 'recent');
  fireEvent.change(screen.getByLabelText('Approved from (UTC)'), {
    target: { value: '2026-11-30' },
  });
  await userEvent.click(screen.getByRole('checkbox'));
  await clickButton('Compare approvals for the source of recent');
  expect(screen.getByRole('button', { name: 'Back to my filters' })).toHaveFocus();
  expect(screen.getByText('Matching lessons: 2 of 3')).toBeVisible();
  expect(screen.getByText('older')).toBeVisible();
  expect(screen.queryByText(near.sourceRef)).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
  expect(screen.getByText('比較を始めた承認').closest('tr')).toHaveTextContent('recent');
  await clickButton('元の絞り込みに戻る');
  expect(screen.queryByText('比較を始めた承認')).toBeNull();
  expect(screen.getByRole('searchbox')).toHaveFocus();
  expect(screen.getByRole('searchbox')).toHaveValue('recent');
  expect(screen.getByRole('checkbox')).toBeChecked();
  expect(screen.getByLabelText('承認日（開始・UTC）')).toHaveValue('2026-11-30');
  expect(screen.queryByText('older')).toBeNull();
  expect(calls).toEqual([endpoint(familyId), allLessons]);
  expect(JSON.stringify(localStorage)).not.toContain(newest.sourceRef);
});

it('refreshes comparison on decision return and removes the reference when no longer eligible', async () => {
  const hide = visibility();
  let reads = 0;
  mount(async (url) => {
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons)
      return catalog(
        [[newest, { ...earlier, sourceRef: newest.sourceRef }], [newest], [earlier]][reads++]!,
      );
    return Response.json({ error: 'job_not_found' }, { status: 404 });
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await clickButton('Compare approvals for the source of recent');
  await clickButton('View review decision for older');
  await clickButton('Back to approved lessons');
  await screen.findByText('recent');
  expect(screen.getByText('Comparison started here').closest('tr')).toHaveTextContent('recent');
  expect(screen.getByRole('button', { name: 'Back to my filters' })).toHaveFocus();
  expect(screen.queryByText('older')).toBeNull();
  hide(true);
  expect(screen.queryByText(newest.sourceRef)).toBeNull();
  hide(false);
  await screen.findByText('No approvals for this reference are currently listed.');
  expect(screen.queryByRole('table')).toBeNull();
  expect(document.body.textContent).not.toContain(newest.sourceRef);
  await clickButton('Back to my filters');
  expect(within(screen.getByRole('table')).getByText(earlier.sourceRef)).toBeVisible();
  expect(reads).toBe(3);
});

it('compares any two eligible approvals in order and returns to the original search without a read', async () => {
  const calls: string[] = [];
  const middle = { ...earlier, sourceRef: newest.sourceRef };
  const first = { ...middle, jobId: 'first', approvedAt: '2026-10-10T01:20:00Z' };
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog([newest, middle, first]);
    throw Error(url);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await userEvent.type(screen.getByRole('searchbox'), 'first');
  await clickButton('Compare approvals for the source of first');
  await clickButton('Go to starting approval (3 of 3)');
  expect(screen.getByText('Comparison started here')).toHaveFocus();
  await clickButton('Compare recent with the starting approval');
  expect(screen.getByRole('button', { name: 'Back to my filters' })).toHaveFocus();
  expect(screen.queryByText('older')).toBeNull();
  expect(
    screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('button')[0]!.textContent),
  ).toEqual(['recent', 'first']);
  await clickButton('Go to starting approval (2 of 2)');
  expect(screen.getByText('Comparison started here')).toHaveFocus();
  await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
  await clickButton('参照先の比較に戻る');
  expect(screen.getByText('older')).toBeVisible();
  await clickButton('比較を始めた承認へ（全3件中3件目）');
  expect(screen.getByText('比較を始めた承認')).toHaveFocus();
  await clickButton('元の絞り込みに戻る');
  expect(screen.getByRole('searchbox')).toHaveValue('first');
  expect(calls).toEqual([endpoint(familyId), allLessons]);
});

it('keeps an exact pair through a decision return and refuses a replacement on refresh', async () => {
  const hide = visibility();
  let reads = 0;
  const middle = { ...earlier, sourceRef: newest.sourceRef };
  const first = { ...middle, jobId: 'first', approvedAt: '2026-10-10T01:20:00Z' };
  mount(async (url) => {
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons)
      return catalog([
        newest,
        middle,
        reads++ < 2 ? first : { ...first, approvedAt: '2026-10-09T01:20:00Z' },
      ]);
    return Response.json({ error: 'job_not_found' }, { status: 404 });
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await clickButton('Compare approvals for the source of recent');
  await clickButton('Compare first with the starting approval');
  await clickButton('View review decision for recent');
  await clickButton('Back to approved lessons');
  await screen.findByText('first');
  expect(screen.queryByText('older')).toBeNull();
  hide(true);
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.queryByText(/Go to starting approval/)).toBeNull();
  hide(false);
  await screen.findByText(/The second approval is missing/);
  expect(screen.queryByText('Next match')).toBeNull();
  expect(screen.queryByText(/Comparing with/)).toBeNull();
  expect(screen.getByText('older')).toBeVisible();
  expect(screen.queryByText(/Showing the two selected/)).toBeNull();
  expect(screen.queryByLabelText('Compare with another approval')).toBeNull();
  await clickButton('Clear pair selection');
  expect(screen.queryByText(/The second approval is missing/)).toBeNull();
  expect(reads).toBe(3);
});

it('only marks the exact starting approval and drops the marker on a changed approval time', async () => {
  const hide = visibility();
  const other = { ...earlier, sourceRef: newest.sourceRef };
  let reads = 0;
  mount(async (url) => {
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons)
      return catalog([
        newest,
        reads++ === 0 ? other : { ...other, approvedAt: '2026-11-01T01:02:03Z' },
      ]);
    throw Error(url);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await clickButton('Hide lesson older');
  await clickButton('Keep listed and check this source');
  expect(screen.getByText('Comparison started here').closest('tr')).toHaveTextContent('older');
  hide(true);
  expect(screen.queryByText('Comparison started here')).toBeNull();
  expect(screen.queryByText(/The approval you started with/)).toBeNull();
  hide(false);
  await screen.findByText(/The approval you started with/);
  expect(screen.getByText('older')).toBeVisible();
  expect(screen.queryByText('Comparison started here')).toBeNull();
  await clickButton('Back to my filters');
  expect(screen.queryByText(/The approval you started with/)).toBeNull();
});

it('cancels a pending hide and checks the source across pages without writing', async () => {
  const calls: string[] = [];
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog([{ ...earlier, sourceRef: newest.sourceRef }]);
    throw Error(url);
  });
  await clickButton('Approved lessons');
  await clickButton('Hide lesson recent');
  expect(screen.queryByText(/Other approvals/)).toBeNull();
  await clickButton('Keep listed and check this source');
  await screen.findByText('older');
  expect(screen.queryByText('recent')).toBeNull();
  expect(screen.getByText(/The approval you started with/)).toBeVisible();
  expect(screen.queryByText('Comparison started here')).toBeNull();
  expect(screen.getByRole('button', { name: 'Back to my filters' })).toHaveFocus();
  await clickButton('Hide lesson older');
  expect(screen.getByText(/Other approvals .* 0$/)).toBeVisible();
  expect(screen.queryByText('Keep listed and check this source')).toBeNull();
  await clickButton('Keep listed');
  await clickButton('Close search and return to page');
  await screen.findByText('recent');
  expect(calls).toEqual([endpoint(familyId), allLessons, endpoint(familyId)]);
});

it('counts other approvals outside the filter and preserves the search after cancelling for comparison', async () => {
  const calls: string[] = [];
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons)
      return catalog([
        newest,
        { ...earlier, sourceRef: newest.sourceRef },
        {
          ...earlier,
          jobId: 'similar',
          sourceRef: 'library:maths',
          approvedAt: '2026-11-28T00:00:00Z',
        },
      ]);
    throw Error(url);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await userEvent.type(screen.getByRole('searchbox'), 'recent');
  await clickButton('Hide lesson recent');
  expect(screen.getByText(/Other approvals .* 1$/)).toBeVisible();
  await clickButton('Keep listed and check this source');
  expect(screen.getByText('older')).toBeVisible();
  expect(screen.queryByText('similar')).toBeNull();
  await clickButton('Back to my filters');
  expect(screen.getByRole('searchbox')).toHaveValue('recent');
  expect(screen.queryByText('older')).toBeNull();
  expect(calls).toEqual([endpoint(familyId), allLessons]);
});

it.each(['success', 'wrong receipt', 'stale list'])(
  'confirms a single hide and checks the catalog again (%s)',
  async (mode) => {
    const posts: string[] = [];
    mount(async (url, init) => {
      if (init?.method === 'POST') {
        posts.push(url);
        expect(JSON.parse(String(init.body))).toEqual(newest);
        return Response.json({
          familyId,
          jobId: mode === 'wrong receipt' ? 'other' : newest.jobId,
          approvedAt: newest.approvedAt,
          catalogStatus: 'not_listed',
        });
      }
      return response(
        familyId,
        posts.length && mode !== 'stale list' ? [earlier] : [newest, earlier],
      );
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await click('Approved lessons');
    await click('Hide lesson recent');
    expect(screen.getByRole('heading', { name: /Hide this lesson/ })).toHaveFocus();
    await click('Keep listed');
    expect(screen.getByRole('button', { name: 'Hide lesson recent' })).toHaveFocus();
    await click('Hide lesson recent');
    fireEvent(window, new Event('pagehide'));
    expect(screen.queryByText('Yes, hide this lesson')).toBeNull();
    fireEvent(window, new Event('pageshow'));
    await click('Hide lesson recent');
    expect(posts).toEqual([]);
    await click('Yes, hide this lesson');
    if (mode === 'success') {
      await screen.findByText(/Lesson recent is hidden/);
      expect(screen.getByText(earlier.sourceRef)).toBeVisible();
    } else await screen.findByRole('alert');
    expect(screen.queryByText(newest.sourceRef)).toBeNull();
    expect(posts).toEqual([
      '/api/v1/families/' + encodeURIComponent(familyId) + '/approved-lessons/hide',
    ]);
  },
);

it('steps around the fixed approval in catalog order without wrapping or reading again', async () => {
  const calls: string[] = [];
  const middle = { ...earlier, sourceRef: newest.sourceRef };
  const first = { ...middle, jobId: 'first', approvedAt: '2026-10-10T01:20:00Z' };
  const different = {
    ...first,
    jobId: 'other',
    sourceRef: newest.sourceRef + '2',
    approvedAt: '2026-10-01T01:20:00Z',
  };
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog([newest, middle, first, different]);
    throw Error(url);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await clickButton('Compare approvals for the source of older');
  expect(screen.queryByText('Next match')).toBeNull();
  const picker = screen.getByLabelText('Compare with another approval');
  expect(
    within(picker)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual([
    'Choose a job and approval time',
    'recent · ' + newest.approvedAt,
    'first · ' + first.approvedAt,
  ]);
  await userEvent.selectOptions(picker, 'recent');
  expect(picker).toHaveFocus();
  await clickButton('Previous match');
  expect(screen.getByText('Comparing with recent (1 of 2 other approvals)')).toBeVisible();
  await clickButton('Next match');
  expect(picker).toHaveValue('first');
  expect(screen.getByText('Next match')).toHaveFocus();
  expect(screen.getByText('Next match')).toHaveAttribute('aria-disabled', 'true');
  await userEvent.keyboard('{Enter}');
  expect(screen.getByText('Comparing with first (2 of 2 other approvals)')).toBeVisible();
  expect(screen.getByText('Comparison started here').closest('tr')).toHaveTextContent('older');
  expect(screen.queryByText('recent')).toBeNull();
  expect(screen.queryByText('other')).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
  await clickButton('前の比較対象');
  await userEvent.selectOptions(screen.getByLabelText('比較する承認を選択'), 'first');
  expect(screen.getByText('比較対象のジョブ first（他の承認2件中2件目）')).toBeVisible();
  await clickButton('前の比較対象');
  expect(screen.getByText('比較対象のジョブ recent（他の承認2件中1件目）')).toBeVisible();
  expect(screen.queryByText('first')).toBeNull();
  expect(calls).toEqual([endpoint(familyId), allLessons]);
});

function comparisonDecision(lesson: typeof newest, changes: Record<string, unknown> = {}) {
  return Response.json({
    id: lesson.jobId,
    familyId,
    kind: 'convert',
    status: 'approved',
    media: 'not_served',
    requestedByGuardianId: 'private-guardian',
    targetEnrollmentId: 'private-enrollment',
    errorCode: null,
    previewReady: false,
    sourceRef: lesson.sourceRef,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: lesson.approvedAt,
    decisionAuditId: 'private-' + lesson.jobId,
    catalogStatus: 'listed',
    ...changes,
  });
}

async function openPair(detail: (lesson: typeof newest) => Promise<Response>, multiple = false) {
  const older = { ...earlier, sourceRef: newest.sourceRef };
  const first = { ...older, jobId: 'first', approvedAt: '2026-10-10T01:20:00Z' };
  const calls: string[] = [];
  mount(async (url, init) => {
    calls.push((init?.method ?? 'GET') + ' ' + url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog(multiple ? [newest, older, first] : [newest, older]);
    const lesson = [newest, older, first].find((row) => url.endsWith('/jobs/' + row.jobId));
    if (!lesson) throw Error(url);
    return detail(lesson);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await clickButton('Compare approvals for the source of recent');
  if (multiple) await clickButton('Compare older with the starting approval');
  expect(calls).toHaveLength(2);
  await clickButton('Compare enrollment and requester');
  return calls;
}

it('compares the current decisions on demand without revealing identifiers or retaining a result on hide', async () => {
  const hide = visibility();
  let changes = {};
  const calls = await openPair(async (lesson) =>
    comparisonDecision(lesson, lesson === newest ? {} : changes),
  );
  await screen.findByText('Same enrollment · Requested by the same guardian');
  expect(screen.getByText('You requested neither conversion.')).toBeVisible();
  changes = { targetEnrollmentId: 'private-other', requestedByGuardianId: 'private-second' };
  await clickButton('Check both again');
  await screen.findByText('Different enrollments · Requested by different guardians');
  expect(document.body.textContent).not.toContain('private-');
  expect(calls.slice(2)).toEqual(
    ['recent', 'older', 'recent', 'older'].map(
      (id) => 'GET /api/v1/families/family%20%2Ffirst/jobs/' + id,
    ),
  );
  hide(true);
  expect(screen.queryByText(/Different enrollments/)).toBeNull();
  expect(screen.queryByText(/You requested neither/)).toBeNull();
  hide(false);
  await screen.findByText('Compare enrollment and requester');
  expect(calls).toHaveLength(7);
});

it.each([
  { sourceRef: 'other' },
  { updatedAt: earlier.approvedAt },
  { catalogStatus: 'not_listed' },
  { catalogStatus: undefined },
  { familyId: 'other' },
  { targetEnrollmentId: null },
  { id: 'another' },
])('withholds both comparisons for a stale or incomplete approval %j', async (change) => {
  await openPair(async (lesson) => comparisonDecision(lesson, lesson === newest ? change : {}));
  await screen.findByText(/Could not verify both approvals/);
  expect(document.body.textContent).not.toMatch(
    /private-|Same enrollment|Requested by the same guardian|You requested|Go to my request/,
  );
});

it('clears a verified comparison when choosing a different partner directly', async () => {
  const calls = await openPair(async (lesson) => comparisonDecision(lesson), true);
  await screen.findByText(/Same enrollment/);
  await userEvent.selectOptions(screen.getByLabelText('Compare with another approval'), 'first');
  expect(screen.queryByText(/Same enrollment/)).toBeNull();
  expect(screen.getByText('Compare enrollment and requester')).toBeVisible();
  expect(calls).toHaveLength(4);
});

it('ignores a late decision from the previous pair even when selected again', async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const calls = await openPair(async (lesson) => {
    if (lesson === newest) await pending;
    return comparisonDecision(lesson);
  }, true);
  await clickButton('Check both again');
  expect(calls).toHaveLength(4);
  await clickButton('Next match');
  await clickButton('Previous match');
  await act(async () => finish());
  expect(screen.queryByText(/Same enrollment/)).toBeNull();
  await clickButton('Compare enrollment and requester');
  await screen.findByText(/Same enrollment/);
  await clickButton('Hide lesson older');
  await clickButton('Keep listed');
  expect(screen.queryByText(/Same enrollment/)).toBeNull();
});

async function hidePrompt(detail: () => Promise<Response>) {
  const calls: string[] = [];
  mount(async (url, init) => {
    calls.push((init?.method ?? 'GET') + ' ' + url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url.endsWith('/jobs/recent')) return detail();
    throw Error(url);
  });
  await clickButton('Approved lessons');
  await clickButton('Hide lesson recent');
  expect(calls).toHaveLength(1);
  await clickButton('Did I request this lesson?');
  return calls;
}

it('distinguishes my request from another guardian without exposing IDs or sending a hide', async () => {
  let changes = {};
  const calls = await hidePrompt(async () => comparisonDecision(newest, changes));
  await screen.findByText('Another guardian requested this lesson.');
  expect(document.body.innerText ?? document.body.textContent).not.toContain('private-');
  changes = { requestedByGuardianId: guardianId };
  await clickButton('Check requester again');
  await screen.findByText('You requested this lesson.');
  expect(screen.queryByText('Another guardian requested this lesson.')).toBeNull();
  expect(screen.getByText('Yes, hide this lesson')).toBeEnabled();
  await clickButton('Keep listed');
  await clickButton('Hide lesson recent');
  expect(screen.queryByText('You requested this lesson.')).toBeNull();
  expect(calls).toHaveLength(3);
  expect(calls.every((c) => c.startsWith('GET '))).toBe(true);
});

it.each([
  { catalogStatus: 'not_listed' },
  { sourceRef: 'library:other' },
  { updatedAt: earlier.approvedAt },
])('withholds hide when a checked approval changes %o', async (changes) => {
  let mismatch = true;
  const calls = await hidePrompt(async () => comparisonDecision(newest, mismatch ? changes : {}));
  await screen.findByText(/Could not verify this approval/);
  const confirm = screen.getByText('Yes, hide this lesson');
  expect(confirm).toBeDisabled();
  fireEvent.click(confirm);
  expect(calls).toHaveLength(2);
  mismatch = false;
  await clickButton('Check requester again');
  await screen.findByText('Another guardian requested this lesson.');
  expect(confirm).toBeEnabled();
});

it('allows cancellation but blocks hide during a read and discards a late response after reopening', async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const calls = await hidePrompt(async () => {
    await pending;
    return comparisonDecision(newest);
  });
  expect(screen.getByText('Yes, hide this lesson')).toBeDisabled();
  await clickButton('Check requester again');
  expect(calls).toHaveLength(2);
  await clickButton('Keep listed');
  await clickButton('Hide lesson recent');
  await act(async () => finish());
  expect(screen.queryByText('Another guardian requested this lesson.')).toBeNull();
  expect(screen.getByText('Did I request this lesson?')).toBeEnabled();
});

async function uncertainHide(
  detail: () => Promise<Response>,
  reload: 'failed' | 'stale' | 'absent' = 'absent',
) {
  const calls: string[] = [];
  mount(async (url, init) => {
    calls.push((init?.method ?? 'GET') + ' ' + url);
    if (init?.method === 'POST') throw new Error('lost response');
    if (url === endpoint(familyId)) {
      if (calls.length === 1 || reload === 'stale') return response(familyId, [newest]);
      if (reload === 'failed' && calls.length === 3) throw new Error('reload failed');
      return response(familyId, [earlier]);
    }
    if (url.endsWith('/jobs/recent')) return detail();
    throw Error(url);
  });
  await clickButton('Approved lessons');
  await clickButton('Hide lesson recent');
  await clickButton('Yes, hide this lesson');
  await screen.findByText('Check listing for recent');
  expect(calls).toHaveLength(3);
  return calls;
}

it('checks the original listing after a lost hide response and failed page read without resubmitting', async () => {
  const hide = visibility();
  let changes: Record<string, unknown> = { catalogStatus: 'not_listed' };
  const calls = await uncertainHide(async () => comparisonDecision(newest, changes), 'failed');
  await clickButton('Check listing for recent');
  await screen.findByText(/absent from the approved catalog/);
  expect(screen.queryByText(/Lesson recent is hidden/)).toBeNull();
  expect(document.body.textContent).not.toContain('private-');
  changes = {};
  await clickButton('Check listing for recent');
  await screen.findByText(/was in the approved catalog/);
  expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(1);
  expect(calls.slice(3)).toHaveLength(2);
  hide(true);
  expect(screen.queryByText(/approved catalog at the last check/)).toBeNull();
  hide(false);
  await screen.findByText(earlier.sourceRef);
  expect(screen.queryByText('Check listing for recent')).toBeNull();
});

it.each([
  { sourceRef: 'library:other' },
  { updatedAt: earlier.approvedAt },
  { decisionAuditId: undefined, catalogStatus: 'not_listed' },
  { familyId: 'other' },
])('refuses a mismatched decision after an uncertain hide %o', async (changes) => {
  const calls = await uncertainHide(async () => comparisonDecision(newest, changes));
  await clickButton('Check listing for recent');
  await screen.findByText(/Could not verify this approval/);
  expect(screen.queryByText(/approved catalog at the last check/)).toBeNull();
  expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(1);
});

it('withholds a refreshed row contradicted by the exact listing check', async () => {
  const calls = await uncertainHide(
    async () => comparisonDecision(newest, { catalogStatus: 'not_listed' }),
    'stale',
  );
  await clickButton('Check listing for recent');
  await screen.findByText(/absent from the approved catalog/);
  expect(screen.queryByText('Hide lesson recent')).toBeNull();
  expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(1);
});

it('ignores a late listing response after leaving the tab', async () => {
  const hide = visibility();
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const calls = await uncertainHide(async () => {
    await wait;
    return comparisonDecision(newest, { catalogStatus: 'not_listed' });
  }, 'stale');
  await clickButton('Check listing for recent');
  await clickButton('Check listing for recent');
  expect(calls).toHaveLength(4);
  hide(true);
  hide(false);
  await screen.findByText('Hide lesson recent');
  await act(async () => finish());
  expect(screen.queryByText(/approved catalog at the last check/)).toBeNull();
  expect(screen.getByText('Hide lesson recent')).toBeVisible();
});

it('identifies my side of a verified pair and moves focus without reading or changing a lesson', async () => {
  let mine = ['older'];
  const calls = await openPair(async (lesson) =>
    comparisonDecision(lesson, {
      requestedByGuardianId: mine.includes(lesson.jobId) ? guardianId : 'private-other',
    }),
  );
  await screen.findByText('You requested the conversion for job older.');
  await clickButton('Go to my request');
  expect(screen.getByRole('button', { name: 'View review decision for older' })).toHaveFocus();
  expect(calls).toHaveLength(4);
  mine = ['recent'];
  await clickButton('Check both again');
  await screen.findByText('You requested the conversion for job recent.');
  await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
  expect(screen.getByText('あなたが依頼したのはジョブ recent の変換です。')).toBeVisible();
  await clickButton('自分の依頼へ移動');
  expect(screen.getByRole('button', { name: 'ジョブ recent のレビュー結果を表示' })).toHaveFocus();
  mine = ['recent', 'older'];
  await clickButton('2件を再確認');
  await screen.findByText('どちらの変換もあなたが依頼しました。');
  expect(screen.queryByText('自分の依頼へ移動')).toBeNull();
  expect(document.body.textContent).not.toContain('private-');
  expect(calls).toHaveLength(8);
  expect(calls.every((call) => call.startsWith('GET '))).toBe(true);
});

it('compares the two matching approval extremes and keeps the active grouping and date filters', async () => {
  const sourceRef = newest.sourceRef;
  const first = { sourceRef, jobId: 'first', approvedAt: '2026-11-29T08:00:00.000001Z' };
  const tie = { sourceRef, jobId: 'first-tie', approvedAt: '2026-11-29T17:00:00.000001+09:00' };
  const middle = { sourceRef, jobId: 'middle', approvedAt: '2026-11-29T08:00:00.000002Z' };
  const similar = {
    sourceRef: 'library:Math',
    jobId: 'similar',
    approvedAt: '2026-11-29T09:00:00Z',
  };
  const calls: string[] = [];
  mount(async (url) => {
    calls.push(url);
    if (url === endpoint(familyId)) return response(familyId, [newest]);
    if (url === allLessons) return catalog([newest, similar, middle, first, tie]);
    throw Error(url);
  });
  await clickButton('Approved lessons');
  await clickButton('Search all approved lessons');
  await screen.findByText('first');
  const buttons = () =>
    screen.queryAllByRole('button', { name: /Compare with (oldest|newest) match/ });
  expect(buttons()).toHaveLength(0);
  await userEvent.click(screen.getByLabelText('Newest match per source'));
  expect(buttons()).toHaveLength(1);
  await clickButton('Compare with oldest match · first');
  expect(screen.getByRole('button', { name: 'Back to my filters' })).toHaveFocus();
  expect(screen.getByText('recent')).toBeVisible();
  expect(screen.getByText('first')).toBeVisible();
  for (const id of ['first-tie', 'middle', 'similar']) expect(screen.queryByText(id)).toBeNull();
  await clickButton('Back to my filters');
  await userEvent.click(screen.getByLabelText('Oldest match per source'));
  fireEvent.change(screen.getByLabelText('Approved through (UTC)'), {
    target: { value: '2026-11-29' },
  });
  await clickButton('Compare with newest match · middle');
  expect(screen.getByText('middle')).toBeVisible();
  expect(screen.getByText('first')).toBeVisible();
  for (const id of ['first-tie', 'recent', 'similar']) expect(screen.queryByText(id)).toBeNull();
  await clickButton('Back to my filters');
  expect(screen.getByLabelText('Oldest match per source')).toBeChecked();
  expect(screen.getByLabelText('Approved through (UTC)')).toHaveValue('2026-11-29');
  await userEvent.type(screen.getByRole('searchbox'), 'first');
  expect(buttons()).toHaveLength(0);
  expect(screen.getByText('first')).toBeVisible();
  expect(calls).toEqual([endpoint(familyId), allLessons]);
});
