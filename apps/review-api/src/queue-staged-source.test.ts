import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import type { ConsentRecord, Enrollment, Job } from '../../../packages/shared/src/index';
import { cancelQueuedLesson, createReviewPreparation } from './prepare-demo-review';
import { runLessonWorker } from './lesson-worker';
import { revokeConsentInStore } from './flow';
import { createRouter } from './index';
import { localIngestLookup, type IngestLookup } from './queue-staged-source';
import { createMemoryStore } from './store';

const at = '2026-11-28T00:00:00Z';
const source: Job = {
  id: 'source-1',
  familyId: 'family',
  requestedByGuardianId: 'source-owner',
  kind: 'ingest',
  status: 'staged',
  targetEnrollmentId: null,
  sourceRef: 'library:demo/lesson',
  createdAt: at,
  updatedAt: at,
  errorCode: null,
};
const consent: ConsentRecord = {
  id: 'consent',
  guardianId: 'enrolled-parent',
  familyId: 'family',
  policyVersion: 'demo-only',
  grantedAt: at,
  revokedAt: null,
  affirmationMethod: 'explicit_ui',
  scopes: ['inference_on_family_content'],
};
const enrollment: Enrollment = {
  id: 'parent',
  guardianId: consent.guardianId,
  familyId: 'family',
  consentRecordId: consent.id,
  modality: 'voice_and_face',
  status: 'active',
  artifactRef: null,
  createdAt: at,
  revokedAt: null,
  deletedAt: null,
};

async function listen(t: TestContext, server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return (server.address() as AddressInfo).port;
}

async function setup(t: TestContext, lookup: IngestLookup, nowMs?: () => number) {
  const store = createMemoryStore(
    { enrollments: [enrollment], consents: [consent] },
    undefined,
    nowMs,
  );
  const port = await listen(t, createServer(createRouter(store, lookup)));
  const base = 'http://127.0.0.1:' + port;
  function queue(
    key: string,
    id = source.id,
    targetEnrollmentId = enrollment.id,
    expectedSourceSha256?: string,
  ) {
    return fetch(base + '/v1/ingest-jobs/' + encodeURIComponent(id) + '/conversions', {
      method: 'POST',
      headers: {
        'x-family-id': 'family',
        'x-guardian-id': 'requesting-parent',
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      body: JSON.stringify({ targetEnrollmentId, expectedSourceSha256 }),
    });
  }
  return { store, queue, base };
}

test('the selected lesson must still match the trusted ingest row when first queued', async (t) => {
  let current = source;
  let reads = 0;
  const { store, queue } = await setup(t, async () => {
    reads++;
    return current;
  });
  const fingerprint = (row: Job) =>
    createHash('sha256')
      .update(JSON.stringify([row.id, row.sourceRef, row.requestedByGuardianId]))
      .digest('hex');
  const send = (value?: string) => queue('bound', source.id, enrollment.id, value);
  const original = fingerprint(source);
  for (const value of ['', 'A'.repeat(64), original + '\n']) {
    assert.equal((await send(value)).status, 400);
  }
  assert.equal(reads, 0);
  for (const changed of [{ sourceRef: 'library:other' }, { requestedByGuardianId: 'other' }]) {
    current = { ...source, ...changed };
    const reply = await send(original);
    assert.equal(reply.status, 409);
    assert.deepEqual(await reply.json(), { error: 'conversion_source_changed' });
    assert.equal(store.conversionReceipts.size, 0);
    assert.equal(store.listJobs('family').length, 0);
    assert.equal(store.listAuditsByFamily('family').length, 0);
  }
  current = source;
  const accepted = await send(original);
  assert.equal(accepted.status, 201);
  const receipt = await accepted.json();
  assert.equal(receipt.sourceSha256, original);
  current = { ...source, sourceRef: 'library:replacement' };
  assert.deepEqual(await (await send(original)).json(), receipt);
  assert.equal((await send(fingerprint(current))).status, 409);
  assert.equal((await send()).status, 409);
  assert.equal(reads, 3);
  assert.equal(store.listJobs('family').length, 1);
});

test('overlapping retries create one cancellable job and replay its queue receipt after withdrawal', async (t) => {
  let lookups = 0;
  let unblock!: () => void;
  const ready = new Promise<void>((resolve) => (unblock = resolve));
  const { store, queue, base } = await setup(t, async () => {
    if (++lookups === 2) unblock();
    await ready;
    return source;
  });
  const replies = await Promise.all([queue('same'), queue('same')]);
  assert.deepEqual(
    replies.map((r) => r.status),
    [201, 201],
  );
  const [first, replay] = await Promise.all(replies.map((r) => r.json()));
  assert.deepEqual(first, replay);
  assert.equal(store.listJobs('family').length, 1);
  const job = store.getJob(first.jobId);
  assert.equal(job?.requestedByGuardianId, 'requesting-parent');
  assert.equal(job?.targetEnrollmentId, enrollment.id);
  assert.equal(job?.sourceRef, source.sourceRef);
  assert.deepEqual(
    store.listAuditsByJob(first.jobId).map((event) => event.kind),
    ['convert_queued'],
  );
  assert.equal((await queue('same', 'another-source')).status, 409);
  assert.equal((await queue('same', source.id, 'another-parent')).status, 409);
  const withdrawn = await fetch(base + '/v1/consents/consent/revoke', {
    method: 'POST',
    headers: { 'x-family-id': 'family', 'x-guardian-id': consent.guardianId },
  });
  assert.equal(withdrawn.status, 200);
  assert.equal(store.getJob(first.jobId)?.status, 'cancelled');
  assert.deepEqual(await (await queue('same')).json(), first);
  assert.equal(lookups, 2);
  assert.equal((await queue('fresh')).status, 403);
  assert.equal(store.listJobs('family').length, 1);
});

test('withdrawal while source lookup is in flight wins before the server checks consent', async (t) => {
  let entered!: () => void;
  let resume!: () => void;
  const reading = new Promise<void>((resolve) => (entered = resolve));
  const proceed = new Promise<void>((resolve) => (resume = resolve));
  const { store, queue } = await setup(t, async () => {
    entered();
    await proceed;
    return source;
  });
  const pending = queue('at-withdrawal');
  await reading;
  store.putConsent({ ...consent, revokedAt: at });
  resume();
  const response = await pending;
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'convert_refused' });
  assert.deepEqual(store.listJobs('family'), []);
  assert.deepEqual(
    store.intendedAudits().map((audit) => audit.kind),
    ['convert_refused'],
  );
});

