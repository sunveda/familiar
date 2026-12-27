import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import doc from '../../../api/openapi.json';
import type { Job } from '../../../packages/shared/src/index';
import { createRouter } from './index';
import { createMemoryStore } from './store';

const familyId = 'family /%2F';
const jobId = 'job /同%2F';
const job: Job = {
  id: jobId,
  familyId,
  requestedByGuardianId: 'requester',
  kind: 'convert',
  status: 'needs_review',
  sourceRef: 'library:demo',
  targetEnrollmentId: 'sample',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  errorCode: null,
};
const owner = { 'x-family-id': familyId, 'x-guardian-id': 'reviewer' };
const headers = { ...owner, 'idempotency-key': 'first' };
const path = '/v1/families/' + encodeURIComponent(familyId) + '/jobs/';
const route = path + encodeURIComponent(jobId);
const legacy = '/jobs/' + encodeURIComponent(jobId);
const ajv = new Ajv2020();
addFormats(ajv);
ajv.addKeyword('components');

async function fixture(t: TestContext) {
  const store = createMemoryStore({
    jobs: [job, { ...job, id: 'second' }, { ...job, id: 'foreign', familyId: 'other' }],
  });
  const server = createServer(createRouter(store));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  );
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  async function send(
    url: string,
    status: number,
    h: Record<string, string> = headers,
    body?: string,
  ) {
    const res = await fetch(origin + url, { method: 'POST', headers: h, body });
    assert.equal(res.status, status, url);
    const result = await res.json();
    if (url.startsWith('/v1/')) {
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      const choice = url.split('?')[0]!.endsWith('/reject') ? 'reject' : 'approve';
      const op = doc.paths[`/families/{familyId}/jobs/{jobId}/${choice}`].post;
      assert.ok(op.parameters.some((p) => p.$ref === '#/components/parameters/DecisionKey'));
      const response = op.responses[String(status) as keyof typeof op.responses];
      const schema =
        '$ref' in response
          ? doc.components.responses[
              response.$ref.split('/').pop() as keyof typeof doc.components.responses
            ]
          : response;
      const validate = ajv.compile({
        components: doc.components,
        ...schema.content['application/json'].schema,
      });
      assert.ok(validate(result), ajv.errorsText(validate.errors));
    }
    return result;
  }
  return { send, store, origin };
}

const selection = createHash('sha256')
  .update(
    JSON.stringify([
      job.id,
      job.familyId,
      job.kind,
      job.requestedByGuardianId,
      job.sourceRef,
      job.targetEnrollmentId,
      job.createdAt,
      job.updatedAt,
      job.status,
      job.errorCode,
    ]),
  )
  .digest('hex');
const selected = { ...headers, 'x-reviewed-job-sha256': selection };

