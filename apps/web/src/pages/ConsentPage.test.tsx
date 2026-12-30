import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConsentPage } from './ConsentPage';
import { saveSettings } from '../api/settings';
import { I18nProvider } from '../i18n';
import { SettingsProvider } from '../settings-context';
import type { FetchLike } from '../api/client';

const receipt = {
  id: 'receipt/許可+%',
  grantedAt: '2026-01-01T00:00:00Z',
  revokedAt: null,
  scopes: ['guardian_preview'],
  policyVersion: 'demo-only',
  affirmationMethod: 'explicit_ui',
  familyId: 'family',
  guardianId: 'guardian',
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
function mount(fetchImpl: FetchLike, locale: 'en' | 'ja' = 'en') {
  saveSettings({ familyId: 'family', guardianId: 'guardian', baseUrl: '/api' });
  render(
    <I18nProvider initial={locale}>
      <SettingsProvider fetchImpl={fetchImpl}>
        <ConsentPage />
      </SettingsProvider>
    </I18nProvider>,
  );
}

describe('guardian consent receipt history', () => {
  it('opens an exact receipt outside the current status and returns to the same older page', async () => {
    const urls: string[] = [];
    const wanted = { ...receipt, id: receipt.id + '?#', revokedAt: '2026-04-02T01:00:00Z' };
    const path = '/api/v1/consents/' + encodeURIComponent(wanted.id);
    mount(async (url, init) => {
      urls.push((init?.method ?? 'GET') + ' ' + url);
      if (url === path) return json({ consent: wanted });
      if (url === path + '/enrollments') return json({ enrollments: [] });
      const params = new URL(url, 'http://localhost').searchParams;
      const older = params.has('cursor');
      return json({
        consents: [
          {
            ...receipt,
            id: older ? 'older' : 'newest',
            grantedAt: older ? '2025-12-01T00:00:00Z' : receipt.grantedAt,
          },
        ],
        nextCursor: older ? null : 'newest',
      });
    });
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Receipt status' }),
      'active',
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    await screen.findByRole('button', { name: 'older' });
    const page = urls.at(-1);
    const input = screen.getByRole('textbox', { name: 'Exact receipt ID' });
    const before = urls.length;
    await userEvent.type(input, '  ' + wanted.id + '  ');
    expect(urls).toHaveLength(before);
    await userEvent.keyboard('{Enter}');
    await screen.findByText('Withdrawn');
    expect(urls.slice(before).sort()).toEqual(['GET ' + path, 'GET ' + path + '/enrollments']);
    expect(screen.getByRole('button', { name: 'Back to receipts' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Back to receipts' }));
    await screen.findByRole('button', { name: 'older' });
    expect(screen.getByRole('combobox', { name: 'Receipt status' })).toHaveValue('active');
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(urls.at(-1)).toBe(page);
  });

  it('clears a private draft while hidden and rejects empty and relative IDs without any detail read', async () => {
    const calls: string[] = [];
    mount(async (url) => {
      calls.push(url);
      return json({ consents: [], nextCursor: null });
    }, 'ja');
    const input = screen.getByRole('textbox', { name: '同意記録ID（完全一致）' });
    await userEvent.type(input, 'private-draft');
    fireEvent(window, new Event('pagehide'));
    expect(input).toHaveValue('');
    fireEvent(window, new Event('pageshow'));
    for (const value of ['   ', '.', '..']) {
      fireEvent.change(input, { target: { value } });
      await userEvent.click(screen.getByRole('button', { name: 'IDで開く' }));
      expect(screen.getByRole('alert')).toHaveTextContent('有効な同意記録ID');
      expect(input).toHaveFocus();
    }
    expect(calls.every((url) => url.includes('/consents?'))).toBe(true);
  });

  it.each(['missing', 'other owner', 'wrong ID'])(
    'withholds a %s lookup and linked details',
    async (mismatch) => {
      mount(async (url) => {
        if (url.includes('?')) return json({ consents: [], nextCursor: null });
        if (url.endsWith('/enrollments'))
          return json({ enrollments: [{ id: 'private-enrollment', status: 'active' }] });
        if (mismatch === 'missing') return json({ error: 'not_found' }, 404);
        return json({
          consent: {
            ...receipt,
            id: mismatch === 'wrong ID' ? 'different' : 'requested',
            guardianId: mismatch === 'other owner' ? 'other' : 'guardian',
          },
        });
      });
      await userEvent.type(screen.getByRole('textbox'), 'requested');
      await userEvent.click(screen.getByRole('button', { name: 'Open by ID' }));
      await screen.findByRole('alert');
      expect(screen.queryByText('private-enrollment')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Withdraw consent' })).toBeNull();
    },
  );

  it.each([202, 206])(
    'rejects HTTP %i history even with a complete-looking page',
    async (status) => {
      mount(async () => json({ consents: [receipt], nextCursor: null }, status));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'receipt history could not be verified',
      );
      expect(screen.queryByText(receipt.id)).toBeNull();
    },
  );

  it.each([
    { scopes: [] },
    { scopes: ['guardian_preview', 'guardian_preview'] },
    { policyVersion: ' ' },
  ])('rejects incomplete consent metadata %j', async (mismatch) => {
    mount(async () => json({ consents: [{ ...receipt, ...mismatch }], nextCursor: null }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'receipt history could not be verified',
    );
    expect(screen.queryByText(receipt.id)).toBeNull();
  });

  it('compares withdrawal to grant across offsets without rounding fractional seconds', async () => {
    const row = {
      ...receipt,
      grantedAt: '2026-01-01T09:00:00.000002+09:00',
      revokedAt: '2026-01-01T00:00:00.000001Z',
    };
    mount(async () => json({ consents: [row], nextCursor: null }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'receipt history could not be verified',
    );
    expect(screen.queryByText(receipt.id)).toBeNull();
    row.revokedAt = '2026-01-01T00:00:00.0000020Z';
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('button', { name: receipt.id })).toBeVisible();
  });

  it.each([
    ['en', 'Granted', 'Withdrawn on'],
    ['ja', '同意日時', '撤回日時'],
  ] as const)('labels each receipt’s recorded dates in %s', async (locale, granted, withdrawn) => {
    const revokedAt = '2026-02-03T12:34:56.000009+09:00';
    mount(
      async () =>
        json({
          consents: [receipt, { ...receipt, id: 'withdrawn-receipt', revokedAt }],
          nextCursor: null,
        }),
      locale,
    );
    const [activeReceipt, withdrawnReceipt] = await screen.findAllByRole('listitem');
    const active = within(activeReceipt!);
    const historical = within(withdrawnReceipt!);
    expect(active.getByText(granted)).toBeVisible();
    expect(active.queryByText(withdrawn)).toBeNull();
    expect(active.getByText(receipt.grantedAt)).toHaveAttribute('datetime', receipt.grantedAt);
    expect(historical.getByText(withdrawn)).toBeVisible();
    expect(historical.getByText(revokedAt)).toHaveAttribute('datetime', revokedAt);
  });

  it('clears an older receipt page while hidden and rechecks the same status and cursor once', async () => {
    const calls: string[] = [];
    let attempts = 0;
    mount(async (url, init) => {
      calls.push(init?.method + ' ' + url);
      const query = new URL(url, 'http://localhost').searchParams;
      if (!query.has('cursor')) return json({ consents: [receipt], nextCursor: receipt.id });
      if (++attempts === 2) return json({}, 503);
      return json({
        consents: [
          { ...receipt, id: attempts === 1 ? 'old' : 'fresh', grantedAt: '2025-12-01T00:00:00Z' },
        ],
        nextCursor: null,
      });
    });
    const filter = screen.getByRole('combobox', { name: 'Receipt status' });
    await userEvent.selectOptions(filter, 'active');
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    await screen.findByRole('button', { name: 'old' });
    const before = calls.length;
    fireEvent(window, new Event('pagehide'));
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByText('2025-12-01T00:00:00Z')).toBeNull();
    fireEvent(window, new Event('pageshow'));
    fireEvent(window, new Event('pageshow'));
    await screen.findByRole('alert');
    expect(screen.queryByRole('list')).toBeNull();
    expect(filter).toHaveValue('active');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('button', { name: 'fresh' });
    const page = calls[before - 1];
    expect(page).toContain('GET /api/v1/consents?');
    expect(page).toContain('cursor=' + encodeURIComponent(receipt.id));
    expect(page).toContain('status=active');
    expect(calls.slice(before)).toEqual([page, page]);
  });

  it.each([200, 503])(
    'ignores an earlier receipt read after a second visit (%s)',
    async (status) => {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      let reads = 0;
      let finish!: (response: Response) => void;
      try {
        mount(
          async () =>
            ++reads === 1
              ? new Promise<Response>((resolve) => {
                  finish = resolve;
                })
              : json({ consents: [{ ...receipt, id: 'current' }], nextCursor: null }),
          'ja',
        );
        expect(reads).toBe(0);
        for (const value of [false, true, false]) {
          hidden.mockReturnValue(value);
          fireEvent(document, new Event('visibilitychange'));
        }
        await screen.findByRole('button', { name: 'current' });
        await act(async () => {
          finish(json({ consents: [receipt], nextCursor: null }, status));
        });
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByRole('button', { name: 'current' })).toBeVisible();
        expect(screen.queryByRole('button', { name: receipt.id })).toBeNull();
        expect(reads).toBe(2);
      } finally {
        hidden.mockRestore();
      }
    },
  );

  it('returns directly to newly granted receipts without losing the active filter', async () => {
    let newGrant = false;
    const requests: (string | null)[] = [];
    mount(async (url) => {
      const query = new URL(url, 'http://localhost').searchParams;
      if (query.get('status') !== 'active') return json({ consents: [], nextCursor: null });
      const cursor = query.get('cursor');
      requests.push(cursor);
      const pages = new Map([
        [null, newGrant ? 'just-granted' : 'first'],
        ['first', 'second'],
        ['second', 'third'],
      ]);
      const id = pages.get(cursor)!;
      return json({ consents: [{ ...receipt, id }], nextCursor: id === 'third' ? null : id });
    });
    const filter = screen.getByRole('combobox', { name: 'Receipt status' });
    await userEvent.selectOptions(filter, 'active');
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    await screen.findByRole('button', { name: 'third' });
    newGrant = true;
    await userEvent.click(screen.getByRole('button', { name: 'Back to newest receipts' }));
    expect(await screen.findByRole('button', { name: 'just-granted' })).toBeVisible();
    expect(filter).toHaveFocus();
    expect(filter).toHaveValue('active');
    expect(requests).toEqual([null, 'first', 'second', null]);
    expect(screen.queryByRole('button', { name: 'Newer receipts' })).toBeNull();
  });

  it('explains an empty older page after all remaining active receipts are withdrawn', async () => {
    mount(async (url) => {
      const query = new URL(url, 'http://localhost').searchParams;
      return json(
        query.has('cursor')
          ? { consents: [], nextCursor: null }
          : { consents: [receipt], nextCursor: receipt.id },
      );
    });
    const filter = screen.getByRole('combobox', { name: 'Receipt status' });
    await userEvent.selectOptions(filter, 'active');
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    expect(await screen.findByText('No older receipts on this page.')).toBeVisible();
    expect(filter).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Newer receipts' }));
    expect(await screen.findByRole('button', { name: receipt.id })).toBeVisible();
    expect(filter).toHaveValue('active');
    expect(filter).toHaveFocus();
  });

  it('pages in both directions, opens an encoded ID and refreshes its linked enrollment', async () => {
    let withdrawn = false;
    mount(async (url, init) => {
      expect(init?.method).toBe('GET');
      expect(init?.cache).toBe('no-store');
      const path = new URL(url, 'http://localhost');
      if (path.pathname === '/api/v1/consents') {
        expect(path.searchParams.get('limit')).toBe('10');
        if (!path.searchParams.has('cursor'))
          return json({ consents: [receipt], nextCursor: receipt.id });
        expect(path.searchParams.get('cursor')).toBe(receipt.id);
        return json({
          consents: [{ ...receipt, id: 'older', grantedAt: '2025-12-31T23:59:59Z' }],
          nextCursor: null,
        });
      }
      const target = '/api/v1/consents/' + encodeURIComponent(receipt.id);
      if (path.pathname === target)
        return json({
          consent: { ...receipt, revokedAt: withdrawn ? '2026-02-01T00:00:00Z' : null },
        });
      if (path.pathname === target + '/enrollments')
        return json({
          enrollments: [{ id: 'enroll-1', status: withdrawn ? 'revoked' : 'active' }],
        });
      throw Error(url);
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    expect(await screen.findByRole('button', { name: 'older' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Newer receipts' }));
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    expect(await screen.findByText('Guardian preview')).toBeVisible();
    expect(screen.getByText('enroll-1')).toBeVisible();
    withdrawn = true;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Withdrawn')).toBeVisible();
    expect(screen.getByText('Revoked')).toBeVisible();
    expect(screen.getByText('2026-02-01T00:00:00Z')).toBeVisible();
  });
  it('starts a new filter at the newest page and retains it through receipt details', async () => {
    const withdrawn = { ...receipt, id: 'withdrawn-first', revokedAt: '2026-02-01T00:00:00Z' };
    const older = { ...withdrawn, id: 'withdrawn-older' };
    mount(async (url) => {
      const { pathname, searchParams } = new URL(url, 'http://localhost');
      if (pathname.endsWith('/enrollments')) return json({ enrollments: [] });
      if (pathname.endsWith('/withdrawn-older')) return json({ consent: older });
      const status = searchParams.get('status');
      if (status === 'withdrawn')
        return json(
          searchParams.has('cursor')
            ? { consents: [older], nextCursor: null }
            : { consents: [withdrawn], nextCursor: withdrawn.id },
        );
      expect(searchParams.has('cursor')).toBe(false);
      return json({ consents: status === 'active' ? [] : [receipt], nextCursor: null });
    });
    const filter = () => screen.getByRole('combobox', { name: 'Receipt status' });
    await screen.findByRole('button', { name: receipt.id });
    await userEvent.selectOptions(filter(), 'withdrawn');
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    const rowButton = await screen.findByRole('button', { name: older.id });
    rowButton.focus();
    await userEvent.keyboard('{Enter}');
    const back = screen.getByRole('button', { name: 'Back to receipts' });
    expect(back).toHaveFocus();
    await screen.findByText('Guardian preview');
    await userEvent.keyboard('{Enter}');
    expect(filter()).toHaveFocus();
    expect(await screen.findByRole('button', { name: older.id })).toBeVisible();
    expect(filter()).toHaveValue('withdrawn');
    await userEvent.selectOptions(filter(), 'active');
    expect(await screen.findByText('No receipts match this status.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Newer receipts' })).toBeNull();
    await userEvent.selectOptions(filter(), '');
    expect(await screen.findByRole('button', { name: receipt.id })).toBeVisible();
  });

  it.each([
    ['reversed equal-time IDs', [{ ...receipt, id: 'z' }, receipt], null],
    [
      'newer grant after an older one',
      [receipt, { ...receipt, id: 'z', grantedAt: '2026-01-02T00:00:00Z' }],
      null,
    ],
    ['duplicate receipt', [receipt, receipt], null],
    ['oversized page', Array.from({ length: 11 }, (_, n) => ({ ...receipt, id: String(n) })), null],
    ['unknown boundary', [receipt], 'not-the-last-receipt'],
    ['empty page with a boundary', [], receipt.id],
    ['blank receipt ID', [{ ...receipt, id: ' ' }], null],
  ] as const)('withholds the history on a %s', async (_label, consents, nextCursor) => {
    mount(async () => json({ consents, nextCursor }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('button', { name: receipt.id })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Older receipts' })).toBeNull();
  });

  it('recovers from a stale receipt cursor without losing the selected status', async () => {
    mount(async (url) => {
      const query = new URL(url, 'http://localhost').searchParams;
      return query.has('cursor')
        ? json({ error: 'invalid_consent_cursor' }, 400)
        : json({ consents: [receipt], nextCursor: receipt.id });
    });
    const filter = screen.getByRole('combobox', { name: 'Receipt status' });
    await userEvent.selectOptions(filter, 'active');
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This receipt page is unavailable. Return to a newer page.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Newer receipts' }));
    expect(await screen.findByRole('button', { name: receipt.id })).toBeVisible();
    expect(filter).toHaveValue('active');
  });

  it('rejects an older page containing the receipt it was asked to continue after', async () => {
    let repaired = false;
    mount(async (url) => {
      if (!url.includes('cursor=')) return json({ consents: [receipt], nextCursor: receipt.id });
      const older = { ...receipt, id: 'older-receipt', grantedAt: '2025-12-31T23:59:59Z' };
      return json({ consents: repaired ? [older] : [receipt, older], nextCursor: null });
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The receipt history could not be verified. Refresh to try this page again.',
    );
    expect(screen.queryByRole('button', { name: 'older-receipt' })).toBeNull();
    repaired = true;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('button', { name: 'older-receipt' })).toBeVisible();
  });

  it('withholds a receipt repeated from two pages back even when its recorded date changes', async () => {
    const a = { ...receipt, id: 'a' };
    const b = { ...receipt, id: 'b' };
    const c = { ...receipt, id: 'c' };
    const d = { ...receipt, id: 'd' };
    let repaired = false;
    mount(async (url) => {
      const cursor = new URL(url, 'http://localhost').searchParams.get('cursor');
      if (!cursor) return json({ consents: [a, b], nextCursor: b.id });
      if (cursor === b.id) return json({ consents: [c], nextCursor: c.id });
      const stale = { ...a, grantedAt: '2025-12-31T23:59:59Z' };
      return json({ consents: repaired ? [d] : [d, stale], nextCursor: null });
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('listitem')).toBeNull();
    repaired = true;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('button', { name: 'd' });
    await userEvent.click(screen.getByRole('button', { name: 'Newer receipts' }));
    await screen.findByRole('button', { name: 'c' });
    await userEvent.click(screen.getByRole('button', { name: 'Older receipts' }));
    await screen.findByRole('button', { name: 'd' });
  });

  it('checks exact grant time across pages after refresh and details', async () => {
    const anchor = { ...receipt, id: 'b', grantedAt: '2026-01-01T09:00:00.000001+09:00' };
    let older = { ...receipt, id: 'c', grantedAt: '2026-01-01T00:00:00.000002Z' };
    mount(async (url) => {
      const path = new URL(url, 'http://localhost');
      if (path.pathname.endsWith('/enrollments')) return json({ enrollments: [] });
      if (path.pathname.endsWith('/c')) return json({ consent: older });
      if (!path.searchParams.has('cursor'))
        return json({ consents: [anchor], nextCursor: anchor.id });
      return json({ consents: [older], nextCursor: null });
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
    await screen.findByRole('alert');
    older = { ...older, grantedAt: '2026-01-01T00:00:00.0000010Z' };
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await userEvent.click(await screen.findByRole('button', { name: 'c' }));
    await screen.findByText('Guardian preview');
    older = { ...older, id: 'a' };
    await userEvent.click(screen.getByRole('button', { name: 'Back to receipts' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('refuses an active receipt returned for the withdrawn filter', async () => {
    mount(async () => json({ consents: [receipt], nextCursor: null }));
    await screen.findByRole('button', { name: receipt.id });
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Receipt status' }),
      'withdrawn',
    );
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('button', { name: receipt.id })).toBeNull();
  });

  it('refuses a malformed or mis-scoped history before rendering any receipt', async () => {
    let invalid: unknown = null;
    mount(async () => json({ consents: [receipt, invalid], nextCursor: null }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByText(receipt.id)).toBeNull();
    invalid = { ...receipt, id: 'another-guardian-receipt', guardianId: 'other' };
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByText('another-guardian-receipt')).toBeNull();
  });
  it('requires explicit affirmation when opening a receipt from valid history', async () => {
    mount(async (url) => {
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      return json({ consent: { ...receipt, affirmationMethod: 'implicit' } });
    });
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByText('Agreed purposes')).toBeNull();
  });

  it('clears old details when an enrollment read fails and allows a fresh read', async () => {
    let fail = false;
    mount(async (url) => {
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments'))
        return fail ? json({ error: 'not_found' }, 404) : json({ enrollments: [] });
      return json({ consent: receipt });
    });
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    expect(await screen.findByText('No enrollments use this receipt.')).toBeVisible();
    fail = true;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByText('demo-only')).toBeNull();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('demo-only')).toBeVisible();
  });
});

describe('withdraw an owned consent receipt', () => {
  const withdrawnAt = '2026-03-02T16:09:03+09:00';
  const target = '/api/v1/consents/' + encodeURIComponent(receipt.id);
  const open = async () => {
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    await userEvent.click(await screen.findByRole('button', { name: 'Withdraw consent' }));
  };

  it.each(['offline', 'unavailable', 'duplicate'])(
    'keeps withdrawal available on a verified receipt when linked data is %s',
    async (failure) => {
      const owned = { ...receipt, scopes: ['voice_enrollment', 'face_enrollment'] };
      const item = { id: 'unverified', status: 'active' };
      const writes: string[] = [];
      mount(async (url, init) => {
        if (init?.method === 'POST') {
          writes.push(url);
          return json({ consent: { ...owned, revokedAt: withdrawnAt } });
        }
        if (url.includes('?')) return json({ consents: [owned], nextCursor: null });
        if (url.endsWith('/enrollments')) {
          if (failure === 'offline') throw new TypeError('offline');
          if (failure === 'unavailable') return json({}, 503);
          return json({ enrollments: [item, item] });
        }
        return json({ consent: owned });
      });
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      expect(await screen.findByRole('alert')).toHaveTextContent('You can still withdraw consent');
      expect(screen.queryByText(item.id)).toBeNull();
      expect(screen.queryByRole('button', { name: /enrollment/i })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Withdraw consent' }));
      expect(writes).toEqual([]);
      await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Consent was withdrawn');
      expect(writes).toEqual([target + '/revoke?include=changes']);
      expect(screen.queryByRole('button', { name: 'Withdraw consent' })).toBeNull();
    },
  );

  it.each([401, 403, 404])(
    'withholds the receipt when the linked read returns %i',
    async (status) => {
      mount(async (url) => {
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments')) return json({}, status);
        return json({ consent: receipt });
      });
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      expect(await screen.findByRole('alert')).toBeVisible();
      expect(screen.queryByText(receipt.policyVersion)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Withdraw consent' })).toBeNull();
    },
  );

  it.each([
    [206, receipt],
    [200, { ...receipt, guardianId: 'someone else' }],
    [200, { ...receipt, familyId: 'another family' }],
    [200, { ...receipt, id: 'different receipt' }],
  ] as const)(
    'requires a verified receipt even when the enrollment list is offline (%i, %o)',
    async (status, consent) => {
      mount(async (url) => {
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments')) throw new TypeError('offline');
        return json({ consent }, status);
      });
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      expect(await screen.findByRole('alert')).toHaveTextContent('invalid_receipt_details');
      expect(screen.queryByRole('button', { name: 'Withdraw consent' })).toBeNull();
    },
  );

  it('compares enrollment types at equal totals and clears the breakdown on legacy responses', async () => {
    let step = 0;
    mount(async (url, init) => {
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      if (url.endsWith('/withdrawal-preview')) {
        expect(new Headers(init?.headers).get('X-Include-Enrollment-Types')).toBe('1');
        return json({
          receiptId: receipt.id,
          enrollments: 3,
          conversions: 0,
          approvedLessons: 0,
          ...(step < 2 && {
            enrollmentTypes: { voice: 1 - step, face: step, voice_and_face: 1, unknown: 1 },
          }),
        });
      }
      return json({ consent: receipt });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Check what would change' }));
    expect(
      (await screen.findByText('Enrollment type · Unknown')).nextElementSibling,
    ).toHaveTextContent(/^1$/);
    step++;
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(
      (await screen.findByText('Enrollment type · Face')).nextElementSibling,
    ).toHaveTextContent('1Previously 0');
    expect(screen.getByText('Enrollment type · Voice').nextElementSibling).toHaveTextContent(
      '0Previously 1',
    );
    expect(screen.queryByText(/All three counts are unchanged/)).toBeNull();
    step++;
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText(/All three counts are unchanged/)).toBeVisible();
    expect(screen.queryByText('Enrollment type · Face')).toBeNull();
  });

  it('compares conversion stages even when the totals stay the same', async () => {
    let moved = false;
    mount(async (url, init) => {
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      if (url.endsWith('/withdrawal-preview')) {
        expect(new Headers(init?.headers).get('X-Include-Conversion-Stages')).toBe('1');
        return json({
          receiptId: receipt.id,
          enrollments: 0,
          conversions: 2,
          approvedLessons: 0,
          conversionStages: { queued: moved ? 0 : 1, running: moved ? 1 : 0, needs_review: 1 },
        });
      }
      return json({ consent: receipt });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Check what would change' }));
    expect((await screen.findByText('Waiting to start')).nextElementSibling).toHaveTextContent('1');
    moved = true;
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(
      (await screen.findByText('Conversion in progress')).nextElementSibling,
    ).toHaveTextContent('1Previously 0');
    expect(screen.getByText('Waiting to start').nextElementSibling).toHaveTextContent(
      '0Previously 1',
    );
    expect(screen.getByText('Waiting for guardian review').nextElementSibling).toHaveTextContent(
      /^1$/,
    );
    expect(screen.queryByText(/All three counts are unchanged/)).toBeNull();
  });

  it('checks current counts on demand and never submits the preview with withdrawal', async () => {
    const calls: string[] = [];
    let count = 3;
    mount(async (url, init) => {
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      if (url.endsWith('/withdrawal-preview')) {
        calls.push(init!.method + ' ' + url);
        expect(init?.cache).toBe('no-store');
        expect(init?.body).toBeUndefined();
        return json({
          receiptId: receipt.id,
          enrollments: 0,
          conversions: count,
          approvedLessons: 1,
        });
      }
      if (init?.method === 'POST') {
        calls.push('POST ' + url);
        expect(init.body).toBeUndefined();
        return json({
          consent: { ...receipt, revokedAt: withdrawnAt },
          changes: { enrollmentsRevoked: 1, conversionsCancelled: 2 },
        });
      }
      return json({ consent: receipt });
    });
    await open();
    expect(calls).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Check what would change' }));
    const counts = await screen.findByText('Unfinished conversions to cancel');
    expect(counts.nextElementSibling).toHaveTextContent('3');
    expect(screen.getByText('Enrollments to revoke').nextElementSibling).toHaveTextContent('0');
    expect(screen.getByText('Approved lessons to hide').nextElementSibling).toHaveTextContent('1');
    count = 4;
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Previously 3')).toBeVisible();
    expect(screen.getAllByText(/^Previously /)).toHaveLength(1);
    expect(
      (await screen.findByText('Unfinished conversions to cancel')).nextElementSibling,
    ).toHaveTextContent('4');
    const read = 'GET ' + target + '/withdrawal-preview';
    expect(calls).toEqual([read, read]);
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByText('Withdrawn')).toBeVisible();
    expect(screen.getByText('Changes made by this request').parentElement).toHaveFocus();
    expect(screen.getByText('Enrollments revoked').nextElementSibling).toHaveTextContent('1');
    expect(screen.getByText('Conversions cancelled').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText('Last estimate 0')).toBeVisible();
    expect(screen.getByText('Last estimate 4')).toBeVisible();
    expect(screen.getAllByText(/^Last estimate /)).toHaveLength(2);
    expect(screen.queryByText('Unfinished conversions to cancel')).toBeNull();
    expect(calls).toEqual([read, read, 'POST ' + target + '/revoke?include=changes']);
  });

  it.each([
    { receiptId: 'someone-else' },
    { conversionStages: { queued: 1, running: 1, needs_review: 1 } },
    { conversionStages: { queued: 1, running: -1, needs_review: 2 } },
    { conversionStages: { queued: 0, running: 1, needs_review: 1, id: 'private-job' } },
    { enrollmentTypes: null },
    { enrollmentTypes: { voice: 0, face: 0, voice_and_face: 0, unknown: 0 } },
    { enrollmentTypes: { voice: -1, face: 2, voice_and_face: 0, unknown: 0 } },
    { enrollmentTypes: { voice: 0.5, face: 0.5, voice_and_face: 0, unknown: 0 } },
    { enrollmentTypes: { voice: 1, face: 0, voice_and_face: 0, unknown: 0, id: 'private-job' } },
    { conversionStages: null },
    { enrollments: -1 },
    { conversions: 0.5 },
    { approvedLessons: '4' },
    { approvedLessons: Number.MAX_SAFE_INTEGER + 1 },
    { jobIds: ['private-job'] },
  ])('discards an invalid refresh and leaves withdrawal available (%j)', async (bad) => {
    let refresh = false;
    mount(async (url) => {
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      if (url.endsWith('/withdrawal-preview'))
        return json({
          receiptId: receipt.id,
          enrollments: 1,
          conversions: 2,
          approvedLessons: 3,
          ...(refresh ? bad : {}),
        });
      return json({ consent: receipt });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Check what would change' }));
    expect(await screen.findByText('Approved lessons to hide')).toBeVisible();
    refresh = true;
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText(/counts could not be verified/)).toBeVisible();
    expect(screen.queryByText('Approved lessons to hide')).toBeNull();
    expect(screen.queryByText('private-job')).toBeNull();
    expect(screen.getByRole('button', { name: 'Confirm withdrawal' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Withdraw consent' })).toHaveFocus();
  });

  it.each([0, 2, -1, 1.5, '2', null, undefined])(
    'shows only confirmed catalog changes (%s)',
    async (hidden) => {
      let writes = 0;
      mount(async (url, init) => {
        if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments')) return json({ enrollments: [] });
        if (url.endsWith('/withdrawal-preview'))
          return json({
            receiptId: receipt.id,
            enrollments: 1,
            conversions: 0,
            approvedLessons: 2,
          });
        if (init?.method === 'POST') {
          writes++;
          expect(new Headers(init.headers).get('X-Include-Hidden-Lessons')).toBe('1');
          expect(init.body).toBeUndefined();
          return json({
            consent: { ...receipt, revokedAt: withdrawnAt },
            changes: {
              enrollmentsRevoked: 1,
              conversionsCancelled: 0,
              approvedLessonsHidden: hidden,
            },
          });
        }
        return json({ consent: receipt });
      });
      await open();
      await userEvent.click(screen.getByRole('button', { name: 'Check what would change' }));
      await screen.findByText('Approved lessons to hide');
      await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
      await screen.findByText('Withdrawn');
      const label = screen.queryByText('Approved lessons removed from the family list');
      if (hidden === 0 || hidden === 2)
        expect(label?.nextElementSibling?.textContent).toMatch(new RegExp('^' + hidden));
      else expect(label).toBeNull();
      expect(Boolean(screen.queryByText('Last estimate 2'))).toBe(hidden === 0);
      expect(Boolean(screen.queryByText('Enrollments revoked'))).toBe(
        hidden === 0 || hidden === 2 || hidden === undefined,
      );
      expect(writes).toBe(1);
    },
  );

  it('compares successive verified previews, drops stale counts and never writes', async () => {
    let reads = 0;
    let writes = 0;
    const snapshots = [[2, 0, 1], [0, 1, 1], [0, 1, 1], null, [4, 2, 0], [4, 2, 0]];
    mount(async (url, init) => {
      if (init?.method === 'POST') writes++;
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      if (url.endsWith('/withdrawal-preview')) {
        const next = snapshots[reads++];
        if (!next) return json({}, 503);
        const [enrollments, conversions, approvedLessons] = next;
        return json({ receiptId: receipt.id, enrollments, conversions, approvedLessons });
      }
      return json({ consent: receipt });
    });
    await open();
    const check = () => userEvent.click(screen.getByRole('button', { name: /^Check / }));
    await check();
    expect(await screen.findByText('Approved lessons to hide')).toBeVisible();
    expect(screen.queryByText(/^Previously /)).toBeNull();
    await check();
    expect(await screen.findByText('Previously 2')).toBeVisible();
    expect(screen.getByText('Previously 0')).toBeVisible();
    expect(screen.queryByText('Previously 1')).toBeNull();
    await check();
    expect(await screen.findByText(/counts are unchanged/)).toBeVisible();
    expect(screen.queryByText(/^Previously /)).toBeNull();
    await check();
    expect(await screen.findByText(/counts could not be verified/)).toBeVisible();
    await check();
    expect(await screen.findByText('Approved lessons to hide')).toBeVisible();
    expect(screen.queryByText(/^Previously /)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw consent' }));
    await check();
    expect(await screen.findByText('Approved lessons to hide')).toBeVisible();
    expect(screen.queryByText(/counts are unchanged/)).toBeNull();
    expect([reads, writes]).toEqual([6, 0]);
  });

  it.each(['same', 'changed', 'failed', 'pending', 'cancelled', 'returned', 'unverified'] as const)(
    'compares only the visible estimate and confirmed changes (%s)',
    async (scenario) => {
      let reads = 0;
      let writes = 0;
      let finish!: (value: Response) => void;
      const pending = new Promise<Response>((resolve) => (finish = resolve));
      const estimate = {
        receiptId: receipt.id,
        enrollments: 3,
        conversions: 0,
        approvedLessons: 7,
      };
      mount(async (url, init) => {
        if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments')) return writes ? json({}, 503) : json({ enrollments: [] });
        if (url.endsWith('/withdrawal-preview')) {
          if (++reads === 1) return json(estimate);
          return scenario === 'failed' ? json({}, 503) : pending;
        }
        if (init?.method === 'POST') {
          writes++;
          return json({
            consent: { ...receipt, revokedAt: withdrawnAt },
            changes: {
              enrollmentsRevoked: scenario === 'same' ? 3 : 0,
              conversionsCancelled: scenario === 'unverified' ? -1 : 0,
            },
          });
        }
        return json({ consent: receipt });
      });
      await open();
      const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
      await click('Check what would change');
      await screen.findByText('Enrollments to revoke');
      if (scenario === 'failed' || scenario === 'pending') await click('Check again');
      if (scenario === 'returned') {
        fireEvent(window, new Event('pagehide'));
        fireEvent(window, new Event('pageshow'));
      }
      if (scenario === 'cancelled') {
        await click('Cancel');
        await click('Withdraw consent');
      }
      await click('Confirm withdrawal');
      await screen.findByRole('alert');
      finish(json(estimate));
      await userEvent.tab();
      expect(screen.getByText('Withdrawn')).toBeVisible();
      expect(writes).toBe(1);
      if (scenario === 'changed') {
        expect(screen.getByText('Last estimate 3')).toBeVisible();
        expect(screen.getAllByText(/^Last estimate /)).toHaveLength(1);
      } else expect(screen.queryByText(/^Last estimate /)).toBeNull();
      if (scenario === 'unverified') expect(screen.queryByText('Enrollments revoked')).toBeNull();
      await click('Refresh');
      expect(screen.queryByText(/^Last estimate /)).toBeNull();
    },
  );

  it.each([200, 503])(
    'drops a late preview (%s) when a guardian returns and requests fresh counts',
    async (status) => {
      let reads = 0,
        writes = 0;
      let finish!: (value: Response) => void;
      const pending = new Promise<Response>((resolve) => (finish = resolve));
      const estimate = {
        receiptId: receipt.id,
        enrollments: 2,
        conversions: 0,
        approvedLessons: 3,
      };
      mount(async (url, init) => {
        if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments')) return json({ enrollments: [] });
        if (url.endsWith('/withdrawal-preview')) {
          if (++reads === 2) return pending;
          return json({ ...estimate, enrollments: reads });
        }
        if (init?.method === 'POST') writes++;
        return json({ consent: receipt });
      });
      await open();
      const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
      await click('Check what would change');
      await screen.findByText('Enrollments to revoke');
      const hidden = vi.spyOn(document, 'hidden', 'get');
      try {
        hidden.mockReturnValue(true);
        fireEvent(document, new Event('visibilitychange'));
        expect(screen.queryByText('Enrollments to revoke')).toBeNull();
        await click('Confirm withdrawal');
        await click('Check again');
        hidden.mockReturnValue(false);
        fireEvent(document, new Event('visibilitychange'));
        expect(screen.getByText(/Previous counts were cleared/)).toBeVisible();
        expect([reads, writes]).toEqual([1, 0]);
        await click('Check again');
        fireEvent(window, new Event('pagehide'));
        fireEvent(window, new Event('pageshow'));
        fireEvent(window, new Event('pageshow'));
        expect([reads, writes]).toEqual([2, 0]);
        await click('Check again');
        await screen.findByText('Enrollments to revoke');
        await act(async () => {
          finish(json(estimate, status));
          await pending;
        });
        await userEvent.tab();
        expect(screen.getByText('Enrollments to revoke').nextElementSibling).toHaveTextContent('3');
        expect(screen.queryByText(/^Previously /)).toBeNull();
        expect(screen.queryByText(/Previous counts were cleared/)).toBeNull();
        expect([reads, writes]).toEqual([3, 0]);
        expect(screen.getByRole('button', { name: 'Confirm withdrawal' })).toBeEnabled();
      } finally {
        hidden.mockRestore();
      }
    },
  );

  it('ignores a late preview after cancelling and reopening the prompt', async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    let reads = 0;
    mount(async (url) => {
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      if (url.endsWith('/withdrawal-preview')) {
        reads++;
        return pending;
      }
      return json({ consent: receipt });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Check what would change' }));
    await userEvent.click(screen.getByRole('button', { name: 'Checking linked work…' }));
    expect(reads).toBe(1);
    expect(screen.getByRole('button', { name: 'Confirm withdrawal' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw consent' }));
    finish(json({ receiptId: receipt.id, enrollments: 1, conversions: 9, approvedLessons: 2 }));
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Check what would change' })).toBeVisible();
    expect(screen.queryByText('Approved lessons to hide')).toBeNull();
  });

  it('sends only the confirmed scoped withdrawal and reloads enrollment states', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (init?.method === 'POST') {
        expect(url).toBe(target + '/revoke?include=changes');
        expect(init.headers).toMatchObject({
          'x-family-id': 'family',
          'x-guardian-id': 'guardian',
        });
        expect(init.body).toBeUndefined();
        writes++;
        return json({ consent: { ...receipt, revokedAt: withdrawnAt } });
      }
      if (url.endsWith('/enrollments'))
        return json({ enrollments: [{ id: 'linked', status: writes ? 'revoked' : 'active' }] });
      return json({ consent: receipt });
    });
    await open();
    expect(
      screen.getByRole('group', { name: 'Withdraw consent for receipt ' + receipt.id + '?' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Withdraw consent' })).toHaveFocus();
    expect(writes).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw consent' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByText('Revoked')).toBeVisible();
    expect(screen.getByText(withdrawnAt)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Withdraw consent' })).toBeNull();
    expect(writes).toBe(1);
  });

  it.each([
    null,
    { enrollmentsRevoked: 2 },
    { enrollmentsRevoked: 0, conversionsCancelled: -1 },
    { enrollmentsRevoked: 0.5, conversionsCancelled: 2 },
    { enrollmentsRevoked: 0, conversionsCancelled: 2, jobId: 'unexpected' },
  ])('keeps the receipt without presenting unverified changes (%j)', async (changes) => {
    mount(async (url, init) => {
      if (init?.method === 'POST')
        return json({ consent: { ...receipt, revokedAt: withdrawnAt }, changes });
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      return json({ consent: receipt });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByText(withdrawnAt)).toBeVisible();
    expect(screen.queryByText('Changes made by this request')).toBeNull();
    expect(screen.queryByText('unexpected')).toBeNull();
  });

  it('retains confirmed zero counts after a failed follow-up read and drops them on refresh', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (init?.method === 'POST') {
        writes++;
        return json({
          consent: { ...receipt, revokedAt: withdrawnAt },
          changes: { enrollmentsRevoked: 0, conversionsCancelled: 0 },
        });
      }
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return writes ? json({}, 503) : json({ enrollments: [] });
      return json({ consent: { ...receipt, revokedAt: writes ? withdrawnAt : null } });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Consent was withdrawn');
    expect(screen.getByText('Conversions cancelled').nextElementSibling).toHaveTextContent('0');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(screen.queryByText('Changes made by this request')).toBeNull();
    expect(writes).toBe(1);
  });

  it.each([201, 202, 206])('does not confirm a withdrawal from HTTP %i', async (status) => {
    let writes = 0;
    mount(async (url, init) => {
      if (init?.method === 'POST') {
        writes++;
        return json(
          {
            consent: { ...receipt, revokedAt: withdrawnAt },
            changes: { enrollmentsRevoked: 1, conversionsCancelled: 2 },
          },
          status,
        );
      }
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      return json({ consent: { ...receipt, revokedAt: writes ? withdrawnAt : null } });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
    expect(screen.queryByText('Withdrawn')).toBeNull();
    expect(screen.queryByText('Changes made by this request')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Withdrawn')).toBeVisible();
    expect(screen.queryByText('Changes made by this request')).toBeNull();
    expect(writes).toBe(1);
  });

  it('recovers a committed withdrawal after a lost response by reading the receipt', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (init?.method === 'POST') {
        writes++;
        throw Error('lost response');
      }
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      return json({ consent: { ...receipt, revokedAt: writes ? withdrawnAt : null } });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
    expect(screen.queryByText('Active')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Withdrawn')).toBeVisible();
    expect(writes).toBe(1);
  });

  it('allows a fresh confirmation after a read establishes the receipt is still active', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (init?.method === 'POST') {
        if (++writes === 1) throw Error('request lost before delivery');
        return json({ consent: { ...receipt, revokedAt: withdrawnAt } });
      }
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      return json({ consent: receipt });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Withdraw consent' }));
    expect(writes).toBe(1);
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByText('Withdrawn')).toBeVisible();
    expect(writes).toBe(2);
  });

  it.each([
    { grantedAt: '2026-01-01T00:00:00.000001Z' },
    { policyVersion: 'another' },
    { scopes: ['voice_enrollment'] },
    { scopes: ['guardian_preview', 'guardian_preview'] },
    { revokedAt: '2026-01-01T08:59:59.999999+09:00' },
  ])('leaves a mismatched withdrawal unconfirmed for %j', async (mismatch) => {
    let writes = 0;
    mount(async (url, init) => {
      if (init?.method === 'POST') {
        writes++;
        return json({ consent: { ...receipt, revokedAt: withdrawnAt, ...mismatch } });
      }
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      return json({ consent: receipt });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
    expect(screen.queryByRole('button', { name: 'Confirm withdrawal' })).toBeNull();
    expect(writes).toBe(1);
  });

  it('accepts equivalent grant offsets and reordered scopes after withdrawal', async () => {
    const owned = { ...receipt, scopes: ['guardian_preview', 'face_enrollment'] };
    mount(async (url, init) => {
      if (init?.method === 'POST')
        return json({
          consent: {
            ...owned,
            grantedAt: '2026-01-01T09:00:00+09:00',
            scopes: [...owned.scopes].reverse(),
            revokedAt: withdrawnAt,
          },
        });
      if (url.includes('?')) return json({ consents: [owned], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      return json({ consent: owned });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByText('Withdrawn')).toBeVisible();
  });

  it('refuses a date-only withdrawal time on confirmation and on the subsequent refresh', async () => {
    let sent = false;
    mount(async (url, init) => {
      if (init?.method === 'POST') sent = true;
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      return json({ consent: { ...receipt, revokedAt: sent ? '2026-03-02' : null } });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid_receipt_details');
    expect(screen.queryByText('Withdrawn')).toBeNull();
  });

  it('keeps a confirmed receipt when the linked-status refresh fails', async () => {
    let withdrawn = false;
    mount(async (url, init) => {
      if (init?.method === 'POST') {
        withdrawn = true;
        return json({ consent: { ...receipt, revokedAt: withdrawnAt } });
      }
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments'))
        return withdrawn ? json({}, 503) : json({ enrollments: [] });
      return json({ consent: receipt });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Consent was withdrawn');
    expect(screen.getByText(withdrawnAt)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Withdraw consent' })).toBeNull();
  });

  it.each([
    { guardianId: 'other' },
    { id: 'other' },
    { revokedAt: null },
    { revokedAt: 'invalid' },
  ])('rejects an unverified withdrawal receipt (%j)', async (overrides) => {
    mount(async (url, init) => {
      if (init?.method === 'POST')
        return json({ consent: { ...receipt, revokedAt: withdrawnAt, ...overrides } });
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [] });
      return json({ consent: receipt });
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
    expect(screen.queryByText('Withdrawn')).toBeNull();
  });
});

describe('granting explicit demo consent', () => {
  const policy = {
    synthetic: true,
    version: 'test-policy-2',
    scopes: {
      voice_enrollment: 'Test voice wording.',
      face_enrollment: 'Test face wording.',
      guardian_preview: 'Test preview wording.',
      inference_on_family_content: 'Test conversion wording.',
    },
  };
  const open = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'New demo consent' }));
  };
  const preview = () => screen.getByRole('checkbox', { name: /Guardian preview/ });
  const affirm = () => screen.getByRole('checkbox', { name: /I agree to the selected purposes/ });
  const send = () => screen.getByRole('button', { name: 'Record my demo consent' });

  const leave = () => fireEvent(window, new Event('pagehide'));
  const restore = () => fireEvent(window, new Event('pageshow'));

  it.each([false, true])(
    'requires a fresh choice on return even for unchanged wording (changed %s)',
    async (changed) => {
      let reads = 0;
      const posts: unknown[] = [];
      mount(async (url, init) => {
        if (url.endsWith('/consent-policy')) {
          reads++;
          return json({ ...policy, version: changed && reads > 1 ? 'new-policy' : policy.version });
        }
        if (init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return json(
            { consent: { ...receipt, policyVersion: changed ? 'new-policy' : policy.version } },
            201,
          );
        }
        return json({ consents: [], nextCursor: null });
      });
      await open();
      await userEvent.click(preview());
      await userEvent.click(affirm());
      expect(send()).toBeEnabled();
      leave();
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByText(policy.version)).toBeNull();
      restore();
      restore();
      await screen.findByText(changed ? 'new-policy' : policy.version);
      expect(reads).toBe(2);
      expect(screen.getByText(/Review the current policy again/)).toBeVisible();
      expect(preview()).not.toBeChecked();
      expect(affirm()).not.toBeChecked();
      expect(send()).toBeDisabled();
      expect(posts).toEqual([]);
      await userEvent.click(preview());
      expect(send()).toBeDisabled();
      await userEvent.click(affirm());
      await userEvent.click(send());
      await screen.findByRole('button', { name: 'Open receipt details' });
      leave();
      restore();
      expect(screen.getByRole('button', { name: 'Open receipt details' })).toBeEnabled();
      expect(reads).toBe(2);
      expect(posts).toEqual([
        {
          scopes: ['guardian_preview'],
          affirmed: true,
          policyVersion: changed ? 'new-policy' : policy.version,
        },
      ]);
    },
  );

  it('waits for a visible tab before fetching once and clearing the Japanese selection', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get');
    let reads = 0;
    try {
      mount(async (url) => {
        if (url.endsWith('/consent-policy')) {
          reads++;
          return json(policy);
        }
        return json({ consents: [], nextCursor: null });
      }, 'ja');
      await userEvent.click(await screen.findByRole('button', { name: 'デモ用の同意を新規作成' }));
      const option = () => screen.getByRole('checkbox', { name: /保護者によるプレビュー/ });
      await userEvent.click(option());
      expect(option()).toBeChecked();
      hidden.mockReturnValue(true);
      fireEvent(document, new Event('visibilitychange'));
      leave();
      restore();
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(reads).toBe(1);
      hidden.mockReturnValue(false);
      fireEvent(document, new Event('visibilitychange'));
      fireEvent(document, new Event('visibilitychange'));
      expect(await screen.findByText(/現在のポリシーをもう一度/)).toBeVisible();
      expect(reads).toBe(2);
      expect(option()).not.toBeChecked();
      expect(screen.getByRole('button', { name: 'デモ用の同意を記録' })).toBeDisabled();
    } finally {
      hidden.mockRestore();
    }
  });

  it('ignores late policy replies and keeps the form closed if the latest read fails', async () => {
    let reads = 0;
    let resolve!: (r: Response) => void;
    const stale = new Promise<Response>((done) => {
      resolve = done;
    });
    mount(async (url) => {
      if (url.endsWith('/consent-policy')) {
        reads++;
        if (reads === 1) return stale;
        if (reads === 2) return json({ error: 'unavailable' }, 503);
        return json({ ...policy, version: 'current-policy' });
      }
      return json({ consents: [], nextCursor: null });
    });
    await open();
    leave();
    restore();
    await screen.findByRole('alert');
    await act(async () => {
      resolve(json(policy));
    });
    expect(screen.queryByText(policy.version)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    leave();
    restore();
    expect(await screen.findByText('current-policy')).toBeVisible();
    expect(preview()).not.toBeChecked();
  });

  it('keeps a pending send locked across a tab change and offers only the same retry', async () => {
    let reads = 0;
    let complete!: (r: Response) => void;
    const pending = new Promise<Response>((done) => {
      complete = done;
    });
    const posts: unknown[] = [];
    mount(async (url, init) => {
      if (url.endsWith('/consent-policy')) {
        reads++;
        return json(policy);
      }
      if (init?.method === 'POST') {
        posts.push([new Headers(init.headers).get('Idempotency-Key'), init.body]);
        return posts.length === 1
          ? pending
          : json({ consent: { ...receipt, policyVersion: policy.version } });
      }
      return json({ consents: [], nextCursor: null });
    });
    await open();
    await userEvent.click(preview());
    await userEvent.click(affirm());
    await userEvent.click(send());
    leave();
    restore();
    expect(send()).toBeDisabled();
    expect(preview()).toBeDisabled();
    leave();
    await act(async () => {
      complete(json({ error: 'unavailable' }, 503));
    });
    restore();
    expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
    expect(posts).toHaveLength(1);
    expect(reads).toBe(1);
    await userEvent.click(screen.getByRole('button', { name: 'Retry this selection' }));
    await screen.findByRole('button', { name: 'Open receipt details' });
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
  });

  it.each([false, true])(
    'restores the filtered page only before a grant attempt (submitted %s)',
    async (submit) => {
      const withdrawn = { ...receipt, revokedAt: '2026-02-01T00:00:00Z' };
      const older = { ...withdrawn, id: 'older-withdrawn', grantedAt: '2025-12-31T23:59:59Z' };
      let writes = 0;
      mount(async (url, init) => {
        if (url.endsWith('/consent-policy')) return json(policy);
        if (init?.method === 'POST') {
          writes++;
          throw new Error('lost response');
        }
        const params = new URL(url, 'http://localhost').searchParams;
        if (params.get('status') !== 'withdrawn')
          return json({ consents: [receipt], nextCursor: null });
        if (params.get('cursor') === withdrawn.id)
          return json({ consents: [older], nextCursor: null });
        return json({ consents: [withdrawn], nextCursor: withdrawn.id });
      });
      const filter = () => screen.getByRole('combobox', { name: 'Receipt status' });
      await userEvent.selectOptions(filter(), 'withdrawn');
      await userEvent.click(await screen.findByRole('button', { name: 'Older receipts' }));
      await screen.findByRole('button', { name: older.id });
      await open();
      await screen.findByText(policy.version);
      await userEvent.click(preview());
      if (submit) {
        await userEvent.click(affirm());
        await userEvent.click(send());
        expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
      }
      await userEvent.click(screen.getByRole('button', { name: 'Back to receipts' }));
      expect(
        await screen.findByRole('button', { name: submit ? receipt.id : older.id }),
      ).toBeVisible();
      expect(filter()).toHaveValue(submit ? '' : 'withdrawn');
      expect(filter()).toHaveFocus();
      expect(writes).toBe(submit ? 1 : 0);
    },
  );

  it('shows service wording, requires a fresh affirmation after edits and opens the owned receipt', async () => {
    let writes = 0;
    const record = {
      ...receipt,
      policyVersion: policy.version,
      scopes: ['voice_enrollment', 'guardian_preview'],
    };
    mount(async (url, init) => {
      if (url.endsWith('/consent-policy')) return json(policy);
      if (init?.method === 'POST') {
        expect(url).toBe('/api/v1/consents');
        expect(init.headers).toMatchObject({
          'x-family-id': 'family',
          'x-guardian-id': 'guardian',
          'Content-Type': 'application/json',
          'Idempotency-Key': expect.any(String),
        });
        expect(JSON.parse(String(init.body))).toEqual({
          policyVersion: policy.version,
          affirmed: true,
          scopes: ['guardian_preview', 'voice_enrollment'],
        });
        writes++;
        return json({ consent: record }, 201);
      }
      if (url.includes('?')) return json({ consents: [], nextCursor: null });
      return url.endsWith('/enrollments') ? json({ enrollments: [] }) : json({ consent: record });
    });
    await open();
    expect(await screen.findByText(policy.version)).toBeVisible();
    expect(preview()).not.toBeChecked();
    expect(affirm()).toBeDisabled();
    expect(send()).toBeDisabled();
    await userEvent.click(preview());
    await userEvent.click(affirm());
    await userEvent.click(screen.getByRole('checkbox', { name: /Voice enrollment/ }));
    expect(affirm()).not.toBeChecked();
    expect(send()).toBeDisabled();
    expect(writes).toBe(0);
    await userEvent.click(affirm());
    await userEvent.click(send());
    await userEvent.click(await screen.findByRole('button', { name: 'Open receipt details' }));
    expect(await screen.findByText('No enrollments use this receipt.')).toBeVisible();
    expect(writes).toBe(1);
  });

  it.each([408, 429])(
    'recovers a lost grant response after temporary HTTP %i with the original selection and key',
    async (status) => {
      const posts: { key: string | null; body: BodyInit | null | undefined }[] = [];
      mount(async (url, init) => {
        if (url.endsWith('/consent-policy')) return json(policy);
        if (init?.method === 'POST') {
          posts.push({ key: new Headers(init.headers).get('Idempotency-Key'), body: init.body });
          if (posts.length === 1) throw Error('lost response after commit');
          if (posts.length === 2) return json({ error: 'retry_later' }, status);
          return json({
            consent: {
              ...receipt,
              policyVersion: policy.version,
              revokedAt: '2026-02-02T00:00:00Z',
            },
          });
        }
        return json({ consents: [], nextCursor: null });
      });
      await open();
      await userEvent.click(preview());
      await userEvent.click(affirm());
      await userEvent.click(send());
      expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
      expect(preview()).toBeDisabled();
      expect(affirm()).toBeDisabled();
      await userEvent.click(screen.getByRole('button', { name: 'Retry this selection' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Retry this selection' }));
      expect(await screen.findByRole('status')).toHaveTextContent('Withdrawn');
      expect(posts).toHaveLength(3);
      expect(posts[0]?.key).toBeTruthy();
      expect(posts[0]).toEqual(posts[1]);
      expect(posts[1]).toEqual(posts[2]);
    },
  );

  it('requires fresh review after the service refuses an outdated policy', async () => {
    let reads = 0;
    mount(async (url, init) => {
      if (url.endsWith('/consent-policy')) return json({ ...policy, version: String(++reads) });
      if (init?.method === 'POST') return json({ error: 'invalid_grant' }, 400);
      return json({ consents: [], nextCursor: null });
    });
    await open();
    await userEvent.click(preview());
    await userEvent.click(affirm());
    await userEvent.click(send());
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry this selection' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reload consent policy' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Back to receipts' }));
    await open();
    expect(await screen.findByText('2')).toBeVisible();
    expect(preview()).not.toBeChecked();
    expect(affirm()).not.toBeChecked();
  });

  it.each([201, 202, 206, 503])(
    'allows an explicit policy read after HTTP %i without sending a grant',
    async (status) => {
      let reads = 0;
      let posts = 0;
      mount(async (url, init) => {
        if (init?.method === 'POST') posts++;
        if (url.endsWith('/consent-policy'))
          return ++reads === 1 ? json(policy, status) : json({ ...policy, version: 'new-version' });
        return json({ consents: [], nextCursor: null });
      });
      await open();
      await screen.findByRole('alert');
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByText(policy.version)).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Reload consent policy' }));
      expect(await screen.findByText('new-version')).toBeVisible();
      expect(preview()).not.toBeChecked();
      expect(affirm()).toBeDisabled();
      expect(send()).toBeDisabled();
      expect([reads, posts]).toEqual([2, 0]);
    },
  );

  it('ignores an unfinished policy retry when the page has since returned', async () => {
    let reads = 0;
    let resolve!: (response: Response) => void;
    const delayed = new Promise<Response>((done) => {
      resolve = done;
    });
    mount(async (url) => {
      if (!url.endsWith('/consent-policy')) return json({ consents: [], nextCursor: null });
      reads++;
      if (reads === 1) return json(policy, 206);
      if (reads === 2) return delayed;
      return json({ ...policy, version: 'latest' });
    });
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Reload consent policy' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    leave();
    restore();
    await screen.findByText('latest');
    await act(async () => resolve(json(policy)));
    expect(screen.queryByText(policy.version)).toBeNull();
    expect(screen.getByText('latest')).toBeVisible();
    expect(reads).toBe(3);
  });

  it.each([201, 202, 206])(
    'keeps a disputed HTTP %i receipt unconfirmed until the same grant is recovered',
    async (status) => {
      const writes: { body: BodyInit | null | undefined; key: string | null }[] = [];
      mount(async (url, init) => {
        if (url.endsWith('/consent-policy')) return json(policy);
        if (init?.method !== 'POST') return json({ consents: [], nextCursor: null });
        writes.push({ body: init.body, key: new Headers(init.headers).get('Idempotency-Key') });
        const confirmed = { ...receipt, policyVersion: policy.version };
        if (writes.length === 1)
          return json(
            {
              consent: { ...confirmed, revokedAt: status === 201 ? '2026-02-01T00:00:00Z' : null },
            },
            status,
          );
        return json({ consent: confirmed }, 200);
      });
      await open();
      await userEvent.click(preview());
      await userEvent.click(affirm());
      await userEvent.click(send());
      expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
      expect(screen.queryByRole('button', { name: 'Open receipt details' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reload consent policy' })).toBeNull();
      expect(writes).toHaveLength(1);
      await userEvent.click(screen.getByRole('button', { name: 'Retry this selection' }));
      await screen.findByRole('button', { name: 'Open receipt details' });
      expect(writes).toHaveLength(2);
      expect(writes[0]?.key).toBeTruthy();
      expect(writes[0]).toEqual(writes[1]);
    },
  );

  it('refuses an incomplete or non-synthetic policy', async () => {
    let value: unknown = { ...policy, synthetic: false };
    mount(async (url) =>
      url.endsWith('/consent-policy') ? json(value) : json({ consents: [], nextCursor: null }),
    );
    await open();
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Back to receipts' }));
    value = { ...policy, scopes: { ...policy.scopes, voice_enrollment: ' ' } };
    await open();
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it.each([
    { guardianId: 'different' },
    { familyId: 'another' },
    { scopes: ['face_enrollment'] },
    { policyVersion: 'stale' },
    { id: ' ' },
    { grantedAt: '2026-01-02' },
  ])('withholds confirmation for a mismatched grant receipt %j', async (change) => {
    mount(async (url, init) =>
      url.endsWith('/consent-policy')
        ? json(policy)
        : init?.method === 'POST'
          ? json({ consent: { ...receipt, policyVersion: policy.version, ...change } }, 201)
          : json({ consents: [], nextCursor: null }),
    );
    await open();
    await userEvent.click(preview());
    await userEvent.click(affirm());
    await userEvent.click(send());
    expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
    expect(screen.queryByRole('button', { name: 'Open receipt details' })).toBeNull();
  });
});

describe('starting a pending enrollment from its consent receipt', () => {
  const eligible = { ...receipt, scopes: ['voice_enrollment', 'face_enrollment'] };
  const item = {
    id: 'enrollment-1',
    modality: 'voice_and_face',
    status: 'pending',
    createdAt: '2026-01-01T01:00:00Z',
    revokedAt: null,
    deletedAt: null,
  };
  const target = '/api/v1/consents/' + encodeURIComponent(receipt.id);
  async function selectReceipt() {
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    await screen.findByRole('heading', { name: 'Linked enrollments' });
  }
  it.each([
    receipt,
    { ...eligible, scopes: ['face_enrollment'] },
    { ...eligible, revokedAt: item.createdAt },
  ])('offers no enrollment start for a withdrawn or insufficient receipt', async (scoped) => {
    mount(async (url) =>
      url.includes('?')
        ? json({ consents: [scoped], nextCursor: null })
        : url.endsWith('/enrollments')
          ? json({ enrollments: [] })
          : json({ consent: scoped }),
    );
    await selectReceipt();
    expect(screen.queryByRole('button', { name: 'Start demo enrollment' })).toBeNull();
  });

  it.each([
    { policyVersion: 'revised' },
    {
      policyVersion: 'revised',
      grantedAt: '2026-01-01T09:00:00+09:00',
      scopes: ['face_enrollment', 'voice_enrollment'],
    },
    { grantedAt: '2026-01-01T00:00:00.000001Z' },
    { scopes: [...eligible.scopes, 'guardian_preview'] },
    { scopes: ['voice_enrollment'] },
  ])('shows the new grant without confirming the original enrollment for %j', async (change) => {
    let writes = 0;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [eligible], nextCursor: null });
      if (init?.method === 'POST') {
        writes++;
        return json({ enrollment: item }, 201);
      }
      if (url.endsWith(target))
        return json({ consent: writes ? { ...eligible, ...change } : eligible });
      return json({ enrollments: writes ? [item] : [] });
    });
    await selectReceipt();
    await userEvent.click(screen.getByRole('button', { name: 'Start demo enrollment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create pending enrollment' }));
    const warning = await screen.findByText(/The consent details changed after/);
    expect(warning).toHaveFocus();
    if ('policyVersion' in change) {
      expect(warning).toHaveTextContent('Previous policy version · demo-only');
      expect(warning).not.toHaveTextContent(/Previous grant time|purposes/i);
    } else if ('grantedAt' in change) {
      expect(warning).toHaveTextContent('Previous grant time · 2026-01-01T00:00:00Z');
    } else if (change.scopes.includes('guardian_preview')) {
      expect(warning).toHaveTextContent('Newly listed purposes · Guardian preview');
    } else expect(warning).toHaveTextContent('Purposes no longer listed · Face enrollment');
    expect(screen.queryByText(/Enrollment linked/)).toBeNull();
    expect(
      screen.queryByRole('button', {
        name: /Start demo enrollment|Activate sample enrollment|Retry the same/,
      }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Revoke enrollment enrollment-1' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete enrollment enrollment-1' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('enrollment-1')).toBeVisible();
    expect(screen.queryByText(/The consent details changed after/)).toBeNull();
    if ('policyVersion' in change)
      expect(screen.getByRole('button', { name: 'Start demo enrollment' })).toBeEnabled();
    expect(writes).toBe(1);
  });

  it('retires an unsent confirmation on departure and checks the receipt before another start', async () => {
    let departed = false,
      posts = 0,
      reads = 0;
    mount(async (url, init) => {
      if (init?.method === 'POST') posts++;
      if (url.includes('?')) return json({ consents: [eligible], nextCursor: null });
      if (url.endsWith(target)) {
        reads++;
        return json({ consent: departed ? { ...eligible, revokedAt: item.createdAt } : eligible });
      }
      return json({ enrollments: [] });
    });
    await selectReceipt();
    await userEvent.click(screen.getByRole('button', { name: 'Start demo enrollment' }));
    const submit = screen.getByRole('button', { name: 'Create pending enrollment' });
    departed = true;
    fireEvent(window, new Event('pagehide'));
    fireEvent.click(submit);
    fireEvent(window, new Event('pageshow'));
    expect(screen.queryByRole('button', { name: 'Create pending enrollment' })).toBeNull();
    expect(screen.getByText(/Refresh this receipt/)).toBeVisible();
    expect([reads, posts]).toEqual([1, 0]);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Withdrawn', { exact: true })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start demo enrollment' })).toBeNull();
    expect([reads, posts]).toEqual([2, 0]);
  });
  it.each([
    { createdAt: '2026-01-01T01:00:00.000001Z' },
    { createdAt: null },
    { revokedAt: item.createdAt },
    { status: 'revoked', revokedAt: '2025-12-01T12:30:00Z' },
    { status: 'deleted', deletedAt: item.createdAt, revokedAt: null },
  ])('checks the original enrollment before confirming a linked row %j', async (change) => {
    let writes = 0,
      reads = 0;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [eligible], nextCursor: null });
      if (url.endsWith(target))
        return json({
          consent: writes
            ? {
                ...eligible,
                scopes: [...eligible.scopes].reverse(),
                grantedAt: '2026-01-01T09:00:00+09:00',
              }
            : eligible,
        });
      if (init?.method === 'POST') {
        writes++;
        return json({ enrollment: item }, 201);
      }
      if (!writes) return json({ enrollments: [] });
      reads++;
      return json({
        enrollments: [
          reads === 1
            ? { ...item, ...change }
            : { ...item, createdAt: '2026-01-01T10:00:00+09:00' },
        ],
      });
    });
    await selectReceipt();
    await userEvent.click(screen.getByRole('button', { name: 'Start demo enrollment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create pending enrollment' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('unconfirmed');
    expect(screen.queryByText(/Enrollment linked/)).toBeNull();
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    expect([writes, reads]).toEqual([1, 1]);
    await userEvent.click(screen.getByRole('button', { name: 'Retry the same enrollment' }));
    expect(
      await screen.findByText('Enrollment linked to this receipt: enrollment-1'),
    ).toBeVisible();
    expect([writes, reads]).toEqual([1, 2]);
  });

  it('keeps a submitted enrollment locked through restoration and only retries the same request', async () => {
    const keys: string[] = [];
    let done!: (r: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      done = resolve;
    });
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [eligible], nextCursor: null });
      if (url.endsWith(target)) return json({ consent: eligible });
      if (init?.method === 'POST') {
        keys.push(new Headers(init.headers).get('Idempotency-Key')!);
        return keys.length === 1 ? pending : json({ enrollment: item }, 200);
      }
      return json({ enrollments: keys.length ? [item] : [] });
    });
    await selectReceipt();
    await userEvent.click(screen.getByRole('button', { name: 'Start demo enrollment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create pending enrollment' }));
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();
    await act(async () => done(json({ enrollment: { ...item, deletedAt: item.createdAt } }, 201)));
    const retry = await screen.findByRole('button', { name: 'Retry the same enrollment' });
    fireEvent(window, new Event('pagehide'));
    fireEvent.click(retry);
    expect(keys).toHaveLength(1);
    fireEvent(window, new Event('pageshow'));
    await userEvent.click(retry);
    expect(
      await screen.findByText('Enrollment linked to this receipt: enrollment-1'),
    ).toBeVisible();
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
  });

  it('requires a fresh receipt after a Japanese visibility change', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      mount(
        async (url) =>
          url.includes('?')
            ? json({ consents: [eligible], nextCursor: null })
            : url.endsWith(target)
              ? json({ consent: eligible })
              : json({ enrollments: [] }),
        'ja',
      );
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      await userEvent.click(await screen.findByRole('button', { name: 'デモ登録を開始' }));
      hidden.mockReturnValue(true);
      fireEvent(document, new Event('visibilitychange'));
      hidden.mockReturnValue(false);
      fireEvent(document, new Event('visibilitychange'));
      expect(screen.getByText(/確認前に画面を離れた/)).toBeVisible();
      expect(screen.queryByRole('button', { name: '保留中の登録を作成' })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: '再読み込み' }));
      expect(await screen.findByRole('button', { name: 'デモ登録を開始' })).toBeEnabled();
    } finally {
      hidden.mockRestore();
    }
  });
  it('cancels without writing and retries a lost response with the original key and empty body', async () => {
    const keys: string[] = [];
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [eligible], nextCursor: null });
      if (url.endsWith(target)) return json({ consent: eligible });
      expect(url).toBe(target + '/enrollments');
      if (init?.method === 'POST') {
        expect(init.body).toBeUndefined();
        const k = new Headers(init.headers).get('Idempotency-Key');
        expect(k).toBeTruthy();
        keys.push(k!);
        if (keys.length === 1) throw new Error('response lost after commit');
        if (keys.length === 2) return json({ error: 'slow_down' }, 429);
        if (keys.length === 3) return json({ error: 'unauthorized' }, 401);
        return json({ enrollment: item }, 200);
      }
      return json({ enrollments: keys.length ? [item] : [] });
    });
    await selectReceipt();
    const button = (name: string) => screen.getByRole('button', { name });
    await userEvent.click(button('Start demo enrollment'));
    await userEvent.click(button('Cancel'));
    expect(keys).toHaveLength(0);
    await userEvent.click(button('Start demo enrollment'));
    await userEvent.click(button('Create pending enrollment'));
    for (let n = 0; n < 3; n++)
      await userEvent.click(
        await screen.findByRole('button', { name: 'Retry the same enrollment' }),
      );
    expect(
      await screen.findByText('Enrollment linked to this receipt: enrollment-1'),
    ).toBeVisible();
    expect(screen.getByText('Pending', { exact: true })).toBeVisible();
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(1);
  });
  it('reports a definite first refusal and refreshes the withdrawn receipt', async () => {
    let refused = false;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [eligible], nextCursor: null });
      if (init?.method === 'POST') {
        refused = true;
        return json({ error: 'consent_revoked' }, 409);
      }
      if (url.endsWith(target))
        return json({ consent: refused ? { ...eligible, revokedAt: item.createdAt } : eligible });
      return json({ enrollments: [] });
    });
    await selectReceipt();
    await userEvent.click(screen.getByRole('button', { name: 'Start demo enrollment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create pending enrollment' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry the same enrollment' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Withdrawn', { exact: true })).toBeVisible();
  });
  it('retries the scoped read alone after a confirmed write and reflects a later withdrawal', async () => {
    let writes = 0,
      reads = 0;
    const ended = { ...eligible, revokedAt: item.createdAt };
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [eligible], nextCursor: null });
      if (url.endsWith(target)) return json({ consent: writes ? ended : eligible });
      if (init?.method === 'POST') {
        writes++;
        return json({ enrollment: item }, 201);
      }
      if (!writes) return json({ enrollments: [] });
      reads++;
      return json({
        enrollments:
          reads === 1
            ? [{ ...item, id: 'unrelated' }]
            : [{ ...item, status: 'revoked', revokedAt: item.createdAt }],
      });
    });
    await selectReceipt();
    await userEvent.click(screen.getByRole('button', { name: 'Start demo enrollment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create pending enrollment' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('unconfirmed');
    expect(screen.queryByText('unrelated')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Retry the same enrollment' }));
    expect(await screen.findByText('Withdrawn', { exact: true })).toBeVisible();
    expect(screen.getByText('Revoked', { exact: true })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start demo enrollment' })).toBeNull();
    expect(writes).toBe(1);
  });
});

describe('linked confirmation freshness', () => {
  const current = { ...receipt, scopes: ['face_enrollment'] };
  const pending = {
    id: 'sample',
    status: 'pending',
    createdAt: receipt.grantedAt,
    modality: 'face',
    revokedAt: null,
    deletedAt: null,
  };
  function setup(locale: 'en' | 'ja' = 'en', post?: () => Promise<Response>) {
    const calls = { writes: 0, reads: 0 };
    mount(async (url, init) => {
      if (init?.method === 'POST') {
        calls.writes++;
        if (post) return post();
        return json({ error: 'unexpected' }, 409);
      }
      calls.reads++;
      if (url.includes('?')) return json({ consents: [current], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: [pending] });
      return json({ consent: current });
    }, locale);
    return calls;
  }
  async function begin(name: string) {
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    await userEvent.click(await screen.findByRole('button', { name }));
  }
  it.each([
    ['Activate sample enrollment sample', 'Confirm sample activation'],
    ['Revoke enrollment sample', 'Confirm enrollment revocation'],
    ['Delete enrollment sample', 'Confirm enrollment deletion'],
  ])('requires a fresh receipt for %s after departure', async (name, confirm) => {
    const calls = setup();
    await begin(name);
    const stale = screen.getByRole('button', { name: confirm });
    const reads = calls.reads;
    fireEvent(window, new Event('pagehide'));
    fireEvent.click(stale);
    fireEvent(window, new Event('pageshow'));
    expect(calls).toEqual({ reads, writes: 0 });
    expect(screen.queryByRole('button', { name: confirm })).toBeNull();
    expect(
      screen.getByText(/Refresh this receipt before changing enrollment sample/),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('button', { name })).toBeEnabled();
    expect(calls.reads).toBeGreaterThan(reads);
    expect(calls.writes).toBe(0);
  });
  it('expires on a Japanese tab switch without a page transition', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      const calls = setup('ja');
      await begin('見本で登録 sample を有効化');
      hidden.mockReturnValue(true);
      fireEvent(document, new Event('visibilitychange'));
      hidden.mockReturnValue(false);
      fireEvent(document, new Event('visibilitychange'));
      expect(screen.getByText(/登録 sample の操作を続けるには/)).toBeVisible();
      expect(screen.queryByRole('button', { name: '見本での有効化を確定' })).toBeNull();
      expect(calls.writes).toBe(0);
    } finally {
      hidden.mockRestore();
    }
  });
  it('preserves the uncertain outcome of a request sent before leaving', async () => {
    let finish!: (value: Response) => void;
    const deferred = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const calls = setup('en', () => deferred);
    await begin('Activate sample enrollment sample');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm sample activation' }));
    fireEvent(window, new Event('pagehide'));
    await act(async () => finish(json({ error: 'offline' }, 502)));
    fireEvent(window, new Event('pageshow'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sample activation for sample could not be confirmed',
    );
    expect(screen.queryByText(/You left before confirming/)).toBeNull();
    expect(calls.writes).toBe(1);
  });
  it('keeps a cleanup warning but retires the old retry after leaving', async () => {
    const calls = setup('en', async () => json({ error: 'artifact_cleanup_failed' }, 503));
    await begin('Delete enrollment sample');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm enrollment deletion' }));
    const retry = await screen.findByRole('button', { name: 'Retry cleanup for sample' });
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    fireEvent.click(retry);
    expect(calls.writes).toBe(1);
    expect(screen.queryByRole('button', { name: 'Retry cleanup for sample' })).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /cleanup for sample is incomplete.*Refresh/i,
    );
  });
});

describe('revoke one linked enrollment', () => {
  const target = 'enrollment/選択+%';
  const revokedAt = '2026-11-29T12:10:00Z';
  const enrollment = {
    id: target,
    status: 'pending',
    modality: 'voice_and_face',
    createdAt: receipt.grantedAt,
    revokedAt: null,
    deletedAt: null,
  };
  const sibling = { ...enrollment, id: 'sibling', status: 'active' };
  const revoked = { ...enrollment, status: 'revoked', revokedAt };
  const open = async () => {
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Revoke enrollment ' + target }),
    );
  };
  const confirm = () =>
    userEvent.click(screen.getByRole('button', { name: 'Confirm enrollment revocation' }));

  it.each(['changed', 'equal', 'missing', 'pending', 'failed', 'reload failed', 'Japanese'])(
    'compares only the visible lesson estimate with a confirmed removal (%s)',
    async (scenario) => {
      const ja = scenario === 'Japanese';
      let reads = 0;
      let writes = 0;
      let finish: ((value: Response) => void) | undefined;
      const hidden = scenario === 'missing' ? undefined : scenario === 'equal' ? 0 : 2;
      mount(
        async (url, init) => {
          if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
          if (url.endsWith('/impact')) {
            if (++reads === 2) {
              if (scenario === 'pending')
                return new Promise<Response>((resolve) => {
                  finish = resolve;
                });
              if (scenario === 'failed') return json({}, 503);
            }
            return json({
              enrollmentId: target,
              conversions: 7,
              approvedLessons: reads === 1 ? 4 : 0,
            });
          }
          if (init?.method === 'POST') {
            writes++;
            expect(init.body).toBeUndefined();
            expect(new Headers(init.headers).get('X-Include-Cancelled-Conversions')).toBe('1');
            return json({
              enrollment: revoked,
              approvedLessonsHidden: hidden,
              conversionsCancelled: scenario === 'equal' ? 7 : 1,
            });
          }
          if (url.endsWith('/enrollments')) {
            if (writes && scenario === 'reload failed') return json({}, 503);
            return json({ enrollments: [writes ? revoked : enrollment, sibling] });
          }
          return json({ consent: receipt });
        },
        ja ? 'ja' : 'en',
      );
      const click = async (name: string) =>
        userEvent.click(await screen.findByRole('button', { name }));
      await click(receipt.id);
      await click(ja ? '登録 ' + target + ' を取り消す' : 'Revoke enrollment ' + target);
      await click(ja ? '影響を受けるレッスンを確認' : 'Check affected lessons');
      await click(ja ? 'もう一度確認' : 'Check again');
      await click(ja ? 'この登録の取り消しを確定' : 'Confirm enrollment revocation');
      if (finish)
        await act(async () =>
          finish?.(json({ enrollmentId: target, conversions: 7, approvedLessons: 9 })),
        );
      if (scenario === 'reload failed')
        await screen.findByText(/could not verify the updated enrollment list/);
      else
        await screen.findByRole('button', {
          name: ja ? '登録 sibling を取り消す' : 'Revoke enrollment sibling',
        });
      const status = within(screen.getByText(revokedAt).closest<HTMLElement>('[role="status"]')!);
      expect(
        status.getByText(
          ja
            ? '今回の操作で取り消した変換 (1)'
            : 'Conversions cancelled by this request (' + (scenario === 'equal' ? 7 : 1) + ')',
        ),
      ).toBeVisible();
      if (hidden === undefined) expect(status.queryByText(/Approved lessons removed/)).toBeNull();
      else
        expect(
          status.getByText(
            ja
              ? '家族の一覧から非表示にした承認済み教材 (2)'
              : 'Approved lessons removed from the family list (' + hidden + ')',
          ),
        ).toBeVisible();
      if (ja || scenario === 'changed' || scenario === 'reload failed')
        expect(status.getByText(ja ? '直前の見込みは0件' : 'Last estimate 0')).toBeVisible();
      if (['equal', 'failed', 'pending'].includes(scenario))
        expect(screen.queryByText(/^Last estimate/)).toBeNull();
      else expect(status.getByText(ja ? '直前の見込みは7件' : 'Last estimate 7')).toBeVisible();
      expect([reads, writes]).toEqual([2, 1]);
    },
  );

  it.each(['Revoke', 'Delete'])(
    'checks one enrollment before %s and clears the counts on refresh or cancellation',
    async (action) => {
      const reads: string[] = [];
      let writes = 0;
      let finish!: (response: Response) => void;
      mount(async (url, init) => {
        if (init?.method === 'POST') writes++;
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments')) return json({ enrollments: [enrollment, sibling] });
        if (url.endsWith('/impact')) {
          reads.push(url);
          if (reads.length === 1)
            return json({ enrollmentId: target, conversions: 3, approvedLessons: 0 });
          if (reads.length <= 3)
            return json({ enrollmentId: target, conversions: 3, approvedLessons: 2 });
          if (reads.length === 4)
            return json({ enrollmentId: target, conversions: 0, approvedLessons: 1 });
          if (reads.length === 5)
            return json({ enrollmentId: 'sibling', conversions: 8, approvedLessons: 9 });
          if (reads.length === 6)
            return json({ enrollmentId: target, conversions: 1, approvedLessons: 1 });
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        }
        return json({ consent: receipt });
      });
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      const start = () =>
        userEvent.click(screen.getByRole('button', { name: action + ' enrollment ' + target }));
      await start();
      expect(reads).toEqual([]);
      await userEvent.click(screen.getByRole('button', { name: 'Check affected lessons' }));
      expect(await screen.findByText('Unfinished conversions to cancel')).toBeVisible();
      expect(screen.getByText('Approved lessons to hide')).toBeVisible();
      expect(screen.getAllByRole('definition').map((dd) => dd.textContent)).toEqual(['3', '0']);
      expect(reads).toEqual(['/api/v1/enrollments/' + encodeURIComponent(target) + '/impact']);
      const again = () => userEvent.click(screen.getByRole('button', { name: 'Check again' }));
      const previous = () => screen.queryAllByText(/^Previously /).map((el) => el.textContent);
      await again();
      expect(previous()).toEqual(['Previously 0']);
      await again();
      expect(previous()).toEqual([]);
      expect(screen.getByText(/Both counts are unchanged/)).toBeVisible();
      await again();
      expect(screen.queryByText(/Both counts are unchanged/)).toBeNull();
      expect(previous()).toEqual(['Previously 3', 'Previously 2']);
      await again();
      expect(await screen.findByText(/counts could not be verified/)).toBeVisible();
      expect(screen.queryByText('Approved lessons to hide')).toBeNull();
      expect(previous()).toEqual([]);
      await again();
      expect(screen.getAllByRole('definition').map((dd) => dd.textContent)).toEqual(['1', '1']);
      expect(previous()).toEqual([]);
      await again();
      expect(screen.queryByText('Approved lessons to hide')).toBeNull();
      expect(screen.getByRole('button', { name: /Confirm enrollment/ })).toBeEnabled();
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await start();
      await act(async () =>
        finish(json({ enrollmentId: target, conversions: 2, approvedLessons: 4 })),
      );
      expect(screen.getByRole('button', { name: 'Check affected lessons' })).toBeVisible();
      expect(screen.queryByText('Approved lessons to hide')).toBeNull();
      expect(writes).toBe(0);
    },
  );

  it('cancels without writing, confirms the selected ID, and leaves its sibling available', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (init?.method === 'POST') {
        expect(url).toBe('/api/v1/enrollments/' + encodeURIComponent(target) + '/revoke');
        expect(init.body).toBeUndefined();
        expect(init.headers).toMatchObject({
          'x-family-id': 'family',
          'x-guardian-id': 'guardian',
        });
        writes++;
        expect(init.headers).toMatchObject({ 'X-Include-Hidden-Lessons': '1' });
        // The response and subsequent list may use different UTC offsets.
        return json({
          enrollment: { ...revoked, createdAt: '2026-01-01T09:00:00.000000+09:00' },
          approvedLessonsHidden: 2,
        });
      }
      if (url.endsWith('/enrollments'))
        return json({ enrollments: [writes ? revoked : enrollment, sibling] });
      return json({ consent: receipt });
    });
    await open();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(writes).toBe(0);
    expect(screen.getByRole('button', { name: 'Revoke enrollment ' + target })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Revoke enrollment ' + target }));
    await confirm();
    expect((await screen.findByText(revokedAt)).closest('[role="status"]')).toHaveFocus();
    expect(await screen.findByRole('button', { name: 'Revoke enrollment sibling' })).toBeVisible();
    expect(screen.getByText('Approved lessons removed from the family list (2)')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Revoke enrollment ' + target })).toBeNull();
    expect(screen.getByRole('button', { name: 'Withdraw consent' })).toBeVisible();
    expect(writes).toBe(1);
  });

  it.each([null, '2026-11-29', '2026-11-29T12:10:00.000001Z'])(
    'keeps a confirmed revocation separate from a conflicting reload time %s',
    async (time) => {
      let writes = 0;
      mount(async (url, init) => {
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (init?.method === 'POST') {
          writes++;
          return json({ enrollment: revoked });
        }
        if (url.endsWith('/enrollments'))
          return json({
            enrollments: [writes ? { ...revoked, revokedAt: time } : enrollment, sibling],
          });
        return json({ consent: receipt });
      });
      await open();
      await confirm();
      expect(await screen.findByText(/could not verify the updated enrollment list/)).toBeVisible();
      expect(screen.getByText(revokedAt)).toBeVisible();
      expect(screen.queryByText('sibling')).toBeNull();
      expect(writes).toBe(1);
    },
  );

  it('keeps the confirmed time when the follow-up read fails, then refreshes without a repeat write', async () => {
    let writes = 0;
    let failRead = true;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (init?.method === 'POST') {
        writes++;
        return json({ enrollment: revoked, approvedLessonsHidden: 0 });
      }
      if (url.endsWith('/enrollments')) {
        if (writes && failRead) return json({ error: 'temporarily_unavailable' }, 503);
        return json({ enrollments: [writes ? revoked : enrollment, sibling] });
      }
      return json({ consent: receipt });
    });
    await open();
    await confirm();
    expect((await screen.findByText(revokedAt)).closest('[role="status"]')).toHaveFocus();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      await screen.findByText('Approved lessons removed from the family list (0)'),
    ).toBeVisible();
    failRead = false;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('button', { name: 'Revoke enrollment sibling' })).toBeVisible();
    expect(writes).toBe(1);
  });

  it.each(['lost response', 'wrong id', 'invalid timestamp', 'wrong status', 'already deleted'])(
    'uses a scoped read to settle a %s without sending another mutation',
    async (failure) => {
      let writes = 0;
      mount(async (url, init) => {
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (init?.method === 'POST') {
          writes++;
          if (failure === 'lost response') throw new TypeError('connection lost');
          const invalid =
            failure === 'wrong id'
              ? { id: sibling.id }
              : failure === 'invalid timestamp'
                ? { revokedAt: 'unknown' }
                : failure === 'wrong status'
                  ? { status: 'active' }
                  : { deletedAt: revokedAt };
          return json({ enrollment: { ...revoked, ...invalid } });
        }
        if (url.endsWith('/enrollments'))
          return json({ enrollments: [writes ? revoked : enrollment, sibling] });
        return json({ consent: receipt });
      });
      await open();
      await confirm();
      expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
      expect(screen.queryByText(revokedAt)).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(
        await screen.findByRole('button', { name: 'Revoke enrollment sibling' }),
      ).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Revoke enrollment ' + target })).toBeNull();
      expect(writes).toBe(1);
    },
  );
});

describe('delete a linked enrollment', () => {
  const id = 'selected/登録+%';
  const deletedAt = '2026-11-29T16:00:00Z';
  const deleted = { id, status: 'deleted', deletedAt };
  const sibling = { id: 'sibling', status: 'pending' };
  const remove = () => screen.findByRole('button', { name: 'Delete enrollment ' + id });
  const confirm = () =>
    userEvent.click(screen.getByRole('button', { name: 'Confirm enrollment deletion' }));
  async function open() {
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    await userEvent.click(await remove());
  }

  it.each([
    ['2026-11-30T01:00:00.0000010+09:00', true],
    ['2026-11-30T01:00:00.0000020+09:00', false],
  ] as const)(
    'matches a confirmed deletion against %s at full precision',
    async (time, matches) => {
      const confirmed = '2026-11-29T16:00:00.000001Z';
      let writes = 0;
      let refreshed = false;
      mount(async (url, init) => {
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (init?.method === 'POST') {
          writes++;
          return json({ enrollment: { ...deleted, deletedAt: confirmed } });
        }
        if (url.endsWith('/enrollments')) {
          const item = writes
            ? { ...deleted, deletedAt: refreshed ? confirmed : time }
            : { id, status: 'pending' };
          return json({ enrollments: [item, sibling] });
        }
        return json({ consent: receipt });
      });
      await open();
      await confirm();
      if (matches) {
        expect(await screen.findByText('sibling')).toBeVisible();
        expect(screen.queryByText(/could not verify the updated enrollment list/)).toBeNull();
      } else {
        expect(
          await screen.findByText(/could not verify the updated enrollment list/),
        ).toBeVisible();
        expect(screen.queryByText('sibling')).toBeNull();
        expect(screen.queryByText(time)).toBeNull();
        expect(screen.getByText(confirmed)).toBeVisible();
        refreshed = true;
        await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
        expect(await screen.findByText('sibling')).toBeVisible();
      }
      expect(writes).toBe(1);
    },
  );

  it('filters locally and keeps the selection through a separate deletion', async () => {
    const withdrawn = { ...receipt, revokedAt: receipt.grantedAt };
    let writes = 0;
    let reads = 0;
    mount(async (url, init) => {
      if (init?.method === 'POST') {
        expect(url).toBe('/api/v1/enrollments/' + encodeURIComponent(id) + '/delete');
        writes++;
        return json({ enrollment: deleted });
      }
      reads++;
      if (url.includes('?')) return json({ consents: [withdrawn], nextCursor: null });
      if (url.endsWith('/enrollments'))
        return json({
          enrollments: [
            writes ? deleted : { id, status: 'revoked' },
            { ...deleted, id: 'older', deletedAt: '2026-01-08T12:00:00Z' },
          ],
        });
      return json({ consent: withdrawn });
    });
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    const filter = () => screen.findByRole('combobox', { name: 'Filter by deletion status' });
    expect(await filter()).toHaveValue('all');
    expect(screen.getByRole('option', { name: 'Not deleted (1)' })).toBeInTheDocument();
    const initial = reads;
    await userEvent.selectOptions(await filter(), 'deleted');
    expect(screen.getByText('older')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Delete enrollment/ })).toBeNull();
    await userEvent.selectOptions(await filter(), 'remaining');
    expect(screen.queryByText('older')).toBeNull();
    await userEvent.click(await remove());
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await remove()).toHaveFocus();
    expect(await filter()).toHaveValue('remaining');
    expect([reads, writes]).toEqual([initial, 0]);
    await userEvent.click(await remove());
    await confirm();
    expect(await screen.findByText('All linked enrollments are marked as deleted.')).toBeVisible();
    expect(await filter()).toHaveValue('remaining');
    expect(screen.getByRole('option', { name: 'Deleted (2)' })).toBeInTheDocument();
    expect(screen.getByText(deletedAt).closest('[role="status"]')).toHaveFocus();
    await userEvent.selectOptions(await filter(), 'deleted');
    expect(screen.getByText('older')).toBeVisible();
    expect(screen.getByText(id)).toBeVisible();
    expect(writes).toBe(1);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await filter()).toHaveValue('all');
  });

  it.each([
    { rows: [deleted, { id, status: 'revoked' }], status: 200 },
    { rows: [{ id: ' ', status: 'revoked' }], status: 200 },
    { rows: [{ id, status: 'revoked', deletedAt }], status: 200 },
    { rows: [deleted], status: 206 },
  ])('withholds ambiguous enrollment counts and actions %j', async ({ rows, status }) => {
    const withdrawn = { ...receipt, revokedAt: receipt.grantedAt };
    mount(async (url) => {
      if (url.includes('?')) return json({ consents: [withdrawn], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: rows }, status);
      return json({ consent: withdrawn });
    });
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Filter by deletion status' })).toBeNull();
    expect(screen.queryByText(id)).toBeNull();
  });

  it.each([false, true])(
    'compares a deletion but never reuses the estimate on a cleanup retry (%s)',
    async (retryNeeded) => {
      let writes = 0;
      mount(async (url, init) => {
        const withdrawn = { ...receipt, revokedAt: receipt.grantedAt };
        if (url.includes('?')) return json({ consents: [withdrawn], nextCursor: null });
        if (init?.method === 'POST') {
          expect(url).toBe('/api/v1/enrollments/' + encodeURIComponent(id) + '/delete');
          expect(init.body).toBeUndefined();
          expect(init.headers).toMatchObject({
            'x-family-id': 'family',
            'x-guardian-id': 'guardian',
          });
          writes++;
          return retryNeeded && writes === 1
            ? json({ error: 'artifact_cleanup_failed' }, 503)
            : json({
                enrollment: deleted,
                approvedLessonsHidden: 0,
                conversionsCancelled: retryNeeded ? 0 : 1,
              });
        }
        if (url.endsWith('/impact'))
          return json({ enrollmentId: id, conversions: 0, approvedLessons: 3 });
        if (url.endsWith('/enrollments'))
          return json({
            enrollments: [
              writes < (retryNeeded ? 2 : 1) ? { id, status: 'revoked' } : deleted,
              { ...sibling, status: 'revoked' },
            ],
          });
        return json({ consent: withdrawn });
      });
      await open();
      const cancel = screen.getByRole('button', { name: 'Cancel' });
      expect(cancel).toHaveFocus();
      await userEvent.click(cancel);
      expect(await remove()).toHaveFocus();
      expect(writes).toBe(0);
      await userEvent.click(await remove());
      await userEvent.click(screen.getByRole('button', { name: 'Check affected lessons' }));
      await confirm();
      if (retryNeeded) {
        expect(await screen.findByRole('alert')).toHaveTextContent('cleanup');
        expect(screen.queryByText(deletedAt)).toBeNull();
        expect(writes).toBe(1);
        const retry = screen.getByRole('button', { name: 'Retry cleanup for ' + id });
        expect(retry).toHaveAccessibleDescription('Enrollment type · Unknown');
        await userEvent.click(retry);
      }
      expect((await screen.findByText(deletedAt)).closest('[role="status"]')).toHaveFocus();
      expect(
        await screen.findByRole('button', { name: 'Delete enrollment sibling' }),
      ).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Delete enrollment ' + id })).toBeNull();
      expect(screen.getByText('Approved lessons removed from the family list (0)')).toBeVisible();
      if (retryNeeded) expect(screen.queryByText(/^Last estimate/)).toBeNull();
      else {
        expect(screen.getByText('Last estimate 3')).toBeVisible();
        expect(screen.getByText('Last estimate 0')).toBeVisible();
      }
      expect(
        screen.getByText('Conversions cancelled by this request (' + (retryNeeded ? 0 : 1) + ')'),
      ).toBeVisible();
      expect(writes).toBe(retryNeeded ? 2 : 1);
    },
  );

  it.each(['lost response', 'wrong id', 'wrong status', 'invalid time'])(
    'recovers a %s by reading the original deletion time without another write',
    async (failure) => {
      let writes = 0;
      mount(async (url, init) => {
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (init?.method === 'POST') {
          writes++;
          if (failure === 'lost response') throw new Error('interrupted');
          const change =
            failure === 'wrong id'
              ? { id: sibling.id }
              : failure === 'wrong status'
                ? { status: 'revoked' }
                : { deletedAt: 'yesterday' };
          return json({ enrollment: { ...deleted, ...change } });
        }
        if (url.endsWith('/enrollments'))
          return json({ enrollments: [writes ? deleted : { id, status: 'active' }, sibling] });
        return json({ consent: receipt });
      });
      await open();
      await confirm();
      expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
      expect(screen.queryByText(deletedAt)).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(await screen.findByText(deletedAt)).toHaveAttribute('datetime', deletedAt);
      expect(screen.getByRole('button', { name: 'Withdraw consent' })).toBeVisible();
      expect(writes).toBe(1);
    },
  );

  it('keeps confirmed deletion visible when the receipt cannot be refreshed', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (init?.method === 'POST') {
        writes++;
        return json({ enrollment: deleted });
      }
      if (url.endsWith('/enrollments'))
        return writes
          ? json({ error: 'unavailable' }, 503)
          : json({ enrollments: [{ id, status: 'pending' }] });
      return json({ consent: receipt });
    });
    await open();
    await confirm();
    expect((await screen.findByText(deletedAt)).closest('[role="status"]')).toHaveFocus();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(writes).toBe(1);
  });
});

describe('activate a synthetic enrollment from its receipt', () => {
  const target = 'pending/見本+%';
  const activeReceipt = { ...receipt, scopes: ['face_enrollment'] };
  const pending = {
    id: target,
    modality: 'face',
    createdAt: receipt.grantedAt,
    status: 'pending',
    revokedAt: null,
    deletedAt: null,
  };
  const active = { ...pending, status: 'active' };
  const select = () =>
    screen.findByRole('button', { name: 'Activate sample enrollment ' + target });
  async function open() {
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    await userEvent.click(await select());
  }
  const confirm = () =>
    userEvent.click(screen.getByRole('button', { name: 'Confirm sample activation' }));

  it('confirms only the selected pending modality, posts no capture data and rereads its receipt', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [activeReceipt], nextCursor: null });
      if (init?.method === 'POST') {
        expect(url).toBe('/api/v1/enrollments/' + encodeURIComponent(target) + '/activate-sample');
        expect(init.body).toBeUndefined();
        expect(init.headers).toMatchObject({
          'x-family-id': 'family',
          'x-guardian-id': 'guardian',
        });
        writes++;
        return json({ enrollment: active });
      }
      if (url.endsWith('/enrollments'))
        return json({
          enrollments: [
            writes ? active : pending,
            { ...pending, id: 'sibling', modality: 'voice_and_face' },
          ],
        });
      return json({ consent: activeReceipt });
    });
    await open();
    expect(screen.getByRole('group')).toHaveAccessibleDescription(
      'Enrollment type · Face Created on ' + receipt.grantedAt,
    );
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    await userEvent.click(cancel);
    expect(await select()).toHaveFocus();
    expect(writes).toBe(0);
    expect(screen.queryByRole('button', { name: 'Activate sample enrollment sibling' })).toBeNull();
    await userEvent.click(await select());
    await confirm();
    expect(
      await screen.findByText(
        'The demo service confirmed activation of enrollment ' + target + '.',
      ),
    ).toHaveFocus();
    expect(
      screen.queryByRole('button', { name: 'Activate sample enrollment ' + target }),
    ).toBeNull();
    expect(writes).toBe(1);
  });

  it.each([
    ['revoked after activation', { revokedAt: '2026-01-01T02:00:00Z' }],
    ['missing revocation field', { revokedAt: undefined }],
    ['missing deletion field', { deletedAt: undefined }],
    ['invalid revocation field', { revokedAt: 'damaged' }],
  ] as const)('withholds an active result on refresh with %s', async (_, fields) => {
    let writes = 0;
    let corrected = false;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [activeReceipt], nextCursor: null });
      if (init?.method === 'POST') {
        writes++;
        return json({ enrollment: active });
      }
      if (url.endsWith('/enrollments'))
        return json({
          enrollments: [writes ? (corrected ? active : { ...active, ...fields }) : pending],
        });
      return json({ consent: activeReceipt });
    });
    await open();
    await confirm();
    expect(await screen.findByText('Enrollment status unverified')).toBeVisible();
    const row = within(screen.getByRole('listitem'));
    expect(row.queryByText('Active')).toBeNull();
    expect(screen.queryByText(/confirmed activation/)).toBeNull();
    expect(row.getByRole('button', { name: 'Delete enrollment ' + target })).toBeEnabled();
    expect(row.getByRole('button', { name: 'Revoke enrollment ' + target })).toBeEnabled();
    expect(row.queryByText('damaged')).toBeNull();
    corrected = true;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('listitem')).toHaveTextContent('Active');
    expect(screen.queryByText('Enrollment status unverified')).toBeNull();
    expect(writes).toBe(1);
  });

  it.each(['en', 'ja'] as const)(
    'keeps removal available for a pending row with a recorded revocation in %s',
    async (lang) => {
      const at = '2026-01-02T03:00:00Z';
      const warning = lang === 'en' ? 'Enrollment status unverified' : '登録状態を確認できません';
      const remove = lang === 'en' ? 'Delete enrollment ' + target : '登録 ' + target + ' を削除';
      mount(async (url) => {
        if (url.includes('?')) return json({ consents: [activeReceipt], nextCursor: null });
        if (url.endsWith('/enrollments'))
          return json({ enrollments: [{ ...pending, revokedAt: at }] });
        return json({ consent: activeReceipt });
      }, lang);
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      expect(await screen.findByText(warning)).toBeVisible();
      expect(screen.queryByText(at)).toBeNull();
      expect(within(screen.getByRole('listitem')).getAllByRole('button')).toHaveLength(2);
      await userEvent.click(screen.getByRole('button', { name: remove }));
      expect(screen.getByRole('group')).toHaveAccessibleDescription(
        expect.stringContaining(warning),
      );
      expect(screen.queryByText(at)).toBeNull();
    },
  );

  it.each([
    { scopes: ['guardian_preview'] },
    { scopes: ['face_enrollment', 'voice_enrollment'] },
    { policyVersion: 'new-policy' },
    { grantedAt: '2026-01-01T00:00:00.000001Z' },
  ])('withholds confirmation when the grant changed on reread %j', async (changed) => {
    let writes = 0;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [activeReceipt], nextCursor: null });
      if (init?.method === 'POST') {
        writes++;
        return json({ enrollment: active });
      }
      if (url.endsWith('/enrollments')) return json({ enrollments: [writes ? active : pending] });
      return json({ consent: writes ? { ...activeReceipt, ...changed } : activeReceipt });
    });
    await open();
    await confirm();
    const warning = await screen.findByText(/The consent details changed/);
    expect(warning).toHaveFocus();
    if (changed.scopes?.includes('guardian_preview')) {
      expect(warning).toHaveTextContent('Newly listed purposes · Guardian preview');
      expect(warning).toHaveTextContent('Purposes no longer listed · Face enrollment');
      expect(warning).not.toHaveTextContent('Previous policy version');
    }
    expect(screen.queryByText(/confirmed activation/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Revoke enrollment ' + target })).toBeEnabled();
    expect(writes).toBe(1);
  });

  it('waits for the refreshed grant and accepts equivalent instants and reordered scopes', async () => {
    let writes = 0;
    const grant = { ...activeReceipt, scopes: ['face_enrollment', 'guardian_preview'] };
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [grant], nextCursor: null });
      if (init?.method === 'POST') {
        writes++;
        return json({ enrollment: active });
      }
      if (url.endsWith('/enrollments')) return json({ enrollments: [writes ? active : pending] });
      return writes ? delayed : json({ consent: grant });
    });
    await open();
    await confirm();
    expect(screen.queryByText(/confirmed activation/)).toBeNull();
    expect(screen.getByText(/Activating sample enrollment/)).toBeVisible();
    finish(
      json({
        consent: {
          ...grant,
          grantedAt: '2026-01-01T09:00:00+09:00',
          scopes: [...grant.scopes].reverse(),
        },
      }),
    );
    expect(await screen.findByText(/confirmed activation/)).toHaveFocus();
    expect(writes).toBe(1);
  });

  it('requires a read after an activation succeeds but the receipt cannot be checked', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [activeReceipt], nextCursor: null });
      if (init?.method === 'POST') {
        writes++;
        return json({ enrollment: active });
      }
      if (url.endsWith('/enrollments')) return json({ enrollments: [writes ? active : pending] });
      return writes ? json({}, 503) : json({ consent: activeReceipt });
    });
    await open();
    await confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
    expect(screen.queryByText(/confirmed activation/)).toBeNull();
    expect(writes).toBe(1);
  });

  it('uses the latest receipt if consent is withdrawn after activation', async () => {
    let sent = false;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [activeReceipt], nextCursor: null });
      if (init?.method === 'POST') {
        sent = true;
        return json({ enrollment: active });
      }
      if (url.endsWith('/enrollments'))
        return json({
          enrollments: [
            sent ? { ...active, status: 'revoked', revokedAt: receipt.grantedAt } : pending,
          ],
        });
      return json({
        consent: sent ? { ...activeReceipt, revokedAt: receipt.grantedAt } : activeReceipt,
      });
    });
    await open();
    await confirm();
    expect(await screen.findByText('Withdrawn')).toBeVisible();
    expect(screen.getByText('Revoked')).toBeVisible();
    expect(screen.queryByText(/confirmed activation/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Activate sample enrollment ' + target }),
    ).toBeNull();
  });

  it.each([
    'lost response',
    'different id',
    'wrong modality',
    'revocation',
    'invalid date',
    'changed creation',
  ])('recovers a %s with a read instead of resubmitting', async (failure) => {
    let writes = 0;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [activeReceipt], nextCursor: null });
      if (init?.method === 'POST') {
        writes++;
        if (failure === 'lost response') throw new Error('lost');
        const malformed: Record<string, Record<string, string>> = {
          'different id': { id: 'another' },
          'wrong modality': { modality: 'voice' },
          revocation: { revokedAt: receipt.grantedAt },
          'invalid date': { createdAt: 'invalid' },
          'changed creation': { createdAt: '2026-02-02T00:00:00Z' },
        };
        return json({ enrollment: { ...active, ...malformed[failure] } });
      }
      if (url.endsWith('/enrollments'))
        return json({
          enrollments: [
            writes ? { ...pending, status: 'revoked', revokedAt: receipt.grantedAt } : pending,
          ],
        });
      return json({
        consent: writes ? { ...activeReceipt, revokedAt: receipt.grantedAt } : activeReceipt,
      });
    });
    await open();
    await confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Revoked')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Activate sample enrollment ' + target }),
    ).toBeNull();
    expect(writes).toBe(1);
  });
});

