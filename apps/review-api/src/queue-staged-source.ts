import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import {
  createAuditEvent,
  isExternalSourceRef,
  queueConvertFromIngest,
  type AuthContext,
  type Job,
} from '../../../packages/shared/src/index';
import { conversionProfile } from './prepare-demo-review';
import { readJsonBody } from './json-body';
import { requestResourceId } from './request-id';
import type { ConversionReceipt, ReviewStore } from './store';

export type IngestLookup = (id: string, ctx: AuthContext) => Promise<unknown>;

/** Only this trusted service supplies source references or staging status. */
export function localIngestLookup(port = '8002'): IngestLookup {
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw new Error('Invalid FAMILIAR_INGEST_PORT');
  return async (id, ctx) => {
    if (id === '.' || id === '..') return undefined;
    const response = await fetch(
      'http://127.0.0.1:' + Number(port) + '/jobs/' + encodeURIComponent(id),
      {
        headers: { 'x-family-id': ctx.familyId, 'x-guardian-id': ctx.guardianId },
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 403 || response.status === 404) return undefined;
      throw new Error('Ingest service unavailable');
    }
    // A malformed success is distinct from an absent source.
    return response.json().catch(() => null);
  };
}

function validIngestJob(value: unknown, id: string): value is Job {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return (
    row.id === id &&
    row.kind === 'ingest' &&
    typeof row.familyId === 'string' &&
    typeof row.requestedByGuardianId === 'string' &&
    !!row.requestedByGuardianId.trim() &&
    row.targetEnrollmentId === null &&
    (row.status === 'queued' || row.status === 'staged' || row.status === 'failed') &&
    typeof row.sourceRef === 'string' &&
    isExternalSourceRef(row.sourceRef) &&
    typeof row.createdAt === 'string' &&
    typeof row.updatedAt === 'string' &&
    (row.errorCode === null || typeof row.errorCode === 'string')
  );
}

function failure(status: number, error: string) {
  return { status, body: { error } };
}

export async function queueStagedSource(
  req: IncomingMessage,
  ctx: AuthContext,
  store: ReviewStore,
  ingestJobId: string,
  lookup?: IngestLookup,
) {
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    return failure(415, 'expected_json');
  const receiptKey = requestResourceId('convert', req, ctx, true);
  if (!receiptKey) return failure(400, 'invalid_idempotency_key');
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (error) {
    return error instanceof RangeError
      ? failure(413, 'conversion_too_large')
      : failure(400, 'invalid_json');
  }
  if (
    !raw ||
    typeof raw !== 'object' ||
    Object.keys(raw).some(
      (key) => key !== 'targetEnrollmentId' && key !== 'expectedSourceSha256',
    ) ||
    !('targetEnrollmentId' in raw) ||
    typeof raw.targetEnrollmentId !== 'string' ||
    !raw.targetEnrollmentId.trim()
  )
    return failure(400, 'invalid_conversion');
  const targetEnrollmentId = raw.targetEnrollmentId.trim();
  const expected = 'expectedSourceSha256' in raw ? raw.expectedSourceSha256 : undefined;
  if (expected !== undefined && (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)))
    return failure(400, 'invalid_conversion');

  function replay(prior: ConversionReceipt) {
    return prior.ingestJobId === ingestJobId &&
      prior.targetEnrollmentId === targetEnrollmentId &&
      prior.sourceSha256 === expected
      ? { status: 201, body: prior }
      : failure(409, 'idempotency_conflict');
  }
  if (store.isFamilySuspended(ctx.familyId)) return failure(403, 'family_suspended');
  const prior = store.conversionReceipts.get(receiptKey);
  if (prior) return replay(prior);
  if (!lookup) return failure(503, 'ingest_unavailable');
  const unavailable = Symbol();
  const source = await lookup(ingestJobId, ctx).catch(() => unavailable);

  // Source lookup yields to other requests. Check for a winning retry and
  // read consent here so a revocation during that lookup takes effect.
  if (store.isFamilySuspended(ctx.familyId)) return failure(403, 'family_suspended');
  const concurrent = store.conversionReceipts.get(receiptKey);
  if (concurrent) return replay(concurrent);
  if (source === unavailable) return failure(503, 'ingest_unavailable');
  if (source === undefined) return failure(404, 'not_found');
  if (!validIngestJob(source, ingestJobId)) return failure(502, 'invalid_ingest_response');
  if (source.familyId !== ctx.familyId) return failure(404, 'not_found');
  // Only the trusted row supplies the job. A stale selection cannot redirect a conversion.
  if (expected !== undefined) {
    const digest = createHash('sha256')
      .update(JSON.stringify([source.id, source.sourceRef, source.requestedByGuardianId]))
      .digest('hex');
    if (digest !== expected) return failure(409, 'conversion_source_changed');
  }
  const { enrollment, consent } = conversionProfile(store, targetEnrollmentId);
  const jobId = 'convert_' + randomUUID();
  const queued = queueConvertFromIngest({
    ingestJob: source,
    targetEnrollmentId,
    enrollment,
    consent,
    // This store contains guardian enrollments only. All other target IDs fail the canonical gate.
    kidProfile: undefined,
    familyId: ctx.familyId,
    requestedByGuardianId: ctx.guardianId,
    at: new Date().toISOString(),
    convertJobId: jobId,
  });
  // Consent and idempotency take precedence. Keep the admission check and
  // receipt write synchronous so concurrent source reads share the last slot.
  const retryAfterSeconds = queued.ok ? store.queueRetrySeconds(ctx.familyId) : 0;
  if (retryAfterSeconds > 0) {
    const refused = createAuditEvent({
      kind: 'convert_refused',
      familyId: ctx.familyId,
      actorGuardianId: ctx.guardianId,
      at: new Date().toISOString(),
      subjectRef: jobId,
      metadata: { reason: 'family_queue_limit' },
    });
    if (!store.recordIntendedAudit(refused).ok) return failure(500, 'conversion_not_recorded');
    return { status: 429, body: { error: 'family_queue_limit', retryAfterSeconds } };
  }
  if (queued.intendedAudit && !store.recordIntendedAudit(queued.intendedAudit).ok)
    return failure(500, 'conversion_not_recorded');
  if (!queued.ok) {
    if (queued.errorCode === 'illegal_job_status') return failure(409, queued.errorCode);
    return failure(403, 'convert_refused');
  }
  const receipt: ConversionReceipt = {
    jobId,
    ingestJobId,
    targetEnrollmentId,
    status: 'queued',
    ...(expected !== undefined && { sourceSha256: expected }),
  };
  store.recordQueuedLesson(receiptKey, receipt, queued.job);
  return { status: 201, body: receipt };
}