test('loopback lookup forwards scoped headers, treats missing and inaccessible sources alike, and refuses redirects', async (t) => {
  let calls = 0;
  const port = await listen(
    t,
    createServer((req, res) => {
      calls++;
      assert.equal(req.headers['x-family-id'], 'family');
      assert.equal(req.headers['x-guardian-id'], 'requesting-parent');
      switch (req.url) {
        case '/jobs/source-1':
          res.end(JSON.stringify(source));
          return;
        case '/jobs/other':
          res.writeHead(403).end();
          return;
        case '/jobs/malformed':
          res.end('missing JSON');
          return;
        case '/jobs/redirect':
          res.writeHead(302, { location: '/jobs/source-1' }).end();
          return;
        default:
          res.writeHead(404).end();
      }
    }),
  );
  const { queue, store } = await setup(t, localIngestLookup(String(port)));
  assert.equal((await queue('first')).status, 201);
  for (const [id, status, error] of [
    ['missing', 404, 'not_found'],
    ['other', 404, 'not_found'],
    ['malformed', 502, 'invalid_ingest_response'],
    ['redirect', 503, 'ingest_unavailable'],
  ] as const) {
    const result = await queue(id, id);
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), { error });
  }
  assert.equal(calls, 5);
  assert.equal(store.listJobs('family').length, 1);
});

test('a mismatched source family, job identity or pointer cannot become a local queue entry', async (t) => {
  const cases = [
    {
      id: 'foreign',
      row: { ...source, id: 'foreign', familyId: 'other-family' },
      status: 404,
      error: 'not_found',
    },
    { id: 'different', row: source, status: 502, error: 'invalid_ingest_response' },
    {
      id: 'bad-ref',
      row: { ...source, id: 'bad-ref', sourceRef: './lesson' },
      status: 502,
      error: 'invalid_ingest_response',
    },
  ];
  const { store, queue } = await setup(t, async (id) => cases.find((c) => c.id === id)?.row);
  for (const entry of cases) {
    const reply = await queue(entry.id, entry.id);
    assert.equal(reply.status, entry.status);
    assert.deepEqual(await reply.json(), { error: entry.error });
  }
  assert.deepEqual(store.listJobs('family'), []);
  assert.deepEqual(store.intendedAudits(), []);
});

test('a staged conversion reaches guardian review once and keeps its explicit decision', async (t) => {
  const { queue, base, store } = await setup(t, async () => source);
  const { jobId } = await (await queue('prepare')).json();
  const headers = { 'x-family-id': 'family', 'x-guardian-id': 'reviewing-guardian' };
  const jobsUrl = base + '/families/family/jobs';
  const prepare = () =>
    fetch(jobsUrl + '/' + jobId + '/prepare-demo-review', { method: 'POST', headers });
  const jobUrl = base + '/jobs/' + jobId;
  async function checkCounts(
    readyToPrepare: number,
    needsReview: number,
    approved: number,
    pastDecisions: number,
  ) {
    const response = await fetch(base + '/v1/families/family/review-summary', {
      headers: { ...headers, 'X-Include-Unlisted-Approvals': '1' },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      familyId: 'family',
      media: 'not_served',
      readyToPrepare,
      needsReview,
      stoppedConversions: 0,
      pastDecisions,
      ...(pastDecisions > approved && { unlistedApprovals: 1 }),
      approved,
    });
  }
  await checkCounts(1, 0, 0, 0);
  const queued = await (await fetch(jobUrl, { headers })).json();
  assert.equal(queued.canPrepareDemoReview, true);
  const queuedList = await (await fetch(jobsUrl + '?status=queued', { headers })).json();
  assert.equal(queuedList.jobs[0].canPrepareDemoReview, true);
  assert.equal(queued.previewReady, false);
  const replies = await Promise.all([prepare(), prepare()]);
  assert.deepEqual(
    replies.map((reply) => reply.status),
    [200, 200],
  );
  assert.equal(replies[0]?.headers.get('cache-control'), 'private, no-store');
  const [first, second] = await Promise.all(replies.map((reply) => reply.json()));
  assert.deepEqual(first, second);
  assert.equal(first.job.id, jobId);
  assert.equal(first.job.sourceRef, source.sourceRef);
  assert.equal(first.job.targetEnrollmentId, enrollment.id);
  assert.equal(first.job.status, 'needs_review');
  assert.equal(first.job.previewReady, true);
  assert.equal(first.job.media, 'not_served');
  assert.equal(Object.hasOwn(first.job, 'canPrepareDemoReview'), false);
  assert.equal(store.listJobs('family').length, 1);
  const ready = await (await fetch(jobsUrl + '?status=needs_review', { headers })).json();
  assert.deepEqual(ready.jobs, [first.job]);
  await checkCounts(0, 1, 0, 0);
  assert.equal((await fetch(jobUrl + '/preview', { headers })).status, 501);
  for (const event of store.listAuditsByJob(jobId)) assert.notEqual(event.kind, 'review_approved');
  const approved = await fetch(jobUrl + '/approve', { method: 'POST', headers });
  assert.equal(approved.status, 200);
  assert.equal((await prepare()).status, 409);
  assert.equal(store.getJob(jobId)?.status, 'approved');
  await checkCounts(0, 0, 1, 1);
  store.putEnrollment({ ...enrollment, status: 'revoked', revokedAt: enrollment.createdAt });
  await checkCounts(0, 0, 0, 1);
});