describe('linked enrollment types', () => {
  it.each([
    ['en', 'voice', 'Enrollment type · Voice', 'Revoke enrollment target'],
    ['en', 'face', 'Enrollment type · Face', 'Delete enrollment target'],
    ['ja', 'voice_and_face', '登録の種類 · 音声と顔', '登録 target を削除'],
    ['ja', undefined, '登録の種類 · 不明', '登録 target を取り消す'],
    ['en', 'other-private-value', 'Enrollment type · Unknown', 'Delete enrollment target'],
  ] as const)(
    'identifies the selected %s %s enrollment without sending a change',
    async (locale, modality, label, action) => {
      const methods: string[] = [];
      mount(async (url, init) => {
        methods.push(init?.method ?? 'GET');
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments'))
          return json({
            enrollments: [
              { id: 'sibling', status: 'active', modality: modality === 'face' ? 'voice' : 'face' },
              { id: 'target', status: 'active', modality },
            ],
          });
        return json({ consent: receipt });
      }, locale);
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      const selected = await screen.findByRole('button', { name: action });
      expect(within(selected.closest('li')!).getByText(label)).toBeVisible();
      expect(screen.queryByText(/other-private-value/)).toBeNull();
      await userEvent.click(selected);
      const prompt = screen.getByRole('group');
      expect(within(prompt).getByText(label)).toBeVisible();
      expect(prompt).toHaveAccessibleDescription(
        label +
          ' ' +
          (locale === 'ja' ? '登録状態を確認できません' : 'Enrollment status unverified') +
          (!modality || modality === 'other-private-value'
            ? ''
            : locale === 'ja'
              ? ' 登録の種類が同意の対象に含まれていません。再読み込みして確認してください。'
              : ' This receipt does not cover the enrollment type. Refresh to check it.'),
      );
      expect(methods.every((method) => method === 'GET')).toBe(true);
    },
  );
});

