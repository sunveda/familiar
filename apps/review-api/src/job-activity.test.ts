import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { createAuditEvent, type AuditEvent, type Job } from '../../../packages/shared/src/index';
import { createRouter } from './index';
import { createMemoryStore, type ReviewStore } from './store';

const familyId = 'family/%2F';
const jobId = 'lesson /音%2F';
const early = '2026-11-30T10:00:00.000Z';
const later = '2026-11-30T10:00:01.000Z';
const leapSecond = '2016-12-31T23:59:60Z';
const headers = { 'x-family-id': familyId, 'x-guardian-id': 'guardian' };
const job: Job = {
  id: jobId,
  familyId,
  requestedByGuardianId: 'requester',
  kind: 'convert',
  status: 'approved',
  targetEnrollmentId: 'parent-enrollment',
  sourceRef: 'library:demo',
  createdAt: early,
  updatedAt: later,
  errorCode: null,
};

async function serve(t: TestContext, store: ReviewStore) {
  const server = createServer(createRouter(store));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return (
    'http://127.0.0.1:' +
    (server.address() as AddressInfo).port +
    '/v1/families/' +
    encodeURIComponent(familyId) +
    '/jobs/'
  );
}

function audit(id: string, kind: AuditEvent['kind'], at: string, extra: Partial<AuditEvent> = {}) {
  return {
    ...createAuditEvent({
      id,
      kind,
      familyId,
      at,
      subjectRef: jobId,
      actorGuardianId: 'private-actor',
      metadata: { targetEnrollmentId: 'private-target' },
    }),
    ...extra,
  };
}

test('activity exposes scoped job events in append order and preserves repeated IDs', async (t) => {
  const store = createMemoryStore({ jobs: [job] });
  const records = [
    audit('shared-id', 'convert_queued', later),
    audit('same-subject-consent', 'consent_revoked', later),
    audit('wrong-subject', 'convert_refused', early, { subjectRef: 'unrelated' }),
    audit('wrong-family', 'review_approved', later, { familyId: 'another-family' }),
    audit('shared-id', 'convert_refused', early),
    audit('same-subject-enrollment', 'enrollment_deleted', early),
    audit('leap-second', 'convert_queued', leapSecond),
    audit('invalid-time', 'convert_refused', '2026-02-30T10:00:00Z'),
    audit('decision', 'review_rejected', early),
    audit('decision', 'review_approved', later),
  ];
  for (const record of records) assert.ok(store.recordIntendedAudit(record).ok);
  const url = (await serve(t, store)) + encodeURIComponent(jobId) + '/activity';
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), {
    familyId,
    jobId,
    events: [
      { id: 'shared-id', kind: 'convert_queued', at: later },
      { id: 'shared-id', kind: 'convert_refused', at: early },
      { id: 'leap-second', kind: 'convert_queued', at: leapSecond },
      { id: 'decision', kind: 'review_rejected', at: early },
      { id: 'decision', kind: 'review_approved', at: later },
    ],
  });
  assert.equal(store.intendedAudits().length, records.length);
});

test('activity authorizes the family and job before accessing history', async (t) => {
  const store = createMemoryStore({
    jobs: [job, { ...job, id: 'foreign-job', familyId: 'foreign' }],
  });
  const readIds: string[] = [];
  const origin = await serve(t, {
    ...store,
    listAuditsByJob(id) {
      readIds.push(id);
      return [];
    },
  });
  const own = encodeURIComponent(jobId);
  async function error(
    url: string,
    identity: Record<string, string>,
    status: number,
    code: string,
  ) {
    const response = await fetch(url, { headers: identity });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), { error: code });
  }
  await error(origin + '%zz/activity', {}, 401, 'missing_guardian');
  await error(origin + own + '/activity', { 'x-guardian-id': 'guardian' }, 401, 'missing_family');
  await error(origin + '%zz/activity', headers, 400, 'invalid_resource_id');
  await error(
    origin.replace(encodeURIComponent(familyId), '%zz') + own + '/activity',
    headers,
    400,
    'invalid_resource_id',
  );
  await error(
    origin.replace(encodeURIComponent(familyId), 'another') + own + '/activity',
    headers,
    403,
    'wrong_family',
  );
  await error(origin + 'foreign-job/activity', headers, 404, 'not_found');
  await error(origin + 'unknown/activity', headers, 404, 'not_found');
  assert.deepEqual(readIds, []);
  const response = await fetch(origin + own + '/activity', { headers });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { familyId, jobId, events: [] });
  assert.deepEqual(readIds, [jobId]);
});

test('an unavailable activity store returns a retryable error without exposing internal details', async (t) => {
  const store = createMemoryStore({ jobs: [job] });
  let online = false;
  const origin = await serve(t, {
    ...store,
    listAuditsByJob(id) {
      if (!online) throw new Error('private store failure');
      return store.listAuditsByJob(id);
    },
  });
  const url = origin + encodeURIComponent(jobId) + '/activity';
  const failure = await fetch(url, { headers });
  assert.equal(failure.status, 503);
  assert.equal(failure.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await failure.json(), { error: 'activity_unavailable' });
  online = true;
  const recovered = await fetch(url, { headers });
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), { familyId, jobId, events: [] });
});