test('preparation authenticates, scopes the family, requires an empty body and checks queue provenance', async (t) => {
  const { queue, base, store } = await setup(t, async () => source);
  const { jobId } = await (await queue('provenance')).json();
  const queued = store.getJob(jobId)!;
  const headers = { 'x-family-id': 'family', 'x-guardian-id': 'parent' };
  function post(family: string, id: string, auth: Record<string, string> = headers, body?: string) {
    return fetch(base + '/families/' + family + '/jobs/' + id + '/prepare-demo-review', {
      method: 'POST',
      headers: auth,
      body,
    });
  }
  assert.equal((await post('family', jobId, {})).status, 401);
  assert.equal((await post('other', jobId)).status, 403);
  assert.equal((await post('other', jobId, { ...headers, 'x-family-id': 'other' })).status, 404);
  assert.equal((await post('family', '%zz')).status, 400);
  assert.equal((await post('family', jobId, headers, '{}')).status, 400);
  assert.equal(store.getJob(jobId)?.status, 'queued');
  store.putJob({ ...queued, id: 'legacy' });
  assert.equal((await post('family', 'legacy')).status, 404);
  store.putJob({ ...queued, sourceRef: 'library:different' });
  assert.equal((await post('family', jobId)).status, 404);
  const replaced = { ...queued, createdAt: '2001-01-01T00:00:00Z' };
  store.putJob(replaced);
  const detail = await fetch(base + '/jobs/' + jobId, { headers });
  assert.equal(detail.status, 200);
  assert.equal(Object.hasOwn(await detail.json(), 'canPrepareDemoReview'), false);
  assert.equal((await post('family', jobId)).status, 404);
  assert.deepEqual(store.getJob(jobId), replaced);
  store.putJob(queued);
  for (const status of ['running', 'cancelled', 'rejected', 'approved', 'failed'] as const) {
    store.putJob({ ...queued, status });
    assert.equal((await post('family', jobId)).status, 409);
    assert.equal(store.getJob(jobId)?.status, status);
  }
});

for (const [reason, changed] of [
  ['permissions removed', { ...consent, scopes: [] }],
  ['requester replaces signer', { ...consent, guardianId: 'requesting-parent' }],
  [
    'invalid scope',
    { ...consent, scopes: [...consent.scopes, 1] as unknown as ConsentRecord['scopes'] },
  ],
] satisfies [string, ConsentRecord][]) {
  test(`preparation cancels a queued job with changed consent (${reason}) and retries cannot revive it`, async (t) => {
    const { queue, base, store } = await setup(t, async () => source);
    const { jobId } = await (await queue('changed-consent')).json();
    store.putConsent(changed);
    const headers = { 'x-family-id': 'family', 'x-guardian-id': 'requesting-parent' };
    const view = await (await fetch(base + '/jobs/' + jobId, { headers })).json();
    assert.equal(Object.hasOwn(view, 'canPrepareDemoReview'), false);
    const prepare = () =>
      fetch(base + '/families/family/jobs/' + jobId + '/prepare-demo-review', {
        method: 'POST',
        headers,
      });
    const refused = await prepare();
    assert.equal(refused.status, 403);
    assert.deepEqual(await refused.json(), { error: 'convert_refused' });
    assert.equal(store.getJob(jobId)?.status, 'cancelled');
    store.putConsent(consent);
    assert.equal((await prepare()).status, 409);
    assert.deepEqual(
      store.listAuditsByJob(jobId).map((event) => event.kind),
      ['convert_queued', 'convert_refused'],
    );
  });
}