describe('linked enrollment details after confirmation', () => {
  it.each([
    ['revocation', 'type'],
    ['deletion', 'type'],
    ['revocation', 'time'],
    ['deletion', 'time'],
    ['deletion', 'missing time'],
  ] as const)(
    'distinguishes a conflicting %s %s from an inconsistent follow-up read',
    async (action, conflict) => {
      const deleting = action === 'deletion';
      const stamp = '2026-11-29T16:00:00Z';
      const chosen = {
        id: 'chosen',
        createdAt: '2026-01-01T00:00:00.000001Z',
        status: 'active',
        modality: 'voice',
        revokedAt: null,
        deletedAt: null,
      };
      const done = deleting
        ? { ...chosen, status: 'deleted', deletedAt: stamp }
        : { ...chosen, status: 'revoked', revokedAt: stamp };
      const mismatch =
        conflict === 'type'
          ? { ...done, modality: 'face' }
          : { ...done, createdAt: conflict === 'time' ? '2026-01-01T00:00:00.000002Z' : undefined };
      let writes = 0;
      let reads = 0;
      mount(async (url, init) => {
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (init?.method === 'POST') {
          writes++;
          return json({ enrollment: writes === 1 ? mismatch : done });
        }
        if (url.endsWith('/enrollments')) {
          reads++;
          return json({
            enrollments: [
              writes === 2 ? mismatch : chosen,
              { id: 'sibling', status: 'pending', modality: 'face' },
            ],
          });
        }
        return json({ consent: receipt });
      });
      const prompt = async () => {
        await userEvent.click(
          await screen.findByRole('button', {
            name: (deleting ? 'Delete' : 'Revoke') + ' enrollment chosen',
          }),
        );
        await userEvent.click(screen.getByRole('button', { name: 'Confirm enrollment ' + action }));
      };
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      await prompt();
      expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
      expect(screen.queryByText(stamp)).toBeNull();
      expect(reads).toBe(1);
      expect(writes).toBe(1);
      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(writes).toBe(1);
      await prompt();
      expect(await screen.findByText(/could not verify the updated enrollment list/)).toBeVisible();
      expect(screen.getByText(stamp)).toBeVisible();
      expect(screen.queryByText('sibling')).toBeNull();
      expect(writes).toBe(2);
    },
  );
});