for (const choice of ['approve', 'reject'] as const) {
  test(`family ${choice} checks the reviewed job before writing and binds its retry`, async (t) => {
    const { send, store } = await fixture(t);
    const url = route + '/' + choice;
    for (const change of [
      { sourceRef: 'library:replacement' },
      { targetEnrollmentId: 'other' },
      { requestedByGuardianId: 'other' },
      { updatedAt: '2026-01-02T00:00:00Z' },
      { createdAt: '2025-01-01T00:00:00Z' },
    ]) {
      const replacement = { ...job, ...change };
      store.putJob(replacement);
      assert.deepEqual(await send(url, 409, selected), { error: 'review_selection_changed' });
      assert.deepEqual(store.getJob(jobId), replacement);
      assert.equal(store.reviewReceipts.size, 0);
      assert.equal(store.listAuditsByJob(jobId).length, 0);
    }
    store.putJob(job);
    const invalid = { ...headers, 'x-reviewed-job-sha256': 'not-a-digest' };
    assert.deepEqual(await send(url, 400, invalid), { error: 'invalid_review_selection' });
    assert.deepEqual(await send(path + 'foreign/' + choice, 404, invalid), { error: 'not_found' });
    assert.equal(store.reviewReceipts.size, 0);
    const receipt = await send(url, 200, selected);
    assert.deepEqual(await send(url, 200, selected), receipt);
    assert.deepEqual(
      await send(url, 409, { ...selected, 'x-reviewed-job-sha256': 'a'.repeat(64) }),
      { error: 'idempotency_conflict' },
    );
    assert.deepEqual(await send(legacy + '/' + choice, 200), receipt);
    assert.equal(store.reviewReceipts.size, 1);
    assert.equal(store.listAuditsByJob(jobId).length, 1);
    assert.ok(!JSON.stringify(receipt).includes(selection));
  });

  test(`family ${choice} returns one receipt across concurrent requests and legacy retries`, async (t) => {
    const { send, store } = await fixture(t);
    const url = route + '/' + choice;
    const [a, b] = await Promise.all([send(url, 200), send(url, 200)]);
    assert.deepEqual(a, b);
    const status = choice === 'approve' ? 'approved' : 'rejected';
    assert.equal(a.job.status, status);
    assert.equal(a.job.id, jobId);
    assert.equal(a.intendedAudit.subjectRef, jobId);
    assert.equal(a.intendedAudit.actorGuardianId, owner['x-guardian-id']);
    assert.equal(a.intendedAudit.familyId, familyId);
    assert.equal(a.intendedAudit.at, a.job.updatedAt);
    assert.deepEqual(await send(legacy + '/' + choice, 200), a);
    assert.deepEqual(await send(route + (choice === 'approve' ? '/reject' : '/approve'), 409), {
      error: 'idempotency_conflict',
    });
    assert.deepEqual(await send(path + 'second/' + choice, 409), { error: 'idempotency_conflict' });
    assert.deepEqual(await send(url, 409, { ...headers, 'x-guardian-id': 'second-reviewer' }), {
      error: 'illegal_job_status',
    });
    assert.equal(store.listAuditsByJob(jobId).length, 1);
    assert.equal(store.getJob('second')?.status, 'needs_review');
    // A replay must still check current family ownership.
    store.putJob({ ...job, familyId: 'other' });
    assert.deepEqual(await send(url, 404), { error: 'not_found' });
  });
}

test('legacy decisions can be retried after upgrading without granting another decision', async (t) => {
  const { send, store } = await fixture(t);
  const receipt = await send(legacy + '/approve', 200);
  assert.deepEqual(await send(route + '/approve', 200), receipt);
  assert.equal(store.listAuditsByJob(jobId).length, 1);
  assert.deepEqual(
    await send(route + '/approve', 409, { ...headers, 'idempotency-key': 'fresh' }),
    { error: 'illegal_job_status' },
  );
});

test('rejects missing identity, mismatched family, malformed requests and unknown jobs before writing', async (t) => {
  const { send, store, origin } = await fixture(t);
  const url = route + '/approve';
  assert.equal(doc.components.parameters.DecisionKey.required, true);
  await send(url, 401, {});
  await send(url, 403, { ...headers, 'x-family-id': 'other' });
  for (const target of ['foreign', 'missing'])
    assert.deepEqual(await send(path + target + '/approve', 404), { error: 'not_found' });
  await send(path + '%zz/approve', 400);
  await send('/v1/families/%zz/jobs/second/reject', 400);
  for (const h of [
    owner,
    { ...owner, 'idempotency-key': '' },
    { ...owner, 'idempotency-key': 'a'.repeat(129) },
  ])
    assert.deepEqual(await send(url, 400, h), { error: 'invalid_idempotency_key' });
  assert.deepEqual(await send(url + '?id=second', 400), { error: 'invalid_decision_query' });
  assert.deepEqual(await send(route + '/reject', 400, headers, '{}'), { error: 'unexpected_body' });
  for (const invalid of ['duplicate-key', 'duplicate-selection', 'body']) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const r = request(
        origin + url,
        {
          method: 'POST',
          headers: {
            ...owner,
            'idempotency-key': invalid === 'duplicate-key' ? ['one', 'two'] : 'valid',
            'x-reviewed-job-sha256':
              invalid === 'duplicate-selection' ? [selection, selection] : selection,
          },
        },
        (res) => {
          res.resume();
          res.once('end', () => resolve(res.statusCode));
        },
      );
      r.once('error', reject);
      if (invalid === 'body') {
        r.write('first');
        r.write('second');
      }
      r.end();
    });
    assert.equal(status, 400);
  }
  assert.equal(store.getJob(jobId)?.status, 'needs_review');
  assert.equal(store.reviewReceipts.size, 0);
  assert.deepEqual(store.intendedAudits(), []);
  await send(url, 200, { ...headers, 'idempotency-key': 'a'.repeat(128) });
});
