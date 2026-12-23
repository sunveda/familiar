import { mediaNotServedBody } from './flow';
/**
 * HTTP stubs for guardian review. Never streams preview bytes.
 */

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';

import {
  convertJobMayRun,
  createInMemoryArtifactStore,
  type ConsentRecord,
  type Enrollment,
  type Job,
} from '../../../packages/shared/src/index';

import { createRouter } from './index';
import { createMemoryStore } from './store';

const at = '2026-01-01T00:00:00.000Z';

const stubAuth = { 'x-family-id': 'fam_1', 'x-guardian-id': 'grd_1' };

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job_1',
    familyId: 'fam_1',
    requestedByGuardianId: 'grd_1',
    kind: 'convert',
    status: 'needs_review',
    targetEnrollmentId: 'enr_1',
    sourceRef: 'library:demo',
    createdAt: at,
    updatedAt: at,
    errorCode: null,
    ...overrides,
  };
}

function enrollment(overrides: Partial<Enrollment> = {}): Enrollment {
  return {
    id: 'enr_1',
    familyId: 'fam_1',
    guardianId: 'grd_1',
    consentRecordId: 'cns_1',
    modality: 'voice_and_face',
    status: 'active',
    artifactRef: {
      storageKey: 'opaque:enr_1',
      contentType: 'application/octet-stream',
      createdAt: at,
    },
    createdAt: at,
    revokedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function consent(overrides: Partial<ConsentRecord> = {}): ConsentRecord {
  return {
    id: 'cns_1',
    familyId: 'fam_1',
    guardianId: 'grd_1',
    policyVersion: 'stub-0',
    grantedAt: at,
    revokedAt: null,
    affirmationMethod: 'explicit_ui',
    scopes: ['voice_enrollment', 'face_enrollment', 'inference_on_family_content'],
    ...overrides,
  };
}

describe('review-api HTTP stubs', () => {
  const artifacts = createInMemoryArtifactStore();
  const store = createMemoryStore(
    {
      jobs: [
        job(),
        job({ id: 'job_queued', status: 'queued' }),
        job({ id: 'job_fam2', familyId: 'fam_2' }),
      ],
      enrollments: [enrollment()],
      consents: [consent()],
    },
    artifacts,
  );

  let server: Server;
  let base: string;

  before(async () => {
    server = createServer(createRouter(store));
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address() as AddressInfo;
    base = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  test('GET /health', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { media: string; ml: boolean };
    assert.equal(body.ml, false);
    assert.equal(body.media, 'not_served');
  });

  test('GET /families/:id/jobs lists family jobs with previewReady', async () => {
    const res = await fetch(`${base}/families/fam_1/jobs`, { headers: stubAuth });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      jobs: Array<{ id: string; previewReady: boolean; media: string }>;
    };
    const ids = body.jobs.map((item) => item.id).sort();
    assert.deepEqual(ids, ['job_1', 'job_queued']);
    const review = body.jobs.find((item) => item.id === 'job_1');
    const queued = body.jobs.find((item) => item.id === 'job_queued');
    assert.equal(review?.previewReady, true);
    assert.equal(queued?.previewReady, false);
    assert.equal(review?.media, 'not_served');
  });

  test('GET /families/:id/jobs refuses URL family that does not match stub context', async () => {
    const res = await fetch(`${base}/families/fam_2/jobs`, { headers: stubAuth });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { error: string };
    assert.equal(body.error, 'wrong_family');
  });

  test('starts one pending enrollment on a concurrent retry and never reactivates it', async () => {
    const familyId = 'start-enrollment';
    const headers = { ...stubAuth, 'x-family-id': familyId, 'idempotency-key': 'first-start' };
    const grant = await fetch(base + '/consents', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        policyVersion: 'demo-only',
        affirmed: true,
        scopes: ['voice_enrollment', 'face_enrollment', 'inference_on_family_content'],
      }),
    });
    assert.equal(grant.status, 201);
    const { consent: receipt } = (await grant.json()) as { consent: ConsentRecord };
    const path = base + '/consents/' + encodeURIComponent(receipt.id) + '/enrollments';
    const post = () => fetch(path, { method: 'POST', headers });
    const attempts = await Promise.all([post(), post()]);
    assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 201]);
    const { enrollment: view } = (await attempts[0].json()) as {
      enrollment: Pick<Enrollment, 'id' | 'status'>;
    };
    const retry = (await attempts[1].json()) as { enrollment: Pick<Enrollment, 'id' | 'status'> };
    assert.deepEqual(retry.enrollment, view);
    assert.equal(view.status, 'pending');
    assert.equal('artifactRef' in view, false);
    const target = store.getEnrollment(view.id)!;
    assert.equal(target.guardianId, headers['x-guardian-id']);
    assert.equal(target.consentRecordId, receipt.id);
    assert.equal(target.artifactRef, null);
    assert.equal(
      convertJobMayRun(job({ familyId, targetEnrollmentId: view.id }), target, receipt),
      false,
    );
    assert.equal(
      store.listAuditsByFamily(familyId).filter((e) => e.kind === 'enrollment_created').length,
      1,
    );
    const other = consent({ id: 'another-receipt', familyId });
    store.putConsent(other);
    assert.equal(
      (await fetch(base + '/consents/' + other.id + '/enrollments', { method: 'POST', headers }))
        .status,
      409,
    );
    await fetch(base + '/consents/' + receipt.id + '/revoke', { method: 'POST', headers });
    const replay = await post();
    assert.equal(replay.status, 200);
    assert.equal(
      ((await replay.json()) as { enrollment: Enrollment }).enrollment.status,
      'revoked',
    );
    assert.equal(
      (await fetch(path, { method: 'POST', headers: { ...headers, 'idempotency-key': 'fresh' } }))
        .status,
      409,
    );
    assert.equal(store.listEnrollmentsByConsent(receipt.id).length, 1);
  });

  test('requires owner, current consent and both enrollment scopes before creating a record', async () => {
    const familyId = 'start-checks',
      consentId = 'start/許可',
      path = base + '/consents/' + encodeURIComponent(consentId) + '/enrollments';
    const headers = { ...stubAuth, 'x-family-id': familyId };
    store.putConsent(consent({ id: consentId, familyId }));
    assert.equal((await fetch(path, { method: 'POST' })).status, 401);
    assert.equal((await fetch(path, { method: 'POST', headers: stubAuth })).status, 404);
    assert.equal(
      (await fetch(path, { method: 'POST', headers: { ...headers, 'x-guardian-id': 'other' } }))
        .status,
      404,
    );
    assert.equal((await fetch(path, { method: 'POST', headers, body: '{}' })).status, 400);
    assert.equal(
      (
        await fetch(path, {
          method: 'POST',
          headers: { ...headers, 'idempotency-key': 'a'.repeat(129) },
        })
      ).status,
      400,
    );
    for (const scope of ['face_enrollment', 'voice_enrollment'] as const) {
      store.putConsent(consent({ id: consentId, familyId, scopes: [scope] }));
      assert.equal((await fetch(path, { method: 'POST', headers })).status, 403);
    }
    assert.deepEqual(store.listEnrollmentsByConsent(consentId), []);
    assert.deepEqual(store.listAuditsByFamily(familyId), []);
  });

  test('lists only the current guardian’s enrollment metadata and reflects deletion', async () => {
    const familyId = 'list/family';
    const headers = { ...stubAuth, 'x-family-id': familyId };
    const target = 'list/enrollment';
    const sample = artifacts.put({
      familyId,
      enrollmentId: target,
      actorGuardianId: headers['x-guardian-id'],
      contentType: 'application/octet-stream',
      bytes: Uint8Array.of(2),
      at,
    });
    assert.ok(sample.ok);
    store.putEnrollment(enrollment({ familyId, id: target, artifactRef: sample.artifactRef }));
    store.putEnrollment(enrollment({ familyId, id: 'other-guardian', guardianId: 'other' }));
    store.putEnrollment(enrollment({ id: 'outside-family' }));
    const url = base + '/families/' + encodeURIComponent(familyId) + '/enrollments';
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: stubAuth })).status, 403);
    const list = await fetch(url, { headers });
    assert.equal(list.status, 200);
    assert.equal(list.headers.get('cache-control'), 'private, no-store');
    const summary = {
      id: target,
      modality: 'voice_and_face',
      status: 'active',
      createdAt: at,
      revokedAt: null,
      deletedAt: null,
    };
    assert.deepEqual(await list.json(), { enrollments: [summary] });
    assert.deepEqual(
      await (await fetch(url, { headers: { ...headers, 'x-guardian-id': 'empty' } })).json(),
      {
        enrollments: [],
      },
    );
    for (const action of ['revoke', 'delete']) {
      const result = await fetch(
        base + '/enrollments/' + encodeURIComponent(target) + '/' + action,
        {
          method: 'POST',
          headers,
        },
      );
      assert.equal(result.status, 200);
      const response = await (await fetch(url, { headers })).json();
      const stored = store.getEnrollment(target)!;
      assert.deepEqual(response, {
        enrollments: [
          {
            ...summary,
            status: action === 'revoke' ? 'revoked' : 'deleted',
            revokedAt: stored.revokedAt,
            deletedAt: stored.deletedAt,
          },
        ],
      });
    }
  });

  test('withdraws consent across bound enrollments and unfinished local conversions', async () => {
    const familyId = 'withdraw-test',
      consentId = 'consent/withdraw',
      target = 'withdraw-target';
    const headers = { ...stubAuth, 'x-family-id': familyId };
    store.putConsent(consent({ id: consentId, familyId }));
    store.putEnrollment(enrollment({ id: target, consentRecordId: consentId, familyId }));
    for (const status of [
      'queued',
      'running',
      'needs_review',
      'approved',
      'rejected',
      'failed',
      'cancelled',
    ] as const) {
      store.putJob(job({ id: 'withdraw-' + status, familyId, status, targetEnrollmentId: target }));
    }
    store.putJob(
      job({
        id: 'withdraw-ingest',
        kind: 'ingest',
        familyId,
        status: 'queued',
        targetEnrollmentId: null,
      }),
    );
    store.putJob(job({ id: 'withdraw-other', familyId, targetEnrollmentId: 'other-enrollment' }));
    store.putJob(job({ id: 'withdraw-foreign', familyId: 'another', targetEnrollmentId: target }));
    const path = base + '/consents/' + encodeURIComponent(consentId) + '/revoke';
    assert.equal((await fetch(path, { method: 'POST' })).status, 401);
    assert.equal((await fetch(path, { method: 'POST', headers: stubAuth })).status, 403);
    assert.equal(
      (await fetch(base + '/consents/unknown/revoke', { method: 'POST', headers })).status,
      404,
    );
    assert.equal(store.getConsent(consentId)?.revokedAt, null);
    const first = await fetch(path, { method: 'POST', headers });
    assert.equal(first.status, 200);
    const body = (await first.json()) as {
      revokedAt: string;
      revokedEnrollmentIds: string[];
      cancelledJobIds: string[];
      intendedAudit: { metadata: { jobsCancelled: number } };
    };
    assert.deepEqual(body.revokedEnrollmentIds, [target]);
    assert.deepEqual(body.cancelledJobIds, [
      'withdraw-queued',
      'withdraw-running',
      'withdraw-needs_review',
    ]);
    assert.equal(body.intendedAudit.metadata.jobsCancelled, 3);
    assert.ok(!JSON.stringify(body).includes('storageKey'));
    for (const id of body.cancelledJobIds)
      assert.equal(store.getJob(id)?.errorCode, 'consent_revoked');
    assert.equal(
      (await fetch(base + '/jobs/withdraw-needs_review/approve', { method: 'POST', headers }))
        .status,
      409,
    );
    assert.equal(store.getJob('withdraw-approved')?.status, 'approved');
    assert.equal(store.getJob('withdraw-other')?.status, 'needs_review');
    assert.equal(store.getJob('withdraw-foreign')?.status, 'needs_review');
    assert.equal(store.getJob('withdraw-ingest')?.status, 'queued');
    // Repair work discovered after the first request even if its enrollment is already revoked.
    store.putJob(job({ id: 'late-job', familyId, targetEnrollmentId: target, status: 'running' }));
    const retry = (await (await fetch(path, { method: 'POST', headers })).json()) as typeof body;
    assert.equal(body.revokedAt, retry.revokedAt);
    assert.deepEqual(retry.revokedEnrollmentIds, []);
    assert.deepEqual(retry.cancelledJobIds, ['late-job']);
    const last = (await (await fetch(path, { method: 'POST', headers })).json()) as typeof body;
    assert.deepEqual(last.cancelledJobIds, []);
  });

  test('opens and decides jobs from a family queue using opaque resource IDs', async () => {
    const familyId = 'example/family+1';
    const id = '例 /?#%2F+';
    const headers = { ...stubAuth, 'x-family-id': familyId };
    store.putJob(job({ id, familyId }));
    const list = await fetch(base + '/families/' + encodeURIComponent(familyId) + '/jobs', {
      headers,
    });
    assert.equal(list.status, 200);
    const { jobs } = (await list.json()) as { jobs: Job[] };
    assert.equal(jobs[0]?.id, id);
    const path = base + '/jobs/' + encodeURIComponent(jobs[0]!.id);
    assert.equal((await fetch(path, { headers })).status, 200);
    assert.equal((await fetch(path + '/preview', { headers })).status, 501);
    assert.equal((await fetch(path + '/media', { headers: stubAuth })).status, 403);
    const decision = await fetch(path + '/approve', { method: 'POST', headers });
    assert.equal(decision.status, 200);
    assert.equal(((await decision.json()) as { job: Job }).job.id, id);

    const saved = artifacts.put({
      familyId,
      enrollmentId: id,
      actorGuardianId: stubAuth['x-guardian-id'],
      contentType: 'application/octet-stream',
      bytes: Uint8Array.of(5),
      at,
    });
    assert.ok(saved.ok);
    store.putEnrollment(enrollment({ id, familyId, artifactRef: saved.artifactRef }));
    const enroll = base + '/enrollments/' + encodeURIComponent(id);
    for (const action of ['revoke', 'delete']) {
      const response = await fetch(enroll + '/' + action, { method: 'POST', headers });
      assert.equal(response.status, 200);
      assert.equal(((await response.json()) as { enrollmentId: string }).enrollmentId, id);
    }
    assert.deepEqual(artifacts.get(familyId, id, saved.artifactRef), {
      ok: false,
      errorCode: 'not_found',
    });
  });

  test('requires authentication before reporting an invalid encoded identifier', async () => {
    const path = base + '/jobs/bad%';
    assert.equal((await fetch(path)).status, 401);
    const response = await fetch(path, { headers: stubAuth });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalid_resource_id' });
  });

  test('guardians can continue a filtered queue after deciding the previous job', async () => {
    const familyId = 'queue-test';
    const headers = { ...stubAuth, 'x-family-id': familyId };
    const first = 'review +&/1';
    for (const j of [
      job({ id: first, familyId }),
      job({ id: 'queue-staged', familyId, status: 'staged' }),
      job({ id: 'queue-next', familyId }),
      job({ id: 'queue-last', familyId }),
    ])
      store.putJob(j);
    const list = (q: string, auth: Record<string, string> = headers) =>
      fetch(base + '/families/' + familyId + '/jobs' + q, { headers: auth });
    const legacy = (await (await list('')).json()) as { jobs: Job[] };
    assert.deepEqual(
      legacy.jobs.map((j) => j.id),
      [first, 'queue-staged', 'queue-next', 'queue-last'],
    );
    assert.ok(!('nextCursor' in legacy));
    const one = (await (await list('?status=needs_review&limit=2')).json()) as {
      jobs: Job[];
      nextCursor: string;
    };
    assert.deepEqual(
      one.jobs.map((j) => j.id),
      [first, 'queue-next'],
    );
    assert.equal(one.nextCursor, 'queue-next');
    assert.equal(
      (await fetch(base + '/jobs/queue-next/approve', { method: 'POST', headers })).status,
      200,
    );
    const last = (await (
      await list('?status=needs_review&limit=2&cursor=' + one.nextCursor)
    ).json()) as typeof one;
    assert.deepEqual(
      last.jobs.map((j) => j.id),
      ['queue-last'],
    );
    assert.equal(last.nextCursor, null);
    const reserved = (await (
      await list('?cursor=' + encodeURIComponent(first) + '&limit=1')
    ).json()) as typeof one;
    assert.deepEqual(
      reserved.jobs.map((j) => j.id),
      ['queue-staged'],
    );
    const empty = (await (await list('?status=rejected')).json()) as typeof one;
    assert.deepEqual(empty.jobs, []);
    assert.equal(empty.nextCursor, null);
    for (const query of [
      '?limit=0',
      '?limit=101',
      '?limit=1.5',
      '?status=bogus',
      '?limit=1&limit=2',
      '?cursor=job_1',
      '?cursor=',
    ]) {
      assert.equal((await list(query)).status, 400);
    }
    assert.equal((await list('?limit=0', {})).status, 401);
    assert.equal((await list('?limit=0', stubAuth)).status, 403);
  });

  test('filter-only requests use a bounded default page', async () => {
    const familyId = 'default-page';
    for (let i = 0; i < 26; i++) store.putJob(job({ id: 'default-' + i, familyId }));
    const url = base + '/families/' + familyId + '/jobs?status=needs_review';
    const headers = { ...stubAuth, 'x-family-id': familyId };
    const first = (await (await fetch(url, { headers })).json()) as {
      jobs: Job[];
      nextCursor: string;
    };
    assert.equal(first.jobs.length, 25);
    assert.equal(first.nextCursor, 'default-24');
    const tail = (await (
      await fetch(url + '&cursor=' + first.nextCursor, { headers })
    ).json()) as typeof first;
    assert.deepEqual(
      tail.jobs.map((j) => j.id),
      ['default-25'],
    );
    assert.equal(tail.nextCursor, null);
  });

  test('versioned review queue serves the same metadata, filters and anchors as the family queue', async () => {
    const familyId = 'queue /%2F';
    const anchor = 'q /音?%2F';
    const headers = { ...stubAuth, 'x-family-id': familyId };
    const root = '/families/' + encodeURIComponent(familyId) + '/jobs';
    store.putJob(job({ id: anchor, familyId }));
    store.putJob(job({ id: 'unrelated-queue-state', familyId, status: 'queued' }));
    store.putJob(job({ id: 'second-review', familyId }));
    for (const suffix of [
      '',
      '?status=needs_review&limit=1',
      '?status=queued',
      '?cursor=' + encodeURIComponent(anchor),
    ]) {
      const legacy = await fetch(base + root + suffix, { headers });
      const versioned = await fetch(base + '/v1' + root + suffix, { headers });
      assert.equal(versioned.status, 200);
      assert.equal(versioned.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await versioned.json(), await legacy.json());
    }
    const approve = await fetch(base + '/jobs/' + encodeURIComponent(anchor) + '/approve', {
      method: 'POST',
      headers,
    });
    assert.equal(approve.status, 200);
    const second = await fetch(
      base + '/v1' + root + '?' + new URLSearchParams({ status: 'needs_review', cursor: anchor }),
      { headers },
    );
    const page = await second.json();
    assert.deepEqual(
      page.jobs.map((entry: Job) => entry.id),
      ['second-review'],
    );
    assert.equal(page.jobs[0].previewReady, true);
    assert.equal(page.jobs[0].media, 'not_served');
    assert.equal(page.nextCursor, null);
  });

  test('versioned review queue authorizes a family before reading query or cursor information', async () => {
    async function check(
      segment: string,
      query: string,
      headers: Record<string, string>,
      status: number,
      body: object,
    ) {
      const res = await fetch(base + '/v1/families/' + segment + '/jobs' + query, { headers });
      assert.equal(res.status, status);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await res.json(), body);
    }
    await check('%zz', '?limit=0', {}, 401, { error: 'missing_guardian' });
    await check('fam_1', '?limit=0', { 'x-guardian-id': 'g' }, 401, { error: 'missing_family' });
    await check('%zz', '', stubAuth, 400, { error: 'invalid_resource_id' });
    await check('fam_2', '?cursor=unknown', stubAuth, 403, {
      error: 'wrong_family',
      familyId: 'fam_2',
    });
    for (const query of ['?status=unknown', '?limit=101', '?limit=1&limit=2'])
      await check('fam_1', query, stubAuth, 400, { error: 'invalid_job_query' });
    for (const cursor of ['job_fam2', 'missing-job', ''])
      await check('fam_1', '?cursor=' + cursor, stubAuth, 400, { error: 'invalid_job_cursor' });
  });

  test('versioned job detail reopens the original decision for an opaque family and job ID', async () => {
    const familyId = 'detail /%2F';
    const headers = { ...stubAuth, 'x-family-id': familyId };
    for (const decision of ['approve', 'reject'] as const) {
      const id = '例 /?#%2F+ ' + decision;
      store.putJob(job({ id, familyId }));
      const legacy = base + '/jobs/' + encodeURIComponent(id);
      const path =
        base + '/v1/families/' + encodeURIComponent(familyId) + '/jobs/' + encodeURIComponent(id);
      const initial = await fetch(path, { headers });
      assert.equal(initial.status, 200);
      assert.equal(initial.headers.get('cache-control'), 'private, no-store');
      const open = await initial.json();
      assert.deepEqual(open, await (await fetch(legacy, { headers })).json());
      assert.equal(open.id, id);
      assert.equal(open.previewReady, true);
      assert.equal(open.media, 'not_served');
      assert.equal(Object.hasOwn(open, 'decisionAuditId'), false);

      const recorded = await (
        await fetch(legacy + '/' + decision, { method: 'POST', headers })
      ).json();
      const detail = await (await fetch(path, { headers })).json();
      const original = await fetch(legacy, { headers });
      assert.equal(original.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(detail, await original.json());
      assert.equal(detail.catalogStatus, decision === 'approve' ? 'not_listed' : undefined);
      assert.equal(Object.hasOwn(recorded.job, 'catalogStatus'), false);
      assert.equal(detail.status, decision === 'approve' ? 'approved' : 'rejected');
      assert.equal(detail.decisionAuditId, recorded.intendedAudit.id);
      assert.equal(detail.previewReady, false);
    }
  });

  test('versioned job detail checks identity and does not disclose foreign-owned jobs', async () => {
    async function check(
      family: string,
      id: string,
      headers: Record<string, string>,
      status: number,
      error: string,
    ) {
      const res = await fetch(base + '/v1/families/' + family + '/jobs/' + id, { headers });
      assert.equal(res.status, status);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await res.json(), { error });
    }
    await check('%zz', '%zz', {}, 401, 'missing_guardian');
    await check('fam_1', 'job_1', { 'x-guardian-id': 'g' }, 401, 'missing_family');
    await check('%zz', 'job_1', stubAuth, 400, 'invalid_resource_id');
    await check('fam_1', '%zz', stubAuth, 400, 'invalid_resource_id');
    await check('fam_2', 'job_fam2', stubAuth, 403, 'wrong_family');
    await check('fam_1', 'job_fam2', stubAuth, 404, 'not_found');
    await check('fam_1', 'unknown', stubAuth, 404, 'not_found');
    const legacy = await fetch(base + '/jobs/job_fam2', { headers: stubAuth });
    assert.equal(legacy.status, 403);
  });

  test('family-scoped routes refuse missing stub headers', async () => {
    const res = await fetch(`${base}/families/fam_1/jobs`);
    assert.equal(res.status, 401);
    const body = (await res.json()) as { error: string };
    assert.equal(body.error, 'missing_guardian');
  });

  test('versioned preview scopes the demo response and never serves media', async () => {
    const id = 'preview /例%2F';
    store.putJob(job({ id, familyId: 'fam_1' }));
    const preview = (family: string, encodedId: string) =>
      base + '/v1/families/' + family + '/jobs/' + encodedId + '/preview';
    for (const [path, headers, status, error] of [
      [preview('fam_1', '%zz'), {}, 401, 'missing_guardian'],
      [preview('fam_1', '%zz'), stubAuth, 400, 'invalid_resource_id'],
      [preview('fam_2', 'job_fam2'), stubAuth, 403, 'wrong_family'],
      [preview('fam_1', 'job_fam2'), stubAuth, 404, 'not_found'],
      [preview('fam_1', 'unknown'), stubAuth, 404, 'not_found'],
    ] as const) {
      const res = await fetch(path, { headers });
      assert.equal(res.status, status);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await res.json(), { error });
    }
    const scoped = await fetch(preview('fam_1', encodeURIComponent(id)), { headers: stubAuth });
    const original = await fetch(base + '/jobs/' + encodeURIComponent(id) + '/preview', {
      headers: stubAuth,
    });
    assert.equal(scoped.status, 501);
    assert.equal(scoped.headers.get('cache-control'), 'private, no-store');
    assert.equal(scoped.headers.get('content-type'), 'application/json');
    const receipt = await scoped.json();
    assert.deepEqual(receipt, await original.json());
    assert.deepEqual(receipt, { ...mediaNotServedBody, jobId: id });
  });

  describe('media/preview auth ordering (401 → 404 → 403 → 501)', () => {
    const paths = (id: string): string[] => [`/jobs/${id}/preview`, `/jobs/${id}/media`];

    test('no headers → 401 even for an existing job (never 501)', async () => {
      for (const path of paths('job_1')) {
        const res = await fetch(`${base}${path}`);
        assert.equal(res.status, 401);
        const body = (await res.json()) as { error: string; media?: string };
        assert.equal(body.error, 'missing_guardian');
        assert.equal(body.media, undefined);
      }
    });

    test('family header only → 401', async () => {
      for (const path of paths('job_1')) {
        const res = await fetch(`${base}${path}`, { headers: { 'x-family-id': 'fam_1' } });
        assert.equal(res.status, 401);
        assert.equal(((await res.json()) as { error: string }).error, 'missing_guardian');
      }
    });

    test('no headers and unknown job → 401, not 404', async () => {
      for (const path of paths('job_missing')) {
        const res = await fetch(`${base}${path}`);
        assert.equal(res.status, 401);
      }
    });

    test('authenticated + unknown job → 404', async () => {
      for (const path of paths('job_missing')) {
        const res = await fetch(`${base}${path}`, { headers: stubAuth });
        assert.equal(res.status, 404);
        assert.equal(((await res.json()) as { error: string }).error, 'not_found');
      }
    });

    test('authenticated for another family → 403 wrong_family, no media body', async () => {
      for (const path of paths('job_fam2')) {
        const res = await fetch(`${base}${path}`, { headers: stubAuth });
        assert.equal(res.status, 403);
        const body = (await res.json()) as { error: string; media?: string };
        assert.equal(body.error, 'wrong_family');
        assert.equal(body.media, undefined);
      }
    });

    test('authenticated + same family → 501 with no bytes', async () => {
      for (const path of paths('job_1')) {
        const res = await fetch(`${base}${path}`, { headers: stubAuth });
        assert.equal(res.status, 501);
        assert.equal(res.headers.get('content-type'), 'application/json');
        const body = (await res.json()) as { media: string; error: string };
        assert.equal(body.media, 'not_served');
        assert.equal(body.error, 'not_implemented');
      }
    });

    test('non-GET methods never reach 501 (auth first, then 404)', async () => {
      const noAuth = await fetch(`${base}/jobs/job_1/media`, { method: 'POST' });
      assert.equal(noAuth.status, 401);
      const authed = await fetch(`${base}/jobs/job_1/media`, { method: 'POST', headers: stubAuth });
      assert.equal(authed.status, 404);
    });
  });

  test('POST /jobs/:id/approve then refuse a second approve', async () => {
    const res = await fetch(`${base}/jobs/job_1/approve`, {
      method: 'POST',
      headers: stubAuth,
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      job: { status: string; previewReady: boolean };
      intendedAudit: { kind: string; id: string };
    };
    assert.equal(body.job.status, 'approved');
    assert.equal(body.job.previewReady, false);
    assert.equal(body.intendedAudit.kind, 'review_approved');

    const reopened = await fetch(`${base}/jobs/job_1`, { headers: stubAuth });
    assert.equal(reopened.status, 200);
    assert.ok(body.intendedAudit.id);
    assert.equal(
      ((await reopened.json()) as { decisionAuditId?: string }).decisionAuditId,
      body.intendedAudit.id,
    );

    const again = await fetch(`${base}/jobs/job_1/approve`, {
      method: 'POST',
      headers: stubAuth,
    });
    assert.equal(again.status, 409);
  });

  test('decision retries return the original receipt and record one audit per job', async () => {
    const headers = { ...stubAuth, 'Idempotency-Key': 'retry-approve' };
    const post = (id: string, action: string, auth: Record<string, string> = headers) =>
      fetch(`${base}/jobs/${id}/${action}`, { method: 'POST', headers: auth });
    store.putJob(job({ id: 'retry-job' }));
    store.putJob(job({ id: 'other-retry-job' }));
    store.putJob(job({ id: 'retry-fam2', familyId: 'fam_2' }));

    const [a, b] = await Promise.all([post('retry-job', 'approve'), post('retry-job', 'approve')]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.deepEqual(await a.json(), await b.json());
    assert.equal(store.listAuditsByJob('retry-job').length, 1);
    assert.equal((await post('retry-job', 'reject')).status, 409);
    const reused = await post('other-retry-job', 'approve');
    assert.equal(reused.status, 409);
    assert.equal((await reused.json()).error, 'idempotency_conflict');
    assert.equal(store.getJob('other-retry-job')?.status, 'needs_review');
    assert.equal(
      (await post('retry-job', 'approve', { 'Idempotency-Key': 'retry-approve' })).status,
      401,
    );
    assert.equal((await post('retry-fam2', 'approve')).status, 403);
    assert.equal(
      (await post('retry-job', 'approve', { ...headers, 'x-guardian-id': 'guardian2' })).status,
      409,
    );

    const otherFamily = { ...headers, 'x-family-id': 'fam_2' };
    const rejection = await post('retry-fam2', 'reject', otherFamily);
    const replay = await post('retry-fam2', 'reject', otherFamily);
    assert.equal(rejection.status, 200);
    assert.equal(replay.status, 200);
    assert.deepEqual(await rejection.json(), await replay.json());
    assert.equal(store.listAuditsByJob('retry-fam2').length, 1);
    assert.equal(
      (await post('other-retry-job', 'reject', { ...headers, 'Idempotency-Key': '' })).status,
      400,
    );
    assert.equal(store.getJob('other-retry-job')?.status, 'needs_review');
  });

  test('POST /jobs/:id/reject on queued job fails closed', async () => {
    const res = await fetch(`${base}/jobs/job_queued/reject`, {
      method: 'POST',
      headers: stubAuth,
    });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { error: string };
    assert.equal(body.error, 'illegal_job_status');
  });

  test('POST /enrollments/:id/revoke fails closed for convert', async () => {
    const res = await fetch(`${base}/enrollments/enr_1/revoke`, {
      method: 'POST',
      headers: stubAuth,
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      status: string;
      convertJobs: string;
      convertJobMayRun: boolean;
      intendedAudit: { kind: string };
    };
    assert.equal(body.status, 'revoked');
    assert.equal(body.convertJobs, 'fail_closed');
    assert.equal(body.convertJobMayRun, false);
    assert.equal(body.intendedAudit.kind, 'enrollment_revoked');
  });

  test('POST /enrollments/:id/revoke wrong family is refused', async () => {
    const res = await fetch(`${base}/enrollments/enr_1/revoke`, {
      method: 'POST',
      headers: { 'x-family-id': 'fam_other', 'x-guardian-id': 'grd_1' },
    });
    assert.equal(res.status, 403);
  });

  test('GET job with wrong x-family-id is refused', async () => {
    const res = await fetch(`${base}/jobs/job_fam2`, {
      headers: stubAuth,
    });
    assert.equal(res.status, 403);
  });
  test('pages grant instants through fractional seconds, equal offsets and a leap second', async () => {
    const familyId = 'receipt-chronology';
    const headers = { ...stubAuth, 'x-family-id': familyId };
    const own = (id: string, grantedAt: string) => consent({ id, grantedAt, familyId });
    const earlier = own('a-earlier', '2016-12-31T23:59:59.9991Z');
    const later = own('z-later', '2016-12-31T23:59:59.9999Z');
    const leapA = own('a-leap', '2017-01-01T05:29:60+05:30');
    const leapB = own('b-leap', '2016-12-31T23:59:60Z');
    const midnight = own('midnight', '2017-01-01T00:00:00Z');
    for (const row of [earlier, leapB, later, midnight, leapA]) store.putConsent(row);
    const page = async (after = '') => {
      const query = new URLSearchParams({ limit: '2', status: 'active' });
      if (after) query.set('cursor', after);
      const response = await fetch(base + '/consents?' + query, { headers });
      assert.equal(response.status, 200);
      return response.json();
    };
    assert.deepEqual(await page(), { consents: [midnight, leapA], nextCursor: leapA.id });
    assert.deepEqual(await page(leapA.id), { consents: [leapB, later], nextCursor: later.id });
    assert.deepEqual(await page(later.id), { consents: [earlier], nextCursor: null });
  });
  test('pages the guardian’s receipts across withdrawals and hides other owners', async () => {
    const familyId = 'receipt-history';
    const headers = { ...stubAuth, 'x-family-id': familyId };
    const own = (id: string, grantedAt: string) => consent({ id, grantedAt, familyId });
    const first = own('a /同', '2026-01-03T09:00:00+09:00');
    const second = own('b', '2026-01-03T00:00:00Z');
    const third = own('older', '2026-01-02T00:00:00Z');
    for (const receipt of [
      third,
      second,
      first,
      { ...first, id: 'foreign-guardian', guardianId: 'other' },
      { ...first, id: 'foreign-family', familyId: 'other' },
    ])
      store.putConsent(receipt);
    const path = base + '/consents';
    const list = (query: string) => fetch(path + query, { headers });
    const all = await list('');
    assert.equal(all.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await all.json(), { consents: [first, second, third], nextCursor: null });
    assert.equal((await fetch(path + '?limit=invalid')).status, 401);
    assert.deepEqual(await (await list('?limit=1&status=active')).json(), {
      consents: [first],
      nextCursor: first.id,
    });
    assert.equal(
      (
        await fetch(path + '/' + encodeURIComponent(first.id) + '/revoke', {
          method: 'POST',
          headers,
        })
      ).status,
      200,
    );
    const latest = own('newest', '2026-01-04T00:00:00Z');
    store.putConsent(latest);
    assert.deepEqual(await (await list('?limit=1')).json(), {
      consents: [latest],
      nextCursor: latest.id,
    });
    const next = await list('?status=active&limit=2&cursor=' + encodeURIComponent(first.id));
    assert.deepEqual(await next.json(), { consents: [second, third], nextCursor: null });
    assert.deepEqual(await (await list('?status=withdrawn')).json(), {
      consents: [store.getConsent(first.id)],
      nextCursor: null,
    });
    for (const cursor of ['unknown', 'foreign-guardian', 'foreign-family', '']) {
      const r = await list('?cursor=' + cursor);
      assert.equal(r.status, 400);
      assert.deepEqual(await r.json(), { error: 'invalid_consent_cursor' });
    }
    for (const invalid of [
      'limit=0',
      'limit=101',
      'limit=1&limit=1',
      'status=certified',
      'familyId=other',
    ]) {
      const r = await list('?' + invalid);
      assert.equal(r.status, 400);
      assert.deepEqual(await r.json(), { error: 'invalid_consent_query' });
    }
  });

  test('grant records only explicitly selected scopes and a retry cannot revive withdrawn consent', async () => {
    const headers = {
      ...stubAuth,
      'content-type': 'application/json',
      'idempotency-key': 'selected-scopes',
    };
    const policy = (await (await fetch(base + '/consent-policy', { headers })).json()) as {
      version: string;
      synthetic: boolean;
    };
    assert.equal(policy.synthetic, true);
    const grant = (scopes: string[], guardian = 'grd_1') =>
      fetch(base + '/consents', {
        method: 'POST',
        headers: { ...headers, 'x-guardian-id': guardian },
        body: JSON.stringify({ policyVersion: policy.version, affirmed: true, scopes }),
      });
    const both = ['face_enrollment', 'voice_enrollment'];
    const replies = await Promise.all([grant(both), grant([...both].reverse())]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 201]);
    const [original, retry] = await Promise.all(
      replies.map(async (r) => ((await r.json()) as { consent: ConsentRecord }).consent),
    );
    assert.ok(original);
    assert.deepEqual(retry, original);
    assert.deepEqual(original.scopes, ['voice_enrollment', 'face_enrollment']);
    assert.equal(original.guardianId, 'grd_1');
    assert.equal(original.familyId, 'fam_1');
    assert.equal(original.affirmationMethod, 'explicit_ui');
    assert.equal((await grant(['guardian_preview'])).status, 409);
    assert.equal((await grant(both, 'grd_other')).status, 201);
    assert.equal(
      (await fetch(base + '/consents/' + original.id + '/revoke', { method: 'POST', headers }))
        .status,
      200,
    );
    const replay = await grant(both);
    assert.equal(replay.status, 200);
    const current = ((await replay.json()) as { consent: ConsentRecord }).consent;
    assert.ok(current.revokedAt);
    assert.equal(current.grantedAt, original.grantedAt);
    assert.equal(
      store
        .intendedAudits()
        .filter((a) => a.subjectRef === original.id && a.kind === 'consent_granted').length,
      1,
    );
  });

  test('only the granting guardian can reopen the current receipt by ID', async () => {
    const record = consent({ id: 'receipt/音%' });
    store.putConsent(record);
    const url = base + '/consents/' + encodeURIComponent(record.id);
    const read = (headers: Record<string, string>) => fetch(url, { headers });
    assert.equal((await read({})).status, 401);
    const expectedError = await fetch(base + '/consents/missing', { headers: stubAuth });
    assert.equal(expectedError.status, 404);
    const missing = await expectedError.text();
    for (const headers of [
      { ...stubAuth, 'x-guardian-id': 'another-guardian' },
      { ...stubAuth, 'x-family-id': 'another-family' },
    ]) {
      const denied = await read(headers);
      assert.equal(denied.status, 404);
      assert.equal(await denied.text(), missing);
      assert.equal(denied.headers.get('cache-control'), 'private, no-store');
    }
    const initial = await read(stubAuth);
    assert.equal(initial.status, 200);
    assert.equal(initial.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await initial.json(), { consent: record });
    const withdrawal = await fetch(url + '/revoke', { method: 'POST', headers: stubAuth });
    assert.equal(withdrawal.status, 200);
    const { revokedAt } = await withdrawal.json();
    assert.ok(revokedAt);
    assert.deepEqual(await (await read(stubAuth)).json(), { consent: { ...record, revokedAt } });
  });

  test('grant requires a current policy, affirmative action, and known scopes from the acting guardian', async () => {
    const valid = { policyVersion: 'demo-only', scopes: ['guardian_preview'], affirmed: true };
    const headers = { ...stubAuth, 'content-type': 'application/json' };
    const initial = store.intendedAudits().length;
    for (const input of [
      { ...valid, affirmed: false },
      { ...valid, policyVersion: 'older' },
      { ...valid, scopes: [] },
      { ...valid, scopes: ['unknown'] },
      { ...valid, guardianId: 'someone-else' },
      { policyVersion: 'demo-only', scopes: ['guardian_preview'] },
    ]) {
      assert.equal(
        (await fetch(base + '/consents', { method: 'POST', headers, body: JSON.stringify(input) }))
          .status,
        400,
      );
    }
    assert.equal(
      (await fetch(base + '/consents', { method: 'POST', headers, body: '{' })).status,
      400,
    );
    assert.equal(
      (await fetch(base + '/consents', { method: 'POST', headers, body: ' '.repeat(9000) })).status,
      413,
    );
    assert.equal(
      (await fetch(base + '/consents', { method: 'POST', headers: stubAuth, body: 'x' })).status,
      415,
    );
    assert.equal(
      (await fetch(base + '/consents', { method: 'POST', body: JSON.stringify(valid) })).status,
      401,
    );
    assert.equal(store.intendedAudits().length, initial);
  });
});
