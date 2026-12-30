import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import {
  createAuditEvent,
  type AuditEvent,
  type ConsentRecord,
  type Enrollment,
  type Job,
} from '../../../packages/shared/src/index';
import { approvedLessons } from './approved-lessons';
import { approveJob, getFamilyJob, rejectJob } from './flow';
import { createRouter } from './index';
import { createMemoryStore } from './store';

const family = 'family /%';
const owner = 'enrolled-guardian';
const before = '2026-10-01T10:00:00.000Z';
const latest = '2026-10-01T13:00:00.000+02:00';
const consent: ConsentRecord = {
  id: 'receipt',
  familyId: family,
  guardianId: owner,
  policyVersion: 'demo-only',
  grantedAt: before,
  revokedAt: null,
  affirmationMethod: 'explicit_ui',
  scopes: ['inference_on_family_content', 'guardian_preview'],
};
const enrollment: Enrollment = {
  id: 'parent',
  familyId: family,
  guardianId: owner,
  consentRecordId: consent.id,
  modality: 'voice_and_face',
  status: 'active',
  artifactRef: null,
  createdAt: before,
  revokedAt: null,
  deletedAt: null,
};
function review(id: string, overrides: Partial<Job> = {}): Job {
  return {
    id,
    familyId: family,
    requestedByGuardianId: 'requester',
    kind: 'convert',
    status: 'needs_review',
    targetEnrollmentId: enrollment.id,
    sourceRef: 'library:demo/' + id,
    createdAt: before,
    updatedAt: before,
    errorCode: null,
    ...overrides,
  };
}

function fixture() {
  return createMemoryStore({ enrollments: [enrollment], consents: [consent] });
}