describe('receipt enrollment type filter', () => {
  it.each([
    [
      'en',
      'Filter by enrollment status',
      'Filter by enrollment type',
      'Active (1)',
      'Status unverified (1)',
      'Clear enrollment filters',
      'Linked enrollments',
    ],
    [
      'ja',
      '登録状況で絞り込む',
      '登録の種類で絞り込む',
      '有効（1件）',
      '状況未確認（1件）',
      '登録の絞り込みを解除',
      'この同意に紐づく登録',
    ],
  ] as const)(
    'groups by displayed status before type and never promotes incomplete rows in %s',
    async (lang, label, typeLabel, active, unverified, clear, heading) => {
      let calls = 0;
      mount(async (url) => {
        calls++;
        if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments'))
          return json({
            enrollments: [
              {
                id: 'current',
                status: 'active',
                modality: 'voice',
                revokedAt: null,
                deletedAt: null,
              },
              { id: 'old-row', status: 'active', modality: 'voice' },
              {
                id: 'next-row',
                status: 'pending',
                modality: 'face',
                revokedAt: null,
                deletedAt: null,
              },
              { id: 'stopped-row', status: 'revoked', modality: 'voice' },
              {
                id: 'gone-row',
                status: 'deleted',
                modality: 'face',
                deletedAt: '2026-01-03T00:00:00Z',
              },
            ],
          });
        return json({ consent: receipt });
      }, lang);
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      const filter = await screen.findByRole('combobox', { name: label });
      const type = screen.getByRole('combobox', { name: typeLabel });
      const initial = calls;
      await userEvent.selectOptions(filter, within(filter).getByRole('option', { name: active }));
      expect(screen.getByText('current')).toBeVisible();
      expect(screen.queryByText('old-row')).toBeNull();
      expect(type.querySelector('option[value="voice"]')).toHaveTextContent('1');
      await userEvent.selectOptions(
        filter,
        within(filter).getByRole('option', { name: unverified }),
      );
      expect(screen.getByText('old-row')).toBeVisible();
      const warnings = screen.getByRole('checkbox');
      await userEvent.click(warnings);
      expect(filter).toBeDisabled();
      expect(screen.getByText('current')).toBeVisible();
      await userEvent.click(warnings);
      expect(filter).toHaveValue('unverified');
      for (const [status, id] of [
        ['pending', 'next-row'],
        ['revoked', 'stopped-row'],
        ['deleted', 'gone-row'],
      ] as const) {
        await userEvent.selectOptions(filter, status);
        expect(screen.getByText(id)).toBeVisible();
      }
      await userEvent.selectOptions(type, 'voice');
      expect(screen.queryByText('gone-row')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: clear }));
      expect(screen.getByRole('heading', { name: heading })).toHaveFocus();
      expect(filter).toHaveValue('all');
      expect(type).toHaveValue('all');
      expect(screen.getByText('old-row')).toBeVisible();
      expect(calls).toBe(initial);
    },
  );

  it('keeps withdrawal receipt-wide when some types are hidden and reveals both confirmed changes', async () => {
    const writes: string[] = [];
    mount(async (url, init) => {
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments'))
        return json({
          enrollments: ['voice', 'face'].map((modality) => ({
            id: modality + '-row',
            modality,
            status: writes.length ? 'revoked' : modality === 'voice' ? 'active' : 'pending',
            deletedAt: null,
            revokedAt: writes.length ? '2026-02-01T00:00:00Z' : null,
          })),
        });
      if (url.endsWith('/withdrawal-preview'))
        return json({ receiptId: receipt.id, enrollments: 2, conversions: 0, approvedLessons: 0 });
      if (init?.method === 'POST') {
        writes.push(url);
        expect(init.body).toBeUndefined();
        return json({
          consent: { ...receipt, revokedAt: '2026-02-01T00:00:00Z' },
          changes: { enrollmentsRevoked: 2, conversionsCancelled: 0 },
        });
      }
      return json({ consent: receipt });
    });
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    const filter = () => screen.findByRole('combobox', { name: 'Filter by enrollment type' });
    await userEvent.selectOptions(
      await screen.findByRole('combobox', { name: 'Filter by enrollment status' }),
      'active',
    );
    await userEvent.selectOptions(await filter(), 'voice');
    expect(screen.queryByText('face-row')).toBeNull();
    expect(screen.getByText(/including those hidden by this filter/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw consent' }));
    await userEvent.click(screen.getByRole('button', { name: 'Check what would change' }));
    expect((await screen.findByText('Enrollments to revoke')).nextElementSibling).toHaveTextContent(
      '2',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByText('face-row')).toBeVisible();
    expect(await filter()).toHaveValue('all');
    expect(screen.getAllByText('Revoked')).toHaveLength(2);
    expect(writes).toEqual([
      '/api/v1/consents/' + encodeURIComponent(receipt.id) + '/revoke?include=changes',
    ]);
  });

  it.each([
    ['en', 'Filter by enrollment type', 'Voice only (1)', 'Unknown (2)', 'Withdraw consent'],
    ['ja', '登録の種類で絞り込む', '音声のみ（1件）', '不明（2件）', '同意を撤回'],
  ] as const)(
    'keeps filtering local and separates combined and unknown types in %s',
    async (lang, label, voice, unknown, withdraw) => {
      let requests = 0;
      mount(async (url) => {
        requests++;
        if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments'))
          return json({
            enrollments: [
              { id: 'voice-row', status: 'active', modality: 'voice' },
              { id: 'both-row', status: 'active', modality: 'voice_and_face' },
              { id: 'legacy-row', status: 'pending' },
              { id: 'unexpected-row', status: 'pending', modality: 'private-value' },
            ],
          });
        return json({ consent: receipt });
      }, lang);
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      const filter = await screen.findByRole('combobox', { name: label });
      const initial = requests;
      await userEvent.selectOptions(filter, within(filter).getByRole('option', { name: voice }));
      expect(screen.getByText('voice-row')).toBeVisible();
      expect(screen.queryByText('both-row')).toBeNull();
      await userEvent.selectOptions(filter, within(filter).getByRole('option', { name: unknown }));
      expect(screen.getByText('legacy-row')).toBeVisible();
      expect(screen.getByText('unexpected-row')).toBeVisible();
      expect(screen.queryByText(/private-value/)).toBeNull();
      expect(screen.getByRole('button', { name: withdraw })).toBeEnabled();
      await userEvent.selectOptions(filter, 'all');
      expect(screen.getByText('both-row')).toBeVisible();
      expect(requests).toBe(initial);
    },
  );

  it('combines deletion status and type without hiding the remaining work or changing the selected action', async () => {
    const withdrawn = { ...receipt, revokedAt: receipt.grantedAt };
    let writes = 0;
    mount(async (url, init) => {
      if (init?.method === 'POST') writes++;
      if (url.includes('/consents?')) return json({ consents: [withdrawn], nextCursor: null });
      if (url.endsWith('/enrollments'))
        return json({
          enrollments: [
            { id: 'voice-row', status: 'deleted', deletedAt: receipt.grantedAt, modality: 'voice' },
            { id: 'face-row', status: 'revoked', modality: 'face' },
          ],
        });
      return json({ consent: withdrawn });
    });
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    const type = () => screen.findByRole('combobox', { name: 'Filter by enrollment type' });
    await userEvent.selectOptions(await type(), 'voice');
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Filter by deletion status' }),
      'remaining',
    );
    expect(screen.getByText('No enrollments match these filters.')).toBeVisible();
    expect(screen.getByRole('option', { name: 'Not deleted (1)' })).toBeVisible();
    expect(screen.getByRole('option', { name: 'Voice only (0)' })).toBeVisible();
    expect(screen.queryByText('All linked enrollments are marked as deleted.')).toBeNull();
    await userEvent.selectOptions(await type(), 'face');
    const remove = () => screen.getByRole('button', { name: 'Delete enrollment face-row' });
    await userEvent.click(remove());
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(remove()).toHaveFocus();
    expect(await type()).toHaveValue('face');
    expect(writes).toBe(0);
  });
});

