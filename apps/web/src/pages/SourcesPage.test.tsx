import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { FetchLike } from '../api/client';
import { App } from '../App';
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
  return render(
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

const staged = { ...row, id: 'staged/a', status: 'staged' };
const queuePath = '/api/v1/ingest-jobs/staged%2Fa/conversions';
type StubWrite = (target: string, key: string) => Promise<Response>;
function queueServer(write: StubWrite): FetchLike {
  return async (url, init) => {
    if (url === listPath) return json({ familyId: family, jobs: [staged] });
    if (url === '/api/v1/enrollments')
      return Response.json({
        enrollments: [
          { id: 'my-profile', status: 'active', revokedAt: null, deletedAt: null },
          { id: 'old-profile', status: 'revoked' },
        ],
      });
    if (url !== queuePath || init?.method !== 'POST') throw new Error(url);
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body)).toEqual(['targetEnrollmentId']);
    return write(body.targetEnrollmentId, new Headers(init.headers).get('Idempotency-Key') ?? '');
  };
}
const queued = (target: string, jobId = 'job-7') =>
  Response.json(
    { jobId, ingestJobId: staged.id, targetEnrollmentId: target, status: 'queued' },
    { status: 201 },
  );
const openConversion = async () => {
  await userEvent.click(
    await screen.findByRole('button', { name: 'Choose a parent profile for staged/a' }),
  );
  return screen.getByRole('combobox', { name: 'Parent enrollment ID' });
};

describe('staged lesson conversion', () => {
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

describe('open a conversion receipt in Review', () => {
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
        errorCode: status === 'cancelled' ? 'consent_revoked' : null,
      };
      const detail = '/api/jobs/' + encodeURIComponent(id);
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
        if (url === '/api/families/family%201/jobs') return Response.json({ jobs: [job] });
        return queue(url, init);
      };
      saveSettings({ familyId: family, guardianId: 'guardian', baseUrl: '/api' });
      render(
        <I18nProvider initial="en">
          <SettingsProvider fetchImpl={fetchImpl}>
            <App />
          </SettingsProvider>
        </I18nProvider>,
      );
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
      expect(calls).toContain('GET /api/families/family%201/jobs');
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
