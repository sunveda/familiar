import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  createInMemoryArtifactStore,
  type Enrollment,
  type EnrollmentArtifactStore,
  type Job,
} from '../../../packages/shared/src/index';
import { createRouter } from './index';
import { createMemoryStore } from './store';
import { deleteEnrollmentInStore } from './flow';

const at = '2026-01-01T00:00:00.000Z';
const owner = 'synthetic-owner',
  family = 'synthetic-family',
  target = 'synthetic-enrollment';
const enrollment: Enrollment = {
  id: target,
  familyId: family,
  guardianId: owner,
  consentRecordId: 'synthetic-consent',
  modality: 'voice_and_face',
  status: 'active',
  artifactRef: null,
  createdAt: at,
  revokedAt: null,
  deletedAt: null,
};
function job(id: string, status: Job['status'], enrollmentId = target, familyId = family): Job {
  return {
    id,
    status,
    familyId,
    targetEnrollmentId: enrollmentId,
    kind: 'convert',
    requestedByGuardianId: owner,
    sourceRef: null,
    errorCode: null,
    createdAt: at,
    updatedAt: at,
  };
}

for (const stored of [true, false])
  test('counts cancellations once when deleting with stored artifact ' + stored, () => {
    const artifacts = createInMemoryArtifactStore();
    const saved = artifacts.put({
      familyId: family,
      enrollmentId: target,
      actorGuardianId: owner,
      at,
      bytes: Uint8Array.of(11),
      contentType: 'application/octet-stream',
    });
    assert.ok(saved.ok);
    const store = createMemoryStore(
      {
        enrollments: [{ ...enrollment, artifactRef: stored ? saved.artifactRef : null }],
        jobs: [
          job('q', 'queued'),
          job('r', 'running'),
          job('review', 'needs_review'),
          job('done', 'approved'),
          job('other', 'queued', 'another'),
          job('foreign', 'queued', target, 'another-family'),
        ],
      },
      artifacts,
    );
    for (const count of [3, 0]) {
      const result = deleteEnrollmentInStore(store, target, at, owner, family);
      assert.ok(result.ok);
      assert.equal(result.value.conversionsCancelled, count);
    }
    for (const id of ['q', 'r', 'review']) assert.equal(store.getJob(id)?.status, 'cancelled');
    for (const id of ['other', 'foreign']) assert.equal(store.getJob(id)?.status, 'queued');
    assert.equal(store.getJob('done')?.status, 'approved');
  });

