import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import Ajv2020, { type AnySchemaObject } from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import contract from '../../../api/openapi.json';
import type { ConsentRecord } from '../../../packages/shared/src/index';
import { createRouter } from './index';
import { createMemoryStore } from './store';

type ReadPath = keyof typeof contract.paths;
type JsonResponse = { content: { 'application/json': { schema: AnySchemaObject } } };

test('the published guardian read contract describes the running HTTP service', async () => {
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
  const store = createMemoryStore({
    consents: [own, withdrawn, { ...own, id: 'another-guardian', guardianId: 'other' }],
  });
  const server = createServer(createRouter(store));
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
      path: ReadPath,
      actual: string,
      status: number,
      headers: Record<string, string> = owner,
    ) {
      const responses: Record<string, JsonResponse | { $ref: string }> =
        doc.paths[path].get.responses;
      const definition = responses[String(status)];
      assert.ok(definition);
      let response: JsonResponse;
      if ('$ref' in definition) {
        assert.equal(definition.$ref, '#/components/responses/IdentityRequired');
        response = doc.components.responses.IdentityRequired;
      } else response = definition;
      const res = await fetch(base + actual, { headers });
      assert.equal(res.status, status);
      assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
      if (status === 200 && path !== '/consent-policy')
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
      const value = await res.json();
      const validate = ajv.compile({
        components: doc.components,
        ...response.content['application/json'].schema,
      });
      assert.ok(validate(value), ajv.errorsText(validate.errors));
      return value;
    }
    const policy = await check('/consent-policy', '/consent-policy', 200);
    assert.equal(policy.synthetic, true);
    assert.deepEqual(
      policy,
      await (await fetch(origin + '/consent-policy', { headers: owner })).json(),
    );
    const encoded = encodeURIComponent(own.id);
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
    for (const path of [
      '/consents',
      '/consents/' + encoded + '/revoke',
      '/consents/' + encoded + '/enrollments',
    ]) {
      assert.equal((await fetch(base + path, { method: 'POST', headers: owner })).status, 404);
    }
    assert.deepEqual(store.getConsent(own.id), own);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
