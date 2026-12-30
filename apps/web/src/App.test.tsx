import { saveSettings } from './api/settings';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from './App';
import { I18nProvider } from './i18n';
import { SettingsProvider } from './settings-context';

function setup(fetchImpl?: (u: string, i?: RequestInit) => Promise<Response>) {
  return render(
    <I18nProvider initial="en">
      <SettingsProvider fetchImpl={fetchImpl}>
        <App />
      </SettingsProvider>
    </I18nProvider>,
  );
}

describe('app shell', () => {
  it('starts without guardian IDs and still switches language when storage is blocked', async () => {
    const blocked = () => {
      throw new DOMException('unavailable', 'SecurityError');
    };
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    try {
      render(
        <I18nProvider>
          <SettingsProvider>
            <App />
          </SettingsProvider>
        </I18nProvider>,
      );
      expect(screen.getByText(/Set a family id/)).toBeVisible();
      await userEvent.selectOptions(screen.getByLabelText(/Language/), 'ja');
      expect(document.documentElement.lang).toBe('ja');
      await userEvent.click(screen.getByRole('button', { name: '開発設定' }));
      await userEvent.click(screen.getByRole('button', { name: '保存' }));
      expect(screen.getByRole('alert')).toHaveTextContent('変更前の設定が有効です');
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  });

  it('always shows the stub-auth banner and nav landmarks', () => {
    setup();
    expect(screen.getByRole('note')).toHaveTextContent(/STUB AUTH/);
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toBeInTheDocument();
  });

  it('moves keyboard focus to the selected page and keeps it on the language selector when translating', async () => {
    setup();
    expect(screen.getByRole('main', { name: 'Home' })).not.toHaveFocus();
    const settings = screen.getByRole('button', { name: 'Dev settings' });
    settings.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('main', { name: 'Dev settings' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByDisplayValue('/api')).toHaveFocus();
    const language = screen.getByLabelText(/Language/);
    await userEvent.selectOptions(language, 'ja');
    expect(language).toHaveFocus();
    expect(screen.getByRole('link', { name: '本文へ移動' })).toHaveAttribute('href', '#main');
  });

  it('uses the saved language for screen readers on initial load', () => {
    localStorage.setItem('familiar.dev.locale', 'ja');
    document.documentElement.lang = 'en';
    render(
      <I18nProvider>
        <SettingsProvider>
          <App />
        </SettingsProvider>
      </I18nProvider>,
    );
    expect(screen.getByRole('link', { name: '本文へ移動' })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('ja');
  });

  it('switches to Japanese', async () => {
    setup();
    await userEvent.selectOptions(screen.getByLabelText(/Language/), 'ja');
    expect(screen.getByRole('note')).toHaveTextContent('スタブ認証');
  });

  it('does not report an old health result as current after saving another guardian', async () => {
    saveSettings({ baseUrl: '/api', familyId: 'family', guardianId: 'one' });
    let finish!: (response: Response) => void;
    setup(async (url) => {
      if (!url.endsWith('/health')) throw Error(url);
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Dev settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'Check API health' }));
    const field = screen.getByLabelText('Guardian id');
    await userEvent.clear(field);
    await userEvent.type(field, 'two');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(async () => finish(Response.json({ ok: true, service: 'review-api' })));
    expect(screen.getByText('Saved.')).toBeVisible();
    await userEvent.clear(field);
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  it('saves stub ids from the dev settings screen and sends them as headers', async () => {
    const seen: RequestInit[] = [];
    setup(async (_u, init) => {
      seen.push(init ?? {});
      return new Response(JSON.stringify({ ok: true, service: 'review-api' }), { status: 200 });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Dev settings' }));
    expect(screen.getByText(/not credentials/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Family id'), 'fam_1');
    await userEvent.type(screen.getByLabelText('Guardian id'), 'grd_1');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await userEvent.click(screen.getByRole('button', { name: 'Check API health' }));
    expect(await screen.findByText('API reachable.')).toBeInTheDocument();
    expect(seen[0]?.headers).toEqual({ 'x-family-id': 'fam_1', 'x-guardian-id': 'grd_1' });
    expect(localStorage.getItem('familiar.dev.stubSettings')).not.toMatch(/token|secret|password/i);
  });

  it('asks for ids on Home until configured', () => {
    setup();
    expect(screen.getByText(/Set a family id/)).toBeInTheDocument();
  });
});

describe('family progress', () => {
  const summary = {
    familyId: 'A / B',
    media: 'not_served',
    readyToPrepare: 2,
    needsReview: 31,
    stoppedConversions: 3,
    pastDecisions: 5,
    approved: 4,
  };
  const path = '/api/v1/families/A%20%2F%20B';
  const start = () =>
    saveSettings({ baseUrl: '/api', familyId: summary.familyId, guardianId: 'guardian' });
  const choose = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  it('does not offer the check without a guardian session', () => {
    setup();
    expect(screen.queryByRole('button', { name: 'Check family progress' })).toBeNull();
  });
  it.each([
    ['Past decisions (5)', '/jobs', 'No approved or rejected jobs.'],
    ['Stopped conversions (3)', '/jobs', 'No failed or cancelled conversions.'],
    ['Ready to prepare (2)', '/jobs', 'No queued lessons are ready to prepare.'],
    [
      'Awaiting review (31)',
      '/jobs?status=needs_review&limit=25',
      'No jobs are waiting for review.',
    ],
    ['Eligible approved lessons (4)', '/approved-lessons?limit=25', 'No approved lessons.'],
  ])('loads counts on demand and reads the live list for %s', async (label, endpoint, empty) => {
    start();
    const calls: string[] = [];
    setup(async (url, init) => {
      calls.push(init?.method + ' ' + url);
      if (url === path + '/review-summary') return Response.json(summary);
      if (url.includes('/approved-lessons'))
        return Response.json({
          familyId: summary.familyId,
          media: 'not_served',
          lessons: [],
          nextCursor: null,
        });
      return Response.json({
        familyId: summary.familyId,
        jobs: [],
        ...(url.includes('?') && { nextCursor: null }),
      });
    });
    expect(calls).toEqual([]);
    await choose('Check family progress');
    await choose(label);
    await screen.findByText(empty);
    if (label === 'Ready to prepare (2)')
      expect(screen.getByLabelText('Available action')).toHaveValue('ready');
    expect(calls).toEqual(['GET ' + path + '/review-summary', 'GET ' + path + endpoint]);
    await choose('Home');
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    expect(screen.getByRole('button', { name: 'Check family progress' })).toBeInTheDocument();
  });
  it.each([
    ['Failed conversions (1)', 'failed', 'No failed conversions.'],
    ['Cancelled conversions (2)', 'cancelled', 'No cancelled conversions.'],
  ])('opens a fresh list for %s after the summary', async (label, outcome, empty) => {
    start();
    const calls: string[] = [];
    setup(async (url, init) => {
      calls.push(init?.method + ' ' + url);
      if (url === path + '/review-summary')
        return Response.json({ ...summary, failedConversions: 1 });
      return Response.json({ familyId: summary.familyId, jobs: [] });
    });
    await choose('Check family progress');
    await choose(label);
    await screen.findByText(empty);
    expect(screen.getByLabelText('Conversion outcome')).toHaveValue(outcome);
    expect(calls).toEqual(['GET ' + path + '/review-summary', 'GET ' + path + '/jobs']);
  });
  it('reports missing stop counts independently from the decision comparison and forgets old checks', async () => {
    start();
    const totals = { ...summary, unlistedApprovals: 0 };
    const complete = { ...totals, failedConversions: 1 };
    const replies = [totals, totals, complete, complete, { ...summary, needsReview: 32 }];
    setup(async () => Response.json(replies.shift()));
    await choose('Check family progress');
    const status = screen.getByRole('status');
    await screen.findByText(/Only the total for stopped conversions/);
    await choose('Refresh');
    await screen.findByText(/Both checks reported only the total/);
    expect(status).toHaveTextContent('Counts available in both checks are unchanged.');
    expect(status).not.toHaveTextContent('All counts are unchanged');
    await choose('Refresh');
    await screen.findByText(/The previous check reported only the total/);
    expect(status).not.toHaveTextContent('increased');
    await choose('Compare the last two checks');
    expect(screen.getByText('Failed conversions (unknown → 1)')).toBeVisible();
    expect(screen.getByText('Cancelled conversions (unknown → 2)')).toBeVisible();
    await choose('Refresh');
    await screen.findByText('All counts are unchanged since the last check.');
    expect(status).not.toHaveTextContent('only the total');
    await choose('Refresh');
    await screen.findByText(/The latest check reported only the total/);
    expect(status).toHaveTextContent('The latest check could not separate rejected lessons');
    expect(status).toHaveTextContent('Awaiting review (32) increased by 1.');
    await choose('Show only lists with changed counts (1)');
    expect(status).toHaveTextContent('Changes in failures and cancellations are unknown.');
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(status).toHaveTextContent('失敗と取り消しのそれぞれの増減は不明です');
    await choose('進捗表示を閉じる');
    expect(status).toBeEmptyDOMElement();
    expect(replies).toHaveLength(0);
  });
  it('compares known outcomes even with an unchanged total and knows a zero total has no failures', async () => {
    start();
    const totals = { ...summary, unlistedApprovals: 0 };
    const replies = [
      { ...totals, failedConversions: 1 },
      { ...totals, failedConversions: 0 },
      { ...totals, stoppedConversions: 0 },
    ];
    setup(async () => Response.json(replies.shift()));
    await choose('Check family progress');
    await choose('Refresh');
    await choose('Show only lists with changed counts (2)');
    expect(screen.getByRole('button', { name: 'Failed conversions (0)' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancelled conversions (3)' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Stopped conversions (3)' })).toBeNull();
    await choose('Refresh');
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Cancelled conversions (0) decreased by 3.');
    expect(status).not.toHaveTextContent('unknown');
    expect(replies).toHaveLength(0);
  });
  it('leaves a legacy stopped total unsplit', async () => {
    start();
    setup(async () => Response.json(summary));
    await choose('Check family progress');
    await screen.findByRole('button', { name: 'Stopped conversions (3)' });
    expect(
      screen.queryByRole('button', { name: /Failed conversions|Cancelled conversions/ }),
    ).toBeNull();
  });
  it('uses the server count, distinguishes rejections and rechecks the catalog when opened', async () => {
    start();
    const calls: string[] = [];
    let unlistedApprovals = 0;
    setup(async (url) => {
      calls.push(url);
      if (url === path + '/review-summary') return Response.json({ ...summary, unlistedApprovals });
      if (url === path + '/jobs') return Response.json({ familyId: summary.familyId, jobs: [] });
      if (url === path + '/approved-lessons')
        return Response.json({ familyId: summary.familyId, media: 'not_served', lessons: [] });
      throw Error(url);
    });
    await choose('Check family progress');
    await screen.findByRole('button', { name: 'Past decisions (5)' });
    expect(screen.queryByRole('button', { name: /missing from the catalog/ })).toBeNull();
    unlistedApprovals = 1;
    await choose('Refresh');
    await choose('Approvals missing from the catalog (1)');
    await screen.findByText('No approved lessons were missing from the last catalog check.');
    expect(screen.getByLabelText('Review decision')).toHaveValue('absent');
    expect(calls).toEqual([
      path + '/review-summary',
      path + '/review-summary',
      path + '/jobs',
      path + '/approved-lessons',
    ]);
  });
  it('does not calculate changes from an unknown breakdown and can show a known drop to zero', async () => {
    start();
    let reads = 0;
    setup(async () =>
      Response.json(
        ++reads === 1 ? summary : { ...summary, unlistedApprovals: reads === 2 ? 1 : 0 },
      ),
    );
    await choose('Check family progress');
    await choose('Refresh');
    await screen.findByRole('button', { name: 'Approvals missing from the catalog (1)' });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Counts available in both checks are unchanged.',
    );
    expect(screen.queryByRole('button', { name: /Show only lists/ })).toBeNull();
    await choose('Refresh');
    await choose('Show only lists with changed counts (2)');
    expect(screen.getByRole('button', { name: 'Rejected lessons (1)' })).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'Approvals missing from the catalog (0)' }),
    ).toBeEnabled();
    expect(reads).toBe(3);
  });
  it.each([
    [undefined, 'Check rejected lessons'],
    [2, 'Rejected lessons (3)'],
  ] as const)(
    'opens fresh rejected history with unlisted count %s without reading the catalog',
    async (unlistedApprovals, label) => {
      start();
      const calls: string[] = [];
      setup(async (url) => {
        calls.push(url);
        if (url === path + '/review-summary')
          return Response.json({ ...summary, pastDecisions: 9, unlistedApprovals });
        return Response.json({ familyId: summary.familyId, jobs: [] });
      });
      await choose('Check family progress');
      await choose(label);
      await screen.findByText('No rejected jobs.');
      expect(screen.getByLabelText('Review decision')).toHaveValue('rejected');
      expect(calls).toEqual([path + '/review-summary', path + '/jobs']);
    },
  );
  it('compares rejections only when both breakdowns are known and keeps a drop to zero', async () => {
    start();
    let reads = 0;
    setup(async () => Response.json({ ...summary, unlistedApprovals: [undefined, 0, 1][reads++] }));
    await choose('Check family progress');
    await choose('Refresh');
    await choose('Compare the last two checks');
    expect(screen.getByText('Rejected lessons (unknown → 1)')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Show only lists/ })).toBeNull();
    await choose('Refresh');
    await screen.findByText('Approvals missing from the catalog (1)');
    expect(screen.queryByRole('button', { name: /Rejected lessons/ })).toBeNull();
    await choose('Show only lists with changed counts (2)');
    expect(screen.getByRole('button', { name: 'Rejected lessons (0)' })).toBeEnabled();
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    await choose('直近2回の確認結果を比較');
    expect(screen.getByText('却下した教材（1 → 0）')).toBeVisible();
    expect(reads).toBe(3);
  });
  it('checks for missing approvals without interpreting rejections as missing lessons', async () => {
    start();
    const calls: string[] = [];
    const label = 'Check for approvals missing from the catalog';
    let decisions = summary.approved;
    setup(async (url, init) => {
      calls.push(init?.method + ' ' + url);
      if (url === path + '/review-summary')
        return Response.json({ ...summary, pastDecisions: decisions });
      if (url === path + '/jobs') return Response.json({ familyId: summary.familyId, jobs: [] });
      if (url === path + '/approved-lessons')
        return Response.json({ familyId: summary.familyId, media: 'not_served', lessons: [] });
      throw Error(url);
    });
    await choose('Check family progress');
    await screen.findByRole('button', { name: 'Past decisions (4)' });
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    decisions++;
    await choose('Refresh');
    await screen.findByRole('button', { name: label });
    await choose('Hide summary');
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    await choose('Check family progress');
    expect(calls).toEqual(Array(3).fill('GET ' + path + '/review-summary'));
    await choose(label);
    await screen.findByText('No approved lessons were missing from the last catalog check.');
    expect(screen.getByLabelText('Review decision')).toHaveValue('absent');
    expect(calls.slice(3)).toEqual(['GET ' + path + '/jobs', 'GET ' + path + '/approved-lessons']);
    await choose('Home');
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    await choose('Review');
    expect(screen.getByLabelText('Show jobs')).toHaveValue('pending');
  });
  it('opens one match per repeated reference based on fresh eligibility, with local comparison', async () => {
    start();
    const calls: string[] = [];
    let reads = 0;
    setup(async (url) => {
      calls.push(url);
      if (url === path + '/review-summary')
        return Response.json({
          ...summary,
          ...(++reads === 2 ? {} : { repeatedApprovalSources: 2 }),
        });
      if (url !== path + '/approved-lessons') throw Error(url);
      return Response.json({
        familyId: summary.familyId,
        media: 'not_served',
        lessons: [
          { jobId: 'recent', sourceRef: 'library:a', approvedAt: '2026-12-04T00:00:00Z' },
          { jobId: 'solo', sourceRef: 'library:A', approvedAt: '2026-12-03T00:00:00Z' },
          { jobId: 'older', sourceRef: 'library:a', approvedAt: '2026-12-02T00:00:00Z' },
        ],
      });
    });
    await choose('Check family progress');
    const label = 'Sources approved more than once (2)';
    await screen.findByRole('button', { name: label });
    await choose('Refresh');
    await screen.findByText(/Sources approved more than once .*decreased by 2/);
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    await choose('Refresh');
    await choose(label);
    await screen.findByText('Matching lessons: 1 of 3');
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByLabelText('Newest match per source')).toBeChecked();
    expect(screen.queryByText('older')).toBeNull();
    await choose('Compare approvals for the source of recent');
    expect(screen.getByText('older')).toBeVisible();
    expect(screen.queryByText('solo')).toBeNull();
    expect(calls).toEqual([...Array(3).fill(path + '/review-summary'), path + '/approved-lessons']);
  });
  it('opens only my cancellation-only lessons and removes the shortcut after a zero refresh', async () => {
    start();
    let reads = 0;
    setup(async (url) => {
      if (url === path + '/review-summary')
        return Response.json({
          ...summary,
          readyToPrepare: 0,
          approved: 0,
          suspended: true,
          ...(++reads !== 2 && { myCancellationOnly: 1 }),
        });
      expect(url).toBe(path + '/jobs');
      return Response.json({ familyId: summary.familyId, jobs: [] });
    });
    await choose('Check family progress');
    const label = 'My lessons with cancellation only (1)';
    await screen.findByText(label);
    await choose('Refresh');
    await screen.findByText(/My lessons with cancellation only .* decreased by 1/);
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    await choose('Refresh');
    await choose(label);
    expect(screen.getByLabelText('Show jobs')).toHaveValue('queued');
    expect(screen.getByLabelText('Available action')).toHaveValue('cancelOnly');
    await screen.findByText('None of your queued lessons are limited to cancellation.');
  });
  it('announces only changed counts since the last check and translates without another request', async () => {
    start();
    let reads = 0;
    setup(async () =>
      Response.json(
        ++reads === 1
          ? summary
          : {
              ...summary,
              approved: 0,
              needsReview: 32,
              stoppedConversions: 6,
            },
      ),
    );
    await choose('Check family progress');
    await screen.findByText('Eligible approved lessons (4)');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await choose('Refresh');
    await screen.findByText('Eligible approved lessons (0)');
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Awaiting review (32) increased by 1.');
    expect(status).toHaveTextContent('Eligible approved lessons (0) decreased by 4.');
    expect(status).toHaveTextContent('Stopped conversions (6) increased by 3.');
    expect(status).not.toHaveTextContent(/Past decisions|Ready to prepare/);
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(status).toHaveTextContent('現在の承認済み教材（0件）は4件減りました。');
    expect(status).toHaveTextContent('レビュー待ち（32件）は1件増えました。');
    expect(reads).toBe(2);
    await userEvent.selectOptions(screen.getByRole('combobox'), 'en');
    await choose('Refresh');
    expect(status).toHaveTextContent('Counts available in both checks are unchanged.');
    expect(status).toHaveTextContent('Neither check separated rejected lessons');
    expect(status).not.toHaveTextContent('All counts are unchanged');
    expect(status).not.toHaveTextContent('decreased');
    expect(reads).toBe(3);
  });
  it('hides known zero counts locally and keeps unknown lists and changed-to-zero counts reachable', async () => {
    start();
    let reads = 0;
    setup(async () =>
      Response.json(++reads === 1 ? summary : { ...summary, readyToPrepare: 0, approved: 0 }),
    );
    await choose('Check family progress');
    expect(screen.queryByRole('button', { name: 'Hide empty lists' })).toBeNull();
    await choose('Refresh');
    const button = await screen.findByRole('button', { name: 'Hide empty lists' });
    const changes = screen.getByRole('button', { name: 'Show only lists with changed counts (2)' });
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.queryByRole('button', { name: /Ready to prepare|Eligible approved lessons/ }),
    ).toBeNull();
    for (const name of [
      'Check for approvals missing from the catalog',
      'Check rejected lessons',
      'Awaiting review (31)',
    ])
      expect(screen.getByRole('button', { name })).toBeEnabled();
    await userEvent.click(changes);
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Ready to prepare (0)' })).toBeEnabled();
    await userEvent.click(button);
    expect(changes).toHaveAttribute('aria-pressed', 'false');
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(screen.getByRole('button', { name: '0件の一覧を非表示' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: '却下した教材を確認' })).toBeEnabled();
    expect(reads).toBe(2);
    await choose('再読み込み');
    expect(
      await screen.findByRole('button', { name: 'レビューの準備が可能（0件）' }),
    ).toBeEnabled();
    expect(reads).toBe(3);
  });
  it('filters to changed counts including newly empty lists and resets on refresh', async () => {
    start();
    let reads = 0;
    setup(async () =>
      Response.json(
        ++reads === 1
          ? { ...summary, myCancellationOnly: 1, repeatedApprovalSources: 1 }
          : { ...summary, needsReview: 32 },
      ),
    );
    await choose('Check family progress');
    expect(screen.queryByRole('button', { name: /Show only lists/ })).toBeNull();
    await choose('Refresh');
    const toggle = await screen.findByRole('button', {
      name: 'Show only lists with changed counts (3)',
    });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    for (const name of [
      'Awaiting review (32)',
      'My lessons with cancellation only (0)',
      'Sources approved more than once (0)',
    ])
      expect(screen.getByRole('button', { name })).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: /Past decisions|missing from the catalog/ }),
    ).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(
      screen.getByRole('button', { name: '件数が変わった一覧のみ表示（3件）' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await userEvent.selectOptions(screen.getByRole('combobox'), 'en');
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Past decisions (5)' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /cancellation only/ })).toBeNull();
    await userEvent.click(toggle);
    expect(reads).toBe(2);
    await choose('Refresh');
    await screen.findByText(/Counts available in both checks are unchanged/);
    expect(screen.queryByRole('button', { name: /Show only lists/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Past decisions (5)' })).toBeEnabled();
    expect(reads).toBe(3);
  });
  it('keeps the suspension warning and discards the filtered view on departure', async () => {
    start();
    let reads = 0;
    setup(async () =>
      Response.json(
        ++reads === 1 ? summary : { ...summary, approved: 0, readyToPrepare: 0, suspended: true },
      ),
    );
    await choose('Check family progress');
    await choose('Refresh');
    await choose('Show only lists with changed counts (2)');
    expect(screen.getByRole('status')).toHaveTextContent('Family activity is suspended');
    expect(screen.queryByRole('button', { name: 'Awaiting review (31)' })).toBeNull();
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(screen.queryByRole('button', { name: /Show only lists/ })).toBeNull();
    await choose('Check family progress');
    expect(await screen.findByRole('button', { name: 'Awaiting review (31)' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Show only lists/ })).toBeNull();
  });
  it('compares suspension reports independently of totals without treating an omitted flag as permission', async () => {
    start();
    const stable = {
      ...summary,
      approved: 0,
      readyToPrepare: 0,
      unlistedApprovals: 0,
      failedConversions: 1,
    };
    const paused = { ...stable, suspended: true };
    const replies = [stable, paused, paused, stable, stable];
    const calls: string[] = [];
    setup(async (url, init) => {
      calls.push((init?.method ?? 'GET') + ' ' + url);
      return Response.json(replies.shift());
    });
    await choose('Check family progress');
    await screen.findByText('Eligible approved lessons (0)');
    const compare = 'Compare the last two checks';
    const status = screen.getByRole('status');
    await choose('Refresh');
    await screen.findByText(/previous check did not report a suspension/);
    expect(status).toHaveTextContent('All counts are unchanged');
    expect(screen.queryByRole('button', { name: /Show only lists/ })).toBeNull();
    await choose(compare);
    expect(screen.getByText('Family suspension (not reported → reported)')).toBeVisible();
    await choose('Refresh');
    await choose(compare);
    expect(screen.getByText('Family suspension (reported → reported)')).toBeVisible();
    expect(status).not.toHaveTextContent('previous check did not report');
    expect(status).toHaveTextContent('Family activity is suspended');
    await choose('Refresh');
    await screen.findByText(/The latest check did not/);
    expect(status).not.toHaveTextContent('Family activity is suspended');
    expect(status).toHaveTextContent('Open a list to check');
    await choose(compare);
    expect(screen.getByText('Family suspension (reported → not reported)')).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(status).toHaveTextContent('前回は一時停止の通知がありましたが、今回はありません');
    expect(screen.getByText('家族の利用の一時停止（通知あり → 通知なし）')).toBeVisible();
    expect(calls).toEqual(Array(4).fill('GET ' + path + '/review-summary'));
    await choose('再読み込み');
    await choose('直近2回の確認結果を比較');
    expect(screen.getByText('家族の利用の一時停止（通知なし → 通知なし）')).toBeVisible();
    expect(status).not.toHaveTextContent('一時停止');
    await choose('進捗表示を閉じる');
    expect(status).toBeEmptyDOMElement();
    expect(screen.queryByText(/家族の利用の一時停止/)).toBeNull();
    expect(calls).toEqual(Array(5).fill('GET ' + path + '/review-summary'));
  });
  it('explains suspension even when the counts stay unchanged and clears it with the summary', async () => {
    start();
    let reads = 0;
    setup(async () =>
      Response.json({
        ...summary,
        approved: 0,
        readyToPrepare: 0,
        ...(++reads === 2 && { suspended: true }),
      }),
    );
    await choose('Check family progress');
    await screen.findByText('Eligible approved lessons (0)');
    expect(screen.queryByText(/Family activity is suspended/)).toBeNull();
    await choose('Refresh');
    await screen.findByText(/Family activity is suspended/);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('withdraw consent');
    expect(status).toHaveTextContent('Counts available in both checks are unchanged.');
    expect(screen.getByRole('button', { name: 'Awaiting review (31)' })).toBeEnabled();
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(status).toHaveTextContent('家族の利用は一時停止中です');
    await choose('進捗表示を閉じる');
    expect(status).toBeEmptyDOMElement();
    expect(reads).toBe(2);
  });
  it('names missing decision counts even alongside real changes and clears the notice after two complete checks', async () => {
    start();
    const complete = { ...summary, unlistedApprovals: 1, failedConversions: 1 };
    const latest = { ...complete, needsReview: 32 };
    const replies = [complete, { ...summary, needsReview: 32 }, latest, latest];
    setup(async () => Response.json(replies.shift()));
    await choose('Check family progress');
    await choose('Refresh');
    const status = screen.getByRole('status');
    await screen.findByText(/The latest check could not separate/);
    expect(status).toHaveTextContent('Awaiting review (32) increased by 1.');
    await choose('Show only lists with changed counts (1)');
    expect(status).toHaveTextContent('Changes to these two counts are unknown.');
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(status).toHaveTextContent('この2項目の増減は確認できません');
    expect(replies).toHaveLength(2);
    await userEvent.selectOptions(screen.getByRole('combobox'), 'en');
    await choose('Refresh');
    await screen.findByText(/The previous check could not separate/);
    expect(status).not.toHaveTextContent('decreased');
    await choose('Refresh');
    await screen.findByText('All counts are unchanged since the last check.');
    expect(status).not.toHaveTextContent('could not separate');
    expect(replies).toHaveLength(0);
  });
  it('compares two checks locally, including unknown coverage, then rotates and clears the pair', async () => {
    start();
    let reads = 0;
    setup(async () =>
      Response.json({
        ...summary,
        ...(++reads > 1 && { unlistedApprovals: 0, needsReview: reads === 2 ? 0 : 7 }),
      }),
    );
    const compare = 'Compare the last two checks';
    await choose('Check family progress');
    const stamp = (await screen.findByText(/Received on this device/)).querySelector(
      'time',
    )!.dateTime;
    expect(screen.queryByText(compare)).toBeNull();
    await choose('Refresh');
    await choose(compare);
    expect(screen.getByText(/Previous summary received/).querySelector('time')).toHaveAttribute(
      'datetime',
      stamp,
    );
    expect(screen.getByText('Awaiting review (31 → 0)')).toBeVisible();
    expect(screen.getByText('Approvals missing from the catalog (unknown → 0)')).toBeVisible();
    await choose('Show only lists with changed counts (1)');
    expect(screen.getByText('Past decisions (5 → 5)')).toBeVisible();
    await choose(compare);
    expect(screen.queryByText(/Previous summary received/)).toBeNull();
    expect(reads).toBe(2);
    await choose('Refresh');
    await screen.findByText('Awaiting review (7)');
    expect(screen.getByRole('button', { name: compare })).toHaveAttribute('aria-expanded', 'false');
    await choose(compare);
    expect(screen.getByText('Awaiting review (0 → 7)')).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(screen.getByText(/前回の受信日時/)).toBeVisible();
    await choose('進捗表示を閉じる');
    expect(screen.queryByText(/前回の受信日時/)).toBeNull();
    expect(reads).toBe(3);
  });
  it('shows local receipt time, clears the comparison and restores keyboard focus without a read', async () => {
    start();
    let reads = 0;
    setup(async () => Response.json({ ...summary, approved: ++reads === 1 ? 4 : 2 }));
    await choose('Check family progress');
    await choose('Refresh');
    await screen.findByText('Eligible approved lessons (2)');
    const time = screen.getByText(/Received on this device/).querySelector('time')!;
    const stamp = time.dateTime;
    expect(new Date(stamp).toISOString()).toBe(stamp);
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(screen.getByText(/この端末での受信日時/).querySelector('time')).toHaveAttribute(
      'datetime',
      stamp,
    );
    await choose('進捗表示を閉じる');
    expect(screen.getByRole('button', { name: '家族の進捗を確認' })).toHaveFocus();
    expect(screen.queryByText(/この端末での受信日時/)).toBeNull();
    expect(screen.queryByText(/承認済み教材（2件）/)).toBeNull();
    expect(reads).toBe(2);
    await choose('家族の進捗を確認');
    await screen.findByText('現在の承認済み教材（2件）');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });
  it.each([200, 503])(
    'cannot restore a cleared check when a late response arrives (%s)',
    async (status) => {
      start();
      let finish!: (r: Response) => void;
      let reads = 0;
      setup(async () =>
        ++reads === 2
          ? new Promise<Response>((resolve) => {
              finish = resolve;
            })
          : Response.json({ ...summary, approved: reads === 1 ? 4 : 1 }),
      );
      await choose('Check family progress');
      await choose('Refresh');
      await choose('Hide summary');
      expect(screen.getByRole('button', { name: 'Check family progress' })).toHaveFocus();
      await choose('Check family progress');
      await screen.findByText('Eligible approved lessons (1)');
      await act(async () => {
        finish(Response.json(summary, { status }));
      });
      expect(screen.getByText('Eligible approved lessons (1)')).toBeVisible();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      expect(reads).toBe(3);
    },
  );
  it('forgets comparisons when the tab is hidden and waits for another explicit check', async () => {
    start();
    let reads = 0;
    setup(async () => Response.json({ ...summary, approved: ++reads }));
    await choose('Check family progress');
    await choose('Refresh');
    await screen.findByText('Eligible approved lessons (2)');
    expect(screen.getByRole('status')).toHaveTextContent('increased by 1');
    const language = screen.getByLabelText('Language');
    language.focus();
    function visibility(hidden: boolean) {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }
    try {
      visibility(true);
      expect(language).toHaveFocus();
      expect(screen.queryByText(/Received on this device/)).toBeNull();
      expect(screen.queryByText(/Eligible approved lessons/)).toBeNull();
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      await choose('Check family progress');
      language.focus();
      visibility(false);
      expect(language).toHaveFocus();
      expect(reads).toBe(2);
      await choose('Check family progress');
      await screen.findByText('Eligible approved lessons (3)');
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    } finally {
      Reflect.deleteProperty(document, 'hidden');
    }
  });
  it.each([200, 503])('drops a suspended check even after pageshow (%s)', async (status) => {
    start();
    let finish!: (r: Response) => void;
    let reads = 0;
    setup(async () => {
      reads++;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    await choose('Check family progress');
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });
    await act(async () => {
      finish(Response.json(summary, { status }));
    });
    expect(screen.getByRole('button', { name: 'Check family progress' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Received on this device/)).toBeNull();
    expect(reads).toBe(1);
  });
  it('keeps the summary trigger focused, ignores repeated activation and respects Tab while pending', async () => {
    start();
    let reads = 0;
    let finish!: (r: Response) => void;
    setup(async () => {
      reads++;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    const trigger = screen.getByRole('button', { name: 'Check family progress' });
    trigger.focus();
    for (const status of [200, 503, 200]) {
      await userEvent.keyboard('{Enter}');
      expect(trigger).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-disabled', 'true');
      const current = reads;
      await userEvent.keyboard('{Enter} ');
      await userEvent.click(trigger);
      expect(reads).toBe(current);
      if (current === 3) await userEvent.tab();
      await act(async () => finish(Response.json(summary, { status })));
      expect(trigger).toHaveAttribute('aria-disabled', 'false');
      if (current === 3) expect(screen.getByRole('button', { name: 'Hide summary' })).toHaveFocus();
      else expect(trigger).toHaveFocus();
    }
    expect(reads).toBe(3);
  });
  it('clears previous counts before refreshing and retries without disclosing response data', async () => {
    start();
    let reads = 0;
    let finish!: (r: Response) => void;
    setup(async () => {
      if (++reads === 2)
        return new Promise((resolve) => {
          finish = resolve;
        });
      return Response.json({ ...summary, approved: reads === 1 ? 4 : 0 });
    });
    await choose('Check family progress');
    await screen.findByText('Eligible approved lessons (4)');
    await choose('Refresh');
    expect(screen.queryByText('Eligible approved lessons (4)')).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    finish(Response.json({ ...summary, familyId: 'private-id' }));
    await screen.findByRole('alert');
    expect(screen.queryByText(/private-id/)).toBeNull();
    await choose('Refresh');
    await screen.findByText('Eligible approved lessons (0)');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(screen.getByText('現在の承認済み教材（0件）')).toBeInTheDocument();
    expect(screen.getByText('失敗・取り消しになった変換（3件）')).toBeInTheDocument();
    expect(screen.getByText('過去の判断（5件）')).toBeInTheDocument();
    expect(reads).toBe(3);
  });
});