test('guardian deletion retains a retry path on storage failure and completes only after bytes are gone', async (t) => {
  const artifacts = createInMemoryArtifactStore();
  const saved = artifacts.put({
    familyId: family,
    enrollmentId: target,
    actorGuardianId: owner,
    at,
    bytes: Uint8Array.of(42),
    contentType: 'application/octet-stream',
  });
  assert.ok(saved.ok);
  let attempts = 0;
  const cleanup: Pick<EnrollmentArtifactStore, 'delete'> = {
    delete(...args) {
      attempts++;
      if (attempts === 1) return { ok: false, errorCode: 'io_error' };
      if (attempts === 2) throw new Error('synthetic storage interruption');
      return artifacts.delete(...args);
    },
  };
  const store = createMemoryStore(
    {
      enrollments: [{ ...enrollment, artifactRef: saved.artifactRef }],
      jobs: [
        job('q', 'queued'),
        job('r', 'running'),
        job('review', 'needs_review'),
        job('done', 'approved'),
        job('other', 'queued', 'another'),
        job('foreign', 'queued', target, 'another-family'),
      ],
    },
    cleanup,
  );
  const server = createServer(createRouter(store));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  );
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const post = (path: string, guardianId = owner, familyId = family) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'x-family-id': familyId, 'x-guardian-id': guardianId },
    });
  const path = '/enrollments/' + target + '/delete';
  assert.equal((await post(path, 'second-guardian')).status, 404);
  assert.equal((await post(path, owner, 'another-family')).status, 403);
  assert.equal(attempts, 0);
  assert.equal(store.getJob('review')?.status, 'needs_review');
  assert.equal(store.getEnrollment(target)?.status, 'active');
  assert.deepEqual(store.intendedAudits(), []);
  for (let i = 0; i < 2; i++) {
    const failure = await post(path);
    assert.equal(failure.status, 503);
    assert.deepEqual(await failure.json(), {
      error: 'artifact_cleanup_failed',
      enrollmentId: target,
      convertJobs: 'fail_closed',
    });
    const retained = store.getEnrollment(target);
    assert.equal(retained?.status, 'revoked');
    assert.deepEqual(retained?.artifactRef, saved.artifactRef);
    assert.equal(artifacts.get(family, target, saved.artifactRef).ok, true);
    assert.deepEqual(
      store.intendedAudits().map((a) => a.kind),
      ['enrollment_revoked'],
    );
    assert.equal(store.intendedAudits()[0]?.metadata.jobsCancelled, 3);
  }
  for (const id of ['q', 'r', 'review']) {
    assert.equal(store.getJob(id)?.status, 'cancelled');
    assert.equal(store.getJob(id)?.errorCode, 'enrollment_deletion_requested');
  }
  assert.equal(store.getJob('done')?.status, 'approved');
  assert.equal(store.getJob('other')?.status, 'queued');
  assert.equal(store.getJob('foreign')?.status, 'queued');
  assert.equal((await post('/jobs/review/approve')).status, 409);
  const success = await post(path);
  assert.equal(success.status, 200);
  const receipt = await success.json();
  assert.equal(receipt.status, 'deleted');
  assert.equal(receipt.artifactRef, null);
  assert.equal(receipt.convertJobMayRun, false);
  assert.deepEqual(artifacts.get(family, target, saved.artifactRef), {
    ok: false,
    errorCode: 'not_found',
  });
  assert.deepEqual(await (await post(path)).json(), receipt);
  assert.equal(attempts, 3);
  assert.deepEqual(
    store.intendedAudits().map((a) => a.kind),
    ['enrollment_revoked', 'enrollment_deleted'],
  );
  assert.ok(
    !JSON.stringify([receipt, store.intendedAudits()]).includes(saved.artifactRef.storageKey),
  );
});

test('requires a configured cleanup store for referenced enrollments only', () => {
  const ref = {
    storageKey: 'legacy-placeholder',
    contentType: 'application/octet-stream',
    createdAt: at,
  };
  const store = createMemoryStore({
    enrollments: [
      { ...enrollment, artifactRef: ref },
      { ...enrollment, id: 'pending', status: 'pending' },
    ],
  });
  assert.deepEqual(deleteEnrollmentInStore(store, target, at, owner, family), {
    ok: false,
    errorCode: 'artifact_cleanup_failed',
  });
  assert.deepEqual(store.getEnrollment(target)?.artifactRef, ref);
  assert.equal(store.getEnrollment(target)?.status, 'revoked');
  assert.equal(deleteEnrollmentInStore(store, 'pending', at, owner, family).ok, true);
  assert.equal(store.getEnrollment('pending')?.status, 'deleted');
});

test('finishes deletion on retry when storage removed the bytes but lost its acknowledgement', () => {
  const artifacts = createInMemoryArtifactStore();
  const saved = artifacts.put({
    familyId: family,
    enrollmentId: target,
    actorGuardianId: owner,
    at,
    bytes: Uint8Array.of(42),
    contentType: 'application/octet-stream',
  });
  assert.ok(saved.ok);
  let lostAcknowledgement = true;
  const store = createMemoryStore(
    { enrollments: [{ ...enrollment, artifactRef: saved.artifactRef }] },
    {
      delete(...args) {
        const result = artifacts.delete(...args);
        if (lostAcknowledgement) {
          lostAcknowledgement = false;
          throw new Error('synthetic acknowledgement failure');
        }
        return result;
      },
    },
  );
  assert.deepEqual(deleteEnrollmentInStore(store, target, at, owner, family), {
    ok: false,
    errorCode: 'artifact_cleanup_failed',
  });
  assert.deepEqual(artifacts.get(family, target, saved.artifactRef), {
    ok: false,
    errorCode: 'not_found',
  });
  assert.deepEqual(store.getEnrollment(target)?.artifactRef, saved.artifactRef);
  assert.equal(deleteEnrollmentInStore(store, target, at, owner, family).ok, true);
  assert.equal(store.getEnrollment(target)?.status, 'deleted');
});