async function stagedReview(t: TestContext) {
  const { queue, base, store } = await setup(t, async () => source);
  const { jobId } = await (await queue('ready-for-approval')).json();
  const headers = { 'x-family-id': 'family', 'x-guardian-id': 'reviewing-guardian' };
  const prepare = () =>
    fetch(base + '/families/family/jobs/' + jobId + '/prepare-demo-review', {
      method: 'POST',
      headers,
    });
  const approve = (family = 'family') =>
    fetch(base + '/v1/families/family/jobs/' + jobId + '/approve', {
      method: 'POST',
      headers: { ...headers, 'x-family-id': family, 'idempotency-key': 'approval' },
    });
  const catalog = async () =>
    (await (await fetch(base + '/v1/families/family/approved-lessons', { headers })).json())
      .lessons;
  return { store, jobId, prepare, approve, catalog };
}

for (const change of ['signer', 'receipt', 'parent', 'source', 'permissions'] as const) {
  test(`approval refuses a queued lesson after a change to its ${change}`, async (t) => {
    const { store, jobId, prepare, approve, catalog } = await stagedReview(t);
    assert.equal((await prepare()).status, 200);
    const job = store.getJob(jobId)!;
    if (change === 'signer') store.putConsent({ ...consent, guardianId: 'requesting-parent' });
    if (change === 'receipt') {
      store.putConsent({ ...consent, id: 'replacement' });
      store.putEnrollment({ ...enrollment, consentRecordId: 'replacement' });
    }
    if (change === 'parent') {
      store.putConsent({ ...consent, guardianId: 'other-parent' });
      store.putEnrollment({ ...enrollment, guardianId: 'other-parent' });
    }
    if (change === 'source') store.putJob({ ...job, sourceRef: 'library:changed' });
    if (change === 'permissions') store.putConsent({ ...consent, scopes: [] });
    assert.equal((await approve('foreign')).status, 403);
    assert.equal(store.getJob(jobId)?.status, 'needs_review');
    const denied = await approve();
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { error: 'convert_refused' });
    assert.equal(store.getJob(jobId)?.status, 'cancelled');
    assert.equal(store.reviewReceipts.size, 0);
    assert.deepEqual(await catalog(), []);
    store.putEnrollment(enrollment);
    store.putConsent(consent);
    assert.equal((await approve()).status, 409);
    assert.deepEqual(
      store.listAuditsByJob(jobId).map((event) => event.kind),
      ['convert_queued', 'convert_refused'],
    );
  });
}

test('a decision receipt cannot publish a different lesson or a replacement consent', async (t) => {
  const { store, jobId, prepare, approve, catalog } = await stagedReview(t);
  assert.equal((await prepare()).status, 200);
  const receipt = await (await approve()).json();
  assert.equal(receipt.job.status, 'approved');
  assert.equal((await catalog()).length, 1);
  const approved = store.getJob(jobId)!;
  store.putJob({ ...approved, sourceRef: 'library:changed' });
  assert.deepEqual(await catalog(), []);
  store.putJob(approved);
  store.putConsent({ ...consent, id: 'replacement' });
  store.putEnrollment({ ...enrollment, consentRecordId: 'replacement' });
  assert.deepEqual(await (await approve()).json(), receipt);
  assert.deepEqual(await catalog(), []);
  assert.equal(
    store.listAuditsByJob(jobId).filter((event) => event.kind === 'review_approved').length,
    1,
  );
});

