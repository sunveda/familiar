import { saveSettings } from './api/settings';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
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
    expect(calls).toEqual(['GET ' + path + '/review-summary', 'GET ' + path + endpoint]);
    await choose('Home');
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    expect(screen.getByRole('button', { name: 'Check family progress' })).toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();
    finish(Response.json({ ...summary, familyId: 'private-id' }));
    await screen.findByRole('alert');
    expect(screen.queryByText(/private-id/)).toBeNull();
    await choose('Refresh');
    await screen.findByText('Eligible approved lessons (0)');
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
    expect(screen.getByText('現在の承認済み教材（0件）')).toBeInTheDocument();
    expect(screen.getByText('失敗・取り消しになった変換（3件）')).toBeInTheDocument();
    expect(screen.getByText('過去の判断（5件）')).toBeInTheDocument();
    expect(reads).toBe(3);
  });
});
