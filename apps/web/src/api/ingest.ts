import { ApiError, createStubRequest, type ClientOptions } from './client';

export interface IngestJob {
  id: string;
  sourceRef: string;
  requestedByGuardianId: string;
  status: 'queued' | 'staged' | 'failed';
}

export function createIngestClient(options: ClientOptions) {
  const request = createStubRequest(options);
  const familyId = options.auth.familyId.trim();
  const familyPath = '/families/' + encodeURIComponent(familyId) + '/jobs';

  function receipt(body: unknown) {
    if (!body || typeof body !== 'object' || !('media' in body) || body.media !== 'not_stored') {
      throw new ApiError(502, 'invalid_ingest_response', null);
    }
    return body;
  }

  function job(value: unknown): IngestJob {
    if (!value || typeof value !== 'object')
      throw new ApiError(502, 'invalid_ingest_response', null);
    const row = value as Record<string, unknown>;
    if (
      row.familyId !== familyId ||
      row.kind !== 'ingest' ||
      typeof row.requestedByGuardianId !== 'string' ||
      !row.requestedByGuardianId ||
      row.targetEnrollmentId !== null ||
      typeof row.id !== 'string' ||
      !row.id ||
      typeof row.sourceRef !== 'string' ||
      !row.sourceRef ||
      (row.status !== 'queued' && row.status !== 'staged' && row.status !== 'failed')
    ) {
      throw new ApiError(502, 'invalid_ingest_response', null);
    }
    return {
      id: row.id,
      sourceRef: row.sourceRef,
      status: row.status,
      requestedByGuardianId: row.requestedByGuardianId,
    };
  }

  return {
    async list(): Promise<IngestJob[]> {
      const body = receipt((await request('GET', familyPath)).body);
      if (
        !('familyId' in body) ||
        body.familyId !== familyId ||
        !('jobs' in body) ||
        !Array.isArray(body.jobs)
      )
        throw new ApiError(502, 'invalid_ingest_response', null);
      return body.jobs.map(job);
    },
    async register(sourceRef: string, key: string) {
      const body = receipt(
        (await request('POST', familyPath, { payload: { sourceRef }, key })).body,
      );
      const saved = job('job' in body && body.job);
      if (
        saved.sourceRef !== sourceRef ||
        saved.requestedByGuardianId !== options.auth.guardianId.trim()
      )
        throw new ApiError(502, 'invalid_ingest_response', null);
      return saved;
    },
    async stage(target: IngestJob) {
      const body = receipt(
        (await request('POST', '/jobs/' + encodeURIComponent(target.id) + '/stage')).body,
      );
      const staged = job('job' in body && body.job);
      if (
        staged.id !== target.id ||
        staged.sourceRef !== target.sourceRef ||
        staged.status !== 'staged'
      )
        throw new ApiError(502, 'invalid_ingest_response', null);
      return staged;
    },
  };
}
