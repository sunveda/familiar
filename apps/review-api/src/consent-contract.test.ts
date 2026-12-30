import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import Ajv2020, { type AnySchemaObject } from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import contract from '../../../api/openapi.json';
import {
  createInMemoryArtifactStore,
  createAuditLog,
  convertJobMayRun,
  type ConsentRecord,
  type Job,
} from '../../../packages/shared/src/index';
import { activateSyntheticEnrollment } from './synthetic-activation';
import { createRouter } from './index';
import { createMemoryStore } from './store';

type GuardianPath = keyof typeof contract.paths;
type JsonResponse = { content: { 'application/json': { schema: AnySchemaObject } } };

test('the published guardian API contract describes the running HTTP service', async (t) => {
  const own: ConsentRecord = {
    id: 'receipt /同',
    guardianId: 'reader',
    familyId: 'demo-family',
    policyVersion: 'demo-only',
    grantedAt: '2026-01-02T00:00:00Z',
    revokedAt: null,
    affirmationMethod: 'explicit_ui',
    scopes: ['voice_enrollment', 'face_enrollment'],
  };
  const withdrawn = {
    ...own,
    id: 'older',
    grantedAt: '2026-01-01T00:00:00Z',
    revokedAt: own.grantedAt,
  };
  const auditLog = createAuditLog();
  const artifacts = createInMemoryArtifactStore({ auditLog });
  const store = createMemoryStore(
    {
      consents: [own, withdrawn, { ...own, id: 'another-guardian', guardianId: 'other' }],
    },
    { syntheticSamples: artifacts, auditLog },
  );
  const ingestSources = new Map<string, Partial<Job>>();
  const server = createServer(
    createRouter(store, async (id) => {
      if (id === 'offline') throw new Error('Ingest unavailable');
      return ingestSources.get(id);
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const owner = { 'x-family-id': own.familyId, 'x-guardian-id': own.guardianId };
  try {
    const manifest = await fetch(origin + '/v1/openapi.json');
    assert.equal(manifest.status, 200);
    const doc = (await manifest.json()) as typeof contract;
    assert.deepEqual(doc, contract);
    assert.deepEqual(doc.security, [{ LocalFamily: [], LocalGuardian: [] }]);
    const base = new URL(doc.servers[0]!.url, origin).href;
    const ajv = new Ajv2020();
    addFormats(ajv);
    // Resolve the document-local references using the same JSON Pointer paths as client generators.
    ajv.addKeyword('components');
    async function check(
      path: GuardianPath,
      actual: string,
      status: number,
      headers: Record<string, string> = owner,
      method: 'get' | 'post' = 'get',
      body?: string,
    ) {
      type Operation = { responses: Record<string, JsonResponse | { $ref: string }> };
      const operations: Partial<Record<'get' | 'post', Operation>> = doc.paths[path];
      const definition = operations[method]?.responses[String(status)];
      assert.ok(definition);
      let response: JsonResponse;
      if ('$ref' in definition) {
        assert.equal(definition.$ref, '#/components/responses/IdentityRequired');
        response = doc.components.responses.IdentityRequired;
      } else response = definition;
      const res = await fetch(base + actual, { headers, method: method.toUpperCase(), body });
      assert.equal(res.status, status);
      assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
      if ((status === 200 || status === 201) && path !== '/consent-policy')
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
      const value = await res.json();
      const validate = ajv.compile({
        components: doc.components,
        ...response.content['application/json'].schema,
      });
      assert.ok(validate(value), ajv.errorsText(validate.errors));
      return value;
    }
    await t.test('summary returns counts without exposing lesson metadata', async () => {
      const path = '/families/{familyId}/review-summary';
      const url = '/families/' + encodeURIComponent(own.familyId) + '/review-summary';
      await check(path, url, 200);
      await check(path, url, 401, {});
      await check(path, '/families/other/review-summary', 403);
      await check(path, '/families/%GG/review-summary', 400);
      await check(path, url + '?limit=1', 400);
    });
    await t.test('the catalog publishes separate complete and paged response schemas', async () => {
      const path = '/families/{familyId}/approved-lessons';
      const url = '/families/' + encodeURIComponent(own.familyId) + '/approved-lessons';
      const complete = { familyId: own.familyId, lessons: [], media: 'not_served' };
      const emptyPage = { ...complete, nextCursor: null };
      assert.deepEqual(await check(path, url, 200), complete);
      assert.deepEqual(await check(path, url + '?limit=1', 200), emptyPage);
      assert.deepEqual(await check(path, url + '?limit=0', 400), {
        error: 'invalid_approved_lesson_query',
      });
      assert.deepEqual(await check(path, url + '?cursor=', 400), {
        error: 'invalid_approved_lesson_cursor',
      });
      await check(path, url + '?limit=0', 401, {});
      await check(path, url + '?limit=0', 403, { ...owner, 'x-family-id': 'another-family' });

      const validateComplete = ajv.compile({
        components: doc.components,
        $ref: '#/components/schemas/ApprovedLessons',
      });
      const validatePage = ajv.compile({
        components: doc.components,
        $ref: '#/components/schemas/ApprovedLessonsPage',
      });
      const row = { jobId: 'lesson', sourceRef: 'library:demo/lesson', approvedAt: own.grantedAt };
      const page = { ...emptyPage, lessons: [row], nextCursor: 'opaque-position' };
      assert.ok(validateComplete({ ...complete, lessons: [row] }));
      assert.ok(validatePage(page));
      assert.equal(validateComplete(page), false);
      assert.equal(validatePage(complete), false);
      for (const invalid of [
        { ...page, nextCursor: ' ' },
        { ...page, nextCursor: 5 },
        { ...page, extra: true },
        { ...page, lessons: [{ ...row, playbackUrl: 'example' }] },
        {
          ...page,
          lessons: Array.from({ length: 101 }, (_, id) => ({ ...row, jobId: String(id) })),
        },
      ]) {
        assert.equal(validatePage(invalid), false);
      }
    });
    await t.test(
      'the conversion contract accepts an explicit target and returns the original queue receipt',
      async () => {
        const path = '/ingest-jobs/{id}/conversions';
        const action = (id: string) => '/ingest-jobs/' + encodeURIComponent(id) + '/conversions';
        const selected = 'parent /同';
        const input = { targetEnrollmentId: selected };
        const headers = {
          ...owner,
          'content-type': 'application/json',
          'idempotency-key': 'queue-lesson',
        };
        const definition = doc.paths[path].post;
        assert.ok(
          definition.parameters.some(
            (p) => p.in === 'header' && p.name === 'Idempotency-Key' && p.required,
          ),
        );
        const validateRequest = ajv.compile({
          components: doc.components,
          ...definition.requestBody.content['application/json'].schema,
        });
        assert.ok(validateRequest(input));
        assert.ok(validateRequest({ ...input, expectedSourceSha256: 'a'.repeat(64) }));
        for (const invalid of [
          {},
          { ...input, expectedSourceSha256: 'bad' },
          { targetEnrollmentId: ' ' },
          { ...input, sourceRef: 'library:other' },
        ]) {
          assert.equal(validateRequest(invalid), false);
        }
        const source: Job = {
          id: 'lesson /同',
          familyId: own.familyId,
          requestedByGuardianId: own.guardianId,
          kind: 'ingest',
          status: 'staged',
          targetEnrollmentId: null,
          sourceRef: 'library:demo/lesson',
          createdAt: own.grantedAt,
          updatedAt: own.grantedAt,
          errorCode: null,
        };
        ingestSources.set(source.id, source);
        const url = action(source.id);
        const body = JSON.stringify(input);
        await check(path, url, 401, {}, 'post', body);
        await check(path, url, 400, { ...owner, 'content-type': 'application/json' }, 'post', body);
        await check(
          path,
          url,
          400,
          headers,
          'post',
          JSON.stringify({ ...input, status: 'staged' }),
        );
        await check(
          path,
          url,
          413,
          headers,
          'post',
          JSON.stringify({ targetEnrollmentId: 'x'.repeat(8192) }),
        );
        await check(path, url, 415, { ...headers, 'content-type': 'text/plain' }, 'post', body);
        await check(path, action('missing'), 404, headers, 'post', body);
        await check(path, action('offline'), 503, headers, 'post', body);
        ingestSources.set('malformed', {});
        await check(path, action('malformed'), 502, headers, 'post', body);
        ingestSources.set('unstaged', { ...source, id: 'unstaged', status: 'queued' });
        await check(path, action('unstaged'), 409, headers, 'post', body);
        await check(path, url, 403, headers, 'post', body);
        const consent: ConsentRecord = {
          ...own,
          id: 'selected-parent-consent',
          guardianId: 'second-parent',
          scopes: [...own.scopes, 'inference_on_family_content'],
        };
        store.putConsent(consent);
        store.putEnrollment({
          id: selected,
          familyId: consent.familyId,
          guardianId: consent.guardianId,
          consentRecordId: consent.id,
          modality: 'voice_and_face',
          status: 'active',
          artifactRef: {
            storageKey: 'opaque:demo',
            contentType: 'application/octet-stream',
            createdAt: own.grantedAt,
          },
          createdAt: own.grantedAt,
          revokedAt: null,
          deletedAt: null,
        });
        const unavailableAudit = t.mock.method(store, 'recordIntendedAudit', () => ({
          ok: false,
          errorCode: 'missing_required_field',
        }));
        await check(path, url, 500, headers, 'post', body);
        unavailableAudit.mock.restore();
        await check(path, url, 401, {});
        await check(path, url, 400, owner);
        await check(path, url + '?key=demo', 400, headers);
        await check(path, url, 404, headers);
        const receipt = await check(path, url, 201, headers, 'post', body);
        assert.deepEqual(await check(path, url, 200, headers), receipt);
        await check(path, action('other'), 404, headers);
        await check(path, url, 404, { ...headers, 'x-guardian-id': 'different' });
        await check(path, url, 404, { ...headers, 'x-family-id': 'different' });
        await check(path, url, 404, { ...headers, 'idempotency-key': 'different' });
        assert.equal(receipt.ingestJobId, source.id);
        assert.equal(receipt.targetEnrollmentId, selected);
        await check(
          '/enrollments/{id}/revoke',
          '/enrollments/' + encodeURIComponent(selected) + '/revoke',
          200,
          { ...owner, 'x-guardian-id': consent.guardianId },
          'post',
        );
        assert.equal(store.getJob(receipt.jobId)?.status, 'cancelled');
        ingestSources.delete(source.id);
        assert.deepEqual(await check(path, url, 200, headers), receipt);
        assert.equal(store.getJob(receipt.jobId)?.status, 'cancelled');
        assert.deepEqual(await check(path, url, 201, headers, 'post', body), receipt);
        await check(
          path,
          url,
          409,
          headers,
          'post',
          JSON.stringify({ targetEnrollmentId: 'another' }),
        );
      },
    );
    const policy = await check('/consent-policy', '/consent-policy', 200);
    assert.equal(policy.synthetic, true);
    assert.deepEqual(
      policy,
      await (await fetch(origin + '/consent-policy', { headers: owner })).json(),
    );
    const encoded = encodeURIComponent(own.id);
    const previewPath = '/consents/{id}/withdrawal-preview';
    const previewUrl = '/consents/' + encoded + '/withdrawal-preview';
    await check(previewPath, previewUrl, 401, {});
    await check(previewPath, previewUrl, 404, { ...owner, 'x-guardian-id': 'other' });
    await check(previewPath, previewUrl, 404, { ...owner, 'x-family-id': 'other' });
    await check(previewPath, '/consents/older/withdrawal-preview', 404);
    await check(previewPath, '/consents/%ZZ/withdrawal-preview', 400);
    const both = {
      ...owner,
      'X-Include-Conversion-Stages': '1',
      'X-Include-Enrollment-Types': '1',
    };
    await check(previewPath, previewUrl, 404, { ...both, 'x-guardian-id': 'other' });
    assert.deepEqual(await check(previewPath, previewUrl, 200, both), {
      receiptId: own.id,
      enrollments: 0,
      conversions: 0,
      approvedLessons: 0,
      conversionStages: { queued: 0, running: 0, needs_review: 0 },
      enrollmentTypes: { voice: 0, face: 0, voice_and_face: 0, unknown: 0 },
    });
    const previewWithStages = { ...owner, 'X-Include-Conversion-Stages': '1' };
    await check(previewPath, previewUrl, 404, { ...previewWithStages, 'x-guardian-id': 'other' });
    assert.deepEqual(await check(previewPath, previewUrl, 200, previewWithStages), {
      ...((await check(previewPath, previewUrl, 200)) as object),
      conversionStages: { queued: 0, running: 0, needs_review: 0 },
    });
    assert.deepEqual(await check(previewPath, previewUrl, 200), {
      receiptId: own.id,
      enrollments: 0,
      conversions: 0,
      approvedLessons: 0,
    });
    assert.deepEqual(await check('/consents', '/consents?limit=1', 200), {
      consents: [own],
      nextCursor: own.id,
    });
    assert.deepEqual(
      await check('/consents', '/consents?status=withdrawn&cursor=' + encoded, 200),
      { consents: [withdrawn], nextCursor: null },
    );
    assert.deepEqual(await check('/consents/{id}', '/consents/' + encoded, 200), { consent: own });
    await check('/consent-policy', '/consent-policy', 401, { 'x-family-id': own.familyId });
    await check('/consents', '/consents', 401, { 'x-guardian-id': own.guardianId });
    await check('/consents/{id}', '/consents/' + encoded, 401, {});
    await check('/consents', '/consents?limit=0', 400);
    await check('/consents', '/consents?cursor=another-guardian', 400);
    await check('/consents/{id}', '/consents/%zz', 400);
    await check('/consents/{id}', '/consents/another-guardian', 404);
    await check('/consents/{id}', '/consents/' + encoded, 404, {
      ...owner,
      'x-family-id': 'other',
    });
    const grantHeaders = {
      ...owner,
      'content-type': 'application/json',
      'idempotency-key': 'action-1',
    };
    const input = {
      policyVersion: policy.version,
      affirmed: true,
      scopes: ['voice_enrollment', 'guardian_preview'],
    };
    const grantSchema = doc.paths['/consents'].post.requestBody.content['application/json'].schema;
    const validateGrant = ajv.compile({ components: doc.components, ...grantSchema });
    assert.ok(validateGrant(input));
    const otherPolicy = { ...input, policyVersion: 'another-policy-version' };
    assert.ok(validateGrant(otherPolicy));
    assert.deepEqual(
      await check('/consents', '/consents', 400, grantHeaders, 'post', JSON.stringify(otherPolicy)),
      { error: 'invalid_grant' },
    );
    assert.equal(validateGrant({ ...input, affirmed: false }), false);
    const body = JSON.stringify(input);
    await check('/consents', '/consents', 401, {}, 'post', body);
    for (const key of ['', 'x'.repeat(129)]) {
      assert.deepEqual(
        await check(
          '/consents',
          '/consents',
          400,
          { ...grantHeaders, 'idempotency-key': key },
          'post',
          body,
        ),
        { error: 'invalid_idempotency_key' },
      );
    }
    await check(
      '/consents',
      '/consents',
      400,
      { ...owner, 'content-type': 'application/json' },
      'post',
      body,
    );
    await check('/consents', '/consents', 415, { ...owner, 'idempotency-key': 'k' }, 'post', body);
    await check('/consents', '/consents', 413, grantHeaders, 'post', 'x'.repeat(8193));
    await check('/consents', '/consents', 400, grantHeaders, 'post', '{');
    await check(
      '/consents',
      '/consents',
      400,
      grantHeaders,
      'post',
      JSON.stringify({ ...input, affirmed: false }),
    );
    const created = await check('/consents', '/consents', 201, grantHeaders, 'post', body);
    assert.equal(created.consent.guardianId, own.guardianId);
    assert.deepEqual(created.consent.scopes, input.scopes);
    const equivalent = JSON.stringify({
      ...input,
      scopes: ['guardian_preview', 'voice_enrollment', 'guardian_preview'],
    });
    assert.deepEqual(
      await check('/consents', '/consents', 200, grantHeaders, 'post', equivalent),
      created,
    );
    for (const identity of [
      { ...owner, 'x-family-id': 'another-family' },
      { ...owner, 'x-guardian-id': 'another-guardian' },
    ]) {
      const other = await check(
        '/consents',
        '/consents',
        201,
        { ...grantHeaders, ...identity },
        'post',
        body,
      );
      assert.notEqual(other.consent.id, created.consent.id);
      assert.equal(other.consent.familyId, identity['x-family-id']);
      assert.equal(other.consent.guardianId, identity['x-guardian-id']);
    }
    await check(
      '/consents',
      '/consents',
      409,
      grantHeaders,
      'post',
      JSON.stringify({ ...input, scopes: ['voice_enrollment'] }),
    );

    const revokePath = '/consents/{id}/revoke';
    const revoke = '/consents/' + encodeURIComponent(created.consent.id) + '/revoke';
    await check(revokePath, revoke, 401, {}, 'post');
    await check(revokePath, revoke, 404, { ...owner, 'x-guardian-id': 'other' }, 'post');
    await check(revokePath, revoke, 404, { ...owner, 'x-family-id': 'other' }, 'post');
    await check(revokePath, '/consents/missing/revoke', 404, owner, 'post');
    await check(revokePath, '/consents/%zz/revoke', 400, owner, 'post');
    assert.equal(store.getConsent(created.consent.id)?.revokedAt, null);
    const revoked = await check(revokePath, revoke, 200, owner, 'post');
    assert.ok(revoked.consent.revokedAt);
    assert.deepEqual(await check(revokePath, revoke, 200, owner, 'post'), revoked);
    assert.deepEqual(
      await check('/consents', '/consents', 200, grantHeaders, 'post', body),
      revoked,
    );
    store.putEnrollment({
      id: 'bound /同',
      guardianId: own.guardianId,
      familyId: own.familyId,
      consentRecordId: own.id,
      modality: 'voice_and_face',
      status: 'pending',
      createdAt: own.grantedAt,
      revokedAt: null,
      deletedAt: null,
      artifactRef: null,
    });
    const bound = store.getEnrollment('bound /同')!;
    const enrollmentPath = '/enrollments/' + encodeURIComponent(bound.id);
    const visible = {
      id: bound.id,
      modality: bound.modality,
      status: 'pending',
      createdAt: own.grantedAt,
      revokedAt: null,
      deletedAt: null,
    };
    store.putEnrollment({
      ...bound,
      id: 'sibling-record',
      guardianId: 'other',
      consentRecordId: 'another-guardian',
    });
    store.putEnrollment({
      ...bound,
      id: 'outside-family',
      familyId: 'second-family',
      consentRecordId: 'outside-receipt',
    });
    await check('/conversion-targets', '/conversion-targets', 401, {});
    assert.deepEqual(await check('/conversion-targets', '/conversion-targets', 200), {
      familyId: own.familyId,
      guardianId: own.guardianId,
      enrollmentIds: [],
    });
    await check('/enrollments', '/enrollments', 401, {});
    const impactPath = '/enrollments/{id}/impact';
    const impactUrl = enrollmentPath + '/impact';
    await check(impactPath, impactUrl, 401, {});
    await check(impactPath, impactUrl, 404, { ...owner, 'x-guardian-id': 'other' });
    await check(impactPath, impactUrl, 404, { ...owner, 'x-family-id': 'other' });
    await check(impactPath, '/enrollments/%zz/impact', 400);
    const impactWithStages = { ...owner, 'X-Include-Conversion-Stages': '1' };
    await check(impactPath, impactUrl, 404, { ...impactWithStages, 'x-guardian-id': 'other' });
    assert.deepEqual(await check(impactPath, impactUrl, 200, impactWithStages), {
      ...((await check(impactPath, impactUrl, 200)) as object),
      conversionStages: { queued: 0, running: 0, needs_review: 0 },
    });
    assert.deepEqual(await check(impactPath, impactUrl, 200), {
      enrollmentId: bound.id,
      conversions: 0,
      approvedLessons: 0,
    });
    await check('/enrollments/{id}', enrollmentPath, 401, {});
    assert.deepEqual(await check('/enrollments', '/enrollments', 200), { enrollments: [visible] });
    assert.deepEqual(
      await check('/enrollments', '/enrollments', 200, {
        ...owner,
        'x-guardian-id': 'new-guardian',
      }),
      { enrollments: [] },
    );
    assert.deepEqual(await check('/enrollments/{id}', enrollmentPath, 200), {
      enrollment: visible,
    });
    for (const other of ['sibling-record', 'outside-family', 'missing']) {
      await check('/enrollments/{id}', '/enrollments/' + other, 404);
    }
    await check('/enrollments/{id}', '/enrollments/%zz', 400);
    store.putJob({
      id: 'unfinished',
      familyId: own.familyId,
      requestedByGuardianId: own.guardianId,
      kind: 'convert',
      status: 'queued',
      targetEnrollmentId: 'bound /同',
      sourceRef: 'library:demo',
      createdAt: own.grantedAt,
      updatedAt: own.grantedAt,
      errorCode: null,
    });
    const startPath = '/consents/{id}/enrollments';
    const start = '/consents/' + encoded + '/enrollments';
    await check(startPath, start, 401, {});
    for (const foreign of [
      { ...owner, 'x-family-id': 'other' },
      { ...owner, 'x-guardian-id': 'other' },
    ]) {
      await check(startPath, start, 404, foreign);
    }
    await check(startPath, '/consents/missing/enrollments', 404);
    await check(startPath, '/consents/%zz/enrollments', 400);
    assert.deepEqual(await check(startPath, start, 200), { enrollments: [visible] });
    assert.deepEqual(await check(startPath, '/consents/older/enrollments', 200), {
      enrollments: [],
    });
    const keyed = { ...owner, 'idempotency-key': 'enrollment-attempt' };
    await check(startPath, start, 401, {}, 'post');
    await check(startPath, start, 404, { ...keyed, 'x-family-id': 'other' }, 'post');
    await check(startPath, start, 404, { ...keyed, 'x-guardian-id': 'other' }, 'post');
    await check(startPath, '/consents/%zz/enrollments', 400, keyed, 'post');
    for (const headers of [owner, { ...keyed, 'idempotency-key': 'x'.repeat(129) }]) {
      assert.deepEqual(await check(startPath, start, 400, headers, 'post'), {
        error: 'invalid_idempotency_key',
      });
    }
    assert.deepEqual(await check(startPath, start, 400, keyed, 'post', '{}'), {
      error: 'unexpected_body',
    });
    const narrow = await check(
      '/consents',
      '/consents',
      201,
      { ...grantHeaders, 'idempotency-key': 'one-scope' },
      'post',
      body,
    );
    const narrowStart = '/consents/' + encodeURIComponent(narrow.consent.id) + '/enrollments';
    await check(startPath, narrowStart, 403, keyed, 'post');
    const before = store.listEnrollmentsByConsent(own.id);
    const unavailableAudit = t.mock.method(store, 'recordIntendedAudit', () => ({
      ok: false,
      errorCode: 'missing_required_field',
    }));
    await check(startPath, start, 500, keyed, 'post');
    assert.deepEqual(store.listEnrollmentsByConsent(own.id), before);
    unavailableAudit.mock.restore();
    const pending = await check(startPath, start, 201, keyed, 'post');
    assert.equal(pending.enrollment.status, 'pending');
    assert.deepEqual(await check(startPath, start, 200, keyed, 'post'), pending);
    assert.deepEqual(await check(startPath, narrowStart, 409, keyed, 'post'), {
      error: 'idempotency_conflict',
    });
    assert.equal(
      store
        .intendedAudits()
        .filter((a) => a.kind === 'enrollment_created' && a.subjectRef === pending.enrollment.id)
        .length,
      1,
    );
    await t.test('synthetic activation checks consent, stores once and can be erased', async () => {
      const path = '/enrollments/{id}/activate-sample';
      const id = 'synthetic /音%';
      store.putEnrollment({ ...bound, id });
      const detail = '/enrollments/' + encodeURIComponent(id);
      const action = detail + '/activate-sample';
      const post = (status: number, headers = owner, body?: string) =>
        check(path, action, status, headers, 'post', body);
      await check(path, action, 401, {}, 'post');
      await post(404, { ...owner, 'x-family-id': 'other' });
      await post(404, { ...owner, 'x-guardian-id': 'other' });
      await check(path, '/enrollments/%zz/activate-sample', 400, owner, 'post');
      await post(400, owner, 'sample bytes');
      const pending = store.getEnrollment(id)!;
      for (const receipt of [narrow.consent.id, 'another-guardian', 'absent']) {
        store.putEnrollment({ ...pending, consentRecordId: receipt });
        await post(403);
      }
      for (const changed of [{ policyVersion: 'unapproved' }, { familyId: 'other' }]) {
        store.putConsent({ ...own, ...changed });
        store.putEnrollment(pending);
        await post(403);
      }
      store.putConsent({ ...own, revokedAt: own.grantedAt });
      await post(409);
      store.putConsent(own);
      const cleanupOnly = createMemoryStore({ consents: [own], enrollments: [pending] }, artifacts);
      assert.equal(
        activateSyntheticEnrollment(
          cleanupOnly,
          id,
          { familyId: own.familyId, guardianId: own.guardianId, mode: 'stub' },
          own.grantedAt,
        ).status,
        503,
      );
      assert.deepEqual(cleanupOnly.getEnrollment(id), pending);
      const storage = t.mock.method(
        artifacts,
        'put',
        () => ({ ok: false, errorCode: 'io_error' }) as const,
      );
      for (const flag of [{ revokedAt: own.grantedAt }, { deletedAt: own.grantedAt }]) {
        const removed = { ...pending, ...flag };
        store.putEnrollment(removed);
        await post(409);
        assert.deepEqual(store.getEnrollment(id), removed);
      }
      assert.equal(storage.mock.callCount(), 0);
      store.putEnrollment(pending);
      await post(503);
      assert.equal(store.getEnrollment(id)?.artifactRef, null);
      assert.equal(store.getEnrollment(id)?.status, 'pending');
      storage.mock.restore();
      const [first, again] = await Promise.all([post(200), post(200)]);
      assert.deepEqual(first, again);
      assert.deepEqual(first, await check('/enrollments/{id}', detail, 200));
      const listed = (await check(startPath, start, 200)).enrollments as (typeof visible)[];
      assert.deepEqual(
        listed.find((row) => row.id === id),
        first.enrollment,
      );
      const active = store.getEnrollment(id)!;
      assert.equal(active.status, 'active');
      cleanupOnly.putEnrollment(active);
      assert.deepEqual(
        activateSyntheticEnrollment(
          cleanupOnly,
          id,
          {
            familyId: own.familyId,
            guardianId: own.guardianId,
            mode: 'stub',
          },
          own.grantedAt,
        ),
        { status: 200, body: first },
      );
      cleanupOnly.putConsent({ ...own, revokedAt: own.grantedAt });
      assert.equal(
        activateSyntheticEnrollment(
          cleanupOnly,
          id,
          {
            familyId: own.familyId,
            guardianId: own.guardianId,
            mode: 'stub',
          },
          own.grantedAt,
        ).status,
        409,
      );
      assert.ok(active.artifactRef);
      const saved = artifacts.get(own.familyId, id, active.artifactRef);
      assert.ok(saved.ok);
      assert.deepEqual(saved.bytes, Uint8Array.of(1, 2, 3));
      assert.equal(
        store
          .listAuditsByFamily(own.familyId)
          .filter((e) => e.kind === 'artifact_stored' && e.subjectRef === id).length,
        1,
      );
      const job = { ...store.getJob('unfinished')!, targetEnrollmentId: id };
      assert.equal(convertJobMayRun(job, active, own), false);
      const inferenceConsent: ConsentRecord = {
        ...own,
        scopes: [...own.scopes, 'inference_on_family_content'],
      };
      assert.equal(convertJobMayRun(job, pending, inferenceConsent), false);
      assert.equal(convertJobMayRun(job, active, inferenceConsent), true);
      store.putConsent({ ...own, scopes: ['voice_enrollment'] });
      await post(403);
      store.putConsent({ ...own, revokedAt: own.grantedAt });
      await post(409);
      store.putConsent(own);
      await check('/enrollments/{id}/revoke', detail + '/revoke', 200, owner, 'post');
      await post(409);
      await check('/enrollments/{id}/delete', detail + '/delete', 200, owner, 'post');
      await post(409);
      assert.equal(artifacts.get(own.familyId, id, active.artifactRef).ok, false);
    });
    const individual = '/enrollments/{id}/revoke';
    const id = 'individual /音%';
    const action = '/enrollments/' + encodeURIComponent(id) + '/revoke';
    store.putEnrollment({
      ...bound,
      id,
      status: 'active',
      artifactRef: {
        storageKey: 'opaque:demo',
        contentType: 'application/octet-stream',
        createdAt: own.grantedAt,
      },
    });
    store.putEnrollment({ ...bound, id: 'deleted', status: 'deleted', deletedAt: own.grantedAt });
    const sample = {
      ...store.getJob('unfinished')!,
      targetEnrollmentId: id,
      requestedByGuardianId: 'other',
    };
    const unfinished = ['queued', 'running', 'needs_review'] as const;
    const terminal = ['approved', 'rejected', 'failed', 'cancelled'] as const;
    for (const status of [...unfinished, ...terminal])
      store.putJob({ ...sample, id: status, status });
    store.putJob({ ...sample, id: 'other-family-job', familyId: 'other' });
    store.putJob({ ...sample, id: 'ingest', kind: 'ingest' });
    await check(individual, action, 401, {}, 'post');
    for (const headers of [
      { ...owner, 'x-guardian-id': 'other' },
      { ...owner, 'x-family-id': 'other' },
    ]) {
      await check(individual, action, 404, headers, 'post');
    }
    await check(individual, '/enrollments/missing/revoke', 404, owner, 'post');
    await check(individual, '/enrollments/%zz/revoke', 400, owner, 'post');
    await check(individual, '/enrollments/deleted/revoke', 409, owner, 'post');
    await check(individual, action, 400, owner, 'post', '{}');
    assert.equal(store.getEnrollment(id)?.status, 'active');
    assert.equal(store.getJob('needs_review')?.status, 'needs_review');
    async function chunkedRevoke(body: string): Promise<number | undefined> {
      return new Promise((resolve, reject) => {
        const req = request(
          base + action,
          {
            headers: { ...owner, 'transfer-encoding': 'chunked' },
            method: 'POST',
          },
          (res) => {
            res.resume();
            res.once('end', () => resolve(res.statusCode));
          },
        );
        req.once('error', reject);
        req.end(body);
      });
    }
    assert.equal(await chunkedRevoke('unexpected'), 400);
    assert.equal(store.getEnrollment(id)?.status, 'active');
    assert.equal(await chunkedRevoke(''), 200);
    const stopped = await check(individual, action, 200, owner, 'post');
    const withHidden = { ...owner, 'X-Include-Hidden-Lessons': '1' };
    assert.deepEqual(await check(individual, action, 200, withHidden, 'post'), {
      ...stopped,
      approvedLessonsHidden: 0,
    });
    assert.deepEqual(stopped, {
      enrollment: {
        ...visible,
        id,
        status: 'revoked',
        revokedAt: store.getEnrollment(id)!.revokedAt,
      },
    });
    for (const status of unfinished) {
      const job = store.getJob(status)!;
      assert.equal(job.status, 'cancelled');
      assert.equal(job.errorCode, 'enrollment_revoked');
      assert.equal(job.updatedAt, stopped.enrollment.revokedAt);
    }
    for (const status of terminal)
      assert.deepEqual(store.getJob(status), { ...sample, id: status, status });
    for (const other of ['other-family-job', 'ingest', 'unfinished'])
      assert.equal(store.getJob(other)?.status, 'queued');
    assert.equal(store.getConsent(own.id)?.revokedAt, null);
    assert.equal(store.getEnrollment(bound.id)?.status, 'pending');
    assert.equal(
      (await fetch(origin + '/jobs/needs_review/approve', { method: 'POST', headers: owner }))
        .status,
      409,
    );
    const withCounts = { ...withHidden, 'X-Include-Cancelled-Conversions': '1' };
    for (const status of unfinished) store.putJob({ ...sample, id: 'new-' + status, status });
    assert.deepEqual(await check(individual, action, 200, withCounts, 'post'), {
      ...stopped,
      approvedLessonsHidden: 0,
      conversionsCancelled: 3,
    });
    assert.deepEqual(
      await check(
        individual,
        action,
        200,
        { ...owner, 'X-Include-Cancelled-Conversions': '1' },
        'post',
      ),
      {
        ...stopped,
        conversionsCancelled: 0,
      },
    );
    store.putJob({ ...sample, id: 'stale' });
    assert.deepEqual(await check(individual, action, 200, owner, 'post'), stopped);
    assert.equal(store.getJob('stale')?.errorCode, 'enrollment_revoked');
    const stoppedPending = await check(
      individual,
      '/enrollments/' + encodeURIComponent(pending.enrollment.id) + '/revoke',
      200,
      owner,
      'post',
    );
    assert.deepEqual(await check(startPath, start, 200, keyed, 'post'), stoppedPending);
    const deletePath = '/enrollments/{id}/delete';
    const removable = 'remove /音%';
    const deleteUrl = '/enrollments/' + encodeURIComponent(removable) + '/delete';
    const saved = artifacts.put({
      familyId: own.familyId,
      enrollmentId: removable,
      actorGuardianId: own.guardianId,
      at: own.grantedAt,
      bytes: Uint8Array.of(7),
      contentType: 'application/octet-stream',
    });
    assert.ok(saved.ok);
    store.putEnrollment({
      ...bound,
      id: removable,
      status: 'active',
      artifactRef: saved.artifactRef,
    });
    store.putJob({
      ...sample,
      id: 'removable-job',
      status: 'needs_review',
      targetEnrollmentId: removable,
    });
    await check(deletePath, deleteUrl, 401, {}, 'post');
    for (const foreign of [
      { ...owner, 'x-guardian-id': 'other' },
      { ...owner, 'x-family-id': 'other' },
    ])
      await check(deletePath, deleteUrl, 404, foreign, 'post');
    await check(deletePath, '/enrollments/missing/delete', 404, owner, 'post');
    await check(deletePath, '/enrollments/%zz/delete', 400, owner, 'post');
    await check(deletePath, deleteUrl, 400, owner, 'post', '{}');
    assert.equal(store.getEnrollment(removable)?.status, 'active');
    assert.equal(store.getJob('removable-job')?.status, 'needs_review');
    const outage = t.mock.method(artifacts, 'delete', () => ({ ok: false, errorCode: 'io_error' }));
    assert.deepEqual(await check(deletePath, deleteUrl, 503, withCounts, 'post'), {
      error: 'artifact_cleanup_failed',
    });
    outage.mock.restore();
    assert.equal(store.getEnrollment(removable)?.status, 'revoked');
    assert.equal(store.getJob('removable-job')?.status, 'cancelled');
    assert.ok(artifacts.get(own.familyId, removable, saved.artifactRef).ok);
    const { conversionsCancelled, ...removed } = await check(
      deletePath,
      deleteUrl,
      200,
      { ...owner, 'X-Include-Cancelled-Conversions': '1' },
      'post',
    );
    assert.equal(conversionsCancelled, 0);
    assert.deepEqual(artifacts.get(own.familyId, removable, saved.artifactRef), {
      ok: false,
      errorCode: 'not_found',
    });
    assert.equal(removed.enrollment.status, 'deleted');
    assert.equal(removed.enrollment.id, removable);
    assert.ok(removed.enrollment.deletedAt);
    assert.equal(store.getEnrollment(removable)?.artifactRef, null);
    assert.deepEqual(await check(deletePath, deleteUrl, 200, owner, 'post'), removed);
    assert.deepEqual(await check(deletePath, deleteUrl, 200, withHidden, 'post'), {
      ...removed,
      approvedLessonsHidden: 0,
    });
    assert.deepEqual(
      await check('/enrollments/{id}', '/enrollments/' + encodeURIComponent(removable), 200),
      removed,
    );
    assert.equal(
      store
        .intendedAudits()
        .filter((a) => a.subjectRef === removable && a.kind === 'enrollment_deleted').length,
      1,
    );
    assert.equal(store.getEnrollment(bound.id)?.status, 'pending');
    assert.equal(store.getConsent(own.id)?.revokedAt, null);
    const encodedRevocation = await check(
      revokePath,
      '/consents/' + encoded + '/revoke?include=changes',
      200,
      owner,
      'post',
    );
    assert.equal(encodedRevocation.consent.id, own.id);
    // The other enrollment was revoked separately before withdrawing this receipt.
    assert.deepEqual(encodedRevocation.changes, { enrollmentsRevoked: 1, conversionsCancelled: 1 });
    const repeat = (suffix: string) =>
      check(revokePath, '/consents/' + encoded + '/revoke' + suffix, 200, owner, 'post');
    const onlyReceipt = { consent: encodedRevocation.consent };
    assert.deepEqual(await repeat('?include=changes'), {
      ...onlyReceipt,
      changes: { enrollmentsRevoked: 0, conversionsCancelled: 0 },
    });
    const requestCatalog = () =>
      check(
        revokePath,
        '/consents/' + encoded + '/revoke?include=changes',
        200,
        { ...owner, 'X-Include-Hidden-Lessons': '1' },
        'post',
      );
    assert.deepEqual(await requestCatalog(), {
      ...onlyReceipt,
      changes: { enrollmentsRevoked: 0, conversionsCancelled: 0, approvedLessonsHidden: 0 },
    });
    assert.deepEqual(await repeat(''), onlyReceipt);
    assert.deepEqual(await repeat('?include=changes&include=changes'), onlyReceipt);
    assert.equal(store.getEnrollment('bound /同')?.status, 'revoked');
    assert.equal(store.getJob('unfinished')?.status, 'cancelled');
    const withdrawnEnrollment = await check('/enrollments/{id}', enrollmentPath, 200);
    assert.equal(withdrawnEnrollment.enrollment.status, 'revoked');
    assert.ok(withdrawnEnrollment.enrollment.revokedAt);

    const replay = await check(startPath, start, 200, keyed, 'post');
    assert.equal(replay.enrollment.id, pending.enrollment.id);
    assert.equal(replay.enrollment.status, 'revoked');
    assert.deepEqual(
      await check(
        '/enrollments/{id}',
        '/enrollments/' + encodeURIComponent(pending.enrollment.id),
        200,
      ),
      replay,
    );
    assert.deepEqual(
      await check(startPath, start, 409, { ...keyed, 'idempotency-key': 'fresh-attempt' }, 'post'),
      { error: 'consent_revoked' },
    );
    // A receipt can be reopened after withdrawal. Inconsistent bindings must not reveal
    // an enrollment outside the viewer's own guardian/family scope.
    store.putEnrollment({ ...bound, id: 'wrong-owner-link', guardianId: 'other' });
    store.putEnrollment({ ...bound, id: 'wrong-family-link', familyId: 'other' });
    store.putEnrollment({ ...bound, id: 'separate-receipt', consentRecordId: withdrawn.id });
    const linked = (await check(startPath, start, 200)).enrollments as (typeof visible)[];
    assert.equal(linked.find((row) => row.id === bound.id)?.status, 'revoked');
    assert.deepEqual(
      linked.find((row) => row.id === removable),
      removed.enrollment,
    );
    for (const id of ['wrong-owner-link', 'wrong-family-link', 'separate-receipt'])
      assert.ok(!linked.some((row) => row.id === id));
    assert.deepEqual(await repeat('?include=changes'), onlyReceipt);
    assert.deepEqual(await requestCatalog(), onlyReceipt);
    assert.equal(store.getEnrollment('wrong-family-link')?.status, 'pending');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