test('suggestions use current conversion consent, restrict discovery and never authorize a later write', async (t) => {
  let reads = 0;
  const { store, base, queue } = await setup(t, async () => {
    reads++;
    return source;
  });
  async function suggestions(guardianId = consent.guardianId, familyId = consent.familyId) {
    const response = await fetch(base + '/v1/conversion-targets', {
      headers: { 'x-family-id': familyId, 'x-guardian-id': guardianId },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    return response.json();
  }
  const expected = (enrollmentIds: string[]) => ({
    familyId: consent.familyId,
    guardianId: consent.guardianId,
    enrollmentIds,
  });
  const denied = await fetch(base + '/v1/conversion-targets');
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('cache-control'), 'private, no-store');
  store.putEnrollment({ ...enrollment, id: ' parent ' });
  store.putEnrollment({ ...enrollment, id: 'bad\nid' });
  store.putEnrollment({ ...enrollment, id: 'stale', deletedAt: at });
  store.putEnrollment({ ...enrollment, id: 'revoked', revokedAt: at });
  store.putEnrollment({ ...enrollment, id: 'pending', status: 'pending' });
  store.putEnrollment({ ...enrollment, id: 'unbound', consentRecordId: 'missing' });
  assert.deepEqual(await suggestions(), expected(['parent']));
  assert.deepEqual(await suggestions('requesting-parent'), {
    familyId: 'family',
    guardianId: 'requesting-parent',
    enrollmentIds: [],
  });
  assert.deepEqual(await suggestions(consent.guardianId, 'other'), {
    familyId: 'other',
    guardianId: consent.guardianId,
    enrollmentIds: [],
  });
  for (const change of [
    { scopes: ['face_enrollment', 'voice_enrollment'] },
    { revokedAt: at },
    { guardianId: 'other' },
    { familyId: 'other' },
    { affirmationMethod: 'unknown' },
  ]) {
    store.putConsent({ ...consent, ...change } as ConsentRecord);
    assert.deepEqual(await suggestions(), expected([]));
  }
  assert.equal(reads, 0);
  assert.deepEqual(store.intendedAudits(), []);
  assert.equal(store.listJobs('family').length, 0);
  store.putConsent(consent);
  assert.deepEqual(await suggestions(), expected(['parent']));
  store.putConsent({ ...consent, revokedAt: at });
  const deniedQueue = await queue('after-withdrawal');
  assert.equal(deniedQueue.status, 403);
  assert.equal(store.listJobs('family').length, 0);
  store.putConsent(consent);
  assert.equal((await queue('explicit-other-parent')).status, 201);
});

const reviewer = { familyId: 'family', guardianId: 'reviewing-guardian', mode: 'stub' } as const;

for (const stop of ['voice', 'face', 'publish'] as const) {
  test(`withdrawal before ${stop} stops the independent mock worker from publishing`, async (t) => {
    const { store, queue } = await setup(t, async () => source);
    const { jobId } = await (await queue('withdraw-' + stop)).json();
    const requested: string[] = [];
    const allowed: string[] = [];
    const withdraw = () => {
      const result = revokeConsentInStore(
        store,
        consent.id,
        at,
        consent.guardianId,
        consent.familyId,
      );
      assert.equal(result.ok, true);
    };
    const prepare = createReviewPreparation(store, async (job, profile, receipt, check) => {
      const success = await runLessonWorker(job, profile, receipt, (stage) => {
        requested.push(stage);
        if (stage === stop) withdraw();
        const permit = check(stage);
        if (permit) allowed.push(stage);
        return permit;
      });
      if (stop === 'publish' && success) withdraw();
      return success;
    });
    const result = await prepare(jobId, reviewer);
    assert.deepEqual(result, { ok: false, status: 409, error: 'illegal_job_status' });
    assert.deepEqual(requested, stop === 'voice' ? ['voice'] : ['voice', 'face']);
    assert.deepEqual(
      allowed,
      stop === 'voice' ? [] : stop === 'face' ? ['voice'] : ['voice', 'face'],
    );
    assert.equal(store.getJob(jobId)?.status, 'cancelled');
    assert.deepEqual(await prepare(jobId, reviewer), result);
    assert.equal(
      store.listAuditsByJob(jobId).some((event) => event.kind === 'review_approved'),
      false,
    );
  });
}

test('one process serves concurrent preparations, and ready retries never run it again', async (t) => {
  const { store, queue } = await setup(t, async () => source);
  const { jobId } = await (await queue('prepare-together')).json();
  let attempts = 0;
  const prepare = createReviewPreparation(store, (...args) => {
    attempts++;
    return runLessonWorker(...args);
  });
  const first = prepare(jobId, reviewer);
  assert.equal(store.getJob(jobId)?.status, 'queued');
  const other = await prepare(jobId, { ...reviewer, familyId: 'other' });
  assert.deepEqual(other, { ok: false, status: 404, error: 'not_found' });
  const [a, b] = await Promise.all([first, prepare(jobId, reviewer)]);
  assert.ok(a.ok && a.job.status === 'needs_review');
  assert.deepEqual(a, b);
  assert.deepEqual(await prepare(jobId, reviewer), a);
  assert.equal(attempts, 1);
});

test('the Python mirror refuses an invalid snapshot before stage dispatch', async (t) => {
  const { store, queue } = await setup(t, async () => source);
  const { jobId } = await (await queue('worker-tamper')).json();
  for (const changed of [{ revokedAt: at }, { scopes: [] }, { guardianId: 'wrong' }]) {
    let grants = 0;
    assert.equal(
      await runLessonWorker(store.getJob(jobId)!, enrollment, { ...consent, ...changed }, () => {
        grants++;
        return true;
      }),
      false,
    );
    assert.equal(grants, 0);
  }
});

test('worker outage keeps the same queue entry retryable and never returns exception details', async (t) => {
  const { store, queue } = await setup(t, async () => source);
  const { jobId } = await (await queue('outage')).json();
  let attempts = 0;
  const prepare = createReviewPreparation(store, async (...args) => {
    if (++attempts === 1) throw Error('sensitive worker message');
    return runLessonWorker(...args);
  });
  assert.deepEqual(await prepare(jobId, reviewer), {
    ok: false,
    status: 503,
    error: 'worker_unavailable',
  });
  assert.equal(store.getJob(jobId)?.status, 'queued');
  assert.equal((await prepare(jobId, reviewer)).ok, true);
  assert.equal(store.listJobs('family').length, 1);
});

test('a replacement receipt between stages is refused once under the original job', async (t) => {
  const { store, queue } = await setup(t, async () => source);
  const { jobId } = await (await queue('changed-during')).json();
  const prepare = createReviewPreparation(store, (job, profile, receipt, check) =>
    runLessonWorker(job, profile, receipt, (stage) => {
      if (stage === 'face') {
        store.putConsent({ ...consent, id: 'replacement' });
        store.putEnrollment({ ...enrollment, consentRecordId: 'replacement' });
      }
      return check(stage);
    }),
  );
  assert.deepEqual(await prepare(jobId, reviewer), {
    ok: false,
    status: 403,
    error: 'convert_refused',
  });
  assert.equal(store.getJob(jobId)?.status, 'cancelled');
  assert.deepEqual(
    store.listAuditsByJob(jobId).map((event) => event.kind),
    ['convert_queued', 'convert_refused'],
  );
});

test('only the requester may cancel an unchanged queued lesson, once, even during preparation', async (t) => {
  const { queue, store, base } = await setup(t, async () => source);
  const { jobId } = await (await queue('first')).json();
  const other = await (await queue('other')).json();
  const headers = { 'x-family-id': 'family', 'x-guardian-id': 'requesting-parent' };
  const url = base + '/families/family/jobs/' + jobId + '/cancel';
  function cancel(guardian = 'requesting-parent', body?: string, path = url) {
    return fetch(path, {
      method: 'POST',
      headers: { ...headers, 'x-guardian-id': guardian },
      body,
    });
  }
  const original = store.getJob(jobId)!;
  assert.equal((await cancel('other')).status, 404);
  assert.equal(
    (await cancel(undefined, undefined, url.replace('/family/', '/other/'))).status,
    403,
  );
  assert.equal((await cancel(undefined, '{}')).status, 400);
  assert.equal((await cancel(undefined, undefined, url + '?force=true')).status, 400);
  assert.deepEqual(store.getJob(jobId), original);
  store.putJob({ ...original, id: 'seed' });
  assert.equal((await cancel(undefined, undefined, url.replace(jobId, 'seed'))).status, 404);
  store.putJob({ ...original, sourceRef: 'library:changed' });
  assert.equal((await cancel()).status, 404);
  for (const status of [
    'running',
    'needs_review',
    'approved',
    'rejected',
    'cancelled',
    'failed',
  ] as const) {
    store.putJob({ ...original, status });
    assert.equal((await cancel()).status, 409);
    assert.equal(store.getJob(jobId)?.status, status);
  }
  store.putJob(original);
  let granted: boolean | undefined;
  const prepare = createReviewPreparation(store, async (_job, _profile, _consent, check) => {
    const [a, b] = await Promise.all([cancel(), cancel()]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await a.json(), await b.json());
    granted = check('face');
    return true;
  });
  assert.deepEqual(await prepare(jobId, reviewer), {
    ok: false,
    status: 409,
    error: 'illegal_job_status',
  });
  assert.equal(granted, false);
  assert.equal(store.getJob(jobId)?.errorCode, 'requester_cancelled');
  assert.equal(store.getJob(jobId)?.status, 'cancelled');
  assert.equal(store.getJob(other.jobId)?.status, 'queued');
  assert.deepEqual(store.getConsent(consent.id), consent);
  assert.deepEqual(store.getEnrollment(enrollment.id), enrollment);
  assert.equal((await cancel('other')).status, 404);
  const activity = await fetch(base + '/v1/families/family/jobs/' + jobId + '/activity', {
    headers,
  });
  assert.equal(activity.status, 200);
  const log = await activity.json();
  assert.deepEqual(
    log.events.map((e: { kind: string }) => e.kind),
    ['convert_queued', 'convert_cancelled'],
  );
  assert.ok(!JSON.stringify(log).includes('requesting-parent'));
});

test('families share a rolling lesson limit across requesters without losing receipts or bypassing consent', async (t) => {
  let now = 0;
  const { store, queue, base } = await setup(
    t,
    async (_id, ctx) => ({ ...source, familyId: ctx.familyId }),
    () => now,
  );
  const url = base + '/v1/ingest-jobs/' + source.id + '/conversions';
  const send = (family = 'family', target = enrollment.id) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'x-family-id': family,
        'x-guardian-id': 'another-requester',
        'content-type': 'application/json',
        'idempotency-key': 'other-key',
      },
      body: JSON.stringify({ targetEnrollmentId: target }),
    });
  const first = await (await queue('first')).json();
  now = 1500;
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => queue('concurrent-' + i)));
  assert.equal(results.filter((r) => r.status === 201).length, 9);
  const limited = results.find((r) => r.status === 429)!;
  assert.equal(limited.headers.get('retry-after'), '59');
  assert.deepEqual(await limited.json(), { error: 'family_queue_limit', retryAfterSeconds: 59 });
  assert.equal(store.conversionReceipts.size, 10);
  assert.equal(store.listJobs('family').length, 10);
  assert.equal(store.intendedAudits().filter((e) => e.kind === 'convert_queued').length, 10);
  const refusal = store.intendedAudits().find((e) => e.kind === 'convert_refused');
  assert.deepEqual(refusal?.metadata, { reason: 'family_queue_limit' });
  assert.equal((await send()).status, 429);
  assert.equal((await queue('first', 'different')).status, 409);
  assert.deepEqual(await (await queue('first')).json(), first);
  assert.equal((await queue('bad', source.id, 'missing')).status, 403);
  const cancel = await fetch(base + '/families/family/jobs/' + first.jobId + '/cancel', {
    method: 'POST',
    headers: { 'x-family-id': 'family', 'x-guardian-id': 'requesting-parent' },
  });
  assert.equal(cancel.status, 200);
  assert.equal((await send()).status, 429);
  store.putConsent({ ...consent, id: 'other-consent', familyId: 'other' });
  store.putEnrollment({
    ...enrollment,
    id: 'other-profile',
    familyId: 'other',
    consentRecordId: 'other-consent',
  });
  assert.equal((await send('other', 'other-profile')).status, 201);
  now = 59999;
  assert.equal((await send()).headers.get('retry-after'), '1');
  now = 60000;
  assert.equal((await send()).status, 201);
  assert.equal((await queue('after')).headers.get('retry-after'), '2');
  now = 61500;
  assert.equal((await queue('after')).status, 201);
});