async function serve(t: TestContext, store: ReturnType<typeof fixture>) {
  const server = createServer(createRouter(store));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

test('a recorded guardian approval appears only while the consent and enrollment stay eligible', async (t) => {
  const store = fixture();
  const job = review('chosen');
  store.putJob(job);
  const base = await serve(t, store);
  const path = base + '/v1/families/' + encodeURIComponent(family) + '/approved-lessons';
  const headers = { 'x-family-id': family, 'x-guardian-id': 'another-guardian-in-family' };
  async function read() {
    const response = await fetch(path, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    return response.json();
  }
  async function membership() {
    const res = await fetch(
      base + '/v1/families/' + encodeURIComponent(family) + '/jobs/' + encodeURIComponent(job.id),
      { headers },
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    return ((await res.json()) as { catalogStatus?: string }).catalogStatus;
  }
  assert.equal(await membership(), undefined);
  const empty = { familyId: family, lessons: [], media: 'not_served' };
  assert.deepEqual(await read(), empty);
  const approval = await fetch(base + '/jobs/chosen/approve', { method: 'POST', headers });
  assert.equal(approval.status, 200);
  const decision = await approval.json();
  const published = {
    familyId: family,
    lessons: [{ jobId: job.id, sourceRef: job.sourceRef, approvedAt: decision.intendedAudit.at }],
    media: 'not_served',
  };
  assert.deepEqual(await read(), published);
  assert.equal(await membership(), 'listed');
  const enrollmentBefore = store.getEnrollment(enrollment.id);
  const auditBefore = store.intendedAudits().length;
  assert.deepEqual(await read(), published);
  assert.deepEqual(store.getEnrollment(enrollment.id), enrollmentBefore);
  assert.equal(store.intendedAudits().length, auditBefore);

  for (const changed of [
    { ...consent, scopes: [] },
    { ...consent, guardianId: 'different-parent' },
    { ...consent, familyId: 'foreign' },
  ]) {
    store.putConsent(changed);
    assert.deepEqual(await read(), empty);
    assert.equal(await membership(), 'not_listed');
  }
  store.putConsent(consent);
  for (const changed of [
    { ...enrollment, status: 'revoked' as const, revokedAt: latest },
    { ...enrollment, status: 'deleted' as const, deletedAt: latest },
    { ...enrollment, revokedAt: latest },
    { ...enrollment, deletedAt: latest },
    { ...enrollment, status: 'pending' as const },
    { ...enrollment, familyId: 'foreign' },
    { ...enrollment, consentRecordId: 'missing' },
  ]) {
    store.putEnrollment(changed);
    assert.deepEqual(await read(), empty);
    assert.equal(await membership(), 'not_listed');
  }
  store.putEnrollment(enrollment);
  assert.deepEqual(await read(), published);
  assert.equal(
    (
      await fetch(base + '/v1/consents/receipt/revoke', {
        method: 'POST',
        headers: { ...headers, 'x-guardian-id': owner },
      })
    ).status,
    200,
  );
  assert.deepEqual(await read(), empty);
  assert.equal(await membership(), 'not_listed');
  assert.equal(store.getJob(job.id)?.status, 'approved');
});

test('a decision receipt requires a guardian and the recorded transition before disclosing its ID', () => {
  for (const decide of [approveJob, rejectJob]) {
    const source = fixture();
    source.putJob(review('lesson'));
    const result = decide(source, 'lesson', latest, 'reviewer', family);
    assert.ok(result.ok);
    const event = result.value.intendedAudit;
    const job = source.getJob('lesson');
    assert.ok(job);
    const store = fixture();
    store.putJob(job);
    for (const bad of [
      { id: 'system', actorGuardianId: null },
      { id: 'blank', actorGuardianId: '   ' },
      { id: 'different-timestamp-text', at: '2026-10-01T11:00:00Z' },
      { id: 'missing-transition', metadata: {} as AuditEvent['metadata'] },
      { id: 'wrong-transition', metadata: { previousStatus: 'queued', newStatus: job.status } },
    ]) {
      assert.ok(store.recordIntendedAudit({ ...event, ...bad }).ok);
    }
    const detail = () => {
      const response = getFamilyJob(store, job.id, family);
      assert.ok(response.ok);
      return response.value;
    };
    assert.equal(detail().decisionAuditId, undefined);
    assert.equal(approvedLessons(store, family).lessons.length, 0);
    assert.ok(store.recordIntendedAudit(event).ok);
    assert.equal(detail().decisionAuditId, event.id);
    assert.equal(approvedLessons(store, family).lessons.length, decide === approveJob ? 1 : 0);
  }
});

test('opposing review decisions at the current update time withhold the receipt and lesson in either order', () => {
  for (const decide of [approveJob, rejectJob]) {
    const source = fixture();
    source.putJob(review('lesson'));
    const result = decide(source, 'lesson', latest, 'reviewer', family);
    assert.ok(result.ok);
    const event = result.value.intendedAudit;
    const job = source.getJob('lesson');
    assert.ok(job);
    const opposite = {
      ...event,
      id: 'opposite',
      kind: decide === approveJob ? 'review_rejected' : 'review_approved',
      metadata: {
        previousStatus: 'needs_review',
        newStatus: decide === approveJob ? 'rejected' : 'approved',
      },
    } as const;
    for (const entries of [
      [event, opposite],
      [opposite, event],
      [event, { ...opposite, at: '2026-10-01T11:00:00Z' }],
      [{ ...opposite, at: '2026-10-01T05:30:00.000000-05:30' }, event],
    ]) {
      const store = fixture();
      store.putJob(job);
      for (const entry of entries) assert.ok(store.recordIntendedAudit(entry).ok);
      const response = getFamilyJob(store, job.id, family);
      assert.ok(response.ok);
      assert.equal(response.value.decisionAuditId, undefined);
      if (decide === approveJob) assert.equal(response.value.catalogStatus, 'not_listed');
      assert.deepEqual(approvedLessons(store, family).lessons, []);
    }
  }
});

test('a decision one fractional digit later does not contradict an earlier approval', () => {
  const store = fixture();
  store.putJob(review('fraction'));
  const approval = approveJob(store, 'fraction', latest, owner, family);
  assert.ok(approval.ok);
  assert.ok(
    store.recordIntendedAudit({
      ...approval.value.intendedAudit,
      id: 'later',
      at: '2026-10-01T11:00:00.00000000001Z',
      kind: 'review_rejected',
      metadata: { previousStatus: 'needs_review', newStatus: 'rejected' },
    }).ok,
  );
  assert.deepEqual(
    approvedLessons(store, family).lessons.map((row) => row.jobId),
    ['fraction'],
  );
});

test('catalog sorts recorded approvals by instant and stable ID; inaccurate or absent evidence is excluded', () => {
  const store = fixture();
  for (const [id, at] of [
    ['older', before],
    ['same-b', latest],
    ['same-a', latest],
  ] as const) {
    store.putJob(review(id));
    assert.equal(approveJob(store, id, at, 'approving-guardian', family).ok, true);
  }
  function evidence(id: string, overrides: Partial<AuditEvent> = {}) {
    store.recordIntendedAudit({
      ...createAuditEvent({
        kind: 'review_approved',
        familyId: family,
        subjectRef: id,
        at: before,
        actorGuardianId: 'guardian',
        metadata: { previousStatus: 'needs_review', newStatus: 'approved' },
      }),
      ...overrides,
    });
  }
  evidence('same-b', { at: latest });
  for (const [id, evidenceOverride] of [
    ['wrong-family', { familyId: 'foreign' }],
    ['wrong-time', { at: latest }],
    ['other-job', { subjectRef: 'missing-job' }],
    ['no-actor', { actorGuardianId: null }],
    ['wrong-decision', { kind: 'review_rejected' }],
    ['wrong-transition', { metadata: { previousStatus: 'needs_review', newStatus: 'rejected' } }],
  ] as const) {
    store.putJob(review(id, { status: 'approved' }));
    evidence(id, evidenceOverride);
  }
  for (const at of [
    'yesterday',
    '2026-02-30T12:00:00Z',
    '2026-10-01T10:00:00+24:00',
    '2026-10-01',
  ]) {
    store.putJob(review(at, { status: 'approved', updatedAt: at }));
    evidence(at, { at });
  }
  store.putJob(review('missing-evidence', { status: 'approved' }));
  for (const [id, overrides] of [
    ['other-family', { familyId: 'foreign' }],
    ['other-kind', { kind: 'ingest' }],
    ['rejected', { status: 'rejected' }],
    ['unreviewed', { status: 'needs_review' }],
    ['no-source', { sourceRef: null }],
    ['bad-source', { sourceRef: './local-file' }],
    ['no-enrollment', { targetEnrollmentId: 'unknown' }],
  ] as const) {
    store.putJob(review(id, { status: 'approved', ...overrides }));
    evidence(id);
  }
  assert.deepEqual(
    approvedLessons(store, family).lessons.map((row) => row.jobId),
    ['same-a', 'same-b', 'older'],
  );
});

test('approvals retain fractional precision and use job ID only for the same instant', () => {
  const store = fixture();
  for (const [id, at] of [
    ['a-earliest', '2026-10-01T06:30:00.123-03:30'],
    ['b-earlier', '2026-10-01T10:00:00.1231Z'],
    ['z-latest', '2026-10-01T10:00:00.12390000000000000000001Z'],
    ['d-same', '2026-10-01T11:00:00.1239000+01:00'],
    ['c-same', '2026-10-01T10:00:00.1239Z'],
    ['a-tied-earliest', '2026-10-01T10:00:00.123000000Z'],
  ] as const) {
    store.putJob(review(id));
    assert.ok(approveJob(store, id, at, 'approving-guardian', family).ok);
  }
  assert.deepEqual(
    approvedLessons(store, family).lessons.map((row) => row.jobId),
    ['z-latest', 'c-same', 'd-same', 'b-earlier', 'a-earliest', 'a-tied-earliest'],
  );
});

test('orders original approval timestamps through the UTC leap second and following midnight', () => {
  const store = fixture();
  const expected = [
    ['after', '2017-01-01\t01:00:00+01'],
    ['late-leap', '2016-12-31t23:59:60.12000000000000000000001z'],
    ['same-a', '2017-01-01T05:29:60.1200+05:30'],
    ['same-b', '2016-12-31 22:29:60.12-0130'],
    ['early-leap', '2016-12-31T23:59:60.00000000000000000000001Z'],
    ['leap-start', '2016-12-31T23:59:60Z'],
    ['before', '2016-12-31T23:59:59.99999999999999999999999Z'],
  ] as const;
  // ajv-formats can accept impossible local clocks in its leap-second branch.
  // The last two fractions round past its accepted range and are not accepted
  // by the shared schema validator used by clients.
  for (const at of [
    '2016-12-31T24:59:00+01:00',
    '2016-12-31T23:60:05+00:01',
    '2016-12-31T10:00:59.99999999999999999999999Z',
    '2016-12-31T23:59:60.99999999999999999999999Z',
  ]) {
    store.putJob(review(at));
    assert.ok(approveJob(store, at, at, 'approving-guardian', family).ok);
  }
  for (const [id, at] of [...expected].reverse()) {
    store.putJob(review(id));
    assert.ok(approveJob(store, id, at, 'approving-guardian', family).ok);
  }
  assert.deepEqual(
    approvedLessons(store, family).lessons.map(({ jobId, approvedAt }) => [jobId, approvedAt]),
    expected,
  );
});

test('catalog reads authenticate before validating scoped family paths', async (t) => {
  const base = await serve(t, fixture());
  async function check(
    path: string,
    headers: Record<string, string>,
    status: number,
    error: string,
  ) {
    const res = await fetch(base + '/v1/families/' + path + '/approved-lessons', { headers });
    assert.equal(res.status, status);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await res.json(), { error });
  }
  const headers = { 'x-family-id': family, 'x-guardian-id': 'guardian' };
  await check('%zz', {}, 401, 'missing_guardian');
  await check('other', { 'x-guardian-id': 'guardian' }, 401, 'missing_family');
  await check('%zz', headers, 400, 'invalid_resource_id');
  await check('other', headers, 403, 'wrong_family');
});

test('paged catalog uses historical approvals as exclusive exact-time boundaries and rechecks each lesson', async (t) => {
  const store = fixture();
  const times = [
    ['newest', '2017-01-01T00:00:00Z'],
    ['anchor /同%2F', '2016-12-31T23:59:60.120000000000000001Z'],
    ['equal-a', '2017-01-01T05:29:60.12+05:30'],
    ['equal-b', '2016-12-31T23:59:60.120000Z'],
    ['before-leap', '2016-12-31T23:59:59.99999999999999Z'],
  ] as const;
  function approve(id: string, at: string) {
    const target = { ...enrollment, id: 'parent-' + id };
    store.putEnrollment(target);
    store.putJob(review(id, { targetEnrollmentId: target.id }));
    assert.ok(approveJob(store, id, at, owner, family).ok);
  }
  for (const [id, at] of [...times].reverse()) approve(id, at);
  const url =
    (await serve(t, store)) + '/v1/families/' + encodeURIComponent(family) + '/approved-lessons';
  const headers = { 'x-family-id': family, 'x-guardian-id': owner };
  async function read(query: string) {
    const response = await fetch(url + query, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    return response.json();
  }
  type JobIdentity = { jobId: string };
  const legacy = await read('');
  assert.deepEqual(Object.keys(legacy).sort(), ['familyId', 'lessons', 'media']);
  assert.deepEqual(
    legacy.lessons.map((row: JobIdentity) => row.jobId),
    times.map(([id]) => id),
  );
  const first = await read('?limit=2');
  assert.deepEqual(first.lessons, legacy.lessons.slice(0, 2));
  assert.equal(typeof first.nextCursor, 'string');
  // The first page's last approval becomes ineligible, as does a later row.
  for (const id of ['anchor /同%2F', 'equal-b']) {
    const target = store.getEnrollment('parent-' + id)!;
    store.putEnrollment({ ...target, status: 'revoked', revokedAt: latest });
  }
  approve('inserted-before-anchor', '2017-01-01T00:30:00Z');
  approve('equal-c', '2016-12-31T22:29:60.12-01:30');
  const second = await read('?' + new URLSearchParams({ cursor: first.nextCursor, limit: '2' }));
  assert.deepEqual(
    second.lessons.map((row: JobIdentity) => row.jobId),
    ['equal-a', 'equal-c'],
  );
  assert.equal(typeof second.nextCursor, 'string');
  const last = await read('?' + new URLSearchParams({ cursor: second.nextCursor }));
  assert.deepEqual(
    last.lessons.map((row: JobIdentity) => row.jobId),
    ['before-leap'],
  );
  assert.equal(last.nextCursor, null);
  // Making the original job eligible again with a newer decision cannot move its old cursor.
  approve('anchor /同%2F', '2017-01-01T01:30:00Z');
  assert.deepEqual(
    await read('?' + new URLSearchParams({ cursor: first.nextCursor, limit: '2' })),
    second,
  );
  store.putConsent({ ...consent, revokedAt: latest });
  assert.deepEqual(await read('?' + new URLSearchParams({ cursor: first.nextCursor })), {
    familyId: family,
    media: 'not_served',
    lessons: [],
    nextCursor: null,
  });
});

test('catalog pages validate scoped cursors and limits after authorization, with cursor-only default 25', async (t) => {
  const store = fixture();
  for (let i = 0; i < 28; i++) {
    const id = 'job-' + String(i).padStart(2, '0');
    store.putJob(review(id));
    assert.ok(approveJob(store, id, latest, owner, family).ok);
  }
  const base = await serve(t, store);
  const path = (familyId: string) =>
    base + '/v1/families/' + encodeURIComponent(familyId) + '/approved-lessons';
  const headers = { 'x-family-id': family, 'x-guardian-id': owner };
  const first = await (await fetch(path(family) + '?limit=1', { headers })).json();
  const cursor = new URLSearchParams({ cursor: first.nextCursor });
  const second = await (await fetch(path(family) + '?' + cursor, { headers })).json();
  assert.equal(second.lessons.length, 25);
  assert.equal(second.lessons[0].jobId, 'job-01');
  assert.equal(second.lessons[24].jobId, 'job-25');
  const complete = await (await fetch(path(family) + '?limit=100', { headers })).json();
  assert.equal(complete.lessons.length, 28);
  assert.equal(complete.nextCursor, null);
  async function failure(
    query: string,
    status: number,
    error: string,
    familyId = family,
    auth: Record<string, string> = headers,
  ) {
    const response = await fetch(path(familyId) + '?' + query, { headers: auth });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), { error });
  }
  for (const query of [
    'limit=',
    'limit=-1',
    'limit=00',
    'limit=01',
    'limit=1.1',
    'limit=101',
    'limit=1&limit=2',
    'cursor=a&cursor=b',
    'unknown=value',
    'limit=2&other=1',
  ])
    await failure(query, 400, 'invalid_approved_lesson_query');
  for (const query of ['cursor=', 'cursor=%zz', 'cursor=abc', 'cursor=' + first.nextCursor + '='])
    await failure(query, 400, 'invalid_approved_lesson_cursor');
  for (const [at, id] of [
    [latest, 'missing-job'],
    [before, 'job-00'],
  ]) {
    const edited = Buffer.from(JSON.stringify([family, at, id])).toString('base64url');
    await failure('cursor=' + edited, 400, 'invalid_approved_lesson_cursor');
  }
  await failure(cursor.toString(), 400, 'invalid_approved_lesson_cursor', 'another-family', {
    ...headers,
    'x-family-id': 'another-family',
  });
  await failure('limit=bad', 403, 'wrong_family', 'another-family');
  await failure('cursor=', 401, 'missing_guardian', family, {});

  const [firstApproval] = store.listAuditsByJob('job-00');
  assert.ok(firstApproval);
  assert.ok(
    store.recordIntendedAudit({
      ...firstApproval,
      id: 'conflicting-rejection',
      at: '2026-10-01T11:00:00Z',
      kind: 'review_rejected',
      metadata: { previousStatus: 'needs_review', newStatus: 'rejected' },
    }).ok,
  );
  await failure(cursor.toString(), 400, 'invalid_approved_lesson_cursor');
});

test('summary covers all pages, ignores other families and excludes unverified approvals', async (t) => {
  const store = fixture();
  for (let i = 0; i < 31; i++) store.putJob(review('pending-' + i));
  store.putJob(review('private', { familyId: 'other' }));
  store.putJob(review('approved', { status: 'approved' }));
  store.putJob(review('unbound', { status: 'queued' }));
  store.putJob(review('failed', { status: 'failed' }));
  store.putJob(review('cancelled', { status: 'cancelled' }));
  store.putJob(review('not-conversion', { kind: 'ingest', status: 'failed' }));
  store.putJob(review('rejected', { status: 'rejected' }));
  store.putJob(review('foreign-decision', { familyId: 'other', status: 'approved' }));
  store.putJob(review('other-cancelled', { familyId: 'other', status: 'cancelled' }));
  const base = await serve(t, store);
  const res = await fetch(base + '/v1/families/' + encodeURIComponent(family) + '/review-summary', {
    headers: { 'x-family-id': family, 'x-guardian-id': owner, 'X-Include-Unlisted-Approvals': '1' },
  });
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await res.json(), {
    familyId: family,
    media: 'not_served',
    readyToPrepare: 0,
    needsReview: 31,
    stoppedConversions: 2,
    pastDecisions: 2,
    unlistedApprovals: 1,
    approved: 0,
  });
  for (const value of ['1', '0', '1, 1', 'true']) {
    const counts = await fetch(
      base + '/v1/families/' + encodeURIComponent(family) + '/review-summary',
      {
        headers: { 'x-family-id': family, 'x-guardian-id': owner, 'X-Include-Stop-Counts': value },
      },
    );
    assert.equal(counts.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await counts.json(), {
      familyId: family,
      media: 'not_served',
      readyToPrepare: 0,
      needsReview: 31,
      stoppedConversions: 2,
      ...(value === '1' && { failedConversions: 1 }),
      pastDecisions: 2,
      approved: 0,
    });
  }
});

