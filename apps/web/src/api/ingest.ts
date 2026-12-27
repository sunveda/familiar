import { isExternalSourceRef } from '../../../../packages/shared/src/source-ref';
import { ApiError, createStubRequest, type ClientOptions } from './client';

export interface IngestJob {
  id: string;
  sourceRef: string;
  requestedByGuardianId: string;
  status: 'queued' | 'staged' | 'failed';
}

const pageSize = 10;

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
      !row.requestedByGuardianId.trim() ||
      row.requestedByGuardianId.trim() !== row.requestedByGuardianId ||
      row.targetEnrollmentId !== null ||
      typeof row.id !== 'string' ||
      !row.id.trim() ||
      typeof row.sourceRef !== 'string' ||
      !isExternalSourceRef(row.sourceRef) ||
      row.sourceRef.trim() !== row.sourceRef ||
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

  function registration(body: unknown, sourceRef: string) {
    const response = receipt(body);
    const saved = job('job' in response && response.job);
    if (
      saved.sourceRef !== sourceRef ||
      saved.requestedByGuardianId !== options.auth.guardianId.trim()
    )
      throw new ApiError(502, 'invalid_ingest_response', null);
    return saved;
  }

  async function readList(path: string) {
    const body = receipt((await request('GET', path)).body);
    if (
      !('familyId' in body) ||
      body.familyId !== familyId ||
      !('jobs' in body) ||
      !Array.isArray(body.jobs)
    )
      throw new ApiError(502, 'invalid_ingest_response', null);
    const jobs = body.jobs.map(job);
    const ids = new Set(jobs.map((row) => row.id));
    if (ids.size !== jobs.length) throw new ApiError(502, 'invalid_ingest_response', null);

    return { body, jobs, ids };
  }

  return {
    async list(): Promise<IngestJob[]> {
      const { body, jobs } = await readList(familyPath);
      if ('nextCursor' in body && body.nextCursor !== null)
        throw new ApiError(502, 'invalid_ingest_response', null);
      return jobs;
    },
    async listPage(
      cursor?: string,
      status?: IngestJob['status'],
    ): Promise<{ jobs: IngestJob[]; nextCursor: string | null }> {
      const params = new URLSearchParams({ limit: String(pageSize) });
      if (cursor !== undefined) params.set('cursor', cursor);
      if (status) params.set('status', status);
      const { body, jobs, ids } = await readList(familyPath + '?' + params);
      if ('nextCursor' in body) {
        const { nextCursor } = body;
        if (
          jobs.length > pageSize ||
          (status && jobs.some((row) => row.status !== status)) ||
          (cursor !== undefined && ids.has(cursor)) ||
          (nextCursor !== null &&
            (typeof nextCursor !== 'string' ||
              jobs.length !== pageSize ||
              nextCursor !== jobs[pageSize - 1]!.id))
        )
          throw new ApiError(502, 'invalid_ingest_response', null);
        return { jobs, nextCursor };
      }

      // Older ingest services ignore the query and return registration order.
      // Locate the exclusive anchor in this response so new registrations do
      // not shift the next page when the guardian returns for older entries.
      const end = cursor === undefined ? jobs.length : jobs.findIndex((row) => row.id === cursor);
      if (end < 0 || (cursor !== undefined && !cursor.trim())) {
        throw new ApiError(400, 'invalid_ingest_cursor', { error: 'invalid_ingest_cursor' });
      }
      const eligible = jobs.slice(0, end).filter((row) => !status || row.status === status);
      const page = eligible.slice(-pageSize).reverse();
      return {
        jobs: page,
        nextCursor: eligible.length > pageSize ? page[page.length - 1]!.id : null,
      };
    },
    async register(sourceRef: string, key: string) {
      if (!isExternalSourceRef(sourceRef)) throw new ApiError(400, 'invalid_source_ref', null);
      sourceRef = sourceRef.trim();
      return registration(
        (await request('POST', familyPath, { payload: { sourceRef }, key })).body,
        sourceRef,
      );
    },
    async findRegistration(sourceRef: string, key: string) {
      if (!isExternalSourceRef(sourceRef) || !key.trim())
        throw new ApiError(400, 'invalid_receipt_request', null);
      const response = await request('GET', '/registration-receipt', { key });
      if (response.status !== 200) throw new ApiError(502, 'invalid_ingest_response', null);
      return registration(response.body, sourceRef.trim());
    },
    async stage(target: IngestJob) {
      const body = receipt(
        (await request('POST', '/jobs/' + encodeURIComponent(target.id) + '/stage')).body,
      );
      const staged = job('job' in body && body.job);
      if (
        staged.id !== target.id ||
        staged.sourceRef !== target.sourceRef ||
        staged.requestedByGuardianId !== target.requestedByGuardianId ||
        staged.status !== 'staged'
      )
        throw new ApiError(502, 'invalid_ingest_response', null);
      return staged;
    },
  };
}