test('interrupting the child during a grant prevents the next stage even if the grant returns true', async (t) => {
  const { store, queue } = await setup(t, async () => source);
  const { jobId } = await (await queue('interrupt')).json();
  const controller = new AbortController();
  const stages: string[] = [];
  const run = () =>
    runLessonWorker(
      store.getJob(jobId)!,
      enrollment,
      consent,
      (stage) => {
        stages.push(stage);
        controller.abort();
        return true;
      },
      controller.signal,
    );
  assert.equal(await run(), false);
  assert.equal(await run(), false);
  assert.deepEqual(stages, ['voice']);
});

for (const action of ['cancel', 'withdraw', 'restore'] as const) {
  test('active preparations observe ' + action + ' before their workers return', async (t) => {
    const { store, queue } = await setup(t, async () => source);
    const first = await (await queue('one')).json();
    const second = await (await queue('two')).json();
    const signals: AbortSignal[] = [];
    const permissions: boolean[] = [];
    let finish!: () => void;
    const blocked = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const prepare = createReviewPreparation(
      store,
      async (_job, _profile, _receipt, check, signal) => {
        assert.ok(signal);
        signals.push(signal);
        await blocked;
        permissions.push(check('face'));
        return true;
      },
    );
    const requests = [
      prepare(first.jobId, reviewer),
      prepare(first.jobId, reviewer),
      prepare(second.jobId, reviewer),
    ];
    store.putConsent({ ...consent, id: 'unrelated' });
    store.putEnrollment({ ...enrollment, id: 'unrelated' });
    assert.deepEqual(
      signals.map((s) => s.aborted),
      [false, false],
    );
    if (action === 'cancel') {
      assert.ok(
        cancelQueuedLesson(store, first.jobId, { ...reviewer, guardianId: 'requesting-parent' }).ok,
      );
    } else if (action === 'withdraw') {
      assert.ok(
        revokeConsentInStore(store, consent.id, at, consent.guardianId, consent.familyId).ok,
      );
    } else {
      store.putEnrollment({ ...enrollment, consentRecordId: 'unrelated' });
      store.putEnrollment(enrollment);
    }
    assert.deepEqual(
      signals.map((s) => s.aborted),
      [true, action !== 'cancel'],
    );
    finish();
    const results = await Promise.all(requests);
    assert.deepEqual(permissions, [false, action === 'cancel']);
    const status = action === 'restore' ? 503 : 409;
    assert.deepEqual(
      results.map((r) => (r.ok ? 200 : r.status)),
      [status, status, action === 'cancel' ? 200 : status],
    );
    assert.equal(store.getJob(first.jobId)?.status, action === 'restore' ? 'queued' : 'cancelled');
    store.putConsent(consent);
    assert.equal(signals[1]?.aborted, action !== 'cancel');
  });
}