it('shows the selected creation timestamp on the Japanese receipt and prompt, never a malformed sibling value', async () => {
  const time = '2026-02-01T12:00:01.123456+09:00';
  mount(async (url) => {
    if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
    if (url.endsWith('/enrollments'))
      return json({
        enrollments: [
          { id: 'older', status: 'active', modality: 'face', createdAt: 'private-bad-value' },
          { id: 'chosen', status: 'active', modality: 'face', createdAt: time },
        ],
      });
    return json({ consent: receipt });
  }, 'ja');
  await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
  const action = await screen.findByRole('button', { name: '登録 chosen を削除' });
  expect(within(action.closest('li')!).getByText(time)).toHaveAttribute('datetime', time);
  expect(screen.queryByText(/private-bad/)).toBeNull();
  await userEvent.click(action);
  expect(screen.getByRole('group')).toHaveAccessibleDescription(
    '登録の種類 · 顔 登録状態を確認できません 登録の種類が同意の対象に含まれていません。再読み込みして確認してください。 登録日時 ' +
      time,
  );
});

describe('recorded revocation on a linked enrollment', () => {
  const revokedAt = '2026-03-01T12:00:00.000001+09:00';
  const equivalent = '2026-03-01T03:00:00.000001Z';
  const deletedAt = '2026-05-02T03:00:00Z';
  const selected = { id: 'chosen', modality: 'face', status: 'revoked', revokedAt };
  const deleted = { ...selected, status: 'deleted', deletedAt, revokedAt: equivalent };
  async function begin() {
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete enrollment chosen' }));
  }
  const confirm = () =>
    userEvent.click(screen.getByRole('button', { name: 'Confirm enrollment deletion' }));

  it('shows the original revocation in both prompts and keeps the two dates separate after cleanup', async () => {
    let writes = 0;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (init?.method === 'POST') {
        expect(init.body).toBeUndefined();
        return ++writes === 1
          ? json({ error: 'artifact_cleanup_failed' }, 503)
          : json({ enrollment: deleted });
      }
      if (url.endsWith('/enrollments'))
        return json({ enrollments: [writes === 2 ? deleted : selected] });
      return json({ consent: receipt });
    });
    await begin();
    const description = 'Enrollment type · Face Revoked on ' + revokedAt;
    expect(screen.getByRole('group')).toHaveAccessibleDescription(description);
    await confirm();
    const retry = await screen.findByRole('button', { name: 'Retry cleanup for chosen' });
    expect(retry).toHaveAccessibleDescription(description);
    await userEvent.click(retry);
    expect((await screen.findByText(deletedAt)).closest('[role="status"]')).toHaveFocus();
    expect(screen.getByText(equivalent)).toHaveAttribute('datetime', equivalent);
    expect(writes).toBe(2);
  });

  it.each(['missing response', 'changed response', 'changed follow-up'] as const)(
    'does not accept a %s revocation timestamp',
    async (conflict) => {
      let writes = 0;
      const different = {
        ...deleted,
        revokedAt: conflict === 'missing response' ? null : '2026-03-01T03:00:00.000002Z',
      };
      mount(async (url, init) => {
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (init?.method === 'POST') {
          writes++;
          return json({ enrollment: conflict === 'changed follow-up' ? deleted : different });
        }
        if (url.endsWith('/enrollments'))
          return json({ enrollments: [writes ? different : selected] });
        return json({ consent: receipt });
      });
      await begin();
      await confirm();
      if (conflict === 'changed follow-up') {
        expect(
          await screen.findByText(/could not verify the updated enrollment list/),
        ).toBeVisible();
        expect(screen.getByText(deletedAt)).toBeVisible();
      } else {
        expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
        expect(screen.queryByText(deletedAt)).toBeNull();
      }
      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(await screen.findByText('chosen')).toBeVisible();
      expect(writes).toBe(1);
    },
  );

  it('shows Japanese revocation history only for valid dates and avoids duplicating a simultaneous deletion', async () => {
    mount(async (url) => {
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments'))
        return json({
          enrollments: [
            selected,
            { ...selected, id: 'legacy', revokedAt: 'private-invalid' },
            { ...deleted, id: 'together', revokedAt: '2026-05-02T12:00:00+09:00' },
            { ...selected, id: 'active', status: 'active', revokedAt: equivalent },
          ],
        });
      return json({ consent: receipt });
    }, 'ja');
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    expect(await screen.findByText(revokedAt)).toHaveAttribute('datetime', revokedAt);
    expect(screen.getByText('取り消し日時')).toBeVisible();
    expect(screen.queryByText(/private-invalid|2026-05-02T12:00|2026-03-01T03:00/)).toBeNull();
    expect(screen.getByText(deletedAt)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: '登録 chosen を削除' }));
    expect(screen.getByRole('group')).toHaveAccessibleDescription(
      '登録の種類 · 顔 取り消し日時 ' + revokedAt,
    );
  });
});

