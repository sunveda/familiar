/**
 * Consent revoke cascades to bound enrollments (fail closed, family-scoped).
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  convertJobMayRun,
  type ConsentRecord,
  type Enrollment,
  type Job,
} from '../../../packages/shared/src/index';

import {
  approveJob,
  measureHiddenLessons,
  previewConsentWithdrawal,
  previewEnrollmentImpact,
  revokeConsentInStore,
} from './flow';
import { createMemoryStore } from './store';

const at = '2026-01-01T00:00:00.000Z';
const later = '2026-02-01T00:00:00.000Z';
const latest = '2026-03-01T00:00:00.000Z';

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

function convertJob(enrollmentId: string, familyId = 'fam_1'): Job {
  return {
    id: 'job_1',
    familyId,
    requestedByGuardianId: 'grd_1',
    kind: 'convert',
    status: 'queued',
    targetEnrollmentId: enrollmentId,
    sourceRef: 'library:demo',
    createdAt: at,
    updatedAt: at,
    errorCode: null,
  };
}

describe('revokeConsentInStore cascade', () => {
  test('revokes every non-terminal enrollment bound to the consent and audits each', () => {
    const store = createMemoryStore({
      consents: [consent()],
      enrollments: [
        enrollment(),
        enrollment({ id: 'enr_pending', status: 'pending' }),
        enrollment({ id: 'enr_deleted', status: 'deleted', artifactRef: null, deletedAt: at }),
      ],
    });
    const result = revokeConsentInStore(store, 'cns_1', later, 'grd_1', 'fam_1');
    assert.equal(result.ok, true);
    if (!result.ok) {
      return;
    }
    assert.deepEqual(result.value.revokedEnrollments.map((e) => e.id).sort(), [
      'enr_1',
      'enr_pending',
    ]);
    for (const id of ['enr_1', 'enr_pending']) {
      const e = store.getEnrollment(id);
      assert.equal(e?.status, 'revoked');
      assert.equal(e?.revokedAt, later);
      // Existing revoke semantics: opaque ref kept until guardian delete.
      assert.notEqual(e?.artifactRef, null);
    }
    const deleted = store.getEnrollment('enr_deleted');
    assert.equal(deleted?.status, 'deleted');
    assert.equal(deleted?.artifactRef, null);

    const audits = store.listAuditsByFamily('fam_1');
    assert.deepEqual(audits.map((a) => a.kind).sort(), [
      'consent_revoked',
      'enrollment_revoked',
      'enrollment_revoked',
    ]);
    const consentAudit = audits.find((a) => a.kind === 'consent_revoked');
    assert.equal(consentAudit?.metadata.enrollmentsRevoked, 2);
    // Metadata only: no artifact keys leak into audit events.
    assert.equal(JSON.stringify(audits).includes('opaque:'), false);
  });

  test('convert gate refuses afterwards', () => {
    const store = createMemoryStore({ consents: [consent()], enrollments: [enrollment()] });
    const before = convertJobMayRun(convertJob('enr_1'), enrollment(), consent());
    assert.equal(before, true);
    const result = revokeConsentInStore(store, 'cns_1', later, 'grd_1', 'fam_1');
    assert.equal(result.ok, true);
    const e = store.getEnrollment('enr_1');
    const c = store.getConsent('cns_1');
    assert.ok(e && c);
    assert.equal(convertJobMayRun(convertJob('enr_1'), e, c), false);
    // Even with the stale (pre-revoke) consent, the revoked enrollment refuses.
    assert.equal(convertJobMayRun(convertJob('enr_1'), e, consent()), false);
  });

  test('leaves enrollments bound to other consents untouched', () => {
    const store = createMemoryStore({
      consents: [consent(), consent({ id: 'cns_2', guardianId: 'grd_2' })],
      enrollments: [
        enrollment(),
        enrollment({ id: 'enr_2', guardianId: 'grd_2', consentRecordId: 'cns_2' }),
      ],
    });
    revokeConsentInStore(store, 'cns_1', later, 'grd_1', 'fam_1');
    assert.equal(store.getEnrollment('enr_1')?.status, 'revoked');
    assert.equal(store.getEnrollment('enr_2')?.status, 'active');
    assert.equal(store.getConsent('cns_2')?.revokedAt, null);
  });

  test('cross-family request is denied and mutates nothing', () => {
    const store = createMemoryStore({ consents: [consent()], enrollments: [enrollment()] });
    const result = revokeConsentInStore(store, 'cns_1', later, 'grd_x', 'fam_other');
    assert.deepEqual(result, { ok: false, errorCode: 'wrong_family' });
    assert.equal(store.getConsent('cns_1')?.revokedAt, null);
    assert.equal(store.getEnrollment('enr_1')?.status, 'active');
    assert.equal(store.listAuditsByFamily('fam_1').length, 0);
  });

  test('unknown consent is not_found and mutates nothing', () => {
    const store = createMemoryStore({ enrollments: [enrollment()] });
    assert.deepEqual(revokeConsentInStore(store, 'nope', later, 'grd_1', 'fam_1'), {
      ok: false,
      errorCode: 'not_found',
    });
    assert.equal(store.getEnrollment('enr_1')?.status, 'active');
  });

  test('does not touch a cross-family enrollment that points at this consent id', () => {
    const store = createMemoryStore({
      consents: [consent()],
      enrollments: [enrollment({ id: 'enr_foreign', familyId: 'fam_2' })],
    });
    revokeConsentInStore(store, 'cns_1', later, 'grd_1', 'fam_1');
    assert.equal(store.getEnrollment('enr_foreign')?.status, 'active');
    assert.equal(store.listAuditsByFamily('fam_2').length, 0);
    // Gate still refuses it (family mismatch + revoked consent).
    const c = store.getConsent('cns_1');
    const e = store.getEnrollment('enr_foreign');
    assert.ok(c && e);
    assert.equal(convertJobMayRun(convertJob('enr_foreign', 'fam_2'), e, c), false);
  });

  test('idempotent: second revoke keeps timestamps and emits no new enrollment audits', () => {
    const store = createMemoryStore({ consents: [consent()], enrollments: [enrollment()] });
    const first = revokeConsentInStore(store, 'cns_1', later, 'grd_1', 'fam_1');
    assert.equal(first.ok, true);
    const second = revokeConsentInStore(store, 'cns_1', latest, 'grd_1', 'fam_1');
    assert.equal(second.ok, true);
    if (!second.ok) {
      return;
    }
    assert.equal(second.value.revokedEnrollments.length, 0);
    assert.equal(second.value.consent.revokedAt, later);
    assert.equal(store.getEnrollment('enr_1')?.revokedAt, later);
    const kinds = store.listAuditsByFamily('fam_1').map((a) => a.kind);
    assert.equal(kinds.filter((k) => k === 'enrollment_revoked').length, 1);
    assert.equal(second.value.intendedAudit.metadata.alreadyRevoked, true);
  });

  test('repairs an unrevoked enrollment bound to an already-revoked consent', () => {
    const store = createMemoryStore({
      consents: [consent({ revokedAt: later })],
      enrollments: [enrollment()],
    });
    const result = revokeConsentInStore(store, 'cns_1', latest, 'grd_1', 'fam_1');
    assert.equal(result.ok, true);
    assert.equal(store.getEnrollment('enr_1')?.status, 'revoked');
    assert.equal(store.getConsent('cns_1')?.revokedAt, later);
  });
});

describe('preview a receipt withdrawal', () => {
  test('catalog read failures omit evidence without preventing withdrawal', () => {
    for (const failAt of [1, 2]) {
      const store = createMemoryStore({ consents: [consent()], enrollments: [enrollment()] });
      let calls = 0;
      const observed = {
        ...store,
        listAuditsByFamily(familyId: string) {
          if (++calls === failAt) throw new Error('catalog unavailable');
          return store.listAuditsByFamily(familyId);
        },
      };
      const measure = measureHiddenLessons(observed, 'fam_1', 'cns_1');
      const result = revokeConsentInStore(observed, 'cns_1', latest, 'grd_1', 'fam_1');
      assert.ok(result.ok);
      assert.equal(measure?.(), undefined);
      assert.equal(calls, failAt);
      assert.equal(store.getEnrollment('enr_1')?.status, 'revoked');
    }
  });

  test('groups only affected enrollments on request and keeps unknown metadata separate', () => {
    const store = createMemoryStore({
      enrollments: [
        enrollment(),
        enrollment({ id: 'voice', modality: 'voice', status: 'pending', artifactRef: null }),
        enrollment({ id: 'face', modality: 'face' }),
        enrollment({ id: 'legacy', modality: 'other' as Enrollment['modality'] }),
        enrollment({ id: 'foreign', familyId: 'fam_2' }),
        enrollment({ id: 'unbound', consentRecordId: 'other' }),
        enrollment({ id: 'revoked', status: 'revoked', revokedAt: at }),
        enrollment({ id: 'deleted', status: 'deleted', deletedAt: at, artifactRef: null }),
      ],
    });
    assert.deepEqual(previewConsentWithdrawal(store, consent(), false, true), {
      receiptId: 'cns_1',
      enrollments: 4,
      conversions: 0,
      approvedLessons: 0,
      enrollmentTypes: { voice: 1, face: 1, voice_and_face: 1, unknown: 1 },
    });
    const inconsistent = createMemoryStore({ enrollments: [enrollment({ guardianId: 'other' })] });
    assert.equal(previewConsentWithdrawal(inconsistent, consent(), true, true), undefined);
  });

  test('counts only new revocations, cancellable conversions and eligible lessons without writing', () => {
    const receipt = consent();
    const make = (id: string, status: Job['status'], target = 'enr_1'): Job => ({
      ...convertJob(target),
      id,
      status,
    });
    const store = createMemoryStore({
      consents: [receipt, consent({ id: 'other' })],
      enrollments: [
        enrollment(),
        enrollment({ id: 'pending', status: 'pending', artifactRef: null }),
        enrollment({ id: 'prior', status: 'revoked', revokedAt: at }),
        enrollment({ id: 'gone', status: 'deleted', deletedAt: at, artifactRef: null }),
        enrollment({ id: 'unrelated', consentRecordId: 'other' }),
        enrollment({ id: 'elsewhere', familyId: 'not-here' }),
      ],
      jobs: [
        make('waiting', 'queued'),
        make('working', 'running'),
        make('review', 'needs_review'),
        make('stale', 'queued', 'prior'),
        make('denied', 'rejected'),
        make('hidden', 'approved'),
        make('visible', 'needs_review'),
        make('unrelated-job', 'queued', 'unrelated'),
        { ...make('foreign', 'running'), familyId: 'not-here' },
        make('foreign-binding', 'queued', 'elsewhere'),
        { ...make('source', 'queued'), kind: 'ingest' },
      ],
    });
    assert.equal(approveJob(store, 'visible', later, 'grd_1', 'fam_1').ok, true);
    const before = structuredClone([
      store.listJobs('fam_1'),
      store.listEnrollmentsByConsent(receipt.id),
      store.intendedAudits(),
      store.getConsent(receipt.id),
    ]);
    assert.deepEqual(
      previewEnrollmentImpact(store, store.getEnrollment('enr_1')!, true)?.conversionStages,
      {
        queued: 1,
        running: 1,
        needs_review: 1,
      },
    );
    assert.deepEqual(previewConsentWithdrawal(store, receipt, true)?.conversionStages, {
      queued: 2,
      running: 1,
      needs_review: 1,
    });
    assert.deepEqual(previewEnrollmentImpact(store, store.getEnrollment('enr_1')!), {
      enrollmentId: 'enr_1',
      conversions: 3,
      approvedLessons: 1,
    });
    assert.deepEqual(previewEnrollmentImpact(store, store.getEnrollment('prior')!), {
      enrollmentId: 'prior',
      conversions: 1,
      approvedLessons: 0,
    });
    assert.deepEqual(previewConsentWithdrawal(store, receipt), {
      receiptId: receipt.id,
      enrollments: 2,
      conversions: 4,
      approvedLessons: 1,
    });
    assert.deepEqual(
      [
        store.listJobs('fam_1'),
        store.listEnrollmentsByConsent(receipt.id),
        store.intendedAudits(),
        store.getConsent(receipt.id),
      ],
      before,
    );
    store.putJob(make('arrived-after-preview', 'queued'));
    store.putJob(make('new-visible', 'needs_review'));
    store.putJob(make('other-visible', 'needs_review', 'unrelated'));
    for (const id of ['new-visible', 'other-visible'])
      assert.ok(approveJob(store, id, later, 'grd_1', 'fam_1').ok);
    const measure = measureHiddenLessons(store, 'fam_1', receipt.id);
    const selected = measureHiddenLessons(store, 'fam_1', receipt.id, 'enr_1');
    const other = measureHiddenLessons(store, 'fam_1', receipt.id, 'pending');
    assert.equal(measure?.(), 0);
    const result = revokeConsentInStore(store, receipt.id, latest, 'grd_1', 'fam_1');
    assert.ok(result.ok);
    assert.equal(result.value.revokedEnrollments.length, 2);
    assert.deepEqual(result.value.cancelledJobIds.sort(), [
      'arrived-after-preview',
      'review',
      'stale',
      'waiting',
      'working',
    ]);
    assert.equal(store.getJob('visible')?.status, 'approved');
    assert.equal(measure?.(), 2);
    assert.equal(selected?.(), 2);
    assert.equal(other?.(), 0);
    assert.equal(measureHiddenLessons(store, 'fam_1', receipt.id)?.(), 0);
    assert.equal(previewConsentWithdrawal(store, result.value.consent), undefined);
  });
  test('does not disclose a count when a linked enrollment belongs to another guardian', () => {
    const store = createMemoryStore({ enrollments: [enrollment({ guardianId: 'other' })] });
    assert.equal(previewConsentWithdrawal(store, consent()), undefined);
  });
});