test('a synchronous worker error releases its watch and allows retry', async (t) => {
  const { store, queue } = await setup(t, async () => source);
  const { jobId } = await (await queue('broken')).json();
  const signals: AbortSignal[] = [];
  const prepare = createReviewPreparation(store, (_job, _profile, _receipt, _check, signal) => {
    assert.ok(signal);
    signals.push(signal);
    if (signals.length === 1) throw Error('worker unavailable');
    return Promise.resolve(true);
  });
  assert.deepEqual(await prepare(jobId, reviewer), {
    ok: false,
    status: 503,
    error: 'worker_unavailable',
  });
  store.putConsent(consent);
  assert.ok((await prepare(jobId, reviewer)).ok);
  assert.deepEqual(
    signals.map((s) => s.aborted),
    [false, false],
  );
});

test('a local suspension interrupts only the affected family and still allows cancellation', async (t) => {
  const { store, queue, base } = await setup(t, async () => source);
  const { jobId } = await (await queue('active')).json();
  let finish!: (success: boolean) => void;
  let interrupted = false;
  const prepare = createReviewPreparation(store, (_job, _enrollment, _receipt, _allow, signal) => {
    signal?.addEventListener('abort', () => {
      interrupted = true;
    });
    return new Promise<boolean>((resolve) => {
      finish = resolve;
    });
  });
  const pending = prepare(jobId, reviewer);
  store.suspendFamily('unrelated');
  assert.equal(interrupted, false);
  store.suspendFamily('family');
  store.suspendFamily('family');
  assert.equal(interrupted, true);
  finish(true);
  assert.deepEqual(await pending, { ok: false, status: 403, error: 'family_suspended' });
  const headers = { 'x-family-id': 'family', 'x-guardian-id': 'requesting-parent' };
  const response = await fetch(base + '/v1/families/family/review-summary', { headers });
  const summary = await response.json();
  assert.equal(summary.readyToPrepare, 0);
  assert.equal(summary.approved, 0);
  assert.equal(summary.suspended, true);
  assert.equal(summary.myCancellationOnly, 1);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const readCancellationCount = async (guardian: string) => {
    const result = await fetch(base + '/v1/families/family/review-summary', {
      headers: { ...headers, 'x-guardian-id': guardian },
    });
    assert.equal(result.status, 200);
    return (await result.json()).myCancellationOnly;
  };
  assert.equal(await readCancellationCount('other'), undefined);
  const path = base + '/v1/families/family/jobs';
  const detail = await (await fetch(path + '/' + jobId, { headers })).json();
  assert.equal(detail.requesterCancelOnly, true);
  assert.equal(detail.canPrepareDemoReview, undefined);
  const list = await (await fetch(path, { headers })).json();
  assert.equal(
    list.jobs.find((entry: { id: string }) => entry.id === jobId)?.requesterCancelOnly,
    true,
  );
  assert.equal(
    (
      await fetch(base + '/families/family/jobs/' + jobId + '/cancel', {
        method: 'POST',
        headers: { ...headers, 'x-guardian-id': 'other' },
      })
    ).status,
    404,
  );
  assert.equal(store.getJob(jobId)?.status, 'queued');
  assert.equal(
    (await fetch(base + '/families/family/jobs/' + jobId + '/cancel', { method: 'POST', headers }))
      .status,
    200,
  );
  assert.equal(store.getJob(jobId)?.status, 'cancelled');
  assert.equal(await readCancellationCount('requesting-parent'), undefined);
});

