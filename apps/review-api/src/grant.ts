import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import {
  grantConsent,
  type AuthContext,
  type ConsentScope,
} from '../../../packages/shared/src/index';
import type { ReviewStore } from './store';

/** Text for the synthetic demo. Production consent wording is still under review. */
export const demoConsentPolicy = {
  version: 'demo-only',
  synthetic: true,
  scopes: {
    voice_enrollment: 'Allow a demo enrollment for my voice.',
    face_enrollment: 'Allow a demo enrollment for my face.',
    inference_on_family_content: 'Allow my enrolled profile to be used for family conversions.',
    guardian_preview: 'Allow a guardian to preview the result.',
  } satisfies Record<ConsentScope, string>,
};

const allowedScopes = Object.keys(demoConsentPolicy.scopes) as ConsentScope[];

async function readGrant(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) {
      req.resume();
      throw new RangeError();
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function grantFromRequest(req: IncomingMessage, ctx: AuthContext, store: ReviewStore) {
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    return { status: 415, body: { error: 'expected_json' } };
  }
  const keys = req.headersDistinct['idempotency-key'];
  const key = keys?.[0];
  if (keys && (keys.length !== 1 || !key || key.length > 128)) {
    return { status: 400, body: { error: 'invalid_idempotency_key' } };
  }
  let raw: unknown;
  try {
    raw = await readGrant(req);
  } catch (err) {
    return err instanceof RangeError
      ? { status: 413, body: { error: 'grant_too_large' } }
      : { status: 400, body: { error: 'invalid_json' } };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { status: 400, body: { error: 'invalid_grant' } };
  }
  const body = raw as Record<string, unknown>;
  if (
    Object.keys(body).some((k) => !['policyVersion', 'affirmed', 'scopes'].includes(k)) ||
    body.affirmed !== true ||
    body.policyVersion !== demoConsentPolicy.version ||
    !Array.isArray(body.scopes) ||
    !body.scopes.length ||
    !body.scopes.every((s) => typeof s === 'string' && Object.hasOwn(demoConsentPolicy.scopes, s))
  ) {
    return { status: 400, body: { error: 'invalid_grant' } };
  }

  const selected = new Set(body.scopes);
  const scopes = allowedScopes.filter((scope) => selected.has(scope));
  const id = key
    ? 'grant_' +
      createHash('sha256')
        .update(JSON.stringify([ctx.familyId, ctx.guardianId, key]))
        .digest('hex')
    : 'grant_' + randomUUID();
  const existing = store.getConsent(id);
  if (existing) {
    if (
      existing.familyId !== ctx.familyId ||
      existing.guardianId !== ctx.guardianId ||
      existing.policyVersion !== body.policyVersion ||
      existing.scopes.length !== scopes.length ||
      !scopes.every((scope) => existing.scopes.includes(scope))
    ) {
      return { status: 409, body: { error: 'idempotency_conflict' } };
    }
    return { status: 200, body: { consent: existing } };
  }
  const result = grantConsent({
    id,
    familyId: ctx.familyId,
    guardianId: ctx.guardianId,
    policyVersion: demoConsentPolicy.version,
    at: new Date().toISOString(),
    scopes,
  });
  if (!result.ok) return { status: 400, body: { error: result.errorCode } };
  const audit = store.recordIntendedAudit(result.intendedAudit);
  if (!audit.ok) return { status: 500, body: { error: 'grant_not_recorded' } };
  store.putConsent(result.consent);
  return { status: 201, body: { consent: result.consent } };
}
