import { createHash } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '../api/client';
import { App } from '../App';
import { saveSettings } from '../api/settings';
import { I18nProvider } from '../i18n';
import { SettingsProvider } from '../settings-context';
import { SourcesPage } from './SourcesPage';

const family = 'family 1';
const listPath = '/ingest-api/families/family%201/jobs';
const firstPagePath = listPath + '?limit=10';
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
function mount(fetchImpl: FetchLike, guardian = 'guardian', page = <SourcesPage />) {
  saveSettings({ familyId: family, guardianId: guardian, baseUrl: '/api' });
  return render(
    <I18nProvider initial="en">
      <SettingsProvider fetchImpl={fetchImpl}>{page}</SettingsProvider>
    </I18nProvider>,
  );
}

describe('lesson sources', () => {
  it('warns before losing retry keys and preserves the active guardian after a blocked save', async () => {
    const writes: string[] = [];
    const reads: string[] = [];
    mount(
      async (url, init) => {
        const headers = new Headers(init?.headers);
        if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
        if (url === listPath && init?.method === 'POST') {
          writes.push(headers.get('Idempotency-Key')!);
          throw Error('reply lost');
        }
        if (url === '/ingest-api/registration-receipt') {
          expect(headers.get('x-guardian-id')).toBe('guardian');
          reads.push(headers.get('Idempotency-Key')!);
          return json({ job: row });
        }
        throw Error(url);
      },
      'guardian',
      <App />,
    );
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await click('Lesson sources');
    await screen.findByText('No lesson sources registered.');
    fireEvent.change(screen.getByLabelText('Source reference'), {
      target: { value: row.sourceRef },
    });
    await click('Register source');
    await screen.findByRole('alert');
    await click('Dev settings');
    const save = screen.getByRole('button', { name: 'Save' });
    const warning = /clear the retry keys/;
    for (const [label, current] of [
      ['Family id', family],
      ['Guardian id', 'guardian'],
      ['Review API base URL', '/api'],
    ] as const) {
      const input = screen.getByLabelText(label);
      fireEvent.change(input, { target: { value: 'changed' } });
      expect(save).toHaveAccessibleDescription(warning);
      fireEvent.change(input, { target: { value: '  ' + current + ' ' } });
      expect(screen.queryByText(warning)).toBeNull();
    }
    await click('Save');
    expect(screen.getByText('Saved.')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Guardian id'), { target: { value: 'other' } });
    expect(document.body.textContent).not.toContain(row.sourceRef);
    expect(document.body.textContent).not.toContain(writes[0]);
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw Error('private-reason');
    });
    try {
      await click('Save');
      expect(screen.queryByText('Saved.')).toBeNull();
      expect(screen.getByText(/previous settings are still active/)).toBeVisible();
      expect(document.body.textContent).not.toContain('private-reason');
      expect(localStorage.getItem('familiar.dev.stubSettings')).not.toContain('other');
      await click('Review unconfirmed registrations in this tab (1)');
      await click('Find original receipt for ' + row.sourceRef);
      expect(await screen.findByText('Registration confirmed for ingest_1.')).toBeVisible();
      expect(reads).toEqual(writes);
      expect(writes).toHaveLength(1);
    } finally {
      blocked.mockRestore();
    }
  });

  it('checks a selected receipt without changing a different pending draft or retrying a write', async () => {
    const keys: string[] = [];
    const reads: string[] = [];
    const second = { ...row, sourceRef: 'library:other', id: 'ingest_2' };
    let finish!: (response: Response) => void;
    mount(async (url, init) => {
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      const key = new Headers(init?.headers).get('Idempotency-Key')!;
      if (url === listPath && init?.method === 'POST') {
        keys.push(key);
        throw Error('lost');
      }
      if (url !== '/ingest-api/registration-receipt') throw Error(url);
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeUndefined();
      expect(init?.cache).toBe('no-store');
      reads.push(key);
      if (reads.length === 1) return json({ job: second });
      if (reads.length === 2) return json({ error: 'registration_not_found' }, 404);
      if (reads.length === 3)
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return json({ job: second });
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText('No lesson sources registered.');
    const field = screen.getByLabelText('Source reference');
    for (const job of [row, second]) {
      fireEvent.change(field, { target: { value: job.sourceRef } });
      await click('Register source');
      await screen.findByRole('alert');
      await click('Refresh');
      await screen.findByText('No lesson sources registered.');
    }
    await click('Unconfirmed registrations (2)');
    const lookup = 'Find original receipt for ' + row.sourceRef;
    for (let n = 1; n <= 2; n++) {
      await click(lookup);
      await screen.findByRole('alert');
      await screen.findByRole('button', { name: lookup });
      expect(field).toHaveValue(second.sourceRef);
      expect(reads).toHaveLength(n);
    }
    await click(lookup);
    expect(field).toBeDisabled();
    fireEvent(window, new Event('pagehide'));
    await act(async () => finish(json({ job: row })));
    expect(screen.queryByText('Registration confirmed for ingest_1.')).toBeNull();
    fireEvent(window, new Event('pageshow'));
    await waitFor(() =>
      expect(screen.getByText('Registration confirmed for ingest_1.')).toHaveFocus(),
    );
    expect(field).toHaveValue(second.sourceRef);
    await click('Unconfirmed registrations (1)');
    expect(screen.queryByRole('button', { name: lookup })).toBeNull();
    await click('Find original receipt for ' + second.sourceRef);
    await screen.findByText('Registration confirmed for ingest_2.');
    expect(field).toHaveValue('');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
    expect(reads).toEqual([keys[0], keys[0], keys[0], keys[1]]);
  });

  it('finds the original receipt after a lost response without submitting another registration', async () => {
    let key = '';
    let writes = 0,
      checks = 0;
    mount(async (url, init) => {
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      const requestKey = new Headers(init?.headers).get('Idempotency-Key');
      if (url === listPath && init?.method === 'POST') {
        key = requestKey ?? '';
        writes++;
        throw new Error('lost response');
      }
      if (url !== '/ingest-api/registration-receipt') throw Error(url);
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeUndefined();
      expect(init?.cache).toBe('no-store');
      expect(requestKey).toBe(key);
      checks++;
      if (checks === 1) return json({ error: 'registration_not_found' }, 404);
      if (checks === 2) return json({ job: { ...row, requestedByGuardianId: 'other' } });
      if (checks === 3) return json({ job: { ...row, sourceRef: 'library:different' } });
      return json({ job: row });
    });
    await screen.findByText('No lesson sources registered.');
    const field = screen.getByLabelText('Source reference');
    await userEvent.type(field, row.sourceRef);
    await userEvent.click(screen.getByRole('button', { name: 'Register source' }));
    const check = async () =>
      userEvent.click(await screen.findByRole('button', { name: 'Find original receipt' }));
    await check();
    expect(await screen.findByRole('alert')).toHaveTextContent('No receipt was found');
    for (let i = 0; i < 2; i++) {
      await check();
      await screen.findByRole('alert');
      expect(field).toHaveValue(row.sourceRef);
      expect(screen.queryByText(/Registration confirmed/)).toBeNull();
    }
    await check();
    await screen.findByText('Registration confirmed for ingest_1.');
    expect(field).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Find original receipt' })).toBeNull();
    expect(key).toBeTruthy();
    expect([writes, checks]).toEqual([1, 4]);
    expect(document.body.textContent).not.toContain(key);
  });
  it('refreshes the queued list after staging and keeps the separate receipt', async () => {
    let writes = 0;
    const calls: string[] = [];
    mount(async (url, init) => {
      calls.push(init?.method + ' ' + url);
      if (url === firstPagePath || url === firstPagePath + '&status=queued')
        return json({ familyId: family, jobs: writes ? [] : [row], nextCursor: null });
      if (url === '/ingest-api/jobs/ingest_1/stage' && init?.method === 'POST') {
        writes++;
        return json({ job: { ...row, status: 'staged' } });
      }
      throw Error(url);
    });
    await screen.findByText(row.sourceRef);
    await userEvent.selectOptions(screen.getByLabelText('Source status'), 'queued');
    await userEvent.click(await screen.findByRole('button', { name: 'Stage source ingest_1' }));
    await screen.findByText('No sources with this status.');
    await waitFor(() => expect(screen.getByText('Source staged for ingest_1.')).toHaveFocus());
    expect(screen.queryByText(row.sourceRef)).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Choose a parent profile for ingest_1' }),
    ).toBeEnabled();
    expect(calls).toEqual([
      'GET ' + firstPagePath,
      'GET ' + firstPagePath + '&status=queued',
      'POST /ingest-api/jobs/ingest_1/stage',
      'GET ' + firstPagePath + '&status=queued',
    ]);
  });

  it.each(['lost', 'late'])(
    'retains a %s registration through navigation and a different lesson',
    async (outcome) => {
      const keys: string[] = [];
      let finish!: (response: Response) => void;
      mount(
        async (url, init) => {
          if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
          if (url !== listPath || init?.method !== 'POST') throw Error(url);
          const { sourceRef } = JSON.parse(String(init.body));
          keys.push(new Headers(init.headers).get('Idempotency-Key') ?? '');
          if (keys.length === 1) {
            if (outcome === 'lost') throw Error('response lost');
            return new Promise<Response>((resolve) => {
              finish = resolve;
            });
          }
          return json({ job: { ...row, sourceRef } });
        },
        'guardian',
        <App />,
      );
      const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
      const input = () => screen.getByLabelText('Source reference');
      const open = async () => {
        await click('Lesson sources');
        await screen.findByText('No lesson sources registered.');
        expect(input()).toHaveValue('');
      };
      await open();
      await userEvent.type(input(), ' ' + row.sourceRef + ' ');
      await click('Register source');
      if (outcome === 'lost') await screen.findByRole('alert');
      await click('Home');
      if (outcome === 'late')
        await act(async () => {
          finish(json({ job: row }));
        });
      await open();
      await userEvent.type(input(), row.sourceRef + '-other');
      await click('Register source');
      await screen.findByText('Registration confirmed for ingest_1.');
      await waitFor(() => expect(input()).toBeEnabled());
      await userEvent.type(input(), row.sourceRef);
      expect(keys).toHaveLength(2);
      expect(screen.getByText(/A previous registration was not confirmed/)).toBeVisible();
      await click('Register source');
      await waitFor(() => expect(input()).toBeEnabled());
      expect(keys[0]).toBeTruthy();
      expect(keys[1]).not.toBe(keys[0]);
      expect(keys[2]).toBe(keys[0]);
      await userEvent.type(input(), row.sourceRef);
      expect(screen.queryByText(/A previous registration was not confirmed/)).toBeNull();
      await click('Register source');
      await waitFor(() => expect(keys).toHaveLength(4));
      expect(keys[3]).not.toBe(keys[0]);
      for (const store of [localStorage, sessionStorage]) {
        expect(JSON.stringify(store)).not.toContain(row.sourceRef);
        expect(JSON.stringify(store)).not.toContain(keys[0]);
      }
    },
  );

  it.each(['registration', 'lookup'])(
    'holds a hidden %s until the source form returns',
    async (action) => {
      const keys: string[] = [];
      let reads = 0;
      let finish!: (r: Response) => void;
      mount(async (url, init) => {
        if (url === firstPagePath) {
          reads++;
          return json({ familyId: family, jobs: [], nextCursor: null });
        }
        keys.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        if (action === 'lookup' && init?.method === 'POST') throw Error('interrupted');
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      });
      await screen.findByText('No lesson sources registered.');
      const field = screen.getByLabelText('Source reference');
      await userEvent.type(field, row.sourceRef);
      await userEvent.click(screen.getByRole('button', { name: 'Register source' }));
      if (action === 'lookup')
        await userEvent.click(await screen.findByRole('button', { name: 'Find original receipt' }));
      fireEvent(window, new Event('pagehide'));
      await act(async () => finish(json({ job: row }, action === 'lookup' ? 200 : 201)));
      expect(screen.queryByText(/Registration confirmed/)).toBeNull();
      expect(field).toHaveValue(row.sourceRef);
      expect(reads).toBe(1);
      fireEvent(window, new Event('pageshow'));
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() =>
        expect(screen.getByText('Registration confirmed for ingest_1.')).toHaveFocus(),
      );
      expect(field).toHaveValue('');
      expect(reads).toBe(2);
      expect(keys[0]).toBeTruthy();
      expect(keys).toEqual(action === 'lookup' ? [keys[0], keys[0]] : [keys[0]]);
    },
  );

  it('keeps the original key when leaving a receipt lookup before its reply', async () => {
    const keys: string[] = [];
    let finish!: (r: Response) => void;
    mount(
      async (url, init) => {
        if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
        keys.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        if (url === listPath && init?.method === 'POST') throw Error('lost response');
        if (url !== '/ingest-api/registration-receipt' || init?.method !== 'GET') throw Error(url);
        if (keys.length === 2)
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        return json({ job: row });
      },
      'guardian',
      <App />,
    );
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    async function open() {
      await click('Lesson sources');
      await screen.findByText('No lesson sources registered.');
      await userEvent.type(screen.getByLabelText('Source reference'), row.sourceRef);
    }
    await open();
    await click('Register source');
    await click('Find original receipt');
    await click('Home');
    await act(async () => finish(json({ job: row })));
    await open();
    await click('Find original receipt');
    await screen.findByText('Registration confirmed for ingest_1.');
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0], keys[0]]);
  });
  it('never reuses an interrupted registration after changing guardian settings', async () => {
    const keys: string[] = [];
    mount(
      async (url, init) => {
        if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
        if (url !== listPath || init?.method !== 'POST') throw Error(url);
        keys.push(new Headers(init.headers).get('Idempotency-Key') ?? '');
        return json({}, 503);
      },
      'guardian',
      <App />,
    );
    const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
    for (const guardian of ['guardian', 'another', 'guardian']) {
      await click('Dev settings');
      const field = screen.getByLabelText('Guardian id');
      await userEvent.clear(field);
      await userEvent.type(field, guardian);
      await click('Save');
      await click('Lesson sources');
      await screen.findByText('No lesson sources registered.');
      await userEvent.type(screen.getByLabelText('Source reference'), row.sourceRef);
      expect(screen.queryByText(/A previous registration was not confirmed/)).toBeNull();
      await click('Register source');
      await screen.findByRole('alert');
    }
    expect(keys.every(Boolean)).toBe(true);
    expect(new Set(keys).size).toBe(3);
  });
  it('keeps local paths off the wire even on direct submission and clears the hint after an edit', async () => {
    const calls: string[] = [];
    mount(async (url, init) => {
      calls.push(init?.method + ' ' + url);
      return json({ familyId: family, jobs: [], nextCursor: null });
    });
    await screen.findByText('No lesson sources registered.');
    const ref = screen.getByLabelText('Source reference');
    const submit = screen.getByRole('button', { name: 'Register source' });
    await userEvent.type(ref, 'file:/private/lesson.mp4');
    expect(submit).toBeDisabled();
    expect(ref).toHaveAttribute('aria-invalid', 'true');
    expect(ref).toHaveAccessibleDescription(/Enter an external reference/);
    await userEvent.keyboard('{Enter}');
    fireEvent.submit(ref.closest('form')!);
    expect(calls).toEqual(['GET ' + firstPagePath]);
    expect(screen.queryByText(/A previous registration was not confirmed/)).toBeNull();
    await userEvent.clear(ref);
    await userEvent.type(ref, '  library:demo/test  ');
    expect(submit).toBeEnabled();
    expect(ref).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText(/Enter an external reference/)).toBeNull();
  });

  it('checks an interrupted reference without overwriting edits or retrying a write', async () => {
    const writes: string[] = [];
    let reads = 0;
    mount(
      async (url, init) => {
        if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
        if (url !== listPath) throw Error(url);
        if (init?.method === 'POST') {
          writes.push(new Headers(init.headers).get('Idempotency-Key') ?? '');
          return writes.length === 1 ? json({}, 503) : json({ job: row });
        }
        reads++;
        return json({ familyId: family, jobs: [row] });
      },
      'guardian',
      <App />,
    );
    const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
    await click('Lesson sources');
    await screen.findByText('No lesson sources registered.');
    await userEvent.type(screen.getByLabelText('Source reference'), row.sourceRef);
    await click('Register source');
    await screen.findByRole('alert');
    await click('Home');
    await click('Lesson sources');
    await screen.findByText('No lesson sources registered.');
    const input = screen.getByLabelText('Source reference');
    expect(input).toHaveValue('');
    const review = 'Unconfirmed registrations (1)';
    await click(review);
    const check = 'Check ' + row.sourceRef;
    await userEvent.type(input, 'library:another');
    expect(screen.getByRole('button', { name: check })).toBeDisabled();
    expect(input).toHaveValue('library:another');
    await userEvent.clear(input);
    await click(check);
    await screen.findByText(/Exact matches across all family registrations: 1/);
    expect(input).toHaveValue(row.sourceRef);
    expect(screen.getByRole('searchbox')).toHaveValue(row.sourceRef);
    expect(reads).toBe(1);
    expect(writes).toHaveLength(1);
    expect(screen.getByRole('button', { name: review })).toHaveAttribute('aria-expanded', 'false');
    await click('Register source');
    await screen.findByText('Registration confirmed for ingest_1.');
    expect(writes).toEqual([writes[0], writes[0]]);
    expect(screen.queryByRole('button', { name: review })).toBeNull();
  });

  it('shows only a local reminder on Home and opens references after a successful page read', async () => {
    const calls: string[] = [];
    let fail = false;
    const writes: string[] = [];
    mount(
      async (url, init) => {
        calls.push(url);
        if (url === firstPagePath)
          return fail ? json({}, 503) : json({ familyId: family, jobs: [], nextCursor: null });
        if (url === listPath && init?.method === 'POST') {
          writes.push(new Headers(init.headers).get('Idempotency-Key')!);
          return json({}, 503);
        }
        throw Error(url);
      },
      'guardian',
      <App />,
    );
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    const reminder = 'Review unconfirmed registrations in this tab (1)';
    const panel = 'Unconfirmed registrations (1)';
    expect(screen.queryByText(reminder)).toBeNull();
    await click('Lesson sources');
    await screen.findByText('No lesson sources registered.');
    await userEvent.type(screen.getByLabelText('Source reference'), row.sourceRef);
    await click('Register source');
    await screen.findByRole('alert');
    await click('Home');
    expect(screen.getByText(reminder)).toBeVisible();
    expect(document.body.textContent).not.toContain(row.sourceRef);
    expect(document.body.textContent).not.toContain(writes[0]);
    expect(calls).toEqual([firstPagePath, listPath]);
    fail = true;
    await click(reminder);
    await screen.findByRole('alert');
    expect(screen.queryByText(panel)).toBeNull();
    expect(document.body.textContent).not.toContain(row.sourceRef);
    fail = false;
    await click('Refresh');
    expect(await screen.findByRole('button', { name: panel })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('Check ' + row.sourceRef)).toBeVisible();
    expect(screen.getByLabelText('Source reference')).toHaveValue('');
    expect(calls).toEqual([firstPagePath, listPath, firstPagePath, firstPagePath]);
    await click('Home');
    await click('Lesson sources');
    expect(await screen.findByRole('button', { name: panel })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await click('Dev settings');
    const id = screen.getByLabelText('Guardian id');
    await userEvent.clear(id);
    await userEvent.type(id, 'another');
    await click('Save');
    await click('Home');
    expect(screen.queryByText(reminder)).toBeNull();
    expect(writes).toHaveLength(1);
  });

  it('checks only visible receipt keys without consuming them and stops on an unverified response', async () => {
    const jobs = [
      row,
      { ...row, id: 'ingest_2', sourceRef: 'library:demo/lesson-2' },
      { ...row, id: 'ingest_3', sourceRef: 'library:alternate' },
    ];
    const writes: string[] = [];
    const reads: string[] = [];
    let bad = false;
    mount(async (url, init) => {
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      const key = new Headers(init?.headers).get('Idempotency-Key')!;
      if (url === listPath && init?.method === 'POST') {
        writes.push(key);
        return json({}, 503);
      }
      if (url !== '/ingest-api/registration-receipt') throw Error(url);
      reads.push(key);
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeUndefined();
      expect(init?.cache).toBe('no-store');
      const job = jobs[writes.indexOf(key)];
      if (job === jobs[1])
        return bad ? json({ job: row }) : json({ error: 'registration_not_found' }, 404);
      return json({ job });
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText('No lesson sources registered.');
    const draft = screen.getByLabelText('Source reference');
    for (const job of jobs) {
      fireEvent.change(draft, { target: { value: job.sourceRef } });
      await click('Register source');
      await screen.findByRole('alert');
      await click('Refresh');
      await screen.findByText('No lesson sources registered.');
    }
    fireEvent.change(draft, { target: { value: 'library:keep-me' } });
    await click('Unconfirmed registrations (3)');
    const search = screen.getByLabelText('Search unconfirmed references');
    fireEvent.change(search, { target: { value: 'lesson-' } });
    await click('Check visible receipts (2)');
    await screen.findByText('Checked 2 of 2 visible receipts.');
    expect(reads).toEqual(writes.slice(0, 2));
    const first = screen.getByText('Check ' + row.sourceRef).closest('li')!;
    expect(within(first).getByText('Original receipt found')).toBeVisible();
    expect(screen.getByText(/No receipt found yet/)).toBeVisible();
    await click('Clear unconfirmed filters');
    expect(screen.queryByText('Original receipt found')).toBeNull();
    bad = true;
    await click('Check visible receipts (3)');
    await screen.findByText(/Could not verify the next receipt/);
    expect(screen.getByText('Checked 1 of 3 visible receipts.')).toBeVisible();
    expect(reads).toEqual([...writes.slice(0, 2), ...writes.slice(0, 2)]);
    expect(screen.getByText('Original receipt found')).toBeVisible();
    const receiptButton = (ref: string) =>
      screen.getByRole('button', { name: 'Find original receipt for ' + ref });
    await click('Unchecked (2)');
    expect(receiptButton(jobs[1]!.sourceRef)).toHaveFocus();
    expect(receiptButton(jobs[1]!.sourceRef)).toHaveAccessibleDescription('Not checked yet');
    await click('Next with this result');
    expect(receiptButton(jobs[2]!.sourceRef)).toHaveFocus();
    expect(reads).toHaveLength(4);
    await click('Resume unchecked receipts (2)');
    await screen.findByText(/Could not verify the next receipt/);
    expect(reads.slice(4)).toEqual([writes[1]]);
    bad = false;
    await click('Resume unchecked receipts (2)');
    await screen.findByText('Checked 3 of 3 visible receipts.');
    expect(reads.slice(5)).toEqual(writes.slice(1));
    expect(screen.getAllByText('Original receipt found')).toHaveLength(2);
    expect(screen.getByText(/No receipt found yet/)).toBeVisible();
    expect(screen.queryByText(/Resume unchecked/)).toBeNull();
    expect(screen.queryByText('Unchecked (2)')).toBeNull();
    await click('Found (2)');
    expect(receiptButton(row.sourceRef)).toHaveFocus();
    await click('Next with this result');
    expect(receiptButton(jobs[2]!.sourceRef)).toHaveFocus();
    await userEvent.click(
      within(receiptButton(jobs[2]!.sourceRef).closest('li')!).getByText('Back to receipt results'),
    );
    expect(screen.getByText('Found (2)')).toHaveFocus();
    await click('Not found yet (1)');
    expect(receiptButton(jobs[1]!.sourceRef)).toHaveFocus();
    expect(reads).toHaveLength(7);
    bad = true;
    await click('Check visible receipts (3)');
    await screen.findByText(/Could not verify the next receipt/);
    expect(reads.slice(7)).toEqual(writes.slice(0, 2));
    fireEvent.change(search, { target: { value: 'lesson-' } });
    expect(screen.queryByText(/Resume unchecked/)).toBeNull();
    expect(screen.queryByRole('group', { name: 'Receipt results' })).toBeNull();
    expect(screen.queryByText('Original receipt found')).toBeNull();
    expect(draft).toHaveValue('library:keep-me');
    expect(writes).toHaveLength(3);
    for (const key of writes) expect(document.body.textContent).not.toContain(key);
    await click('Find original receipt for ' + row.sourceRef);
    await screen.findByText('Registration confirmed for ingest_1.');
    expect(reads.at(-1)).toBe(writes[0]);
    expect(await screen.findByText('Unconfirmed registrations (2)')).toBeVisible();
    expect(draft).toHaveValue('library:keep-me');
  });

  it('retires a receipt sweep on stop, filter changes, hiding or closing the panel', async () => {
    const reads: string[] = [];
    let finish!: (result: Response) => void;
    mount(async (url, init) => {
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      if (url === listPath && init?.method === 'POST') return json({}, 503);
      if (url !== '/ingest-api/registration-receipt') throw Error(url);
      reads.push(new Headers(init?.headers).get('Idempotency-Key')!);
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText('No lesson sources registered.');
    for (const value of [row.sourceRef, 'library:other']) {
      fireEvent.change(screen.getByLabelText('Source reference'), { target: { value } });
      await click('Register source');
      await screen.findByRole('alert');
      await click('Refresh');
      await screen.findByText('No lesson sources registered.');
    }
    const panel = 'Unconfirmed registrations (2)';
    await click(panel);
    for (const change of ['stop', 'filter', 'hide', 'exact', 'draft', 'close']) {
      const before = reads.length;
      await click('Check visible receipts (2)');
      await screen.findByText('Checked 0 of 2 visible receipts.');
      if (change === 'stop') await click('Stop checking and clear results');
      if (change === 'filter')
        fireEvent.change(screen.getByLabelText('Search unconfirmed references'), {
          target: { value: 'library' },
        });
      if (change === 'hide')
        act(() => {
          window.dispatchEvent(new Event('pagehide'));
          window.dispatchEvent(new Event('pageshow'));
        });
      if (change === 'draft') {
        await click('Show this draft in unconfirmed registrations');
        expect(screen.getByLabelText('Search unconfirmed references')).toHaveValue('library:other');
        expect(screen.getByText('Check visible receipts (1)')).toBeVisible();
        await click('Clear unconfirmed filters');
      }
      if (change === 'exact') {
        await userEvent.click(screen.getByLabelText('Match the entire unconfirmed reference'));
        expect(screen.queryByText('Check visible receipts (2)')).toBeNull();
        await click('Clear unconfirmed filters');
      }
      if (change === 'close') {
        await click(panel);
        await click(panel);
      }
      await act(async () => finish(json({ job: row })));
      expect(reads.length).toBe(before + 1);
      expect(screen.queryByText('Original receipt found')).toBeNull();
      expect(screen.queryByText(/visible receipts\.$/)).toBeNull();
    }
    expect(new Set(reads).size).toBe(1);
  });

  it('filters local retry references without sending the query or changing the draft', async () => {
    const calls: string[] = [];
    mount(async (url, init) => {
      calls.push(url);
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      if (url === listPath && init?.method === 'POST') return json({}, 503);
      if (url === listPath) return json({ familyId: family, jobs: [row] });
      throw Error(url);
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    const draft = await screen.findByLabelText('Source reference');
    const other = 'library:demo/lesson-20';
    for (const ref of [row.sourceRef, other]) {
      fireEvent.change(draft, { target: { value: ref } });
      await click('Register source');
      await screen.findByRole('alert');
      await click('Refresh');
      await screen.findByText('No lesson sources registered.');
    }
    fireEvent.change(draft, { target: { value: 'library:separate' } });
    const menu = 'Unconfirmed registrations (2)';
    const locate = 'Show this draft in unconfirmed registrations';
    const original = [...calls];
    expect(screen.queryByText(locate)).toBeNull();
    fireEvent.change(draft, { target: { value: other.toUpperCase() } });
    expect(screen.queryByText(locate)).toBeNull();
    fireEvent.change(draft, { target: { value: '  ' + other + '  ' } });
    await click(locate);
    expect(screen.getByLabelText('Search unconfirmed references')).toHaveFocus();
    expect(screen.getByLabelText('Search unconfirmed references')).toHaveValue(other);
    expect(screen.getByLabelText('Match the entire unconfirmed reference')).toBeChecked();
    expect(screen.getByText('Check visible receipts (1)')).toBeVisible();
    expect(draft).toHaveValue('  ' + other + '  ');
    expect(calls).toEqual(original);
    await click(menu);
    await click(menu);
    const label = 'Search unconfirmed references';
    const search = screen.getByRole('searchbox', { name: label });
    const exact = screen.getByLabelText('Match the entire unconfirmed reference');
    await userEvent.click(exact);
    expect(screen.getByText(/Enter the full reference/)).toBeVisible();
    expect(screen.queryByText(/Check visible receipts/)).toBeNull();
    for (const value of ['  ', other.toUpperCase(), other.slice(0, -1)]) {
      fireEvent.change(search, { target: { value } });
      expect(screen.queryByText('Check ' + other)).toBeNull();
    }
    fireEvent.change(search, { target: { value: '  ' + other + '  ' } });
    expect(screen.getByText('Check ' + other)).toBeVisible();
    expect(screen.getByText('Check visible receipts (1)')).toBeVisible();
    await click('Clear unconfirmed filters');
    expect(exact).not.toBeChecked();
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: '  LeSSON-20  ' } });
    expect(screen.queryByText('Check ' + row.sourceRef)).toBeNull();
    expect(screen.getByText('Check ' + other)).toBeVisible();
    expect(screen.getByText('Showing 1 of 2 unconfirmed references.')).toBeVisible();
    expect(calls).toEqual(original);
    await click('Check all unconfirmed references');
    await screen.findByText(/Family history contains 1 of 2 references/);
    expect(search).toHaveValue('  LeSSON-20  ');
    const filter = screen.getByLabelText('Filter by family history');
    await userEvent.selectOptions(filter, 'queued');
    expect(screen.getByText(/No references match these filters/)).toBeVisible();
    expect(screen.queryByText('Check ' + other)).toBeNull();
    await click(locate);
    expect(filter).toHaveValue('all');
    expect(search).toHaveFocus();
    expect(search).toHaveValue(other);
    expect(exact).toBeChecked();
    expect(screen.getByText('Check ' + other)).toBeVisible();
    fireEvent.change(draft, { target: { value: 'library:separate' } });
    expect(search).toHaveValue(other);
    await click('Clear unconfirmed filters');
    expect(search).toHaveFocus();
    expect(search).toHaveValue('');
    expect(filter).toHaveValue('all');
    expect(screen.getByText('Showing 2 of 2 unconfirmed references.')).toBeVisible();
    expect(screen.getByText('Check ' + row.sourceRef)).toBeVisible();
    fireEvent.change(search, { target: { value: '.*' } });
    expect(screen.getByText(/No references match these filters/)).toBeVisible();
    await click(menu);
    await click(menu);
    expect(screen.getByLabelText(label)).toHaveValue('');
    expect(screen.queryByLabelText('Filter by family history')).toBeNull();
    expect(draft).toHaveValue('library:separate');
    expect(calls).toEqual([...original, listPath]);
  });

  it('checks interrupted references in one full read, rejects partial counts and keeps separate retries', async () => {
    const keys: string[] = [];
    let reads = 0;
    const second = 'library:demo/lesson-10';
    const draft = 'library:separate';
    mount(async (url, init) => {
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      if (url !== listPath) throw Error(url);
      if (init?.method === 'POST') {
        keys.push(new Headers(init.headers).get('Idempotency-Key')!);
        if (keys.length <= 2) return json({}, 503);
        return json({ job: { ...row, sourceRef: JSON.parse(String(init.body)).sourceRef } });
      }
      reads++;
      return json({
        familyId: family,
        jobs: [
          row,
          { ...row, id: 'two', requestedByGuardianId: 'other-id', status: 'failed' },
          { ...row, id: 'extra', sourceRef: second + '0' },
        ],
        ...(reads === 2 && { nextCursor: 'more' }),
      });
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText('No lesson sources registered.');
    const input = screen.getByLabelText('Source reference');
    for (const ref of [row.sourceRef, second]) {
      await userEvent.clear(input);
      await userEvent.type(input, ref);
      await click('Register source');
      await screen.findByRole('alert');
      await click('Refresh');
      await screen.findByText('No lesson sources registered.');
    }
    await userEvent.clear(input);
    await userEvent.type(input, draft);
    const menu = 'Unconfirmed registrations (2)';
    const check = 'Check all unconfirmed references';
    await click(menu);
    expect(reads).toBe(0);
    await click(check);
    await screen.findByText(/Family history contains 1 of 2 references/);
    expect(reads).toBe(1);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
    for (const [ref, count] of [
      [row.sourceRef, 1],
      [second, 0],
    ] as const) {
      const item = screen.getByRole('button', { name: 'Check ' + ref }).closest('li')!;
      expect(
        within(item).getByText('Registered by you: ' + count + ' · By other guardians: ' + count),
      ).toBeVisible();
    }
    expect(screen.queryByText(/other-id/)).toBeNull();
    expect(screen.getByText('Queued: 1 · Staged: 0 · Failed: 1')).toBeVisible();
    const summary = screen.getByText('Matches by status and guardian');
    const breakdown = summary.closest('details')!;
    expect(breakdown).not.toHaveAttribute('open');
    await userEvent.click(summary);
    expect(within(breakdown).getByText('Queued · Me (1)')).toBeVisible();
    expect(within(breakdown).getByText('Failed · Other guardians (1)')).toBeVisible();
    expect(breakdown).not.toHaveTextContent('other-id');
    expect(breakdown).not.toHaveTextContent('Queued · Other guardians');
    expect(within(breakdown).queryByRole('button')).toBeNull();
    expect(input).toHaveValue(draft);
    expect(keys).toHaveLength(2);
    expect(reads).toBe(1);
    const filterLabel = 'Filter by family history';
    const filter = screen.getByLabelText(filterLabel);
    expect(within(filter).getByRole('option', { name: 'No exact match (1)' })).toBeTruthy();
    for (const [option, expected] of [
      ['missing', [second]],
      ['failed', [row.sourceRef]],
      ['staged', []],
      ['queued', [row.sourceRef]],
      ['all', [row.sourceRef, second]],
    ] as const) {
      await userEvent.selectOptions(filter, option);
      expect(
        screen.getByText('Showing ' + expected.length + ' of 2 unconfirmed references.'),
      ).toBeVisible();
      expect(
        screen
          .queryAllByRole('button', { name: /^Check library:/ })
          .map((button) => button.textContent),
      ).toEqual(expected.map((ref) => 'Check ' + ref));
    }
    expect(keys).toHaveLength(2);
    expect(reads).toBe(1);
    expect(input).toHaveValue(draft);
    await userEvent.selectOptions(filter, 'missing');
    await click(check);
    await screen.findByText(/Could not check the complete family history/);
    expect(screen.queryByText(/Registered by you/)).toBeNull();
    expect(screen.queryByLabelText(filterLabel)).toBeNull();
    expect(screen.queryByText(/Queued: 1/)).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Check library:/ })).toHaveLength(2);
    expect(input).toHaveValue(draft);
    expect(screen.queryByRole('searchbox', { name: 'Source reference or job ID' })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Search unconfirmed references' })).toHaveValue(
      '',
    );
    await click(check);
    await screen.findByText(/Family history contains 1 of 2 references/);
    expect(reads).toBe(3);
    expect(screen.getByLabelText(filterLabel)).toHaveValue('all');
    await click(menu);
    await click(menu);
    expect(screen.queryByText(/Family history contains/)).toBeNull();
    await userEvent.clear(input);
    await click('Check ' + second);
    await screen.findByText(/Exact matches across all family registrations: 0/);
    await click('Register source');
    await screen.findByText('Registration confirmed for ingest_1.');
    expect(keys).toEqual([keys[0], keys[1], keys[1]]);
    await click('Unconfirmed registrations (1)');
    expect(screen.getByRole('button', { name: 'Check ' + row.sourceRef })).toBeEnabled();
  });

  it('groups interrupted references by the guardians with an exact registration, once each', async () => {
    const refs = ['library:a', 'library:b', 'library:c', 'library:d'];
    let reads = 0;
    let writes = 0;
    const job = (id: string, ref: string, guardian = 'guardian') => ({
      ...row,
      id,
      sourceRef: ref,
      requestedByGuardianId: guardian,
    });
    let jobs = [
      job('one', 'library:a'),
      job('two', 'library:a'),
      job('three', 'library:b', 'other-private'),
      job('four', 'library:b', 'third-private'),
      job('five', 'library:c'),
      job('six', 'library:c', 'other-private'),
      job('seven', 'library:different'),
    ];
    mount(async (url, init) => {
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      if (url !== listPath) throw Error(url);
      if (init?.method === 'POST') {
        writes++;
        return json({}, 503);
      }
      reads++;
      return json({ familyId: family, jobs });
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText('No lesson sources registered.');
    const input = screen.getByLabelText('Source reference');
    for (const ref of refs) {
      fireEvent.change(input, { target: { value: ref } });
      await click('Register source');
      await screen.findByRole('alert');
      await click('Refresh');
      await screen.findByText('No lesson sources registered.');
    }
    fireEvent.change(input, { target: { value: 'library:draft' } });
    await click('Unconfirmed registrations (4)');
    const check = 'Check all unconfirmed references';
    await click(check);
    const label = 'Filter by family history';
    const filter = await screen.findByLabelText(label);
    expect(screen.queryByText('Matches by status and guardian')).toBeNull();
    for (const [option, ref] of [
      ['Only you (1)', 'library:a'],
      ['Only other guardians (1)', 'library:b'],
      ['You and other guardians (1)', 'library:c'],
      ['No exact match (1)', 'library:d'],
    ] as const) {
      await userEvent.selectOptions(filter, within(filter).getByRole('option', { name: option }));
      expect(screen.getByRole('button', { name: /^Find library:/ })).toHaveTextContent(
        'Find ' + ref + ' in family history',
      );
      expect(screen.getByText('Showing 1 of 4 unconfirmed references.')).toBeVisible();
    }
    expect(reads).toBe(1);
    jobs = [...jobs, job('eight', 'library:b'), job('nine', 'library:d', 'other-private')];
    await click(check);
    const updated = await screen.findByLabelText(label);
    expect(updated).toHaveValue('all');
    expect(within(updated).getByRole('option', { name: 'No exact match (0)' })).toBeVisible();
    await userEvent.selectOptions(
      updated,
      within(updated).getByRole('option', { name: 'You and other guardians (2)' }),
    );
    expect(screen.getAllByRole('button', { name: /^Find library:/ })).toHaveLength(2);
    expect(screen.queryByText(/other-private|third-private/)).toBeNull();
    expect(input).toHaveValue('library:draft');
    expect(reads).toBe(2);
    expect(writes).toBe(4);
  });

  it('compares only adjacent complete checks by status and guardian without assuming a successful request', async () => {
    const second = 'library:another-lesson';
    let writes = 0;
    let reads = 0;
    let incomplete = false;
    const other = {
      ...row,
      id: 'two',
      requestedByGuardianId: 'private-other-id',
      status: 'staged',
    };
    let jobs = [row, other];
    mount(async (url, init) => {
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      if (url !== listPath) throw Error(url);
      if (init?.method === 'POST') {
        writes++;
        return json({}, 503);
      }
      reads++;
      return json({ familyId: family, jobs, ...(incomplete && { nextCursor: 'more' }) });
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText('No lesson sources registered.');
    const input = screen.getByLabelText('Source reference');
    for (const ref of [row.sourceRef, second]) {
      await userEvent.clear(input);
      await userEvent.type(input, ref);
      await click('Register source');
      await screen.findByRole('alert');
      await click('Refresh');
      await screen.findByText('No lesson sources registered.');
    }
    await click('Unconfirmed registrations (2)');
    const check = 'Check all unconfirmed references';
    const changed = /References with different counts since the last check/;
    await click(check);
    await screen.findByText(/Family history contains 1 of 2 references/);
    expect(screen.queryByText(changed)).toBeNull();
    // Both owner totals and both status totals stay equal, but who staged a lesson changes.
    jobs = [
      { ...row, status: 'staged' },
      { ...other, status: 'queued' },
    ];
    await click(check);
    expect(await screen.findByText(changed)).toHaveTextContent('check: 1.');
    expect(screen.getByText('Registered by you · Queued · Previously 1, now 0')).toBeVisible();
    expect(
      screen.getByText('Registered by another guardian · Queued · Previously 0, now 1'),
    ).toBeVisible();
    expect(screen.queryByText(/private-other-id/)).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Filter by family history'), 'changed');
    expect(screen.queryByRole('button', { name: 'Check ' + second })).toBeNull();
    expect(screen.getByRole('button', { name: 'Check ' + row.sourceRef })).toBeDisabled();
    expect(reads).toBe(2);
    jobs = [{ ...row, sourceRef: second }];
    await click(check);
    expect(await screen.findByText(changed)).toHaveTextContent('check: 2.');
    expect(screen.getByText('Registered by you · Staged · Previously 1, now 0')).toBeVisible();
    expect(screen.getByText('Registered by you · Queued · Previously 0, now 1')).toBeVisible();
    await click(check);
    expect(await screen.findByText(changed)).toHaveTextContent('check: 0.');
    expect(screen.queryByText(/Previously/)).toBeNull();
    incomplete = true;
    await click(check);
    await screen.findByText(/Could not check the complete family history/);
    incomplete = false;
    jobs = [];
    await click(check);
    await screen.findByText(/Family history contains 0 of 2 references/);
    expect(screen.queryByText(changed)).toBeNull();
    expect(screen.queryByRole('option', { name: /Changed counts/ })).toBeNull();
    expect(input).toHaveValue(second);
    expect(writes).toBe(2);
    expect(reads).toBe(6);
  });

  it('ignores a full history reply after the interrupted request panel is closed and reopened', async () => {
    let reads = 0;
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    mount(async (url, init) => {
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      if (url !== listPath) throw Error(url);
      if (init?.method === 'POST') return json({}, 503);
      if (++reads === 1) return json({ familyId: family, jobs: [{ ...row, status: 'staged' }] });
      return delayed;
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText('No lesson sources registered.');
    await userEvent.type(screen.getByLabelText('Source reference'), row.sourceRef);
    await click('Register source');
    await screen.findByRole('alert');
    await click('Refresh');
    await screen.findByText('No lesson sources registered.');
    await click('Search all sources');
    await screen.findByText('ingest_1 · Staged');
    const menu = 'Unconfirmed registrations (1)';
    await click(menu);
    await click('Check all unconfirmed references');
    expect(screen.getByText('Checking family history…')).toBeVisible();
    await click(menu);
    await click(menu);
    await act(async () => {
      finish(json({ familyId: family, jobs: [row] }));
      await delayed;
    });
    expect(screen.queryByText(/Family history contains/)).toBeNull();
    expect(screen.getByText('ingest_1 · Staged')).toBeVisible();
    expect(screen.queryByText('ingest_1 · Queued')).toBeNull();
    expect(screen.getByRole('button', { name: 'Check all unconfirmed references' })).toBeEnabled();
  });

  it.each(['staged', 'reassigned', 'removed', 'filtered', 'draft', 'unchanged'] as const)(
    'retains keyboard context after a delayed family check (%s)',
    async (outcome) => {
      let reads = 0;
      let writes = 0;
      let finish!: (response: Response) => void;
      const delayed = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      mount(async (url, init) => {
        if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
        if (url !== listPath) throw Error(url);
        if (init?.method === 'POST') {
          writes++;
          return json({}, 503);
        }
        const jobs = outcome === 'filtered' ? [row, { ...row, id: 'duplicate' }] : [row];
        return ++reads === 1 ? json({ familyId: family, jobs }) : delayed;
      });
      const click = async (name: string) =>
        userEvent.click(await screen.findByRole('button', { name }));
      await screen.findByText('No lesson sources registered.');
      const draft = screen.getByLabelText('Source reference');
      await userEvent.type(draft, row.sourceRef);
      await click('Register source');
      await screen.findByRole('alert');
      await click('Refresh');
      await screen.findByText('No lesson sources registered.');
      await click('Search all sources');
      await screen.findByText('ingest_1 · Queued');
      if (outcome === 'filtered')
        await userEvent.selectOptions(screen.getByLabelText('Registration history'), 'repeated');
      await click('Unconfirmed registrations (1)');
      const check = screen.getByRole('button', { name: 'Check all unconfirmed references' });
      check.focus();
      await userEvent.keyboard('{Enter}{Enter} ');
      expect(check).toHaveAttribute('aria-disabled', 'true');
      expect(check).toHaveFocus();
      const stage = screen.getByRole('button', { name: 'Stage source ingest_1' });
      expect(stage).toBeVisible();
      if (outcome === 'draft') draft.focus();
      else stage.focus();
      const next = {
        ...row,
        status: outcome === 'unchanged' ? 'queued' : 'staged',
        requestedByGuardianId: outcome === 'reassigned' ? 'another' : 'guardian',
      };
      await act(async () => {
        finish(json({ familyId: family, jobs: outcome === 'removed' ? [] : [next] }));
        await delayed;
      });
      expect(check).toHaveAttribute('aria-disabled', 'false');
      if (outcome === 'draft') expect(draft).toHaveFocus();
      else if (outcome === 'staged')
        expect(screen.getByText('ingest_1 · Staged').closest('li')).toHaveFocus();
      else if (outcome === 'unchanged') expect(stage).toHaveFocus();
      else expect(screen.getByRole('heading', { name: 'Family sources' })).toHaveFocus();
      expect(reads).toBe(2);
      expect(writes).toBe(1);
    },
  );

  it('updates the active family search and panel together without changing the draft or sending another read', async () => {
    let reads = 0;
    let writes = 0;
    mount(async (url, init) => {
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      if (url !== listPath) throw Error(url);
      if (init?.method === 'POST') {
        writes++;
        return json({}, 503);
      }
      reads++;
      const jobs =
        reads === 2
          ? [
              { ...row, status: 'staged' },
              { ...row, id: 'new', requestedByGuardianId: 'other' },
            ]
          : [row];
      return json({ familyId: family, jobs, ...(reads === 3 && { nextCursor: 'incomplete' }) });
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText('No lesson sources registered.');
    const field = screen.getByLabelText('Source reference');
    await userEvent.type(field, row.sourceRef);
    await click('Register source');
    await screen.findByRole('alert');
    await click('Refresh');
    await screen.findByText('No lesson sources registered.');
    await userEvent.clear(field);
    await userEvent.type(field, 'library:keep-me');
    await click('Search all sources');
    await screen.findByText('ingest_1 · Queued');
    await userEvent.type(screen.getByRole('searchbox'), 'lesson');
    await userEvent.selectOptions(screen.getByLabelText('Registered by'), 'mine');
    await click('Unconfirmed registrations (1)');
    await screen.findByText('Checking all references also refreshes your current search results.');
    const check = 'Check all unconfirmed references';
    await click(check);
    await screen.findByText('Matching sources: 1 of 2');
    expect(screen.getByText('ingest_1 · Staged')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Stage source ingest_1' })).toBeNull();
    expect(screen.getByText('Queued: 1 · Staged: 1 · Failed: 0')).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Source reference or job ID' })).toHaveValue(
      'lesson',
    );
    expect(screen.getByLabelText('Registered by')).toHaveValue('mine');
    expect(field).toHaveValue('library:keep-me');
    expect(reads).toBe(2);
    await click(check);
    await screen.findByText(/Could not check the complete family history/);
    expect(screen.getByText('ingest_1 · Staged')).toBeVisible();
    expect(screen.getByText('Matching sources: 1 of 2')).toBeVisible();
    expect(reads).toBe(3);
    expect(writes).toBe(1);
  });

  it('can find an unconfirmed registration while saving a different draft with a separate key', async () => {
    const writes: { ref: string; key: string | null }[] = [];
    const draft = 'library:separate';
    const requests: string[] = [];
    mount(async (url, init) => {
      requests.push(url);
      if (url === firstPagePath) return json({ familyId: family, jobs: [], nextCursor: null });
      if (url !== listPath) throw Error(url);
      if (init?.method !== 'POST')
        return json({ familyId: family, jobs: [{ ...row, requestedByGuardianId: 'other' }] });
      const ref = JSON.parse(String(init.body)).sourceRef;
      writes.push({ ref, key: new Headers(init.headers).get('Idempotency-Key') });
      if (writes.length === 1) return json({}, 503);
      return json({ job: ref === draft ? { ...row, id: 'separate', sourceRef: draft } : row });
    });
    const click = async (name: string) =>
      userEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText('No lesson sources registered.');
    const input = screen.getByLabelText('Source reference');
    await userEvent.type(input, row.sourceRef);
    await click('Register source');
    await screen.findByRole('alert');
    await click('Refresh');
    await screen.findByText('No lesson sources registered.');
    await userEvent.clear(input);
    await userEvent.type(input, draft);
    const menu = 'Unconfirmed registrations (1)';
    await click(menu);
    const before = requests.length;
    await click('Find ' + row.sourceRef + ' in family history');
    await screen.findByText(/This registration is still unconfirmed/);
    expect(screen.getByText('Matching sources: 1 of 1')).toBeVisible();
    expect(screen.getByRole('searchbox')).toHaveValue(row.sourceRef);
    expect(screen.getByLabelText('Match by')).toHaveValue('exact');
    expect(input).toHaveValue(draft);
    expect(requests.slice(before)).toEqual([listPath]);
    expect(writes).toHaveLength(1);
    await click('Register source');
    await screen.findByText('Registration confirmed for separate.');
    expect(screen.queryByText(/This registration is still unconfirmed/)).toBeNull();
    await click(menu);
    await click('Check ' + row.sourceRef);
    await screen.findByText(/Exact matches across all family registrations: 1/);
    await click('Register source');
    await screen.findByText('Registration confirmed for ingest_1.');
    expect(writes.map((w) => w.ref)).toEqual([row.sourceRef, draft, row.sourceRef]);
    expect(writes[0]!.key).toBeTruthy();
    expect(writes[1]!.key).toBeTruthy();
    expect(writes[1]!.key).not.toEqual(writes[0]!.key);
    expect(writes[2]!.key).toEqual(writes[0]!.key);
  });

  it('recovers a lost registration response with its original key and stages only on request', async () => {
    const keys: string[] = [];
    const stages: string[] = [];
    mount(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('x-family-id')).toBe(family);
      expect(headers.get('x-guardian-id')).toBe('guardian');
      if (url === firstPagePath && init?.method === 'GET')
        return json({ familyId: family, jobs: keys.length ? [row] : [], nextCursor: null });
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
    const stage = await screen.findByRole('button', { name: 'Stage source ingest_1' });
    expect(screen.getAllByText(row.sourceRef)).toHaveLength(1);
    expect(stages).toEqual([]);
    await userEvent.click(stage);
    expect(await screen.findByText('Source staged for ingest_1.')).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Stage source ingest_1' })).not.toBeInTheDocument();
    expect(stages).toHaveLength(1);
  });
  it('reads the current stage after the stage response is lost', async () => {
    let staged = false;
    let writes = 0;
    mount(async (url, init) => {
      if (init?.method === 'GET' && url === firstPagePath)
        return json({
          familyId: family,
          jobs: [{ ...row, status: staged ? 'staged' : 'queued' }],
          nextCursor: null,
        });
      if (init?.method === 'POST' && url.endsWith('/stage')) {
        staged = true;
        writes++;
        throw Error('lost response');
      }
      throw Error(url);
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Stage source ingest_1' }));
    await screen.findByRole('alert');
    const stageAgain = screen.queryByRole('button', { name: 'Stage source ingest_1' });
    if (stageAgain) expect(stageAgain).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('ingest_1 · Staged');
    expect(screen.queryByRole('button', { name: 'Stage source ingest_1' })).not.toBeInTheDocument();
    expect(writes).toBe(1);
  });

  it('keeps foreign rows out of the family list', async () => {
    mount(async () =>
      json({ familyId: family, jobs: [{ ...row, familyId: 'other' }], nextCursor: null }),
    );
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

const sources = Array.from({ length: 12 }, (_, i) => ({
  ...row,
  id: 'source-' + (12 - i),
  sourceRef: 'library:lesson-' + (12 - i),
}));
const olderAnchor = sources[9]!.id;
const olderPagePath = firstPagePath + '&cursor=' + olderAnchor;

function visibleSources() {
  return screen.getAllByText(/^library:lesson-/).map((item) => item.textContent);
}

describe('source history pages', () => {
  it('jumps directly from page three to refreshed family sources and resets the page history', async () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({
      ...row,
      id: 'item-' + i,
      sourceRef: 'library:lesson-' + i,
    }));
    const reads: string[] = [];
    mount(async (url, init) => {
      expect(init?.method).toBe('GET');
      reads.push(url);
      const cursor = new URL(url, 'http://local').searchParams.get('cursor');
      const start = cursor === null ? 0 : rows.findIndex((item) => item.id === cursor) + 1;
      const jobs = rows.slice(start, start + 10);
      return json({
        familyId: family,
        jobs,
        nextCursor: rows.length > start + 10 ? jobs[9]!.id : null,
      });
    });
    const newest = { name: 'Back to newest sources' };
    await userEvent.click(await screen.findByRole('button', { name: 'Older sources' }));
    await screen.findByText('library:lesson-10');
    expect(screen.queryByRole('button', newest)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Older sources' }));
    await screen.findByText('library:lesson-20');
    rows.unshift({ ...row, id: 'fresh', sourceRef: 'library:lesson-new' });
    await userEvent.click(screen.getByRole('button', newest));
    await screen.findByText('library:lesson-new');
    expect(screen.getByRole('heading', { name: 'Family sources' })).toHaveFocus();
    expect(screen.queryByRole('button', newest)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Newer sources' })).not.toBeInTheDocument();
    expect(visibleSources()).toEqual(rows.slice(0, 10).map((item) => item.sourceRef));
    await userEvent.click(screen.getByRole('button', { name: 'Older sources' }));
    await screen.findByText('library:lesson-9');
    expect(reads).toEqual([
      firstPagePath,
      firstPagePath + '&cursor=item-9',
      firstPagePath + '&cursor=item-19',
      firstPagePath,
      firstPagePath + '&cursor=item-8',
    ]);
  });

  it('stages in place on an older page and registers the next lesson on the newest page', async () => {
    const rows = sources.map((item) => ({ ...item }));
    const older = rows[10]!;
    const newest = { ...row, id: 'source-13', sourceRef: 'library:lesson-13' };
    const writes: string[] = [];
    mount(async (url, init) => {
      if (init?.method === 'GET') {
        const params = new URL(url, 'http://local').searchParams;
        expect(params.get('limit')).toBe('10');
        const cursor = params.get('cursor');
        const offset = cursor === null ? 0 : rows.findIndex((item) => item.id === cursor) + 1;
        if (cursor !== null) expect(offset).toBeGreaterThan(0);
        const page = rows.slice(offset, offset + 10);
        return json({
          familyId: family,
          jobs: page,
          nextCursor: rows.length > offset + 10 ? page[9]!.id : null,
        });
      }
      writes.push(url);
      if (url === '/ingest-api/jobs/' + older.id + '/stage') {
        older.status = 'staged';
        return json({ job: older });
      }
      if (url === listPath && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ sourceRef: newest.sourceRef });
        rows.unshift(newest);
        return json({ job: newest }, 201);
      }
      throw Error(url);
    });
    await screen.findByText(sources[0]!.sourceRef);
    expect(visibleSources()).toEqual(sources.slice(0, 10).map((item) => item.sourceRef));
    await userEvent.click(screen.getByRole('button', { name: 'Older sources' }));
    await screen.findByText(older.sourceRef);
    expect(screen.getByRole('heading', { name: 'Family sources' })).toHaveFocus();
    expect(visibleSources()).toEqual(sources.slice(10).map((item) => item.sourceRef));
    await userEvent.click(screen.getByRole('button', { name: 'Stage source ' + older.id }));
    await screen.findByRole('button', { name: 'Choose a parent profile for ' + older.id });
    expect(visibleSources()).toEqual(sources.slice(10).map((item) => item.sourceRef));
    await userEvent.click(screen.getByRole('button', { name: 'Newer sources' }));
    await screen.findByText(sources[0]!.sourceRef);
    await userEvent.click(screen.getByRole('button', { name: 'Older sources' }));
    await screen.findByText(older.sourceRef);
    await userEvent.type(screen.getByLabelText('Source reference'), newest.sourceRef);
    await userEvent.click(screen.getByRole('button', { name: 'Register source' }));
    await screen.findByText(newest.sourceRef);
    expect(screen.getByText('Registration confirmed for source-13.')).toHaveFocus();
    expect(visibleSources()).toEqual(rows.slice(0, 10).map((item) => item.sourceRef));
    await userEvent.click(screen.getByRole('button', { name: 'Older sources' }));
    await screen.findByText(older.sourceRef);
    expect(visibleSources()).toEqual(rows.slice(10).map((item) => item.sourceRef));
    expect(writes).toEqual(['/ingest-api/jobs/' + older.id + '/stage', listPath]);
  });

  it('keeps the receipt and its next action for a registration displaced beyond page one', async () => {
    const created = { ...staged, status: 'queued' };
    let reads = 0;
    const writes: string[] = [];
    const api = queueServer(async (target) => queued(target));
    mount(
      async (url, init) => {
        if (init?.method === 'POST') writes.push(url);
        if (url === firstPagePath && init?.method === 'GET') {
          reads++;
          if (reads === 2) throw Error('registration succeeded but refresh was interrupted');
          return json({ familyId: family, jobs: sources.slice(0, 10), nextCursor: olderAnchor });
        }
        if (url === listPath && init?.method === 'POST') return json({ job: created }, 201);
        if (url === '/ingest-api/jobs/staged%2Fa/stage') return json({ job: staged });
        return api(url, init);
      },
      'guardian',
      <App />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Lesson sources' }));
    await screen.findByText(sources[0]!.sourceRef);
    await userEvent.type(screen.getByLabelText('Source reference'), created.sourceRef);
    await userEvent.click(screen.getByRole('button', { name: 'Register source' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Registration confirmed for staged/a.')).toBeInTheDocument();
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    await userEvent.click(refresh);
    expect(within(screen.getByRole('main')).getAllByRole('listitem')).toHaveLength(10);
    await userEvent.click(await screen.findByRole('button', { name: 'Stage source staged/a' }));
    await userEvent.type(await openConversion(), 'my-profile');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    const open = { name: 'Open job in Review' };
    await screen.findByRole('button', open);
    await userEvent.click(refresh);
    expect(await screen.findByRole('button', open)).toBeEnabled();
    expect(writes).toEqual([listPath, '/ingest-api/jobs/staged%2Fa/stage', queuePath]);
  });

  it('retries a lost page read and returns to the newest sources when its cursor has expired', async () => {
    const reads: string[] = [];
    let restarted = false;
    mount(async (url, init) => {
      expect(init?.method).toBe('GET');
      reads.push(url);
      if (url === firstPagePath)
        return json({
          familyId: family,
          jobs: restarted ? [] : sources.slice(0, 10),
          nextCursor: restarted ? null : olderAnchor,
        });
      if (url !== olderPagePath) throw Error(url);
      if (!restarted) {
        restarted = true;
        throw Error('connection interrupted');
      }
      return Response.json({ error: 'invalid_ingest_cursor' }, { status: 400 });
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Older sources' }));
    await screen.findByRole('alert');
    expect(screen.queryByText(sources[0]!.sourceRef)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Register source' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('button', { name: 'Back to newest sources' }));
    await screen.findByText('No lesson sources registered.');
    expect(reads).toEqual([firstPagePath, olderPagePath, olderPagePath, firstPagePath]);
  });
});

const staged = { ...row, id: 'staged/a', status: 'staged' };
const sourceDigest = (job = staged) =>
  createHash('sha256')
    .update(JSON.stringify([job.id, job.sourceRef, job.requestedByGuardianId]))
    .digest('hex');
const queuePath = '/api/v1/ingest-jobs/staged%2Fa/conversions';
type StubWrite = (target: string, key: string) => Promise<Response>;
function queueServer(write: StubWrite): FetchLike {
  return async (url, init) => {
    if (url === firstPagePath && init?.method === 'GET')
      return json({ familyId: family, jobs: [staged], nextCursor: null });
    if (url === '/api/v1/conversion-targets' && init?.method === 'GET')
      return Response.json({
        familyId: family,
        guardianId: new Headers(init.headers).get('x-guardian-id'),
        enrollmentIds: ['my-profile'],
      });
    if (url !== queuePath || init?.method !== 'POST') throw new Error(url);
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body)).toEqual(['targetEnrollmentId', 'expectedSourceSha256']);
    expect(body.expectedSourceSha256).toMatch(/^[a-f0-9]{64}$/);
    return write(body.targetEnrollmentId, new Headers(init.headers).get('Idempotency-Key') ?? '');
  };
}
const queued = (target: string, jobId = 'job-7', selected = staged) =>
  Response.json(
    {
      jobId,
      ingestJobId: staged.id,
      targetEnrollmentId: target,
      status: 'queued',
      sourceSha256: sourceDigest(selected),
    },
    { status: 201 },
  );
const openConversion = async () => {
  await userEvent.click(
    await screen.findByRole('button', { name: 'Choose a parent profile for staged/a' }),
  );
  return screen.findByRole('combobox', { name: 'Parent enrollment ID' });
};

describe('staged lesson conversion', () => {
  beforeEach(() => sessionStorage.clear());
  const hint = /Unconfirmed conversion in this tab/;
  it.each([{ sourceRef: 'library:replacement' }, { requestedByGuardianId: 'other-registrant' }])(
    'isolates an interrupted submission when the same source ID changes (%j)',
    async (change) => {
      const keys: string[] = [];
      let current = staged;
      const api = queueServer(async (target, key) => {
        keys.push(key);
        if (keys.length === 1) throw Error('interrupted');
        return queued(target, 'job-7', current);
      });
      const read: FetchLike = async (url, init) => {
        if (url === firstPagePath)
          return json({ familyId: family, jobs: [current], nextCursor: null });
        return api(url, init);
      };
      const original = mount(read);
      await userEvent.type(await openConversion(), 'my-profile');
      await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
      await screen.findByRole('button', { name: 'Find conversion receipt' });
      original.unmount();

      current = { ...staged, ...change };
      const replacement = mount(read);
      await screen.findByRole('button', { name: 'Choose a parent profile for staged/a' });
      expect(screen.queryByText(hint)).toBeNull();
      const field = await openConversion();
      expect(field).toHaveValue('');
      expect(screen.queryByRole('button', { name: 'Find conversion receipt' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
      await userEvent.type(field, 'my-profile');
      await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
      await screen.findByText(/Demo job job-7 was queued/);
      expect(new Set(keys).size).toBe(2);
      replacement.unmount();

      current = staged;
      mount(read);
      await screen.findByText(hint);
      expect(await openConversion()).toHaveValue('my-profile');
      expect(screen.getByRole('button', { name: 'Find conversion receipt' })).toBeEnabled();
      expect(keys).toHaveLength(2);
      expect(JSON.stringify(sessionStorage)).not.toContain(staged.sourceRef);
    },
  );

  it.each(['denied', 'cleared'])(
    'warns before losing a pending conversion when tab storage is %s',
    async (mode) => {
      const keys: string[] = [];
      const base = queueServer(async (_target, key) => {
        keys.push(key);
        throw Error('interrupted');
      });
      mount(async (url, init) => {
        if (url === queuePath && init?.method === 'GET') {
          keys.push(new Headers(init.headers).get('Idempotency-Key') ?? '');
          return Response.json(await queued('my-profile').json());
        }
        return base(url, init);
      });
      await userEvent.type(await openConversion(), 'my-profile');
      const original = Storage.prototype.setItem;
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key,
        value,
      ) {
        if (
          mode === 'denied' &&
          this === sessionStorage &&
          key.startsWith('familiar.dev.pendingConversion.')
        )
          throw Error('private failure');
        original.call(this, key, value);
      });
      try {
        await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
        const find = await screen.findByRole('button', { name: 'Find conversion receipt' });
        const warning = /could not save the unconfirmed request/;
        if (mode === 'cleared') {
          expect(screen.queryByText(warning)).toBeNull();
          fireEvent(window, new Event('pagehide'));
          sessionStorage.clear();
          fireEvent(window, new Event('pageshow'));
        }
        await screen.findByText(warning);
        expect(screen.queryByText(/private failure/)).toBeNull();
        expect(keys).toHaveLength(1);
        await userEvent.click(find);
        await screen.findByText(/Demo job job-7 was queued/);
        expect(screen.queryByText(warning)).toBeNull();
        expect(keys[0]).toBeTruthy();
        expect(keys).toEqual([keys[0], keys[0]]);
      } finally {
        write.mockRestore();
      }
    },
  );

  it('warns about unbound older attempts without reusing their target or key', async () => {
    const slot =
      'familiar.dev.pendingConversion.' + JSON.stringify(['/api', family, 'guardian', staged.id]);
    const legacy = JSON.stringify({ target: 'legacy-profile', key: 'legacy-key' });
    sessionStorage.setItem(slot, legacy);
    mount(
      queueServer(async () => {
        throw Error('unexpected write');
      }),
    );
    expect(await openConversion()).toHaveValue('');
    expect(await screen.findByRole('alert')).toHaveTextContent('Check the review queue');
    expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
    expect(screen.queryByText('legacy-profile')).toBeNull();
    expect(sessionStorage.getItem(slot)).toBe(legacy);
  });

  it('never falls back to an unscoped submission when matching fails', async () => {
    const digest = vi.spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(Error('private detail'));
    try {
      mount(
        queueServer(async () => {
          throw Error('unexpected write');
        }),
      );
      await userEvent.click(
        await screen.findByRole('button', { name: 'Choose a parent profile for staged/a' }),
      );
      expect(await screen.findByRole('alert')).toHaveTextContent('Unable to check');
      expect(screen.queryByRole('button', { name: 'Queue demo conversion' })).toBeNull();
      expect(await openConversion()).toHaveValue('');
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      digest.mockRestore();
    }
  });

  it('requires a fresh lesson read after a changed source and never resubmits automatically', async () => {
    let request: unknown;
    let reads = 0;
    let writes = 0;
    const api = queueServer(async () =>
      Response.json({ error: 'conversion_source_changed' }, { status: 409 }),
    );
    mount(async (url, init) => {
      if (url === firstPagePath && ++reads === 2) throw Error('offline');
      if (url === queuePath) {
        writes++;
        request = JSON.parse(String(init?.body));
      }
      return api(url, init);
    });
    const field = await openConversion();
    await userEvent.type(field, 'my-profile');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The lesson has changed');
    expect(request).toEqual({
      targetEnrollmentId: 'my-profile',
      expectedSourceSha256: sourceDigest(),
    });
    expect(field).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Queue demo conversion' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Choose a parent profile/ })).toBeNull();
    expect(
      Object.keys(sessionStorage).some((key) => key.startsWith('familiar.dev.pendingConversion.')),
    ).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh lesson sources' }));
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.queryByRole('button', { name: /Choose a parent profile/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await openConversion()).toHaveValue('');
    expect(reads).toBe(3);
    expect(writes).toBe(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Queue demo conversion' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Find conversion receipt' })).toBeNull();
  });

  it('recovers a lost conversion receipt without queueing again, keeping the key across misses and mismatches', async () => {
    const keys: string[] = [];
    const writes: string[] = [];
    const base = queueServer(async (target, key) => {
      writes.push(target);
      keys.push(key);
      throw Error('lost response');
    });
    const original = {
      jobId: 'found-job',
      sourceSha256: sourceDigest(),
      ingestJobId: staged.id,
      targetEnrollmentId: 'my-profile',
      status: 'queued',
    };
    const replies = [
      Response.json({ error: 'not_found' }, { status: 404 }),
      Response.json({ ...original, ingestJobId: 'different' }),
      Response.json({ ...original, sourceSha256: undefined }),
      Response.json({ ...original, sourceSha256: 'a'.repeat(64) }),
      Response.json({ ...original, targetEnrollmentId: 'other' }),
      Response.json({ ...original, status: 'approved' }),
      Response.json(original, { status: 201 }),
      Response.json(original),
    ];
    const reads: unknown[] = [];
    mount(async (url, init) => {
      if (url !== queuePath || init?.method !== 'GET') return base(url, init);
      keys.push(new Headers(init.headers).get('Idempotency-Key') ?? '');
      reads.push([init.body, init.cache]);
      return replies.shift()!;
    });
    await userEvent.type(await openConversion(), 'my-profile');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    const find = () => screen.findByRole('button', { name: 'Find conversion receipt' });
    await find();
    const close = () => userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await close();
    const opener = screen.getByRole('button', { name: 'Choose a parent profile for staged/a' });
    await screen.findByText(hint);
    expect(opener).toHaveAccessibleDescription(hint);
    fireEvent(window, new Event('pagehide'));
    expect(screen.queryByText(hint)).toBeNull();
    fireEvent(window, new Event('pageshow'));
    await screen.findByText(hint);
    expect(reads).toHaveLength(0);
    expect(await openConversion()).toHaveValue('my-profile');
    expect(screen.queryByText(hint)).toBeNull();
    await userEvent.click(await find());
    expect(await screen.findByRole('alert')).toHaveTextContent('No matching receipt');
    for (let i = 0; i < 6; i++) {
      await userEvent.click(await find());
      expect(await screen.findByRole('alert')).toHaveTextContent('unexpected queue receipt');
      expect(screen.queryByText(/found-job/)).toBeNull();
    }
    await userEvent.click(await find());
    expect(await screen.findByText(/Demo job found-job was queued/)).toHaveFocus();
    expect(writes).toEqual(['my-profile']);
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
    expect(reads).toEqual(Array(8).fill([undefined, 'no-store']));
    await close();
    expect(screen.queryByText(hint)).toBeNull();
    expect(opener).not.toHaveAttribute('aria-describedby');
    expect(sessionStorage.length).toBe(0);
  });

  it('blocks concurrent writes during receipt lookup and reuses the key after a miss', async () => {
    const keys: string[] = [];
    let finish!: (reply: Response) => void;
    const base = queueServer(async (target, key) => {
      keys.push(key);
      if (keys.length === 1) throw Error('lost');
      return queued(target);
    });
    mount(async (url, init) => {
      if (url === queuePath && init?.method === 'GET')
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return base(url, init);
    });
    const field = await openConversion();
    await userEvent.type(field, 'my-profile');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Find conversion receipt' }));
    const retry = screen.getByRole('button', { name: 'Retry the same request' });
    expect(retry).toBeDisabled();
    fireEvent.submit(field.closest('form')!);
    expect(keys).toHaveLength(1);
    await act(async () => finish(Response.json({ error: 'not_found' }, { status: 404 })));
    await userEvent.click(retry);
    await screen.findByText(/Demo job job-7 was queued/);
    expect(keys).toEqual([keys[0], keys[0]]);
  });

  it('lets a parent explicitly use one suggested ID without submitting it', async () => {
    const writes: string[] = [];
    mount(
      queueServer(async (target) => {
        writes.push(target);
        return queued(target);
      }),
    );
    const field = await openConversion();
    await userEvent.click(await screen.findByText('My eligible enrollments (1)'));
    expect(field).toHaveValue('');
    await userEvent.click(screen.getByRole('button', { name: 'Use enrollment my-profile' }));
    expect(field).toHaveValue('my-profile');
    expect(field).toHaveFocus();
    expect(writes).toEqual([]);
    fireEvent(window, new Event('pagehide'));
    expect(screen.queryByText('Use enrollment my-profile')).toBeNull();
    expect(field).toHaveValue('');
    expect(writes).toEqual([]);
  });
  it.each([
    [200, { guardianId: 'other' }],
    [200, { familyId: 'other' }],
    [206, {}],
    [200, { enrollmentIds: ['hidden', 'hidden'] }],
    [200, { enrollmentIds: ['hidden', ' bad '] }],
    [200, { enrollmentIds: ['hidden', 'bad\nid'] }],
    [200, { enrollmentIds: ['hidden', '\u200b'] }],
    [200, { details: 'private' }],
  ] as const)(
    'rejects the entire unverified suggestion response (%s %j)',
    async (status, change) => {
      const base = queueServer(async () => {
        throw Error('unexpected write');
      });
      mount(async (url, init) =>
        url === '/api/v1/conversion-targets'
          ? Response.json(
              { familyId: family, guardianId: 'guardian', enrollmentIds: ['hidden'], ...change },
              { status },
            )
          : base(url, init),
      );
      const field = await openConversion();
      expect(await screen.findByText(/suggestions are unavailable/)).toBeVisible();
      expect(document.querySelector('datalist option')).toBeNull();
      expect(screen.queryByText(/Use enrollment/)).toBeNull();
      await userEvent.type(field, 'other-parent');
      expect(field).toHaveValue('other-parent');
    },
  );
  it('explains a verified empty target list separately from an unavailable list', async () => {
    const base = queueServer(async () => {
      throw Error('unexpected write');
    });
    mount(async (url, init) =>
      url === '/api/v1/conversion-targets'
        ? Response.json({ familyId: family, guardianId: 'guardian', enrollmentIds: [] })
        : base(url, init),
    );
    const field = await openConversion();
    expect(await screen.findByText(/None of your enrollments/)).toBeVisible();
    expect(field).toBeEnabled();
    expect(screen.queryByText(/suggestions are unavailable/)).toBeNull();
  });
  it('expires unsent choices and ignores a previous visit’s late suggestions', async () => {
    let finish!: (response: Response) => void;
    let reads = 0;
    let writes = 0;
    const base = queueServer(async (target) => {
      writes++;
      return queued(target);
    });
    mount(async (url, init) => {
      if (url === '/api/v1/conversion-targets' && ++reads === 1)
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return base(url, init);
    });
    const field = await openConversion();
    await userEvent.type(field, 'previous-parent');
    fireEvent(window, new Event('pagehide'));
    fireEvent.submit(field.closest('form')!);
    expect(writes).toBe(0);
    expect(field).toHaveValue('');
    fireEvent(window, new Event('pageshow'));
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() =>
      expect(document.querySelector('datalist option')).toHaveValue('my-profile'),
    );
    await act(async () =>
      finish(
        Response.json({
          familyId: family,
          guardianId: 'guardian',
          enrollmentIds: ['previous-parent'],
        }),
      ),
    );
    expect(document.querySelector('datalist option')).toHaveValue('my-profile');
    expect(reads).toBe(2);
    expect(screen.getByRole('button', { name: 'Queue demo conversion' })).toBeDisabled();
    expect(screen.getByText(/Choose a parent profile again/)).toBeInTheDocument();
    expect(writes).toBe(0);
  });

  it('refreshes suggestions without submitting or allowing a delayed result to survive a tab change', async () => {
    let reads = 0;
    let finish!: (reply: Response) => void;
    const writes: string[] = [];
    const api = queueServer(async (target) => {
      writes.push(target);
      return queued(target);
    });
    const profiles = (id: string) =>
      Response.json({ familyId: family, guardianId: 'guardian', enrollmentIds: [id] });
    mount(async (url, init) => {
      if (url !== '/api/v1/conversion-targets') return api(url, init);
      if (++reads === 2)
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return profiles(reads === 1 ? 'first' : 'current');
    });
    const field = await openConversion();
    await userEvent.click(await screen.findByText('My eligible enrollments (1)'));
    await userEvent.click(screen.getByRole('button', { name: 'Use enrollment first' }));
    expect(field).toHaveValue('first');
    await userEvent.click(
      screen.getByRole('button', { name: 'Clear selection and refresh my enrollments' }),
    );
    expect(field).toHaveValue('');
    expect(document.querySelector('datalist option')).toBeNull();
    expect(screen.getByRole('button', { name: 'Checking my enrollments…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Queue demo conversion' })).toBeDisabled();
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    await waitFor(() => expect(document.querySelector('datalist option')).toHaveValue('current'));
    await act(async () => finish(profiles('stale')));
    expect(document.querySelector('datalist option')).toHaveValue('current');
    expect(field).toHaveValue('');
    expect(reads).toBe(3);
    expect(writes).toEqual([]);
  });

  it('retries failed and empty suggestions without clearing an unlisted ID or disturbing a pending receipt', async () => {
    let reads = 0;
    const writes: string[] = [];
    const api = queueServer(async (target) => {
      writes.push(target);
      throw Error('lost reply');
    });
    mount(async (url, init) => {
      if (url !== '/api/v1/conversion-targets') return api(url, init);
      if (++reads === 1) throw Error('offline');
      return Response.json({
        familyId: family,
        guardianId: 'guardian',
        enrollmentIds: reads === 2 ? [] : ['new'],
      });
    });
    const field = await openConversion();
    await screen.findByText(/suggestions are unavailable/);
    await userEvent.type(field, 'other-parent');
    const refresh = { name: 'Refresh my enrollment suggestions' };
    await userEvent.click(screen.getByRole('button', refresh));
    expect(screen.queryByText(/suggestions are unavailable/)).toBeNull();
    expect(field).toHaveValue('other-parent');
    await userEvent.click(screen.getByRole('button', refresh));
    await screen.findByText('My eligible enrollments (1)');
    expect(field).toHaveValue('other-parent');
    expect(writes).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    await screen.findByRole('button', { name: 'Find conversion receipt' });
    expect(screen.queryByRole('button', refresh)).toBeNull();
    expect(writes).toEqual(['other-parent']);
    expect(reads).toBe(3);
  });

  it('keeps an uncertain write bound to its original profile and never retries on return', async () => {
    const writes: string[][] = [];
    const api = queueServer(async (target, key) => {
      writes.push([target, key]);
      if (writes.length === 1) throw new Error('lost response');
      return queued(target);
    });
    mount(api);
    const field = await openConversion();
    await userEvent.type(field, 'other-parent');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    const retry = await screen.findByRole('button', { name: 'Retry the same request' });
    fireEvent(window, new Event('pagehide'));
    fireEvent.submit(field.closest('form')!);
    fireEvent(window, new Event('pageshow'));
    expect(writes).toHaveLength(1);
    expect(field).toHaveValue('other-parent');
    expect(field).toBeDisabled();
    await userEvent.click(retry);
    await screen.findByText(/Demo job job-7 was queued.*other-parent/);
    expect(writes[0]?.[1]).toBeTruthy();
    expect(writes).toEqual([writes[0], writes[0]]);
  });

  it('requires a fresh choice when a pending conversion is refused after leaving', async () => {
    let finish!: (response: Response) => void;
    mount(
      queueServer(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    const field = await openConversion();
    await userEvent.type(field, 'other-parent');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    await act(async () => finish(Response.json({ error: 'convert_refused' }, { status: 403 })));
    expect(await screen.findByRole('alert')).toHaveTextContent('current consent');
    expect(field).toHaveValue('');
    expect(field).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Queue demo conversion' })).toBeDisabled();
  });

  it.each(['submission', 'lookup'])(
    'keeps a %s receipt recoverable while search hides its source',
    async (action) => {
      let finish!: (value: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      const writes: string[] = [];
      const api = queueServer(async (target, key) => {
        writes.push(key);
        if (action === 'lookup') throw Error('lost');
        return pending;
      });
      mount(async (url, init) => {
        if (url === listPath) return json({ familyId: family, jobs: [staged] });
        if (url === queuePath && init?.method === 'GET') return pending;
        return api(url, init);
      });
      await screen.findByText('staged/a · Staged');
      await userEvent.click(screen.getByRole('button', { name: 'Search all sources' }));
      await userEvent.type(await openConversion(), 'my-profile');
      await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
      if (action === 'lookup')
        await userEvent.click(
          await screen.findByRole('button', { name: 'Find conversion receipt' }),
        );
      const search = screen.getByRole('searchbox');
      await userEvent.type(search, 'unrelated');
      expect(screen.queryByRole('combobox', { name: 'Parent enrollment ID' })).toBeNull();
      const reply = queued('my-profile');
      await act(async () =>
        finish(action === 'lookup' ? Response.json(await reply.json()) : reply),
      );
      const stored = () =>
        Object.keys(sessionStorage).some((key) =>
          key.startsWith('familiar.dev.pendingConversion.'),
        );
      expect(stored()).toBe(true);
      expect(search).toHaveFocus();
      await userEvent.clear(search);
      expect(await screen.findByText(/Demo job job-7 was queued/)).toBeVisible();
      expect(stored()).toBe(false);
      expect(search).toHaveFocus();
      expect(writes).toHaveLength(1);
    },
  );

  it('keeps a hidden receipt recoverable until the guardian returns', async () => {
    let finish!: (response: Response) => void;
    mount(
      queueServer(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    await userEvent.type(await openConversion(), 'other-parent');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    fireEvent(window, new Event('pagehide'));
    await act(async () => finish(queued('other-parent')));
    const pending = () =>
      Object.keys(sessionStorage).some((item) =>
        item.startsWith('familiar.dev.pendingConversion.'),
      );
    expect(pending()).toBe(true);
    fireEvent(window, new Event('pageshow'));
    expect(await screen.findByText(/Demo job job-7 was queued.*other-parent/)).toHaveFocus();
    expect(pending()).toBe(false);
    const close = screen.getByRole('button', { name: 'Close' });
    close.focus();
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    expect(close).toHaveFocus();
  });

  it('requires an explicit choice and recovers a mismatched receipt in the original guardian context', async () => {
    const keys: string[] = [];
    const api = queueServer(async (target, key) => {
      expect(target).toBe('other-parent');
      keys.push(key);
      return queued(keys.length === 1 ? 'different-profile' : target);
    });
    const first = mount(api);
    const field = await openConversion();
    expect(field).toHaveValue('');
    expect(field).toHaveAttribute('list');
    const options = [...document.querySelectorAll('datalist option')].map((o) =>
      o.getAttribute('value'),
    );
    expect(options).toEqual(['my-profile']);
    expect(screen.getByRole('button', { name: 'Queue demo conversion' })).toBeDisabled();
    await userEvent.type(field, 'other-parent');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('unexpected queue receipt');
    expect(field).toBeDisabled();
    first.unmount();

    const second = mount(api, 'other-guardian');
    expect(await openConversion()).toHaveValue('');
    expect(screen.queryByText('other-parent')).not.toBeInTheDocument();
    second.unmount();

    mount(api);
    const restored = await openConversion();
    expect(restored).toHaveValue('other-parent');
    await userEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(
      await screen.findByText(
        'Demo job job-7 was queued for source staged/a with enrollment other-parent.',
      ),
    ).toHaveFocus();
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
  });

  it('keeps the retry key when a successful response arrives after navigating away', async () => {
    const keys: string[] = [];
    let finish!: (response: Response) => void;
    const api = queueServer(async (target, key) => {
      keys.push(key);
      if (keys.length === 1)
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return queued(target);
    });
    const first = mount(api);
    await userEvent.type(await openConversion(), 'my-profile');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    first.unmount();
    finish(queued('my-profile'));
    mount(api);
    expect(await openConversion()).toHaveValue('my-profile');
    await userEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    await screen.findByText(
      'Demo job job-7 was queued for source staged/a with enrollment my-profile.',
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('allows another explicit choice after a lost response is followed by a consent refusal', async () => {
    const keys: string[] = [];
    mount(
      queueServer(async (target, key) => {
        keys.push(key);
        if (keys.length === 1) throw new Error('connection closed');
        if (target === 'my-profile')
          return Response.json({ error: 'convert_refused' }, { status: 403 });
        return queued(target);
      }),
    );
    const field = await openConversion();
    await userEvent.type(field, 'my-profile');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('current consent');
    expect(field).toBeEnabled();
    await userEvent.clear(field);
    await userEvent.type(field, 'parent-2');
    await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
    await screen.findByText(
      'Demo job job-7 was queued for source staged/a with enrollment parent-2.',
    );
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

async function queueFromSources(fetchImpl: FetchLike) {
  mount(fetchImpl, 'guardian', <App />);
  await userEvent.click(screen.getByRole('button', { name: 'Lesson sources' }));
  await userEvent.type(await openConversion(), 'my-profile');
  await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
  await screen.findByRole('button', { name: 'Open job in Review' });
}

describe('open a conversion receipt in Review', () => {
  it.each([
    { sourceRef: 'library:other' },
    { targetEnrollmentId: 'other-profile' },
    { requestedByGuardianId: 'other' },
  ])('blocks a mismatched conversion on the first read and retry (%j)', async (changed) => {
    const queue = queueServer(async (target) => queued(target, 'confirmed'));
    const detail = '/api/v1/families/family%201/jobs/confirmed';
    const calls: string[] = [];
    await queueFromSources(async (url, init) => {
      calls.push(url);
      if (url === detail)
        return Response.json({
          id: 'confirmed',
          familyId: family,
          requestedByGuardianId: 'guardian',
          kind: 'convert',
          status: 'needs_review',
          targetEnrollmentId: 'my-profile',
          sourceRef: staged.sourceRef,
          media: 'not_served',
          previewReady: true,
          createdAt: '2026-11-28T01:00:00Z',
          updatedAt: '2026-11-28T02:00:00Z',
          errorCode: null,
          ...changed,
        });
      return queue(url, init);
    });
    const before = calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Open job in Review' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('different job');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('different job');
    expect(screen.queryByText('library:other')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve demo job' })).toBeNull();
    expect(calls.slice(before)).toEqual([detail, detail]);
  });
  it.each([
    { locale: 'en', result: 'edited', back: 'Back to lesson source', newer: 'Newer sources' },
    { locale: 'en', result: 'uncertain', back: 'Back to lesson source', newer: 'Newer sources' },
    { locale: 'en', result: 'checked', back: 'Back to lesson source', newer: 'Newer sources' },
    { locale: 'en', result: 'expanded', back: 'Back to lesson source', newer: 'Newer sources' },
    { locale: 'en', result: 'searched', back: 'Back to lesson source', newer: 'Newer sources' },
    { locale: 'en', result: 'original', back: 'Back to lesson source', newer: 'Newer sources' },
    { locale: 'ja', result: 'replaced', back: '元の教材ソースに戻る', newer: '新しい教材' },
    { locale: 'en', result: 'moved focus', back: 'Back to lesson source', newer: 'Newer sources' },
  ])(
    'restores the source page in $locale with $result',
    async ({ locale, result, back, newer }) => {
      const suffix = locale === 'ja' ? '&status=staged' : '';
      const calls: string[] = [];
      const api = queueServer(async (target) => queued(target));
      const searching = ['expanded', 'searched', 'checked', 'edited', 'uncertain'].includes(result);
      let searches = 0;
      let reads = 0;
      let completeRead: (() => void) | undefined;
      mount(
        async (url, init) => {
          calls.push(init?.method + ' ' + url);
          if (url === firstPagePath)
            return json({ familyId: family, jobs: sources.slice(0, 10), nextCursor: olderAnchor });
          if (url === firstPagePath + '&status=staged')
            return json({
              familyId: family,
              jobs: sources.slice(0, 10).map((source) => ({ ...source, status: 'staged' })),
              nextCursor: olderAnchor,
            });
          if (url === listPath && init?.method === 'POST' && result === 'uncertain')
            return json({}, 503);
          if (url === listPath && searching)
            return json({
              familyId: family,
              jobs: [
                staged,
                { ...row, requestedByGuardianId: 'other' },
                ...sources,
                ...(searches++
                  ? [{ ...row, id: 'fresh', status: 'failed', requestedByGuardianId: 'other' }]
                  : []),
              ],
            });
          if (url === olderPagePath + suffix) {
            reads++;
            if (reads === 2 && result === 'moved focus')
              await new Promise<void>((resolve) => {
                completeRead = resolve;
              });
            const source =
              reads === 2 && result === 'replaced'
                ? { ...staged, sourceRef: 'library:new-owner-reference' }
                : staged;
            return json({ familyId: family, jobs: [source], nextCursor: null });
          }
          if (url === '/api/v1/families/family%201/jobs/job-7')
            return Response.json({
              id: 'job-7',
              familyId: family,
              requestedByGuardianId: 'guardian',
              kind: 'convert',
              status: 'queued',
              targetEnrollmentId: 'my-profile',
              sourceRef: staged.sourceRef,
              media: 'not_served',
              previewReady: false,
              errorCode: null,
              createdAt: '2026-11-28T01:00:00Z',
              updatedAt: '2026-11-28T01:00:00Z',
            });
          return api(url, init);
        },
        'guardian',
        <App />,
      );
      await userEvent.click(screen.getByRole('button', { name: 'Lesson sources' }));
      if (suffix) {
        await screen.findByText(sources[0]!.sourceRef);
        await userEvent.selectOptions(screen.getByLabelText('Source status'), 'staged');
      }
      await userEvent.click(await screen.findByRole('button', { name: 'Older sources' }));
      if (searching) {
        await screen.findByText(staged.sourceRef);
        if (result === 'expanded') {
          await userEvent.type(screen.getByLabelText('Source reference'), 'library:unrelated');
          await userEvent.click(screen.getByRole('button', { name: 'Search all sources' }));
          await userEvent.type(await screen.findByRole('searchbox'), row.id);
          await userEvent.selectOptions(screen.getByLabelText('Registration history'), 'repeated');
          await userEvent.selectOptions(screen.getByLabelText('Registered by'), 'others');
          await userEvent.click(
            await screen.findByRole('button', {
              name: 'Show all registrations for this reference (' + row.id + ')',
            }),
          );
          await screen.findByText('Matching sources: 3 of 15');
        } else if (result !== 'searched') {
          await userEvent.type(
            screen.getByLabelText('Source reference'),
            '  ' + staged.sourceRef + ' ',
          );
          await userEvent.click(
            screen.getByRole('button', { name: 'Check existing registrations' }),
          );
          await screen.findByText(/Exact matches across all family registrations: 2/);
          if (result === 'edited')
            await userEvent.type(screen.getByLabelText('Source reference'), 'different');
          if (result === 'uncertain') {
            await userEvent.click(screen.getByRole('button', { name: 'Register source' }));
            await screen.findByRole('alert');
            await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
            await screen.findByText(/Exact matches across all family registrations: 3/);
          }
        } else {
          await userEvent.click(screen.getByRole('button', { name: 'Search all sources' }));
          await userEvent.selectOptions(await screen.findByLabelText('Match by'), 'exact');
          await userEvent.type(screen.getByRole('searchbox'), staged.sourceRef);
        }
        if (result !== 'expanded')
          await userEvent.selectOptions(screen.getByLabelText('Registration history'), 'repeated');
        await userEvent.selectOptions(screen.getByLabelText('Registered by'), 'mine');
      }
      await userEvent.type(await openConversion(), 'my-profile');
      await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Open job in Review' }));
      await screen.findByRole('heading', { name: 'job-7' });
      if (locale === 'ja') await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
      const before = calls.length;
      await userEvent.click(screen.getByRole('button', { name: back }));
      if (result === 'moved focus') {
        const language = screen.getByLabelText('Language');
        language.focus();
        await act(async () => {
          completeRead!();
        });
        expect(language).toHaveFocus();
      } else if (result === 'replaced') {
        await screen.findByText('library:new-owner-reference');
        expect(screen.getByRole('heading', { name: '家族の教材' })).toHaveFocus();
      } else if (searching) {
        const selected = await within(screen.getByRole('main')).findByRole('listitem');
        expect(selected).toHaveTextContent(staged.id);
        expect(selected).toHaveTextContent(staged.sourceRef);
        expect(selected).toHaveFocus();
      } else {
        expect((await screen.findByText(staged.sourceRef)).closest('li')).toHaveFocus();
      }
      if (searching) {
        expect(calls.slice(before)).toEqual(['GET ' + listPath]);
        expect(screen.getByLabelText('Source reference')).toHaveValue(
          result === 'checked' ? staged.sourceRef : '',
        );
        if (result === 'checked') {
          expect(
            screen.getByText(/Exact matches across all family registrations: 3/),
          ).toBeVisible();
          expect(screen.getByText(/Queued: 1 · Staged: 1 · Failed: 1/)).toBeVisible();
          expect(JSON.stringify(localStorage)).not.toContain(staged.sourceRef);
        }
        expect(screen.getByRole('searchbox')).toHaveValue(staged.sourceRef);
        expect(screen.getByLabelText('Match by')).toHaveValue('exact');
        expect(screen.getByLabelText('Registered by')).toHaveValue('mine');
        if (result === 'expanded') {
          expect(screen.getByLabelText('Registration history')).toHaveValue('all');
          await userEvent.click(screen.getByRole('button', { name: 'Back to previous search' }));
          const original = await within(screen.getByRole('main')).findByRole('listitem');
          expect(original).toHaveTextContent(row.id);
          expect(original).toHaveFocus();
          expect(screen.getByRole('searchbox')).toHaveValue(row.id);
          expect(screen.getByLabelText('Match by')).toHaveValue('partial');
          expect(screen.getByLabelText('Registered by')).toHaveValue('others');
          expect(screen.getByLabelText('Source reference')).toHaveValue('');
          expect(JSON.stringify(localStorage)).not.toContain(row.id);
          expect(JSON.stringify(localStorage)).not.toContain('library:unrelated');
          expect(calls.slice(before)).toEqual(['GET ' + listPath, 'GET ' + listPath]);
        }
        expect(screen.getByLabelText('Registration history')).toHaveValue('repeated');
        await userEvent.click(
          screen.getByRole('button', { name: 'Close source search and return to page' }),
        );
        await screen.findByText(staged.sourceRef);
      } else expect(calls.slice(before)).toEqual(['GET ' + olderPagePath + suffix]);
      if (suffix) expect(screen.getByLabelText('教材の状態')).toHaveValue('staged');
      await userEvent.click(screen.getByRole('button', { name: newer }));
      await screen.findByText(sources[0]!.sourceRef);
      expect(calls.filter((call) => call.startsWith('POST '))).toEqual([
        ...(result === 'uncertain' ? ['POST ' + listPath] : []),
        'POST ' + queuePath,
      ]);
    },
  );

  it('keeps the original receipt across a refresh and a failed read followed by retry', async () => {
    let offline = false;
    const writes: string[] = [];
    const detailReads: string[] = [];
    const jobId = 'confirmed/7';
    const api = queueServer(async (target) => queued(target, jobId));
    await queueFromSources(async (url, init) => {
      if (init?.method === 'POST') writes.push(url);
      if (url === firstPagePath && offline) throw Error('refresh interrupted');
      if (url === '/api/v1/families/family%201/jobs/confirmed%2F7') {
        detailReads.push(url);
        return Response.json({
          id: jobId,
          createdAt: '2026-11-28T01:00:00Z',
          updatedAt: '2026-11-28T02:00:00Z',
          errorCode: null,
          familyId: family,
          requestedByGuardianId: 'guardian',
          kind: 'convert',
          status: 'cancelled',
          targetEnrollmentId: 'my-profile',
          sourceRef: staged.sourceRef,
          previewReady: false,
          media: 'not_served',
        });
      }
      return api(url, init);
    });
    const action = { name: 'Open job in Review' };
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    await userEvent.click(refresh);
    expect(await screen.findByRole('button', action)).toBeEnabled();
    offline = true;
    await userEvent.click(refresh);
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', action)).not.toBeInTheDocument();
    expect(detailReads).toEqual([]);
    offline = false;
    await userEvent.click(refresh);
    await userEvent.click(await screen.findByRole('button', action));
    await screen.findByText('Cancelled');
    expect(screen.getByRole('heading', { name: jobId })).toBeInTheDocument();
    expect(detailReads).toEqual(['/api/v1/families/family%201/jobs/confirmed%2F7']);
    expect(writes).toEqual([queuePath]);
  });

  it('drops a confirmed receipt when a refreshed source reuses the ID for another reference', async () => {
    let current = staged;
    const writes: string[] = [];
    const api = queueServer(async (target) => queued(target));
    await queueFromSources(async (url, init) => {
      if (init?.method === 'POST') writes.push(url);
      if (url === firstPagePath)
        return json({ familyId: family, jobs: [current], nextCursor: null });
      return api(url, init);
    });
    current = { ...staged, sourceRef: 'library:replacement' };
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText(current.sourceRef);
    expect(screen.queryByRole('button', { name: 'Open job in Review' })).not.toBeInTheDocument();
    expect(await openConversion()).toHaveValue('');
    expect(writes).toEqual([queuePath]);
  });

  it.each([
    {
      language: 'en',
      status: 'queued',
      open: 'Open job in Review',
      nav: 'Review',
      back: 'Back to queue',
      show: 'Show jobs',
      state: 'Queued',
    },
    {
      language: 'ja',
      status: 'cancelled',
      open: 'レビューでジョブを開く',
      nav: 'レビュー',
      back: '一覧に戻る',
      show: '表示するジョブ',
      state: '取り消し済み',
    },
  ])(
    'reads the exact job in $language and shows its current $status state',
    async ({ language, status, open, nav, back, show, state }) => {
      const id = 'lesson /同%2F';
      const job = {
        id,
        familyId: family,
        requestedByGuardianId: 'guardian',
        kind: 'convert',
        status,
        targetEnrollmentId: 'my-profile',
        sourceRef: staged.sourceRef,
        media: 'not_served',
        canPrepareDemoReview: status === 'queued' ? true : undefined,
        previewReady: false,
        createdAt: '2026-11-28T01:00:00Z',
        updatedAt: '2026-11-28T02:00:00Z',
        errorCode: status === 'cancelled' ? 'consent_revoked' : null,
      };
      const detail = '/api/v1/families/family%201/jobs/' + encodeURIComponent(id);
      const calls: string[] = [];
      const queue = queueServer(async (target) => queued(target, id));
      const fetchImpl: FetchLike = async (url, init) => {
        calls.push(init?.method + ' ' + url);
        if (url === detail) {
          const headers = new Headers(init?.headers);
          expect(headers.get('x-family-id')).toBe(family);
          expect(headers.get('x-guardian-id')).toBe('guardian');
          return Response.json(job);
        }
        if (url === '/api/v1/families/family%201/jobs')
          return Response.json({ familyId: family, jobs: [job] });
        return queue(url, init);
      };
      mount(fetchImpl, 'guardian', <App />);
      await userEvent.click(screen.getByRole('button', { name: 'Lesson sources' }));
      await userEvent.type(await openConversion(), 'my-profile');
      expect(screen.queryByRole('button', { name: 'Open job in Review' })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Queue demo conversion' }));
      await screen.findByText(
        `Demo job ${id} was queued for source staged/a with enrollment my-profile.`,
      );
      expect(calls).not.toContain('GET ' + detail);
      if (language === 'ja') await userEvent.selectOptions(screen.getByLabelText('Language'), 'ja');
      const openedAt = calls.length;
      await userEvent.click(screen.getByRole('button', { name: open }));
      expect(await screen.findByRole('heading', { name: id, level: 3 })).toHaveFocus();
      expect(await screen.findByText(state)).toHaveAttribute('role', 'status');
      expect(screen.getByRole('button', { name: nav, current: 'page' })).toBeInTheDocument();
      expect(calls.slice(openedAt)).toEqual(['GET ' + detail]);
      if (status === 'queued')
        expect(screen.getByRole('button', { name: 'Prepare demo for review' })).toBeEnabled();
      else
        expect(
          screen.queryByRole('button', { name: 'デモ教材をレビュー用に準備する' }),
        ).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: back }));
      expect(await screen.findByLabelText(show)).toHaveValue('queued');
      expect(calls).toContain('GET /api/v1/families/family%201/jobs');
      await userEvent.click(
        screen.getByRole('button', { name: language === 'en' ? 'Home' : 'ホーム' }),
      );
      await userEvent.click(screen.getByRole('button', { name: nav }));
      expect(await screen.findByLabelText(show)).toHaveValue('pending');
      expect(screen.queryByRole('heading', { name: id })).not.toBeInTheDocument();
      expect(calls.filter((call) => call.startsWith('POST '))).toEqual(['POST ' + queuePath]);
    },
  );
});

it('finds older family sources locally across pages and returns to a fresh original page', async () => {
  const calls: string[] = [];
  mount(async (url, init) => {
    calls.push(init?.method + ' ' + url);
    if (url === firstPagePath)
      return json({ familyId: family, jobs: sources.slice(0, 10), nextCursor: olderAnchor });
    if (url === olderPagePath)
      return json({ familyId: family, jobs: sources.slice(10), nextCursor: null });
    if (url === listPath) return json({ familyId: family, jobs: [...sources].reverse() });
    throw Error(url);
  });
  const click = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  await click('Older sources');
  await screen.findByText('library:lesson-2');
  await click('Search all sources');
  await screen.findByText('Matching sources: 12 of 12');
  expect(visibleSources()).toEqual(sources.map((item) => item.sourceRef));
  expect(screen.queryByRole('button', { name: 'Newer sources' })).toBeNull();
  const search = screen.getByRole('searchbox');
  await userEvent.type(search, ' source-12 ');
  expect(screen.getByText('Matching sources: 1 of 12')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Stage source source-12' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Stage source source-1' })).toBeNull();
  await userEvent.clear(search);
  await userEvent.type(search, 'library:lesson-2');
  expect(screen.getByRole('listitem')).toHaveTextContent('source-2');
  await click('Close source search and return to page');
  await screen.findByRole('button', { name: 'Newer sources' });
  expect(visibleSources()).toEqual(sources.slice(10).map((item) => item.sourceRef));
  expect(calls).toEqual(
    [firstPagePath, olderPagePath, listPath, olderPagePath].map((url) => 'GET ' + url),
  );
});

it('withholds partial search results, retries and combines status with the local query', async () => {
  let reads = 0;
  mount(async (url) => {
    if (url === firstPagePath) return json({ familyId: family, jobs: [row], nextCursor: null });
    if (url === listPath)
      return json({
        familyId: family,
        jobs: [row, staged],
        nextCursor: ++reads === 1 ? 'more' : null,
      });
    throw Error(url);
  });
  await screen.findByText(row.sourceRef);
  await userEvent.click(screen.getByRole('button', { name: 'Search all sources' }));
  await screen.findByRole('alert');
  expect(screen.queryByRole('listitem')).toBeNull();
  await userEvent.type(screen.getByRole('searchbox'), 'staged/a');
  await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Matching sources: 1 of 2');
  await userEvent.selectOptions(screen.getByLabelText('Source status'), 'queued');
  await screen.findByText('Matching sources: 0 of 1');
  expect(screen.queryByRole('listitem')).toBeNull();
  expect(reads).toBe(3);
});

it('returns from search to a confirmed registration after the newest page arrives', async () => {
  const created = { ...row, id: 'confirmed', sourceRef: 'library:confirmed' };
  let finishRead: (() => void) | undefined;
  let writes = 0;
  mount(async (url, init) => {
    if (init?.method === 'POST' && url === listPath) {
      writes++;
      expect(JSON.parse(String(init.body))).toEqual({ sourceRef: created.sourceRef });
      return json({ job: created }, 201);
    }
    if (url === listPath) return json({ familyId: family, jobs: [row] });
    if (url !== firstPagePath) throw Error(url);
    if (writes)
      await new Promise<void>((resolve) => {
        finishRead = resolve;
      });
    return json({ familyId: family, jobs: writes ? [created, row] : [row], nextCursor: null });
  });
  await screen.findByText(row.sourceRef);
  await userEvent.click(screen.getByRole('button', { name: 'Search all sources' }));
  await screen.findByText('Matching sources: 1 of 1');
  await userEvent.type(screen.getByRole('searchbox'), 'private filter');
  await userEvent.type(screen.getByLabelText('Source reference'), created.sourceRef);
  const submit = screen.getByRole('button', { name: 'Register source' });
  await userEvent.click(submit);
  await waitFor(() => expect(finishRead).toBeDefined());
  expect(submit).toBeDisabled();
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.queryByRole('listitem')).toBeNull();
  await act(async () => {
    finishRead!();
  });
  expect(screen.getByText(created.sourceRef)).toBeVisible();
  expect(screen.getByText('Registration confirmed for confirmed.')).toHaveFocus();
  expect(writes).toBe(1);
});

it('opens every registration from one repeated row without changing a draft or sending a reference', async () => {
  const jobs = [
    row,
    { ...staged, requestedByGuardianId: 'other' },
    { ...row, id: 'similar', sourceRef: row.sourceRef + '0' },
  ];
  const requests: string[] = [];
  mount(async (url, init) => {
    requests.push(init?.method + ' ' + url);
    if (url === firstPagePath) return json({ familyId: family, jobs: [row], nextCursor: null });
    if (url === listPath) return json({ familyId: family, jobs });
    return json({}, 503);
  });
  const click = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  await screen.findByText(row.sourceRef);
  const draft = screen.getByLabelText('Source reference');
  await userEvent.type(draft, 'library:private-draft');
  await click('Search all sources');
  await screen.findByText('Matching sources: 3 of 3');
  await userEvent.selectOptions(screen.getByLabelText('Source status'), 'staged');
  await screen.findByText('Matching sources: 1 of 1');
  await userEvent.selectOptions(screen.getByLabelText('Registered by'), 'others');
  await userEvent.selectOptions(screen.getByLabelText('Registration history'), 'repeated');
  await userEvent.type(screen.getByRole('searchbox'), 'staged/a');
  const reads = requests.length;
  await click('Show all registrations for this reference (staged/a)');
  await screen.findByText('Matching sources: 2 of 3');
  expect(screen.getByRole('heading', { name: 'Family sources' })).toHaveFocus();
  expect(screen.getByRole('searchbox')).toHaveValue(row.sourceRef);
  expect(screen.getByLabelText('Registered by')).toHaveValue('all');
  expect(screen.getByLabelText('Registration history')).toHaveValue('all');
  expect(screen.getByLabelText('Source status')).toHaveValue('');
  expect(screen.getByLabelText('Match by')).toHaveValue('exact');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: /Show all registrations/ })).toBeNull();
  expect(draft).toHaveValue('library:private-draft');
  expect(requests.slice(reads)).toEqual(['GET ' + listPath]);
  await click('Back to previous search');
  await screen.findByText('Matching sources: 1 of 1');
  expect(screen.getByRole('listitem')).toHaveFocus();
  expect(screen.getByRole('searchbox')).toHaveValue('staged/a');
  expect(screen.getByLabelText('Registered by')).toHaveValue('others');
  expect(screen.getByLabelText('Registration history')).toHaveValue('repeated');
  expect(screen.getByLabelText('Source status')).toHaveValue('staged');
  expect(screen.getByLabelText('Match by')).toHaveValue('partial');
  expect(screen.queryByRole('button', { name: 'Back to previous search' })).toBeNull();
  expect(draft).toHaveValue('library:private-draft');
  expect(requests.slice(reads)).toEqual(['GET ' + listPath, 'GET ' + listPath]);
});

it('rereads the previous family search and falls back to its heading when the original row disappears', async () => {
  let jobs = [row, staged];
  mount(async (url) => {
    if (url === firstPagePath) return json({ familyId: family, jobs: [row], nextCursor: null });
    if (url === listPath) return json({ familyId: family, jobs });
    return json({}, 503);
  });
  const click = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  await screen.findByText(row.sourceRef);
  await click('Search all sources');
  await screen.findByText('Matching sources: 2 of 2');
  await click('Show all registrations for this reference (staged/a)');
  await screen.findByText('Matching sources: 2 of 2');
  jobs = [row];
  await click('Back to previous search');
  await screen.findByText('Matching sources: 1 of 1');
  expect(screen.getByRole('heading', { name: 'Family sources' })).toHaveFocus();
  expect(screen.getByRole('searchbox')).toHaveValue('');
  expect(screen.getByRole('listitem')).not.toHaveTextContent('staged/a');
});

it('counts exact references across family statuses and clears local choices when search closes', async () => {
  const calls: string[] = [];
  const jobs = [
    row,
    ...sources,
    { ...row, id: 'case', sourceRef: row.sourceRef.toUpperCase() },
    { ...staged, requestedByGuardianId: 'private-guardian-42' },
  ];
  mount(async (url, init) => {
    calls.push(init?.method + ' ' + url);
    if (url === firstPagePath) return json({ familyId: family, jobs: [row], nextCursor: null });
    if (url === firstPagePath + '&status=queued')
      return json({ familyId: family, jobs: [row], nextCursor: null });
    if (url === listPath) return json({ familyId: family, jobs });
    throw Error(url);
  });
  const click = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  await screen.findByText(row.sourceRef);
  await click('Search all sources');
  await screen.findByText('Matching sources: 15 of 15');
  await userEvent.selectOptions(screen.getByLabelText('Registration history'), 'repeated');
  expect(screen.getByText('Matching sources: 2 of 15')).toBeVisible();
  const by = screen.getByLabelText('Registered by');
  await userEvent.selectOptions(by, 'others');
  const other = screen.getByRole('listitem');
  expect(other).toHaveTextContent('staged/a');
  expect(other).toHaveTextContent('Registered by another guardian');
  expect(other).not.toHaveTextContent('private-guardian-42');
  await userEvent.selectOptions(by, 'mine');
  expect(screen.getByRole('listitem')).toHaveTextContent('Registered by you');
  expect(screen.getByRole('listitem')).toHaveTextContent('ingest_1');
  await userEvent.selectOptions(by, 'all');
  expect(screen.getAllByText('Family registrations across all statuses: 2')).toHaveLength(2);
  expect(
    screen.getByRole('button', { name: 'Choose a parent profile for staged/a' }),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'Stage source ingest_1' })).toBeVisible();
  await userEvent.type(screen.getByRole('searchbox'), 'ingest_1');
  expect(screen.getByText('Matching sources: 1 of 15')).toBeVisible();
  await userEvent.clear(screen.getByRole('searchbox'));
  expect(calls).toEqual(['GET ' + firstPagePath, 'GET ' + listPath]);
  await userEvent.selectOptions(by, 'mine');
  await userEvent.selectOptions(screen.getByLabelText('Source status'), 'queued');
  await screen.findByText('Matching sources: 1 of 14');
  expect(screen.getByLabelText('Registered by')).toHaveValue('mine');
  expect(screen.getByText('Family registrations across all statuses: 2')).toBeVisible();
  await click('Close source search and return to page');
  await screen.findByText(row.sourceRef);
  expect(screen.queryByText(/Family registrations/)).toBeNull();
  await click('Search all sources');
  await screen.findByText('Matching sources: 14 of 14');
  expect(screen.getByLabelText('Registration history')).toHaveValue('all');
  expect(screen.getByLabelText('Registered by')).toHaveValue('all');
});

it('checks a draft against all statuses and guardians without submitting it or confusing IDs and partial matches', async () => {
  const calls: string[] = [];
  let fail = false;
  mount(async (url, init) => {
    calls.push(init?.method + ' ' + url);
    if (url === firstPagePath || url === firstPagePath + '&status=queued')
      return json({ familyId: family, jobs: [row], nextCursor: null });
    if (url === listPath && !fail)
      return json({
        familyId: family,
        jobs: [
          row,
          { ...staged, requestedByGuardianId: 'another' },
          { ...row, id: 'case', sourceRef: row.sourceRef.toUpperCase() },
          { ...row, id: row.sourceRef, sourceRef: 'library:another' },
          { ...row, id: 'long', sourceRef: row.sourceRef + '0' },
        ],
      });
    return json({}, 503);
  });
  await screen.findByText(row.sourceRef);
  const ref = screen.getByLabelText('Source reference');
  const check = screen.getByRole('button', { name: 'Check existing registrations' });
  expect(check).toBeDisabled();
  await userEvent.type(ref, 'file:/local');
  expect(check).toBeDisabled();
  await userEvent.clear(ref);
  await userEvent.type(ref, '  ' + row.sourceRef + ' ');
  await userEvent.selectOptions(screen.getByLabelText('Source status'), 'queued');
  await screen.findByText(row.sourceRef);
  await userEvent.click(check);
  await screen.findByText('Matching sources: 2 of 5');
  expect(screen.getByLabelText('Source status')).toHaveValue('');
  expect(screen.getByText(/Exact matches across all family registrations: 2/)).toBeVisible();
  expect(screen.getByRole('searchbox')).toHaveValue(row.sourceRef);
  expect(screen.getByLabelText('Match by')).toHaveValue('exact');
  await userEvent.selectOptions(screen.getByLabelText('Registered by'), 'mine');
  expect(screen.getByText('Matching sources: 1 of 5')).toBeVisible();
  expect(screen.getByText(/Exact matches across all family registrations: 2/)).toBeVisible();
  await userEvent.clear(ref);
  expect(screen.queryByText(/Exact matches across/)).toBeNull();
  await userEvent.clear(screen.getByRole('searchbox'));
  expect(screen.queryByText(/Exact matches across/)).toBeNull();
  await userEvent.type(ref, 'library:secret-unknown');
  await userEvent.click(check);
  await screen.findByText(/Exact matches across all family registrations: 0/);
  expect(screen.getByLabelText('Registered by')).toHaveValue('all');
  expect(screen.getByRole('button', { name: 'Register source' })).toBeEnabled();
  fail = true;
  await userEvent.click(check);
  await screen.findByRole('alert');
  expect(screen.queryByText(/Exact matches across/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Register source' })).toBeDisabled();
  expect(calls).toEqual(
    [firstPagePath, firstPagePath + '&status=queued', listPath, listPath, listPath].map(
      (url) => 'GET ' + url,
    ),
  );
});

it('checks registrations by guardian across statuses without exposing IDs or submitting the draft', async () => {
  const jobs = [
    row,
    { ...staged, requestedByGuardianId: 'private-other' },
    { ...row, id: 'failed', requestedByGuardianId: 'private-third', status: 'failed' },
    { ...row, id: 'near', sourceRef: row.sourceRef + '0' },
  ];
  const requests: string[] = [];
  mount(async (url, init) => {
    requests.push(init?.method + ' ' + url);
    if (url === firstPagePath) return json({ familyId: family, jobs: [row], nextCursor: null });
    if (url === listPath) return json({ familyId: family, jobs });
    return json({}, 503);
  });
  const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
  await screen.findByText(row.sourceRef);
  const input = screen.getByLabelText('Source reference');
  await userEvent.type(input, '  ' + row.sourceRef + ' ');
  await click('Check existing registrations');
  await screen.findByText(/Registered by you: 1 · By other guardians: 2/);
  await click('Show queued family matches');
  await screen.findByText('Matching sources: 1 of 2');
  await userEvent.selectOptions(screen.getByLabelText('Registration history'), 'repeated');
  jobs.push({ ...row, id: 'new-own', status: 'failed' });
  await click('Show matches from other guardians');
  await screen.findByText('Matching sources: 2 of 5');
  expect(screen.getByText(/Registered by you: 2 · By other guardians: 2/)).toBeVisible();
  expect(screen.getByLabelText('Registered by')).toHaveValue('others');
  expect(screen.getByLabelText('Source status')).toHaveValue('');
  expect(screen.getByLabelText('Registration history')).toHaveValue('all');
  expect(screen.queryByRole('button', { name: 'Show matches from other guardians' })).toBeNull();
  expect(document.body.textContent).not.toMatch(/private-other|private-third/);
  jobs.splice(1, 2);
  await click('Show my matches');
  await screen.findByText(/Registered by you: 2 · By other guardians: 0/);
  expect(screen.getByLabelText('Registered by')).toHaveValue('mine');
  expect(screen.getByLabelText('Match by')).toHaveValue('exact');
  expect(screen.getByRole('searchbox')).toHaveValue(row.sourceRef);
  expect(input).toHaveValue('  ' + row.sourceRef + ' ');
  expect(screen.queryByRole('button', { name: 'Show my matches' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Show matches from other guardians' })).toBeNull();
  await userEvent.type(input, 'x');
  expect(screen.queryByText(/By other guardians:/)).toBeNull();
  expect(requests).toEqual(['GET ' + firstPagePath, ...Array(4).fill('GET ' + listPath)]);
});

it('opens exact matches for a guardian group and status together and refreshes both counts', async () => {
  const jobs = [
    row,
    staged,
    { ...staged, id: 'other-ready', requestedByGuardianId: 'other' },
    { ...row, id: 'other-failed', status: 'failed', requestedByGuardianId: 'other' },
    { ...row, id: 'near', sourceRef: row.sourceRef + '0' },
  ];
  const requests: string[] = [];
  mount(async (url, init) => {
    requests.push(init?.method + ' ' + url);
    if (url === firstPagePath) return json({ familyId: family, jobs: [row], nextCursor: null });
    if (url === listPath) return json({ familyId: family, jobs });
    return json({}, 503);
  });
  await screen.findByText(row.sourceRef);
  const draft = screen.getByLabelText('Source reference');
  await userEvent.type(draft, row.sourceRef);
  await userEvent.click(screen.getByRole('button', { name: 'Check existing registrations' }));
  const open = async () =>
    userEvent.click(await screen.findByText('Matches by status and guardian'));
  await open();
  expect(screen.getByText('Staged · Other guardians (1)')).toBeVisible();
  expect(screen.queryByText('Failed · Me (0)')).toBeNull();
  await userEvent.click(screen.getByText('Staged · Me (1)'));
  await screen.findByText('Matching sources: 1 of 2');
  expect(screen.getByLabelText('Registered by')).toHaveValue('mine');
  expect(screen.getByLabelText('Source status')).toHaveValue('staged');
  await open();
  expect(screen.getByText('Staged · Me (1)')).toBeDisabled();
  jobs.splice(2, 2);
  await userEvent.click(screen.getByText('Failed · Other guardians (1)'));
  await screen.findByText(/Registered by you: 2 · By other guardians: 0/);
  expect(screen.queryByText('Matches by status and guardian')).toBeNull();
  expect(screen.getByLabelText('Registered by')).toHaveValue('others');
  expect(screen.getByLabelText('Source status')).toHaveValue('failed');
  expect(draft).toHaveValue(row.sourceRef);
  expect(requests).toEqual(['GET ' + firstPagePath, ...Array(3).fill('GET ' + listPath)]);
});

it('finds staged family matches across filters and refreshes counts after staging', async () => {
  const jobs = [
    row,
    { ...staged, requestedByGuardianId: 'other' },
    { ...row, id: 'broken', status: 'failed' },
    { ...staged, id: 'partial', sourceRef: row.sourceRef + '0' },
  ];
  const writes: string[] = [];
  mount(async (url, init) => {
    if (init?.method === 'POST') {
      writes.push(url);
      jobs[0] = { ...row, status: 'staged' };
      return json({ job: jobs[0] });
    }
    if (url === firstPagePath) return json({ familyId: family, jobs: [row], nextCursor: null });
    if (url === listPath) return json({ familyId: family, jobs });
    return json({}, 503);
  });
  const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
  await screen.findByText(row.sourceRef);
  const input = screen.getByLabelText('Source reference');
  await userEvent.type(input, row.sourceRef);
  await click('Check existing registrations');
  await screen.findByText(/Queued: 1 · Staged: 1 · Failed: 1/);
  await userEvent.selectOptions(screen.getByLabelText('Registered by'), 'mine');
  await userEvent.selectOptions(screen.getByLabelText('Registration history'), 'repeated');
  await click('Show failed family matches');
  await screen.findByText('Matching sources: 1 of 1');
  expect(screen.getByLabelText('Source status')).toHaveValue('failed');
  expect(screen.queryByRole('button', { name: 'Show failed family matches' })).toBeNull();
  expect(screen.getByLabelText('Registered by')).toHaveValue('all');
  expect(screen.getByLabelText('Registration history')).toHaveValue('all');
  await click('Show queued family matches');
  await screen.findByRole('button', { name: 'Stage source ingest_1' });
  expect(screen.getByLabelText('Source status')).toHaveValue('queued');
  expect(screen.queryByRole('button', { name: 'Show queued family matches' })).toBeNull();
  await click('Show staged family matches');
  await screen.findByText('Matching sources: 1 of 2');
  expect(screen.getByLabelText('Registered by')).toHaveValue('all');
  expect(screen.getByLabelText('Registration history')).toHaveValue('all');
  expect(
    screen.getByRole('button', { name: 'Choose a parent profile for staged/a' }),
  ).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Show staged family matches' })).toBeNull();
  expect(input).toHaveValue(row.sourceRef);
  expect(writes).toEqual([]);
  await userEvent.selectOptions(screen.getByLabelText('Source status'), '');
  await screen.findByText('Matching sources: 3 of 4');
  await click('Stage source ingest_1');
  await screen.findByText(/Queued: 0 · Staged: 2 · Failed: 1/);
  expect(screen.queryByRole('button', { name: 'Show queued family matches' })).toBeNull();
  expect(writes).toEqual(['/ingest-api/jobs/ingest_1/stage']);
  await userEvent.clear(input);
  expect(screen.queryByRole('button', { name: 'Show staged family matches' })).toBeNull();
});

it('restores a filtered search after checking and rechecking a typed draft without taking focus back', async () => {
  const calls: string[] = [];
  let release: (() => void) | undefined;
  let hold = false;
  mount(async (url, init) => {
    calls.push(init?.method + ' ' + url);
    if (url === firstPagePath) return json({ familyId: family, jobs: [row], nextCursor: null });
    if (url !== listPath) throw Error(url);
    if (hold)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return json({ familyId: family, jobs: [row, staged] });
  });
  const click = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  await screen.findByText(row.sourceRef);
  await click('Search all sources');
  await screen.findByText('Matching sources: 2 of 2');
  await userEvent.type(screen.getByRole('searchbox'), 'staged/a');
  await userEvent.selectOptions(screen.getByLabelText('Registered by'), 'mine');
  await userEvent.selectOptions(screen.getByLabelText('Source status'), 'staged');
  await screen.findByText('Matching sources: 1 of 1');
  const draft = screen.getByLabelText('Source reference');
  await userEvent.type(draft, 'library:unregistered');
  for (let i = 0; i < 2; i++) {
    await click('Check existing registrations');
    await screen.findByText(/Exact matches across all family registrations: 0/);
  }
  hold = true;
  await click('Back to previous search');
  await waitFor(() => expect(release).toBeDefined());
  expect(screen.getByRole('heading', { name: 'Family sources' })).toHaveFocus();
  const search = screen.getByRole('searchbox');
  search.focus();
  expect(search).toHaveFocus();
  await act(async () => {
    release!();
  });
  await screen.findByText('Matching sources: 1 of 1');
  expect(search).toHaveFocus();
  expect(draft).toHaveValue('library:unregistered');
  expect(screen.getByRole('searchbox')).toHaveValue('staged/a');
  expect(screen.getByLabelText('Match by')).toHaveValue('partial');
  expect(screen.getByLabelText('Registered by')).toHaveValue('mine');
  expect(screen.getByLabelText('Source status')).toHaveValue('staged');
  expect(screen.queryByRole('button', { name: 'Back to previous search' })).toBeNull();
  expect(calls).toEqual(['GET ' + firstPagePath, ...Array(5).fill('GET ' + listPath)]);
});

it('keeps the older page when a guardian shortcut leaves the source status unchanged', async () => {
  const calls: string[] = [];
  mount(async (url, init) => {
    calls.push(init?.method + ' ' + url);
    if (url === firstPagePath)
      return json({ familyId: family, jobs: sources.slice(0, 10), nextCursor: olderAnchor });
    if (url === olderPagePath)
      return json({ familyId: family, jobs: sources.slice(10), nextCursor: null });
    if (url === listPath) return json({ familyId: family, jobs: sources });
    throw Error(url);
  });
  const click = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  await screen.findByText('library:lesson-12');
  await click('Older sources');
  await screen.findByText('library:lesson-1');
  await userEvent.type(screen.getByLabelText('Source reference'), 'library:lesson-12');
  await click('Check existing registrations');
  await click('Show my matches');
  await screen.findByText('Matching sources: 1 of 12');
  await click('Close source search and return to page');
  await screen.findByText('library:lesson-1');
  expect(visibleSources()).toEqual(['library:lesson-2', 'library:lesson-1']);
  expect(calls.at(-1)).toBe('GET ' + olderPagePath);
});

it('blocks a non-adjacent duplicate registration on an older page and recovers without blocking full searches', async () => {
  const jobs = Array.from({ length: 21 }, (_, i) => ({
    ...row,
    id: 'entry-' + i,
    sourceRef: 'library:item-' + i,
  }));
  const last = { ...jobs[20]!, sourceRef: jobs[3]!.sourceRef };
  const calls: string[] = [];
  let overlap = true;
  mount(async (url, init) => {
    calls.push(init?.method + ' ' + url);
    if (url === listPath) return json({ familyId: family, jobs: [...jobs.slice(0, 20), last] });
    if (url === firstPagePath)
      return json({ familyId: family, jobs: jobs.slice(0, 10), nextCursor: 'entry-9' });
    if (url === firstPagePath + '&cursor=entry-9')
      return json({ familyId: family, jobs: jobs.slice(10, 20), nextCursor: 'entry-19' });
    if (url === firstPagePath + '&cursor=entry-19')
      return json({
        familyId: family,
        jobs: overlap ? [last, { ...jobs[3], sourceRef: 'library:changed' }] : [last],
        nextCursor: null,
      });
    throw Error('unexpected request');
  });
  const click = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  await screen.findByText('library:item-3');
  await userEvent.type(screen.getByLabelText('Source reference'), 'library:item-3');
  await click('Older sources');
  await screen.findByText('library:item-10');
  await click('Older sources');
  await screen.findByRole('alert');
  expect(screen.queryByRole('listitem')).toBeNull();
  expect(screen.queryByText('library:changed')).toBeNull();
  expect(screen.getByRole('button', { name: 'Register source' })).toBeDisabled();
  overlap = false;
  await click('Refresh');
  await screen.findByRole('button', { name: 'Stage source entry-20' });
  expect(screen.getByRole('button', { name: 'Register source' })).toBeEnabled();
  await click('Check existing registrations');
  await screen.findByText('Matching sources: 2 of 21');
  await click('Close source search and return to page');
  await screen.findByRole('button', { name: 'Stage source entry-20' });
  await click('Newer sources');
  await screen.findByText('library:item-10');
  await click('Older sources');
  await screen.findByRole('button', { name: 'Stage source entry-20' });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(calls.every((call) => call.startsWith('GET '))).toBe(true);
});

describe('family lesson admission', () => {
  it.each(['fresh', 'uncertain', 'malformed'])(
    'handles %s queue limit responses without an automatic repeat',
    async (mode) => {
      const keys: string[] = [];
      mount(
        queueServer(async (target, key) => {
          keys.push(key);
          if (mode === 'uncertain' && keys.length === 1) throw Error('lost response');
          if (keys.length === (mode === 'uncertain' ? 2 : 1))
            return Response.json(
              { error: 'family_queue_limit', retryAfterSeconds: mode === 'malformed' ? 61 : 7 },
              { status: 429 },
            );
          return queued(target);
        }),
      );
      const field = await openConversion();
      await userEvent.type(field, 'my-profile');
      const submit = () => screen.findByRole('button', { name: 'Queue demo conversion' });
      const retry = () => screen.findByRole('button', { name: 'Retry the same request' });
      await userEvent.click(await submit());
      if (mode === 'uncertain') await userEvent.click(await retry());
      const alert = await screen.findByRole('alert');
      if (mode !== 'malformed') expect(alert).toHaveTextContent('Try again in 7 s.');
      else expect(alert).not.toHaveTextContent('61');
      expect(keys).toHaveLength(mode === 'uncertain' ? 2 : 1);
      await userEvent.click(await (mode === 'fresh' ? submit() : retry()));
      await screen.findByText(
        'Demo job job-7 was queued for source staged/a with enrollment my-profile.',
      );
      if (mode === 'fresh') expect(keys[1]).not.toBe(keys[0]);
      else expect(new Set(keys).size).toBe(1);
    },
  );
});