describe('enrollment lifecycle date conflicts', () => {
  const createdAt = '2026-02-01T12:00:00.000002+09:00';
  const revokedAt = '2026-02-01T03:00:00.000001Z';
  const chosen = { id: 'sample', modality: 'voice', status: 'revoked', createdAt, revokedAt };
  it.each([
    [
      'en',
      'The enrollment dates are out of order. Refresh to check the record.',
      'Delete enrollment sample',
    ],
    [
      'ja',
      '登録記録の日時が前後しています。「再読み込み」で記録を確認してください。',
      '登録 sample を削除',
    ],
  ] as const)(
    'flags inconsistent history in %s without preventing deletion',
    async (lang, label, button) => {
      const writes: string[] = [];
      mount(async (url, init) => {
        if (init?.method === 'POST') writes.push(url);
        if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments'))
          return json({ enrollments: [chosen, { ...chosen, id: 'normal', revokedAt: createdAt }] });
        return json({ consent: receipt });
      }, lang);
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      expect(await screen.findByText(label)).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: button }));
      expect(screen.getByRole('group')).toHaveAccessibleDescription(expect.stringContaining(label));
      expect(writes).toEqual([]);
    },
  );

  it('keeps a valid deletion receipt separate from an impossible later read without repeating the write', async () => {
    const deletedAt = '2026-04-02T03:00:00Z';
    const deleted = { ...chosen, status: 'deleted', revokedAt: deletedAt, deletedAt };
    let writes = 0;
    mount(async (url, init) => {
      if (url.includes('?')) return json({ consents: [receipt], nextCursor: null });
      if (init?.method === 'POST') {
        writes++;
        return json({ enrollment: deleted });
      }
      if (url.endsWith('/enrollments'))
        return json({
          enrollments: [
            writes
              ? { ...deleted, revokedAt: '2026-04-02T03:00:00.000001Z' }
              : { ...chosen, status: 'active', revokedAt: null },
          ],
        });
      return json({ consent: receipt });
    });
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete enrollment sample' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm enrollment deletion' }));
    expect(await screen.findByText(/could not verify the updated enrollment list/)).toBeVisible();
    expect(screen.getByText(deletedAt)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText(/enrollment dates are out of order/)).toBeVisible();
    expect(writes).toBe(1);
  });
});

