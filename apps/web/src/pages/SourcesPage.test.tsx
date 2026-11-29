import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { FetchLike } from '../api/client';
import { saveSettings } from '../api/settings';
import { I18nProvider } from '../i18n';
import { SettingsProvider } from '../settings-context';
import { SourcesPage } from './SourcesPage';

const family = 'family 1';
const listPath = '/ingest-api/families/family%201/jobs';
const row = {
  familyId: family,
  requestedByGuardianId: 'guardian',
  kind: 'ingest',
  id: 'ingest_1',
  sourceRef: 'library:demo/lesson-1',
  targetEnrollmentId: null,
  status: 'queued',
};
const json = (data: object, status = 200) =>
  Response.json({ media: 'not_stored', ...data }, { status });
function mount(fetchImpl: FetchLike, guardian = 'guardian') {
  saveSettings({ familyId: family, guardianId: guardian, baseUrl: '/api' });
  render(
    <I18nProvider initial="en">
      <SettingsProvider fetchImpl={fetchImpl}>
        <SourcesPage />
      </SettingsProvider>
    </I18nProvider>,
  );
}

describe('lesson sources', () => {
  it('recovers a lost registration response with its original key and stages only on request', async () => {
    const keys: string[] = [];
    const stages: string[] = [];
    mount(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('x-family-id')).toBe(family);
      expect(headers.get('x-guardian-id')).toBe('guardian');
      if (url === listPath && init?.method === 'GET')
        return json({ familyId: family, jobs: keys.length ? [row] : [] });
      if (url === listPath && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ sourceRef: row.sourceRef });
        keys.push(headers.get('Idempotency-Key') ?? '');
        if (keys.length === 1) throw Error('response lost');
        return json({ job: row });
      }
      if (url === '/ingest-api/jobs/ingest_1/stage' && init?.method === 'POST') {
        stages.push(url);
        return json({ job: { ...row, status: 'staged' } });
      }
      throw Error(url);
    });
    await screen.findByText('No lesson sources registered.');
    await userEvent.type(screen.getByLabelText('Source reference'), row.sourceRef);
    await userEvent.click(screen.getByRole('button', { name: 'Register source' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh the list');
    expect(screen.getByRole('button', { name: 'Register source' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText(row.sourceRef);
    await userEvent.click(screen.getByRole('button', { name: 'Register source' }));
    await screen.findByText('Registration confirmed for ingest_1.');
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(screen.getAllByText(row.sourceRef)).toHaveLength(1);
    expect(stages).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Stage source ingest_1' }));
    expect(await screen.findByText('Source staged for ingest_1.')).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Stage source ingest_1' })).not.toBeInTheDocument();
    expect(stages).toHaveLength(1);
  });
  it('reads the current stage after the stage response is lost', async () => {
    let staged = false;
    let writes = 0;
    mount(async (url, init) => {
      if (init?.method === 'GET' && url === listPath)
        return json({ familyId: family, jobs: [{ ...row, status: staged ? 'staged' : 'queued' }] });
      if (init?.method === 'POST' && url.endsWith('/stage')) {
        staged = true;
        writes++;
        throw Error('lost response');
      }
      throw Error(url);
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Stage source ingest_1' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Stage source ingest_1' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('ingest_1 · Staged');
    expect(screen.queryByRole('button', { name: 'Stage source ingest_1' })).not.toBeInTheDocument();
    expect(writes).toBe(1);
  });

  it('keeps foreign rows out of the family list', async () => {
    mount(async () => json({ familyId: family, jobs: [{ ...row, familyId: 'other' }] }));
    expect(await screen.findByRole('alert')).toHaveTextContent('unexpected receipt');
    expect(screen.queryByText(row.sourceRef)).not.toBeInTheDocument();
  });
  it('asks for dev settings without making an unauthenticated request', () => {
    let calls = 0;
    mount(async () => {
      calls++;
      return json({});
    }, '');
    expect(screen.getByText(/Set a family id/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(calls).toBe(0);
  });
});