test('only opted-in progress clients get the breakdown, without bypassing guardian scope', async (t) => {
  const store = fixture();
  store.putJob(review('past', { status: 'approved' }));
  const base = await serve(t, store);
  const url = base + '/v1/families/' + encodeURIComponent(family) + '/review-summary';
  const auth = { 'x-family-id': family, 'x-guardian-id': owner };
  const name = 'X-Include-Unlisted-Approvals';
  const expected = {
    familyId: family,
    media: 'not_served',
    readyToPrepare: 0,
    needsReview: 0,
    stoppedConversions: 0,
    pastDecisions: 1,
    approved: 0,
  };
  for (const value of [undefined, '1', '0', '1, 1', 'true', undefined]) {
    const res = await fetch(url, { headers: { ...auth, ...(value && { [name]: value }) } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('vary'), name + ', X-Include-Stop-Counts');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(
      await res.json(),
      value === '1' ? { ...expected, unlistedApprovals: 1 } : expected,
    );
  }
  assert.equal((await fetch(url, { headers: { [name]: '1' } })).status, 401);
  assert.equal(
    (await fetch(url, { headers: { ...auth, [name]: '1', 'x-family-id': 'other' } })).status,
    403,
  );
});

test('a gap caused only by rejections has zero unlisted approvals', async (t) => {
  const store = fixture();
  store.putJob(review('rejected', { status: 'rejected' }));
  store.putJob(review('foreign', { familyId: 'other', status: 'approved' }));
  const base = await serve(t, store);
  const result = await fetch(
    base + '/v1/families/' + encodeURIComponent(family) + '/review-summary',
    {
      headers: {
        'x-family-id': family,
        'x-guardian-id': owner,
        'X-Include-Unlisted-Approvals': '1',
      },
    },
  );
  assert.equal(result.status, 200);
  const summary = await result.json();
  assert.equal(summary.pastDecisions, 1);
  assert.equal(summary.unlistedApprovals, 0);
});

test('progress counts each repeated eligible reference once without disclosing references', async (t) => {
  const store = fixture();
  const sources = ['A', 'A', 'A', 'a', 'B', 'B', 'BB'];
  for (const [i, source] of sources.entries()) {
    const id = 'sample-' + i;
    store.putJob(review(id, { sourceRef: 'library:' + source }));
    approveJob(store, id, latest, owner, family);
  }
  const base = await serve(t, store);
  const read = async () =>
    (
      await fetch(base + '/v1/families/' + encodeURIComponent(family) + '/review-summary', {
        headers: { 'x-family-id': family, 'x-guardian-id': owner },
      })
    ).json();
  const summary = await read();
  assert.equal(summary.approved, 7);
  assert.equal(summary.repeatedApprovalSources, 2);
  assert.ok(!JSON.stringify(summary).includes('library:'));
  store.suspendFamily(family);
  assert.equal('repeatedApprovalSources' in (await read()), false);
});

test('a family guardian can hide one exact approval without changing consent, decision or another listing', async (t) => {
  const store = fixture();
  for (const id of ['one', 'two']) {
    store.putJob(review(id, { sourceRef: 'library:same' }));
    approveJob(store, id, latest, owner, family);
  }
  const base = await serve(t, store);
  const root = base + '/v1/families/' + encodeURIComponent(family);
  const url = root + '/approved-lessons/hide';
  const headers = {
    'x-family-id': family,
    'x-guardian-id': 'another-guardian',
    'content-type': 'application/json',
  };
  const selected = { jobId: 'one', sourceRef: 'library:same', approvedAt: latest };
  const send = (body: object, extra = {}, suffix = '') =>
    fetch(url + suffix, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  assert.equal((await fetch(url, { method: 'POST' })).status, 401);
  assert.equal((await send(selected, { 'x-family-id': 'elsewhere' })).status, 403);
  assert.equal((await send(selected, {}, '?any=1')).status, 400);
  assert.equal((await send({ ...selected, extra: true })).status, 400);
  assert.equal((await send({ ...selected, sourceRef: 'library:other' })).status, 409);
  assert.equal((await send({ ...selected, approvedAt: before })).status, 409);
  store.putJob(review('other', { familyId: 'other' }));
  assert.equal((await send({ ...selected, jobId: 'other' })).status, 404);
  const original = store.getJob('one');
  assert.equal(approvedLessons(store, family).lessons.length, 2);
  const record = store.recordIntendedAudit;
  store.recordIntendedAudit = () => ({ ok: false, errorCode: 'invalid_kind' });
  assert.equal((await send(selected)).status, 503);
  assert.equal(approvedLessons(store, family).lessons.length, 2);
  store.recordIntendedAudit = record;
  for (let i = 0; i < 2; i++) {
    const response = await send(selected);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), {
      familyId: family,
      jobId: 'one',
      approvedAt: latest,
      catalogStatus: 'not_listed',
    });
  }
  assert.deepEqual(
    approvedLessons(store, family).lessons.map((l) => l.jobId),
    ['two'],
  );
  const read = async (path: string) => (await fetch(root + path, { headers })).json();
  const legacy = await read('/review-summary');
  assert.equal('unlistedApprovals' in legacy, false);
  const summary = await (
    await fetch(root + '/review-summary', {
      headers: { ...headers, 'X-Include-Unlisted-Approvals': '1' },
    })
  ).json();
  assert.deepEqual(summary, { ...legacy, unlistedApprovals: 1 });
  assert.equal(summary.approved, 1);
  assert.equal('repeatedApprovalSources' in summary, false);
  const detail = await read('/jobs/one');
  assert.equal(detail.catalogStatus, 'not_listed');
  assert.equal(detail.decisionAuditId, store.listAuditsByJob('one')[0]?.id);
  assert.deepEqual(
    (await read('/jobs/one/activity')).events.map((e: AuditEvent) => e.kind),
    ['review_approved', 'lesson_hidden'],
  );
  assert.equal(store.listAuditsByJob('one')[1]?.actorGuardianId, 'another-guardian');
  assert.deepEqual(store.getJob('one'), original);
  assert.deepEqual(store.getEnrollment(enrollment.id), enrollment);
  assert.deepEqual(store.getConsent(consent.id), consent);
});
