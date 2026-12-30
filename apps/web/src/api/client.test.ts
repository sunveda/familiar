import { describe, expect, it, vi } from 'vitest';
import { ApiError, confirmsEnrollmentStart, createReviewApiClient } from './client';

function mockFetch(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}
const auth = { familyId: 'fam_1', guardianId: 'grd_1' };

describe('review-api client', () => {
  const queueJob = {
    id: 'j1',
    familyId: auth.familyId,
    requestedByGuardianId: 'another-guardian',
    kind: 'review',
    status: 'running',
    targetEnrollmentId: null,
    sourceRef: null,
    createdAt: '2026-11-28T01:02:03Z',
    updatedAt: '2026-11-28T01:02:04Z',
    errorCode: null,
    previewReady: false,
    media: 'not_served',
  };

  it('sends the active family and guardian to the versioned review queue', async () => {
    const familyId = 'family /日本%';
    const jobs = [
      { ...queueJob, familyId, updatedAt: '2017-01-01T05:29:60.125+05:30' },
      {
        ...queueJob,
        id: 'j2',
        familyId,
        kind: 'convert',
        status: 'queued',
        targetEnrollmentId: 'parent',
        sourceRef: 'library:demo',
        canPrepareDemoReview: true,
      },
    ];
    const f = mockFetch(200, { familyId, jobs });
    const c = createReviewApiClient({ baseUrl: '/api/', auth: { ...auth, familyId }, fetch: f });
    expect(await c.listJobs()).toEqual(jobs);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/families/family%20%2F%E6%97%A5%E6%9C%AC%25/jobs');
    expect(init.method).toBe('GET');
    expect(init.cache).toBe('no-store');
    expect(init.headers).toEqual({ 'x-family-id': familyId, 'x-guardian-id': auth.guardianId });
  });

  it.each([
    ['wrong family envelope', { familyId: 'other', jobs: [] }],
    ['missing family envelope', { jobs: [] }],
    [
      'mixed families',
      { familyId: auth.familyId, jobs: [queueJob, { ...queueJob, id: 'j2', familyId: 'other' }] },
    ],
    [
      'catalog field on a list entry',
      {
        familyId: auth.familyId,
        jobs: [{ ...queueJob, kind: 'convert', status: 'approved', catalogStatus: 'not_listed' }],
      },
    ],
    ['repeated ID', { familyId: auth.familyId, jobs: [queueJob, queueJob] }],
    [
      'detail-only decision ID',
      {
        familyId: auth.familyId,
        jobs: [{ ...queueJob, status: 'approved', decisionAuditId: 'audit' }],
      },
    ],
    ['unknown status', { familyId: auth.familyId, jobs: [{ ...queueJob, status: 'complete' }] }],
    ['invalid date', { familyId: auth.familyId, jobs: [{ ...queueJob, updatedAt: 'yesterday' }] }],
    [
      'out-of-range local hour',
      { familyId: auth.familyId, jobs: [{ ...queueJob, createdAt: '2016-12-31T24:59:60+01:00' }] },
    ],
    [
      'out-of-range local minute',
      { familyId: auth.familyId, jobs: [{ ...queueJob, updatedAt: '2016-12-31T23:60:60+00:01' }] },
    ],
    [
      'missing nullable field',
      { familyId: auth.familyId, jobs: [{ ...queueJob, sourceRef: undefined }] },
    ],
    ['unknown kind', { familyId: auth.familyId, jobs: [{ ...queueJob, kind: 'process' }] }],
    [
      'unexpected row field',
      { familyId: auth.familyId, jobs: [{ ...queueJob, artifactRef: 'sample' }] },
    ],
    [
      'unknown media marker',
      { familyId: auth.familyId, jobs: [{ ...queueJob, media: 'available' }] },
    ],
    [
      'preview flag for wrong status',
      { familyId: auth.familyId, jobs: [{ ...queueJob, previewReady: true }] },
    ],
    [
      'preparation flag on non-queued job',
      { familyId: auth.familyId, jobs: [{ ...queueJob, canPrepareDemoReview: true }] },
    ],
    [
      'suspension on a running job',
      { familyId: auth.familyId, jobs: [{ ...queueJob, approvalSuspended: true }] },
    ],
    [
      'invalid approval suspension marker',
      {
        familyId: auth.familyId,
        jobs: [
          { ...queueJob, status: 'needs_review', previewReady: true, approvalSuspended: false },
        ],
      },
    ],
    [
      'cancel only for a running job',
      { familyId: auth.familyId, jobs: [{ ...queueJob, requesterCancelOnly: true }] },
    ],
    [
      'cancel only and preparation together',
      {
        familyId: auth.familyId,
        jobs: [
          {
            ...queueJob,
            kind: 'convert',
            status: 'queued',
            sourceRef: 'source',
            targetEnrollmentId: 'parent',
            requesterCancelOnly: true,
            canPrepareDemoReview: true,
          },
        ],
      },
    ],
    [
      'invalid preparation marker',
      { familyId: auth.familyId, jobs: [{ ...queueJob, canPrepareDemoReview: false }] },
    ],
  ])('refuses queue entries with %s', async (_name, body) => {
    const client = createReviewApiClient({ baseUrl: '/api', auth, fetch: mockFetch(200, body) });
    await expect(client.listJobs()).rejects.toMatchObject({
      status: 502,
      code: 'invalid_job_list',
    });
  });

  it('reads the selected decision from the encoded family route without caching', async () => {
    const familyId = 'family /%';
    const id = 'job /日本';
    const detail = { ...queueJob, familyId, id, status: 'rejected', decisionAuditId: 'audit-42' };
    const fetch = mockFetch(200, detail);
    const client = createReviewApiClient({ baseUrl: '/api/', auth: { ...auth, familyId }, fetch });
    await expect(client.getJob(id)).resolves.toEqual(detail);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/families/family%20%2F%25/jobs/job%20%2F%E6%97%A5%E6%9C%AC',
      {
        method: 'GET',
        cache: 'no-store',
        headers: { 'x-family-id': familyId, 'x-guardian-id': auth.guardianId },
      },
    );
  });

  it.each([
    ['a different job', { ...queueJob, id: 'other' }],
    ['a foreign family', { ...queueJob, familyId: 'other' }],
    ['a wrapped job', { job: queueJob }],
    ['an unexpected field', { ...queueJob, playback: 'blocked' }],
    ['invalid media', { ...queueJob, media: 'available' }],
    ['an invalid timestamp', { ...queueJob, updatedAt: '2016-12-31T24:59:60+01:00' }],
    ['catalog data on a running job', { ...queueJob, catalogStatus: 'not_listed' }],
    [
      'a catalog claim without a decision',
      { ...queueJob, kind: 'convert', status: 'approved', catalogStatus: 'listed' },
    ],
    [
      'unknown catalog membership',
      { ...queueJob, kind: 'convert', status: 'approved', catalogStatus: 'maybe' },
    ],
    ['a decision on a running job', { ...queueJob, decisionAuditId: 'audit' }],
    ['an empty decision ID', { ...queueJob, status: 'rejected', decisionAuditId: ' ' }],
    ['a non-string decision ID', { ...queueJob, status: 'approved', decisionAuditId: 123 }],
  ])('withholds detail for %s', async (_scenario, response) => {
    const client = createReviewApiClient({
      baseUrl: '/api',
      auth,
      fetch: mockFetch(200, response),
    });
    await expect(client.getJob(queueJob.id)).rejects.toMatchObject({
      status: 502,
      code: 'invalid_job_details',
    });
  });

  it('refuses to call without ids (fail closed)', async () => {
    const f = mockFetch(200, {});
    const c = createReviewApiClient({
      baseUrl: '/api',
      auth: { familyId: '', guardianId: 'g' },
      fetch: f,
    });
    await expect(c.listJobs()).rejects.toMatchObject({ status: 401, code: 'missing_auth_headers' });
    expect(f).not.toHaveBeenCalled();
  });

  it('maps server errors to ApiError with code', async () => {
    const c = createReviewApiClient({
      baseUrl: '/api',
      auth,
      fetch: mockFetch(403, { error: 'wrong_family' }),
    });
    const err = await c.getJob('x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 403, code: 'wrong_family' });
  });

  it('treats preview 501 as not available, never as media', async () => {
    const c = createReviewApiClient({
      baseUrl: '/api',
      auth,
      fetch: mockFetch(501, { error: 'not_implemented' }),
    });
    expect(await c.getPreview('j1')).toEqual({ available: false, reason: 'not_implemented' });
  });

  it('checks the preview for the selected family and encoded job ID', async () => {
    const id = 'a/%2F';
    const f = mockFetch(501, { error: 'not_implemented', media: 'not_served', jobId: id });
    const c = createReviewApiClient({
      baseUrl: '/api',
      auth: { familyId: 'f/a', guardianId: 'g' },
      fetch: f,
    });
    expect(await c.getPreview(id)).toEqual({
      available: false,
      reason: 'not_implemented',
      demoJobId: id,
    });
    expect(f).toHaveBeenCalledWith(
      '/api/v1/families/f%2Fa/jobs/a%2F%252F/preview',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  const decisionJob = { ...queueJob, id: 'a/b', status: 'approved', previewReady: false };
  const decisionAudit = {
    id: 'receipt',
    familyId: auth.familyId,
    actorGuardianId: auth.guardianId,
    kind: 'review_approved',
    subjectRef: decisionJob.id,
    at: decisionJob.updatedAt,
    metadata: { previousStatus: 'needs_review', newStatus: 'approved' },
  };
  it('sends an empty rejection to the encoded family path, without falling back on a failed request', async () => {
    const f = mockFetch(409, { error: 'idempotency_conflict' });
    const c = createReviewApiClient({
      baseUrl: '/api',
      auth: { ...auth, familyId: ' f/a%2F ' },
      fetch: f,
    });
    await expect(c.rejectJob('j/2', 'review-key')).rejects.toMatchObject({
      status: 409,
      code: 'idempotency_conflict',
    });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/families/f%2Fa%252F/jobs/j%2F2/reject');
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe('review-key');
  });

  it('url-encodes the decision job, forwards the retry key and accepts a matching receipt', async () => {
    const receipt = { job: decisionJob, intendedAudit: decisionAudit, note: 'demo' };
    const f = mockFetch(200, receipt);
    const c = createReviewApiClient({ baseUrl: '/api', auth, fetch: f });
    expect(await c.approveJob('a/b', 'retry-key')).toEqual(receipt);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/families/fam_1/jobs/a%2Fb/approve');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe('retry-key');
  });

  it.each([
    { job: { ...decisionJob, familyId: 'other' } },
    { job: { ...decisionJob, id: 'other' } },
    { job: { ...decisionJob, status: 'rejected' } },
    { job: { ...decisionJob, catalogStatus: 'not_listed' } },
    { job: { ...decisionJob, decisionAuditId: 'different' } },
    ...[
      { id: '' },
      { familyId: 'other' },
      { actorGuardianId: 'other' },
      { subjectRef: 'other' },
      { kind: 'review_rejected' },
      { at: '2000-01-01T00:00:00Z' },
      { metadata: {} },
      { metadata: { previousStatus: 'needs_review', newStatus: 'rejected' } },
    ].map((fields) => ({ intendedAudit: { ...decisionAudit, ...fields } })),
  ])('rejects a decision receipt that does not match the confirmed action', async (changed) => {
    const f = mockFetch(200, { job: decisionJob, intendedAudit: decisionAudit, ...changed });
    const c = createReviewApiClient({ baseUrl: '/api', auth, fetch: f });
    await expect(c.approveJob(decisionJob.id, 'first')).rejects.toMatchObject({
      status: 502,
      code: 'invalid_decision_receipt',
    });
  });

  it('reports network failure as ApiError(0)', async () => {
    const c = createReviewApiClient({
      baseUrl: '/api',
      auth,
      fetch: async () => {
        throw new Error('x');
      },
    });
    await expect(c.health()).rejects.toMatchObject({ status: 0, code: 'network_error' });
  });
});

describe('approved lesson catalog responses', () => {
  const lesson = {
    jobId: 'job-1',
    sourceRef: 'library:lesson-1',
    approvedAt: '2026-11-30T09:30:00+09:00',
  };
  const catalog = { familyId: auth.familyId, lessons: [lesson], media: 'not_served' };
  it.each([
    ['another family', { ...catalog, familyId: 'another' }],
    ['missing media marker', { familyId: auth.familyId, lessons: [lesson] }],
    ['wrong media marker', { ...catalog, media: 'playback' }],
    ['unexpected envelope field', { ...catalog, playbackUrl: 'https://example.invalid' }],
    [
      'later approval after an older one',
      {
        ...catalog,
        lessons: [
          { ...lesson, jobId: 'older', approvedAt: '2016-12-31T23:59:59.99999Z' },
          { ...lesson, jobId: 'newer', approvedAt: '2017-01-01T05:29:60+05:30' },
        ],
      },
    ],
    [
      'reversed sub-millisecond approvals',
      {
        ...catalog,
        lessons: [
          { ...lesson, jobId: 'a', approvedAt: '2026-11-30T00:30:00.00001Z' },
          { ...lesson, jobId: 'b', approvedAt: '2026-11-30T09:30:00.00002+09:00' },
        ],
      },
    ],
    [
      'reversed IDs at the same approval instant',
      {
        ...catalog,
        lessons: [
          { ...lesson, jobId: 'b', approvedAt: '2026-11-30T00:30:00.10Z' },
          { ...lesson, jobId: 'a', approvedAt: '2026-11-30T09:30:00.1+09:00' },
        ],
      },
    ],
    ['missing lesson list', { ...catalog, lessons: null }],
    ['blank job ID', { ...catalog, lessons: [{ ...lesson, jobId: ' ' }] }],
    ['missing source', { ...catalog, lessons: [{ ...lesson, sourceRef: null }] }],
    ['local source path', { ...catalog, lessons: [{ ...lesson, sourceRef: './clip.mp4' }] }],
    [
      'unexpected lesson field',
      { ...catalog, lessons: [{ ...lesson, targetEnrollmentId: 'parent' }] },
    ],
    ['invalid approval time', { ...catalog, lessons: [{ ...lesson, approvedAt: 'yesterday' }] }],
    [
      'nonexistent approval day',
      { ...catalog, lessons: [{ ...lesson, approvedAt: '2026-02-30T12:00:00Z' }] },
    ],
    [
      'repeated job ID',
      { ...catalog, lessons: [lesson, { ...lesson, sourceRef: 'library:another' }] },
    ],
  ])('rejects %s', async (_label, response) => {
    const client = createReviewApiClient({
      baseUrl: '/api',
      auth,
      fetch: mockFetch(200, response),
    });
    await expect(client.listApprovedLessons()).rejects.toMatchObject({
      status: 502,
      code: 'invalid_approved_lessons',
    });
    const paged = createReviewApiClient({
      baseUrl: '/api',
      auth,
      fetch: mockFetch(200, { ...(response as object), nextCursor: null }),
    });
    await expect(paged.listApprovedLessonsPage()).rejects.toMatchObject({
      status: 502,
      code: 'invalid_approved_lessons',
    });
  });
  it('preserves ordered leap seconds, offsets, fractions and tied approval IDs', async () => {
    const lessons = [
      { ...lesson, jobId: 'newest', approvedAt: '2017-01-01T00:00:00Z' },
      { ...lesson, jobId: 'a', approvedAt: '2017-01-01T05:29:60.10+05:30' },
      { ...lesson, jobId: 'b', approvedAt: '2016-12-31T23:59:60.1Z' },
      { ...lesson, jobId: 'older', approvedAt: '2016-12-31T23:59:59.99999Z' },
    ];
    const client = createReviewApiClient({
      baseUrl: '/api',
      auth,
      fetch: mockFetch(200, { ...catalog, lessons, nextCursor: null }),
    });
    expect((await client.listApprovedLessonsPage()).lessons).toEqual(lessons);
  });
  it('keeps unpaged reads compatible and encodes the opaque paging cursor', async () => {
    const calls: string[] = [];
    const cursor = 'opaque +/%日本';
    const client = createReviewApiClient({
      baseUrl: '/api',
      auth,
      fetch: async (url, init) => {
        expect(init?.method).toBe('GET');
        expect(init?.cache).toBe('no-store');
        expect(new Headers(init?.headers).get('x-family-id')).toBe(auth.familyId);
        calls.push(url);
        if (!url.includes('?')) return Response.json(catalog);
        return Response.json({ ...catalog, nextCursor: null });
      },
    });
    expect(await client.listApprovedLessons()).toEqual([lesson]);
    expect(await client.listApprovedLessonsPage(cursor)).toEqual({
      lessons: [lesson],
      nextCursor: null,
    });
    expect(calls).toEqual([
      '/api/v1/families/fam_1/approved-lessons',
      '/api/v1/families/fam_1/approved-lessons?limit=25&cursor=opaque+%2B%2F%25%E6%97%A5%E6%9C%AC',
    ]);
  });

  it.each([
    ['missing continuation field', catalog],
    ['partial page with a continuation', { ...catalog, nextCursor: 'more' }],
    ['empty page with a continuation', { ...catalog, lessons: [], nextCursor: 'more' }],
    ['extra property but missing cursor', { ...catalog, other: null }],
    ['unexpected type', { ...catalog, nextCursor: 123 }],
    ['whitespace cursor', { ...catalog, nextCursor: ' ' }],
    ['repeated cursor', { ...catalog, nextCursor: 'last-page' }],
    [
      'too many rows',
      {
        ...catalog,
        nextCursor: null,
        lessons: Array.from({ length: 26 }, (_, i) => ({ ...lesson, jobId: 'job-' + i })),
      },
    ],
  ])('rejects a paged response with %s', async (_label, data) => {
    const client = createReviewApiClient({ baseUrl: '/api', auth, fetch: mockFetch(200, data) });
    await expect(client.listApprovedLessonsPage('last-page')).rejects.toMatchObject({
      code: 'invalid_approved_lessons',
    });
  });
});

describe('guardian job activity', () => {
  const familyId = 'family /日本';
  const jobId = 'job+/%';
  const event = { id: 'audit-1', kind: 'convert_refused', at: '2026-11-30T01:00:00Z' };
  const body = { familyId, jobId, events: [event] };
  it('encodes the selected family and job, retaining duplicate events in append order', async () => {
    const events = [event, { ...event, at: '2026-11-29T23:00:00Z' }, event];
    const f = mockFetch(200, { ...body, events });
    const client = createReviewApiClient({
      baseUrl: '/api',
      auth: { ...auth, familyId },
      fetch: f,
    });
    expect(await client.getJobActivity(jobId)).toEqual(events);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      '/api/v1/families/' +
        encodeURIComponent(familyId) +
        '/jobs/' +
        encodeURIComponent(jobId) +
        '/activity',
    );
    expect(init.method).toBe('GET');
    expect(init.cache).toBe('no-store');
    expect(init.headers).toEqual({ 'x-family-id': familyId, 'x-guardian-id': auth.guardianId });
  });

  it.each([
    ['foreign job', { ...body, jobId: 'other' }],
    ['foreign family', { ...body, familyId: 'other' }],
    ['extra top-level data', { ...body, consents: [] }],
    ['missing events', { familyId, jobId }],
    ['absent event', { ...body, events: [null] }],
    ['invalid ID', { ...body, events: [{ ...event, id: '   ' }] }],
    ['invalid kind', { ...body, events: [{ ...event, kind: 'unknown' }] }],
    ['invalid date', { ...body, events: [{ ...event, at: '2027-02-29T00:00:00Z' }] }],
    ['extra event properties', { ...body, events: [{ ...event, metadata: {} }] }],
  ])('rejects %s', async (_case, response) => {
    const client = createReviewApiClient({
      baseUrl: '/api',
      auth: { ...auth, familyId },
      fetch: mockFetch(200, response),
    });
    await expect(client.getJobActivity(jobId)).rejects.toMatchObject({
      status: 502,
      code: 'invalid_job_activity',
    });
  });
});

it('requests the optional approval breakdown only on summary reads and accepts older responses', async () => {
  const f = mockFetch(200, {
    familyId: auth.familyId,
    media: 'not_served',
    readyToPrepare: 0,
    needsReview: 0,
    stoppedConversions: 0,
    pastDecisions: 2,
    approved: 1,
  });
  const client = createReviewApiClient({ baseUrl: '/api', auth, fetch: f });
  const summary = await client.reviewSummary();
  expect(summary.unlistedApprovals).toBeUndefined();
  expect(f).toHaveBeenCalledTimes(1);
  const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('/api/v1/families/' + auth.familyId + '/review-summary');
  expect(new Headers(init.headers).get('X-Include-Unlisted-Approvals')).toBe('1');
  expect(new Headers(init.headers).get('X-Include-Stop-Counts')).toBe('1');
  expect(init.cache).toBe('no-store');
});
it.each([
  { media: 'served' },
  { approved: -1 },
  { readyToPrepare: 1.1 },
  { unlistedApprovals: 1, pastDecisions: 2, approved: 2 },
  { unlistedApprovals: 2, pastDecisions: 2, approved: 1 },
  { unlistedApprovals: 0.5, pastDecisions: 2 },
  { unlistedApprovals: -1 },
  { unlistedApprovals: '0' },
  { unlistedApprovals: null },
  { unlistedApprovals: 0, jobId: 'private' },
  { repeatedApprovalSources: 0 },
  { repeatedApprovalSources: 1, suspended: true },
  { repeatedApprovalSources: 2, approved: 3, pastDecisions: 3 },
  { repeatedApprovalSources: 1.5, approved: 4, pastDecisions: 4 },
  { repeatedApprovalSources: '1', approved: 2, pastDecisions: 2 },
  { repeatedApprovalSources: 1, approved: 2, pastDecisions: 2, sourceRef: 'private' },
  { myCancellationOnly: 0 },
  { myCancellationOnly: null },
  { myCancellationOnly: -1 },
  { myCancellationOnly: 0.5 },
  { myCancellationOnly: 2 ** 53 },
  { myCancellationOnly: '1' },
  { myCancellationOnly: 1, extra: 'private' },
  { suspended: false },
  { suspended: 'true' },
  { suspended: true, readyToPrepare: 1 },
  { suspended: true, approved: 1, pastDecisions: 1 },
  { suspended: true, reason: 'private' },
  { needsReview: 2 ** 53 },
  { pastDecisions: undefined },
  { pastDecisions: 0.1 },
  { pastDecisions: 1, approved: 2 },
  { failedConversions: -1 },
  { failedConversions: 1, stoppedConversions: 0 },
  { failedConversions: 0.5, stoppedConversions: 1 },
  { failedConversions: null },
  { failedConversions: '0' },
  { stoppedConversions: -1 },
  { stoppedConversions: undefined },
  { approved: '2' },
  { familyId: 'foreign' },
  { lessons: [] },
])('rejects invalid or oversharing progress summaries %j', async (extra) => {
  const client = createReviewApiClient({
    auth,
    baseUrl: '/api',
    fetch: mockFetch(200, {
      familyId: auth.familyId,
      media: 'not_served',
      readyToPrepare: 0,
      stoppedConversions: 0,
      pastDecisions: 0,
      needsReview: 1,
      approved: 0,
      ...extra,
    }),
  });
  await expect(client.reviewSummary()).rejects.toMatchObject({
    code: 'invalid_review_summary',
    status: 502,
  });
});

describe('linked enrollment receipt chronology', () => {
  const createdAt = '2026-02-03T18:00:00.000001+09:00';
  const earlier = '2026-02-03T09:00:00.0000009Z';
  const equal = '2026-02-03T09:00:00.0000010Z';
  const selected = { id: 'sample', modality: 'voice' as const, createdAt, revokedAt: null };

  it.each([
    ['revoke', earlier, null],
    ['delete', null, earlier],
    ['delete', earlier, equal],
    ['delete', '2026-02-03T09:00:00.000002Z', equal],
  ] as const)(
    'does not confirm %s with inconsistent dates %s and %s',
    async (action, revokedAt, deletedAt) => {
      const enrollment = {
        ...selected,
        status: action === 'delete' ? 'deleted' : 'revoked',
        revokedAt,
        deletedAt,
      };
      const fetch = mockFetch(200, { enrollment });
      const client = createReviewApiClient({ baseUrl: '/api', auth, fetch });
      const result =
        action === 'delete'
          ? client.deleteLinkedEnrollment(selected)
          : client.revokeLinkedEnrollment(selected);
      await expect(result).rejects.toMatchObject({
        code: action === 'delete' ? 'invalid_deletion_receipt' : 'invalid_revocation_receipt',
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('validates cancellations separately from hidden lessons', async () => {
    const selection = { ...selected, revokedAt: createdAt };
    const enrollment = { ...selection, status: 'deleted', deletedAt: equal };
    for (const count of [0, 4, -1, 1.2, '4', null, Number.MAX_SAFE_INTEGER + 1]) {
      const valid = count === 0 || count === 4;
      const client = createReviewApiClient({
        baseUrl: '/api',
        auth,
        fetch: mockFetch(200, {
          enrollment,
          approvedLessonsHidden: valid ? -1 : 2,
          conversionsCancelled: count,
        }),
      });
      await expect(client.deleteLinkedEnrollment(selection)).resolves.toEqual(
        valid
          ? { at: equal, conversionsCancelled: count }
          : { at: equal, approvedLessonsHidden: 2 },
      );
    }
  });

  it('keeps confirmed deletion independent of optional lesson counts', async () => {
    const selection = { ...selected, revokedAt: createdAt };
    const enrollment = { ...selection, status: 'deleted', deletedAt: equal };
    for (const count of [0, 4, -1, 1.2, '4', null, Number.MAX_SAFE_INTEGER + 1]) {
      const client = createReviewApiClient({
        baseUrl: '/api',
        auth,
        fetch: mockFetch(200, { enrollment, approvedLessonsHidden: count }),
      });
      await expect(client.deleteLinkedEnrollment(selection)).resolves.toEqual(
        count === 0 || count === 4 ? { at: equal, approvedLessonsHidden: count } : { at: equal },
      );
    }
  });

  it('accepts simultaneous events in different zones and a leap second before midnight', async () => {
    for (const [revokedAt, deletedAt] of [
      [createdAt, equal],
      ['2016-12-31T23:59:60.9Z', '2017-01-01T00:00:00Z'],
    ] as const) {
      const selection = { ...selected, createdAt: revokedAt, revokedAt };
      const enrollment = { ...selection, status: 'deleted', deletedAt };
      const client = createReviewApiClient({
        baseUrl: '/api',
        auth,
        fetch: mockFetch(200, { enrollment }),
      });
      await expect(client.deleteLinkedEnrollment(selection)).resolves.toEqual({ at: deletedAt });
    }
  });
});

it('accepts lifecycle progression on an enrollment replay without rewriting confirmed instants', () => {
  const created = {
    id: 'synthetic',
    modality: 'voice_and_face',
    status: 'pending',
    createdAt: '2026-01-01T00:00:00Z',
    revokedAt: null,
    deletedAt: null,
  } as const;
  const active = { ...created, status: 'active' } as const;
  const revoked = {
    ...created,
    status: 'revoked',
    revokedAt: '2026-01-02T00:00:00.000001Z',
  } as const;
  const deleted = { ...revoked, status: 'deleted', deletedAt: '2026-01-03T00:00:00Z' } as const;
  expect(confirmsEnrollmentStart(created, active)).toBe(true);
  expect(confirmsEnrollmentStart(active, created)).toBe(false);
  expect(confirmsEnrollmentStart(revoked, active)).toBe(false);
  expect(confirmsEnrollmentStart(revoked, deleted)).toBe(true);
  expect(confirmsEnrollmentStart(deleted, revoked)).toBe(false);
  expect(
    confirmsEnrollmentStart(deleted, { ...deleted, deletedAt: '2026-01-03T09:00:00+09:00' }),
  ).toBe(true);
  expect(
    confirmsEnrollmentStart(deleted, { ...deleted, deletedAt: '2026-01-03T00:00:00.000001Z' }),
  ).toBe(false);
  expect(confirmsEnrollmentStart(deleted, { ...deleted, revokedAt: '2026-01-02T00:00:00Z' })).toBe(
    false,
  );
});