describe('receipt-wide enrollment warnings', () => {
  const complete = {
    id: 'normal-row',
    status: 'active',
    modality: 'voice',
    revokedAt: null,
    deletedAt: null,
    createdAt: '2026-03-04T00:00:00Z',
  };
  const rows = [
    { ...complete, status: 'revoked', revokedAt: '2026-04-02T00:00:00Z' },
    { id: 'two-warnings', status: 'pending' },
    { ...complete, id: 'legacy-type', modality: undefined },
    { id: 'missing-status-fields', modality: 'face', status: 'active' },
    {
      ...complete,
      id: 'out-of-order',
      status: 'deleted',
      deletedAt: '2026-02-01T00:00:00Z',
      revokedAt: '2026-01-01T00:00:00Z',
    },
  ];
  it.each(['en', 'ja'] as const)(
    'counts rows once and temporarily pauses both filters (%s)',
    async (lang) => {
      const record = { ...receipt, revokedAt: '2026-04-02T00:00:00Z' };
      const reads: string[] = [];
      mount(async (url, init) => {
        reads.push(init?.method ?? 'GET');
        if (url.includes('/consents?')) return json({ consents: [record], nextCursor: null });
        if (url.endsWith('/enrollments')) return json({ enrollments: rows });
        return json({ consent: record });
      }, lang);
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      const toggle = await screen.findByRole('checkbox', {
        name:
          lang === 'en'
            ? 'Show all enrollments with warnings (4)'
            : '注意が必要な登録のみを表示（4件）',
      });
      const [deletion, type] = screen.getAllByRole('combobox');
      await userEvent.selectOptions(deletion!, 'remaining');
      await userEvent.selectOptions(type!, 'voice');
      expect(screen.getByText('normal-row')).toBeVisible();
      expect(screen.queryByText('out-of-order')).toBeNull();
      const before = [...reads];
      await userEvent.click(toggle);
      expect(deletion).toBeDisabled();
      expect(type).toBeDisabled();
      expect(screen.queryByText('normal-row')).toBeNull();
      for (const { id } of rows.slice(1)) expect(screen.getByText(id)).toBeVisible();
      await userEvent.click(toggle);
      expect(deletion).toHaveValue('remaining');
      expect(type).toHaveValue('voice');
      expect(screen.getByText('normal-row')).toBeVisible();
      expect(screen.queryByText('two-warnings')).toBeNull();
      const count = (n: number) =>
        lang === 'en'
          ? `Showing ${n} of 5 linked enrollments.`
          : `紐づく登録は全5件です。${n}件を表示しています。`;
      expect(screen.getByText(count(1))).toBeVisible();
      await userEvent.selectOptions(deletion!, 'deleted');
      await userEvent.selectOptions(type!, 'face');
      expect(screen.getByText(count(0))).toBeVisible();
      await userEvent.click(toggle);
      expect(screen.getByText(count(4))).toBeVisible();
      const clear = screen.getByRole('button', {
        name: lang === 'en' ? 'Clear enrollment filters' : '登録の絞り込みを解除',
      });
      await userEvent.click(clear);
      expect(
        screen.getByRole('heading', {
          name: lang === 'en' ? 'Linked enrollments' : 'この同意に紐づく登録',
        }),
      ).toHaveFocus();
      expect(clear).not.toBeInTheDocument();
      expect(screen.queryByText(count(4))).toBeNull();
      expect(toggle).not.toBeChecked();
      expect(deletion).toHaveValue('all');
      expect(type).toHaveValue('all');
      for (const { id } of rows) expect(screen.getByText(id)).toBeVisible();
      expect(reads).toEqual(before);
      expect(reads.every((r) => r === 'GET')).toBe(true);
    },
  );
  it.each(['en', 'ja'] as const)('filters overlapping warnings by reason (%s)', async (lang) => {
    const record = { ...receipt, revokedAt: '2026-04-02T00:00:00Z' };
    let requests = 0;
    mount(async (url) => {
      requests++;
      if (url.includes('/consents?')) return json({ consents: [record], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: rows });
      return json({ consent: record });
    }, lang);
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    const toggle = await screen.findByRole('checkbox');
    const before = requests;
    await userEvent.click(toggle);
    const reason = screen.getByRole('combobox', {
      name: lang === 'en' ? 'Filter by warning' : '注意事項で絞り込む',
    });
    expect(
      within(reason)
        .getAllByRole('option')
        .map((o) => o.textContent?.match(/\d+/)?.[0]),
    ).toEqual(['4', '2', '2', '1', '3']);
    for (const [value, ids] of [
      ['unknown', ['two-warnings', 'legacy-type']],
      ['status', ['two-warnings', 'missing-status-fields']],
      ['receipt', ['two-warnings', 'legacy-type', 'missing-status-fields']],
      ['dates', ['out-of-order']],
    ] as const) {
      await userEvent.selectOptions(reason, value);
      for (const { id } of rows)
        expect(!!screen.queryByText(id)).toBe(ids.some((expected) => expected === id));
    }
    await userEvent.click(toggle);
    expect(reason).not.toBeInTheDocument();
    await userEvent.click(toggle);
    expect(
      screen.getByRole('combobox', {
        name: lang === 'en' ? 'Filter by warning' : '注意事項で絞り込む',
      }),
    ).toHaveValue('all');
    expect(requests).toBe(before);
  });
  it.each([false, true])(
    'flags incompatible pending and active rows through cleanup, withdrawn %s',
    async (withdrawn) => {
      const consent = {
        ...receipt,
        scopes: ['voice_enrollment'],
        revokedAt: withdrawn ? '2026-04-02T00:00:00Z' : null,
      };
      const methods: string[] = [];
      mount(async (url, init) => {
        methods.push(init?.method ?? 'GET');
        if (url.includes('/consents?')) return json({ consents: [consent], nextCursor: null });
        if (url.endsWith('/enrollments'))
          return json({
            enrollments: [
              complete,
              { ...complete, id: 'mixed', status: 'pending', modality: 'voice_and_face' },
              { ...complete, id: 'face-only', modality: 'face' },
              {
                ...complete,
                id: 'closed',
                modality: 'face',
                status: 'revoked',
                revokedAt: '2026-04-02T00:00:00Z',
              },
            ],
          });
        return json({ consent });
      });
      await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
      const count = withdrawn ? 3 : 2;
      const warning = withdrawn
        ? /Consent was withdrawn, but/
        : /does not cover the enrollment type/;
      await userEvent.click(
        await screen.findByRole('checkbox', {
          name: 'Show all enrollments with warnings (' + count + ')',
        }),
      );
      const reason = screen.getByRole('combobox', { name: 'Filter by warning' });
      await userEvent.selectOptions(reason, 'dates');
      expect(screen.getByText('No linked enrollments have these warnings.')).toBeVisible();
      expect(screen.queryByText('face-only')).toBeNull();
      await userEvent.selectOptions(reason, 'receipt');
      expect(screen.getAllByText(warning)).toHaveLength(count);
      expect(screen.queryByText('closed')).toBeNull();
      expect(screen.queryByRole('button', { name: /Activate sample enrollment/ })).toBeNull();
      expect(screen.getByRole('button', { name: 'Revoke enrollment face-only' })).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: 'Delete enrollment mixed' }));
      expect(screen.getByText(warning)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Confirm enrollment deletion' })).toBeVisible();
      expect(methods.every((m) => m === 'GET')).toBe(true);
    },
  );
  it('leaves withdrawal receipt-wide and reveals all rows after confirmation', async () => {
    let withdrawn = false;
    mount(async (url, init) => {
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments')) return json({ enrollments: rows.slice(0, 2) });
      if (init?.method === 'POST') {
        withdrawn = true;
        expect(init.body).toBeUndefined();
        return json({ consent: { ...receipt, revokedAt: '2026-04-02T00:00:00Z' } });
      }
      return json({ consent: receipt });
    });
    await userEvent.click(await screen.findByRole('button', { name: receipt.id }));
    await userEvent.click(
      await screen.findByRole('checkbox', { name: /enrollments with warnings/ }),
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Filter by warning' }),
      'dates',
    );
    expect(screen.queryByText('normal-row')).toBeNull();
    expect(screen.getByText(/including those hidden by this filter/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw consent' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' }));
    expect(await screen.findByText('normal-row')).toBeVisible();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(withdrawn).toBe(true);
  });
});