test('a suspension while the source loads prevents queue publication and later lookup', async (t) => {
  let reads = 0;
  const { store, queue } = await setup(t, async () => {
    reads++;
    store.suspendFamily('family');
    return source;
  });
  for (const key of ['loading', 'again']) {
    const response = await queue(key);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'family_suspended' });
  }
  assert.equal(reads, 1);
  assert.equal(store.conversionReceipts.size, 0);
  assert.equal(store.listJobs('family').length, 0);
});

test('suspension hides eligible approvals and preserves decisions without replaying approval', async (t) => {
  const { store, jobId, prepare, approve, catalog } = await stagedReview(t);
  assert.equal((await prepare()).status, 200);
  assert.equal((await approve()).status, 200);
  store.suspendFamily('another');
  assert.equal((await catalog()).length, 1);
  const events = store.listAuditsByJob(jobId);
  store.suspendFamily('family');
  assert.deepEqual(await catalog(), []);
  assert.equal((await approve()).status, 403);
  assert.equal(store.getJob(jobId)?.status, 'approved');
  assert.deepEqual(store.listAuditsByJob(jobId), events);
});

test('a suspended family can still refuse work, withdraw and delete without granting or activating', async (t) => {
  const { store, base, queue } = await setup(t, async () => source);
  const { jobId } = await (await queue('awaiting')).json();
  assert.ok((await createReviewPreparation(store)(jobId, reviewer)).ok);
  const headers = {
    'x-family-id': 'family',
    'x-guardian-id': consent.guardianId,
    'idempotency-key': 'demo-only',
    'content-type': 'application/json',
  };
  function post(path: string, body?: string) {
    return fetch(base + path, { method: 'POST', headers, body });
  }
  const targets = async () =>
    (await (await fetch(base + '/v1/conversion-targets', { headers })).json()).enrollmentIds;
  const detail = async () =>
    await (await fetch(base + '/v1/families/family/jobs/' + jobId, { headers })).json();
  assert.deepEqual(await targets(), [enrollment.id]);
  assert.equal((await detail()).approvalSuspended, undefined);
  store.suspendFamily('family');
  assert.equal((await detail()).approvalSuspended, true);
  const pending = await (
    await fetch(base + '/v1/families/family/jobs?status=needs_review&limit=25', { headers })
  ).json();
  assert.equal(
    pending.jobs.find((entry: { id: string }) => entry.id === jobId)?.approvalSuspended,
    true,
  );
  assert.deepEqual(await targets(), []);
  const grant = JSON.stringify({
    affirmed: true,
    policyVersion: 'demo-only',
    scopes: ['voice_enrollment'],
  });
  for (const path of [
    '/v1/consents',
    '/consents',
    '/v1/consents/consent/enrollments',
    '/consents/consent/enrollments',
    '/v1/enrollments/parent/activate-sample',
    '/v1/families/family/jobs/' + jobId + '/approve',
    '/jobs/' + jobId + '/approve',
    '/families/family/jobs/' + jobId + '/prepare-demo-review',
  ]) {
    const response = await post(path, path.endsWith('/consents') ? grant : undefined);
    assert.equal(response.status, 403, path);
    assert.deepEqual((await response.json()).error, 'family_suspended', path);
  }
  assert.equal(store.getJob(jobId)?.status, 'needs_review');
  assert.equal((await post('/v1/families/family/jobs/' + jobId + '/reject')).status, 200);
  assert.equal((await detail()).approvalSuspended, undefined);
  assert.equal((await post('/v1/consents/consent/revoke')).status, 200);
  assert.equal((await post('/v1/enrollments/parent/delete')).status, 200);
  assert.equal(store.getEnrollment('parent')?.status, 'deleted');
});
