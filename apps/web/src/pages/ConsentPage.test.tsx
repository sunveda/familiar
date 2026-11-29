import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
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
function mount(fetchImpl: FetchLike) {
  saveSettings({ familyId: 'family', guardianId: 'guardian', baseUrl: '/api' });
  render(
    <I18nProvider initial="en">
      <SettingsProvider fetchImpl={fetchImpl}>
        <ConsentPage />
      </SettingsProvider>
    </I18nProvider>,
  );
}

describe('guardian consent receipt history', () => {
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
        return json({ consents: [{ ...receipt, id: 'older' }], nextCursor: null });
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