describe('returning to a receipt detail', () => {
  const sample = {
    id: 'old-enrollment',
    status: 'active',
    revokedAt: null,
    deletedAt: null,
    modality: 'voice',
  };
  const open = async () => userEvent.click(await screen.findByRole('button', { name: receipt.id }));
  const hide = () => fireEvent(window, new Event('pagehide'));
  const show = () => fireEvent(window, new Event('pageshow'));
  it('clears private rows and reads the same receipt once with the previous type filter', async () => {
    const calls: string[] = [];
    let returned = false;
    mount(async (url, init) => {
      calls.push((init?.method ?? 'GET') + ' ' + url);
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments'))
        return json({
          enrollments: [
            { ...sample, id: returned ? 'fresh-row' : sample.id },
            { ...sample, id: 'other-row', modality: 'face' },
          ],
        });
      return json({
        consent: returned ? { ...receipt, revokedAt: '2026-03-01T00:00:00Z' } : receipt,
      });
    });
    await open();
    const filter = () => screen.findByRole('combobox', { name: 'Filter by enrollment type' });
    await userEvent.selectOptions(await filter(), 'voice');
    expect(screen.getByText(sample.id)).toBeVisible();
    hide();
    expect(screen.queryByText(receipt.id)).toBeNull();
    expect(screen.queryByText(sample.id)).toBeNull();
    expect(screen.queryByText(receipt.grantedAt)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Withdraw consent' })).toBeNull();
    returned = true;
    show();
    show();
    expect(await screen.findByText('fresh-row')).toBeVisible();
    expect(await filter()).toHaveValue('voice');
    expect(screen.getByText('Showing 1 of 2 linked enrollments.')).toBeVisible();
    expect(screen.queryByText('other-row')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Withdraw consent' })).toBeNull();
    expect(screen.getByText('Withdrawn')).toBeVisible();
    expect(calls).toHaveLength(5);
    expect(calls.slice(3)).toEqual(calls.slice(1, 3));
    expect(calls.every((call) => call.startsWith('GET '))).toBe(true);
  });
  it.each([200, 403])(
    'ignores an earlier receipt response (%s) after a new ownership check fails',
    async (status) => {
      let finish!: (response: Response) => void;
      let reads = 0;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      mount(async (url) => {
        if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
        if (url.endsWith('/enrollments')) return json({ enrollments: [sample] });
        return ++reads === 1
          ? pending
          : json({ consent: { ...receipt, guardianId: 'someone-else' } });
      }, 'ja');
      await open();
      hide();
      show();
      await screen.findByRole('alert');
      await act(async () => {
        finish(json({ consent: receipt }, status));
        await pending;
      });
      expect(screen.queryByText(receipt.id)).toBeNull();
      expect(screen.queryByText(sample.id)).toBeNull();
      expect(screen.getByRole('alert')).toBeVisible();
      expect(reads).toBe(2);
    },
  );
  it('withholds an unavailable linked list while keeping a verified receipt readable', async () => {
    let links = 0;
    mount(async (url) => {
      if (url.includes('/consents?')) return json({ consents: [receipt], nextCursor: null });
      if (url.endsWith('/enrollments'))
        return ++links === 2 ? json({}, 503) : json({ enrollments: [sample] });
      return json({ consent: receipt });
    });
    await open();
    await screen.findByText(sample.id);
    hide();
    show();
    await screen.findByRole('alert');
    expect(screen.getByText(receipt.id)).toBeVisible();
    expect(screen.queryByText(sample.id)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText(sample.id)).toBeVisible();
    expect(links).toBe(3);
  });
});
