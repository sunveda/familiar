import { describe, expect, it, vi } from 'vitest';
import { createIngestClient } from './ingest';

const auth = { familyId: 'family /音', guardianId: 'guardian' };

function row(id: string) {
  return {
    id,
    kind: 'ingest',
    familyId: auth.familyId,
    requestedByGuardianId: auth.guardianId,
    sourceRef: 'library:examples/' + id,
    targetEnrollmentId: null,
    status: 'queued',
  };
}

function setup(respond: () => unknown) {
  const fetch = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(respond()), { status: 200 }),
  );
  const client = createIngestClient({ baseUrl: '/ingest-api', auth, fetch });
  return { client, fetch };
}

const envelope = { familyId: auth.familyId, media: 'not_stored' };
const anchor = 'lesson &+%2F/音';
const rows = Array.from({ length: 9 }, (_, i) => row('job-' + i)).concat(row(anchor));

it.each([
  '',
  'file:/private/demo',
  '../lesson',
  '/tmp/demo',
  'lesson.mp4',
  'library:',
  'https://example.org/../x',
  'C:\\private\\lesson',
])('rejects invalid source %j before sending a request', async (source) => {
  const { client, fetch } = setup(() => ({}));
  await expect(client.register(source, 'test-key')).rejects.toMatchObject({
    status: 400,
    code: 'invalid_source_ref',
    body: null,
  });
  expect(fetch).not.toHaveBeenCalled();
});

describe('family ingest history', () => {
  it('checks filtered pages and sends the cursor and status together', async () => {
    const { client, fetch } = setup(() => ({
      ...envelope,
      jobs: [row('queued')],
      nextCursor: null,
    }));
    await expect(client.listPage(anchor, 'failed')).rejects.toMatchObject({
      status: 502,
      code: 'invalid_ingest_response',
    });
    expect(String(fetch.mock.calls[0]![0])).toContain(
      '?limit=10&cursor=lesson+%26%2B%252F%2F%E9%9F%B3&status=failed',
    );
  });

  it('filters legacy registrations after locating a since-staged anchor', async () => {
    const jobs = [row('first'), ...rows, { ...row('latest'), status: 'failed' }];
    const { client } = setup(() => ({ ...envelope, jobs }));
    const first = await client.listPage(undefined, 'queued');
    expect(first.jobs).toHaveLength(10);
    expect(first.nextCursor).toBe('job-0');
    jobs[1]!.status = 'staged';
    jobs.push(row('newer'));
    const last = await client.listPage(first.nextCursor!, 'queued');
    expect(last.jobs.map((job) => job.id)).toEqual(['first']);
    expect(last.nextCursor).toBeNull();
  });

  it('requests bounded pages with an opaque cursor and preserves the server order', async () => {
    const { client, fetch } = setup(() =>
      fetch.mock.calls.length === 1
        ? { ...envelope, jobs: rows, nextCursor: anchor }
        : { ...envelope, jobs: [row('old')], nextCursor: null },
    );
    const first = await client.listPage();
    expect(first.jobs.map((j) => j.id)).toEqual(rows.map((j) => j.id));
    expect(first.nextCursor).toBe(anchor);
    const second = await client.listPage(anchor);
    expect(second.jobs.map((j) => j.id)).toEqual(['old']);
    expect(second.nextCursor).toBeNull();
    const path = '/ingest-api/families/family%20%2F%E9%9F%B3/jobs';
    expect(fetch.mock.calls.map(([input]) => input)).toEqual([
      path + '?limit=10',
      path + '?limit=10&cursor=lesson+%26%2B%252F%2F%E9%9F%B3',
    ]);
  });

  it('pages an older server by registration order, including after a newer source arrives', async () => {
    const original = Array.from({ length: 22 }, (_, i) => row('old-' + i));
    const { client, fetch } = setup(() => ({ ...envelope, jobs: original }));
    expect((await client.list()).map((j) => j.id)).toEqual(original.map((j) => j.id));
    expect(String(fetch.mock.calls[0]![0])).not.toContain('?');
    const first = await client.listPage();
    expect(first.jobs.map((j) => j.id)).toEqual(
      original
        .slice(-10)
        .reverse()
        .map((j) => j.id),
    );
    expect(first.nextCursor).toBe('old-12');
    original.push(row('new'));
    const middle = await client.listPage(first.nextCursor!);
    expect(middle.jobs.map((j) => j.id)).toEqual(
      original
        .slice(2, 12)
        .reverse()
        .map((j) => j.id),
    );
    expect(middle.nextCursor).toBe('old-2');
    const last = await client.listPage(middle.nextCursor!);
    expect(last.jobs.map((j) => j.id)).toEqual(['old-1', 'old-0']);
    expect(last.nextCursor).toBeNull();
    await expect(client.listPage('disappeared')).rejects.toMatchObject({
      status: 400,
      code: 'invalid_ingest_cursor',
    });
  });

  it.each([
    { ...envelope, jobs: [...rows, row('extra')], nextCursor: null },
    { ...envelope, jobs: [row('older')], nextCursor: 'older' },
    { ...envelope, jobs: rows, nextCursor: 'wrong' },
    { ...envelope, jobs: [row('older'), row('older')], nextCursor: null },
    { ...envelope, jobs: [row('incoming')], nextCursor: null },
    { ...envelope, jobs: [], nextCursor: 12 },
    { ...envelope, jobs: [row('   ')] },
    { ...envelope, jobs: [{ ...row('x'), familyId: 'other' }], nextCursor: null },
    { ...envelope, jobs: [row('older'), row('older')] },
    { ...envelope, jobs: [{ ...row('x'), kind: 'convert' }] },
  ])('refuses malformed or cross-family history', async (body) => {
    const { client } = setup(() => body);
    await expect(client.listPage('incoming')).rejects.toMatchObject({
      status: 502,
      code: 'invalid_ingest_response',
    });
  });
});

it('rejects partial, ambiguous and foreign family source histories before searching', async () => {
  for (const data of [
    { jobs: [row('a')], nextCursor: 'a' },
    { jobs: [row('a'), row('a')] },
    { jobs: [row(' ')] },
    { jobs: [{ ...row('a'), familyId: 'different' }] },
  ]) {
    const { client } = setup(() => ({ ...envelope, ...data }));
    await expect(client.list()).rejects.toMatchObject({ code: 'invalid_ingest_response' });
  }
});

it('accepts another family guardian as the original registrant only when staging preserves that guardian', async () => {
  const original = {
    ...row('source'),
    requestedByGuardianId: 'another',
    status: 'queued' as const,
  };
  const staged = { ...original, status: 'staged' };
  const { client } = setup(() => ({ ...envelope, job: staged }));
  expect((await client.stage(original)).requestedByGuardianId).toBe('another');
  for (const changes of [
    { requestedByGuardianId: auth.guardianId },
    { requestedByGuardianId: ' ' },
    { requestedByGuardianId: ' another ' },
    { sourceRef: 'file:/tmp/demo' },
    { sourceRef: ' library:demo' },
  ]) {
    const receipt = { ...staged, ...changes };
    const { client } = setup(() => ({ ...envelope, job: receipt, jobs: [receipt] }));
    await expect(client.stage(original)).rejects.toMatchObject({ code: 'invalid_ingest_response' });
    if (changes.requestedByGuardianId !== auth.guardianId)
      await expect(client.list()).rejects.toMatchObject({ code: 'invalid_ingest_response' });
  }
});
