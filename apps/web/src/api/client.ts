import { sameJobIdentity } from '../../../../packages/shared/src/review-selection';
import { fullFormats } from 'ajv-formats/dist/formats.js';
import { isExternalSourceRef } from '../../../../packages/shared/src/source-ref';
import {
  compareNewestFirst,
  recordedPosition,
  sameRecordedInstant,
  type RecordedPosition,
} from '../../../../packages/shared/src/recorded-position';
import { hasValidLocalClock } from '../../../../packages/shared/src/local-clock';
import { consentScopes, jobActivityKinds, jobKinds, jobStatuses } from './types';
import type {
  ApprovedLesson,
  ApprovedLessonPage,
  AuthSettings,
  AuditEventLike,
  ConsentPage,
  ConsentPolicy,
  ReceiptStatus,
  ConsentScope,
  ConsentRecordView,
  EnrollmentView,
  GuardianJobView,
  JobActivityEvent,
} from './types';

// Use the API contract's date-time validator without bundling the schema compiler.
const receiptDateTime = fullFormats['date-time'] as { validate: (value: string) => boolean };
export function isReceiptTime(value: unknown): value is string {
  return typeof value === 'string' && receiptDateTime.validate(value) && hasValidLocalClock(value);
}

export type EnrollmentSelection = Pick<
  EnrollmentView,
  'id' | 'modality' | 'createdAt' | 'revokedAt'
>;

// The order is non-strict. Revocation and deletion can be one operation.
// Compare recorded instants without discarding offsets or fractional seconds.
function precedes(time: string, previous: string) {
  return compareNewestFirst(recordedPosition('', previous), recordedPosition('', time)) < 0;
}

export function enrollmentDatesConflict(
  record: Pick<EnrollmentView, 'createdAt' | 'revokedAt'> &
    Partial<Pick<EnrollmentView, 'deletedAt'>>,
) {
  const times = [record.createdAt, record.revokedAt, record.deletedAt].filter(isReceiptTime);
  return times.some((time, index) => {
    const previous = times[index - 1];
    return previous !== undefined && precedes(time, previous);
  });
}

// Earlier list responses can lack a type or lifecycle dates. Keep removal
// available, but verify every known part of the selection on both reads.
export function matchesEnrollment(selected: EnrollmentSelection, received: EnrollmentView) {
  if (selected.id !== received.id || enrollmentDatesConflict(received)) return false;
  if (
    isReceiptTime(selected.revokedAt) &&
    !matchesConfirmedTime(received.revokedAt, selected.revokedAt)
  )
    return false;
  if (
    ['voice', 'face', 'voice_and_face'].includes(selected.modality) &&
    received.modality !== selected.modality
  )
    return false;
  return (
    !isReceiptTime(selected.createdAt) ||
    matchesConfirmedTime(received.createdAt, selected.createdAt)
  );
}

export function matchesConfirmedTime(value: unknown, confirmed: string | null): boolean {
  return confirmed !== null && isReceiptTime(value) && sameRecordedInstant(value, confirmed);
}

// A newly created enrollment has a complete lifecycle. Keep the more permissive
// historical list reader separate so older rows can still be removed.
function completeLifecycle(item: EnrollmentView) {
  if (!isReceiptTime(item.createdAt) || enrollmentDatesConflict(item)) return false;
  switch (item.status) {
    case 'pending':
    case 'active':
      return item.revokedAt === null && item.deletedAt === null;
    case 'revoked':
      return isReceiptTime(item.revokedAt) && item.deletedAt === null;
    case 'deleted':
      return isReceiptTime(item.revokedAt) && isReceiptTime(item.deletedAt);
    default:
      return false;
  }
}

export function confirmsEnrollmentStart(created: EnrollmentView, linked: EnrollmentView) {
  if (!matchesEnrollment(created, linked) || !completeLifecycle(linked)) return false;
  // Replays can return a later lifecycle state. Do not accept an earlier one on reread.
  if (created.status === 'active' && linked.status === 'pending') return false;
  if (created.status === 'deleted')
    return matchesConfirmedTime(linked.deletedAt, created.deletedAt);
  return true;
}

/** Thrown for any non-2xx response or refused request. `code` mirrors the server `error` field. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;
  constructor(status: number, code: string, body: unknown) {
    super(`${status} ${code}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  baseUrl: string;
  auth: AuthSettings;
  fetch?: FetchLike;
}

export type PreviewResult =
  { available: false; reason: 'not_implemented'; demoJobId?: string } | { available: true };

export interface TransitionResult {
  job: GuardianJobView;
  intendedAudit: AuditEventLike;
  note?: string;
}

export type ReceiptAnchor = { id: string; grantedAt: string; ids: readonly string[] };

export interface ReviewSummary {
  suspended?: true;
  readyToPrepare: number;
  myCancellationOnly: number;
  repeatedApprovalSources: number;
  unlistedApprovals?: number;
  needsReview: number;
  stoppedConversions: number;
  failedConversions?: number;
  pastDecisions: number;
  approved: number;
}

export interface WithdrawalChanges {
  enrollmentsRevoked: number;
  conversionsCancelled: number;
  approvedLessonsHidden?: number;
}

interface ConversionStages {
  queued: number;
  running: number;
  needs_review: number;
}

function validStages(counts: EnrollmentImpact | WithdrawalPreview, baseFields: number) {
  const stages = counts.conversionStages;
  const fields = Object.keys(counts).length;
  if (stages === undefined) return fields === baseFields;
  return (
    fields === baseFields + 1 &&
    !!stages &&
    typeof stages === 'object' &&
    Object.keys(stages).length === 3 &&
    [stages.queued, stages.running, stages.needs_review].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
    stages.queued + stages.running + stages.needs_review === counts.conversions
  );
}

export interface EnrollmentImpact {
  conversionStages?: ConversionStages;
  enrollmentId: string;
  conversions: number;
  approvedLessons: number;
}

function validEnrollmentTypes(counts: WithdrawalPreview) {
  const types = counts.enrollmentTypes;
  if (types === undefined) return true;
  if (!types || typeof types !== 'object' || Object.keys(types).length !== 4) return false;
  const values = [types.voice, types.face, types.voice_and_face, types.unknown];
  return (
    values.every((n) => Number.isSafeInteger(n) && n >= 0) &&
    values.reduce((sum, n) => sum + n, 0) === counts.enrollments
  );
}

export interface WithdrawalPreview {
  enrollmentTypes?: Record<'voice' | 'face' | 'voice_and_face' | 'unknown', number>;
  conversionStages?: ConversionStages;
  receiptId: string;
  enrollments: number;
  conversions: number;
  approvedLessons: number;
}

export interface EnrollmentRemoval {
  at: string;
  conversionsCancelled?: number;
  approvedLessonsHidden?: number;
}

function removalReceipt(at: string, body: unknown): EnrollmentRemoval {
  // Keep the confirmed action and validate the two optional counts independently.
  const counts = body as Partial<Record<'approvedLessonsHidden' | 'conversionsCancelled', unknown>>;
  const receipt: EnrollmentRemoval = { at };
  for (const key of ['approvedLessonsHidden', 'conversionsCancelled'] as const) {
    const count = counts[key];
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)
      receipt[key] = count;
  }
  return receipt;
}

export interface ReviewApiClient {
  previewEnrollmentImpact(id: string): Promise<EnrollmentImpact>;
  previewWithdrawal(id: string): Promise<WithdrawalPreview>;
  reviewSummary(): Promise<ReviewSummary>;
  health(): Promise<{ ok: boolean; service: string }>;
  consentPolicy(): Promise<ConsentPolicy>;
  grantConsent(version: string, scopes: ConsentScope[], key: string): Promise<ConsentRecordView>;
  listReceipts(anchors: readonly ReceiptAnchor[], status?: ReceiptStatus): Promise<ConsentPage>;
  getReceipt(id: string): Promise<ConsentRecordView>;
  receiptDetails(
    id: string,
  ): Promise<{ consent: ConsentRecordView; enrollments: EnrollmentView[] }>;
  activateSample(selected: EnrollmentSelection): Promise<void>;
  deleteLinkedEnrollment(selected: EnrollmentSelection): Promise<EnrollmentRemoval>;
  revokeLinkedEnrollment(selected: EnrollmentSelection): Promise<EnrollmentRemoval>;
  startEnrollment(consentId: string, key: string): Promise<EnrollmentView>;
  withdrawReceipt(
    selected: ConsentRecordView,
  ): Promise<{ consent: ConsentRecordView; changes?: WithdrawalChanges }>;
  listReceiptEnrollments(id: string): Promise<EnrollmentView[]>;
  conversionTargets(): Promise<string[]>;
  findConversionReceipt(
    sourceId: string,
    targetEnrollmentId: string,
    key: string,
    expectedSourceSha256: string,
  ): Promise<string>;
  queueConversion(
    sourceId: string,
    targetEnrollmentId: string,
    key: string,
    expectedSourceSha256: string,
  ): Promise<string>;
  hideApprovedLesson(lesson: ApprovedLesson): Promise<void>;
  listApprovedLessons(): Promise<ApprovedLesson[]>;
  listApprovedLessonsPage(cursor?: string, after?: RecordedPosition): Promise<ApprovedLessonPage>;
  listJobs(): Promise<GuardianJobView[]>;
  listPendingJobsPage(
    cursor?: string,
  ): Promise<{ jobs: GuardianJobView[]; nextCursor: string | null }>;
  getJob(id: string): Promise<GuardianJobView>;
  getJobActivity(id: string): Promise<JobActivityEvent[]>;
  cancelQueuedLesson(job: GuardianJobView): Promise<GuardianJobView>;
  prepareDemoReview(job: GuardianJobView): Promise<void>;
  approveJob(id: string, key: string, reviewedSha256?: string): Promise<TransitionResult>;
  rejectJob(id: string, key: string, reviewedSha256?: string): Promise<TransitionResult>;
  /** Media routes return 501 today; we never fabricate media. */
  getPreview(id: string): Promise<PreviewResult>;
  revokeEnrollment(id: string): Promise<Record<string, unknown>>;
  deleteEnrollment(id: string): Promise<Record<string, unknown>>;
}

function trimBase(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * STUB AUTH: sends x-family-id / x-guardian-id headers, exactly what the
 * server's stub resolver reads. This is not authentication and must be
 * replaced by a real IdP before any real use (docs/auth-tenancy.md).
 */
export function createStubRequest(opts: ClientOptions) {
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => fetch(i, init));
  const base = trimBase(opts.baseUrl);
  const { familyId, guardianId } = opts.auth;

  return async function request(
    method: 'GET' | 'POST',
    path: string,
    {
      key,
      preview = false,
      payload,
      reviewedSha256,
      includeUnlisted = false,
      includeStops = false,
      includeHidden = false,
      includeCancelled = false,
      includeTypes = false,
      includeStages = false,
    }: {
      key?: string;
      preview?: boolean;
      payload?: object;
      reviewedSha256?: string;
      includeUnlisted?: boolean;
      includeStops?: boolean;
      includeHidden?: boolean;
      includeCancelled?: boolean;
      includeTypes?: boolean;
      includeStages?: boolean;
    } = {},
  ) {
    if (!familyId.trim() || !guardianId.trim()) {
      // Fail closed on the client too; the server would answer 401 anyway.
      throw new ApiError(401, 'missing_auth_headers', null);
    }
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          'x-family-id': familyId,
          'x-guardian-id': guardianId,
          ...(includeHidden && { 'X-Include-Hidden-Lessons': '1' }),
          ...(includeTypes && { 'X-Include-Enrollment-Types': '1' }),
          ...(includeStages && { 'X-Include-Conversion-Stages': '1' }),
          ...(includeCancelled && { 'X-Include-Cancelled-Conversions': '1' }),
          ...(includeStops && { 'X-Include-Stop-Counts': '1' }),
          ...(includeUnlisted && { 'X-Include-Unlisted-Approvals': '1' }),
          ...(key && { 'Idempotency-Key': key }),
          ...(reviewedSha256 !== undefined && { 'X-Reviewed-Job-SHA256': reviewedSha256 }),
          ...(payload && { 'Content-Type': 'application/json' }),
        },
        ...(payload && { body: JSON.stringify(payload) }),
        cache: 'no-store',
      });
    } catch {
      throw new ApiError(0, 'network_error', null);
    }
    if (res.ok && preview) {
      await res.body?.cancel();
      return { status: res.status, body: null };
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok && !(preview && res.status === 501)) {
      const code =
        body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
          ? body.error
          : `http_${res.status}`;
      throw new ApiError(res.status, code, body);
    }
    return { status: res.status, body };
  };
}

// The receipt reader validates the household, guardian and distinct scopes.
// Retain only changed fields for the warning, never the entire earlier receipt.
export function consentGrantChanges(receipt: ConsentRecordView, selected: ConsentRecordView) {
  const added = receipt.scopes.filter((scope) => !selected.scopes.includes(scope));
  const removed = selected.scopes.filter((scope) => !receipt.scopes.includes(scope));
  const policy = receipt.policyVersion === selected.policyVersion ? null : selected.policyVersion;
  const grantedAt = sameRecordedInstant(receipt.grantedAt, selected.grantedAt)
    ? null
    : selected.grantedAt;
  if (
    receipt.id === selected.id &&
    policy === null &&
    grantedAt === null &&
    receipt.scopes.length === selected.scopes.length &&
    !added.length &&
    !removed.length
  )
    return null;
  return { added, removed, policy, grantedAt };
}

export function sameConsentGrant(receipt: ConsentRecordView, selected: ConsentRecordView) {
  return consentGrantChanges(receipt, selected) === null;
}

export function createReviewApiClient(opts: ClientOptions): ReviewApiClient {
  const request = createStubRequest(opts);
  const { familyId, guardianId } = opts.auth;

  function validReceipt(receipt: ConsentRecordView | null | undefined): boolean {
    return (
      !!receipt &&
      typeof receipt.id === 'string' &&
      receipt.familyId === familyId &&
      receipt.guardianId === guardianId &&
      receipt.affirmationMethod === 'explicit_ui' &&
      isReceiptTime(receipt.grantedAt) &&
      typeof receipt.policyVersion === 'string' &&
      !!receipt.policyVersion.trim() &&
      (receipt.revokedAt === null ||
        (isReceiptTime(receipt.revokedAt) && !precedes(receipt.revokedAt, receipt.grantedAt))) &&
      Array.isArray(receipt.scopes) &&
      receipt.scopes.length > 0 &&
      new Set(receipt.scopes).size === receipt.scopes.length &&
      receipt.scopes.every((scope) => consentScopes.includes(scope))
    );
  }

  const enc = encodeURIComponent;
  async function conversionReceipt(
    method: 'GET' | 'POST',
    sourceId: string,
    targetEnrollmentId: string,
    key: string,
    expectedSourceSha256: string,
  ) {
    const { status, body } = await request(
      method,
      '/v1/ingest-jobs/' + enc(sourceId) + '/conversions',
      { key, ...(method === 'POST' && { payload: { targetEnrollmentId, expectedSourceSha256 } }) },
    );
    const receipt = body as Record<string, unknown> | null;
    if (
      status !== (method === 'POST' ? 201 : 200) ||
      !receipt ||
      receipt.ingestJobId !== sourceId ||
      receipt.sourceSha256 !== expectedSourceSha256 ||
      receipt.targetEnrollmentId !== targetEnrollmentId ||
      receipt.status !== 'queued' ||
      typeof receipt.jobId !== 'string' ||
      !receipt.jobId.trim()
    )
      throw new ApiError(502, 'invalid_conversion_receipt', null);
    return receipt.jobId;
  }
  const scopedFamilyId = familyId.trim();
  const jobsPath = () => '/v1/families/' + enc(scopedFamilyId) + '/jobs';

  function readJob(
    value: unknown,
    selectedId?: string,
    errorCode = selectedId === undefined ? 'invalid_job_list' : 'invalid_job_details',
  ): GuardianJobView {
    const row = value as Partial<GuardianJobView> | null;
    const hasCatalog = row != null && typeof row === 'object' && 'catalogStatus' in row;
    const hasDecision = row != null && typeof row === 'object' && 'decisionAuditId' in row;
    if (
      row?.familyId !== scopedFamilyId ||
      typeof row.id !== 'string' ||
      !row.id.trim() ||
      (selectedId !== undefined && row.id !== selectedId) ||
      typeof row.requestedByGuardianId !== 'string' ||
      !row.requestedByGuardianId.trim() ||
      !row.kind ||
      !jobKinds.includes(row.kind) ||
      !row.status ||
      !jobStatuses.includes(row.status) ||
      ![row.targetEnrollmentId, row.sourceRef, row.errorCode].every(
        (field) => field === null || typeof field === 'string',
      ) ||
      !isReceiptTime(row.createdAt) ||
      !isReceiptTime(row.updatedAt) ||
      row.previewReady !== (row.status === 'needs_review') ||
      row.media !== 'not_served' ||
      ('approvalSuspended' in row &&
        (row.approvalSuspended !== true || row.status !== 'needs_review')) ||
      ('requesterCancelOnly' in row &&
        (row.requesterCancelOnly !== true ||
          row.kind !== 'convert' ||
          row.status !== 'queued' ||
          'canPrepareDemoReview' in row ||
          !row.targetEnrollmentId?.trim() ||
          !row.sourceRef?.trim())) ||
      ('canPrepareDemoReview' in row &&
        (row.canPrepareDemoReview !== true || row.kind !== 'convert' || row.status !== 'queued')) ||
      (hasDecision &&
        (selectedId === undefined ||
          (row.status !== 'approved' && row.status !== 'rejected') ||
          typeof row.decisionAuditId !== 'string' ||
          !row.decisionAuditId.trim())) ||
      (hasCatalog &&
        (selectedId === undefined ||
          errorCode !== 'invalid_job_details' ||
          row.kind !== 'convert' ||
          row.status !== 'approved' ||
          (row.catalogStatus !== 'listed' && row.catalogStatus !== 'not_listed') ||
          (row.catalogStatus === 'listed' && (!hasDecision || !row.sourceRef?.trim())))) ||
      Object.keys(row).length !==
        12 +
          Number(!!row.canPrepareDemoReview) +
          Number(!!row.requesterCancelOnly) +
          Number(!!row.approvalSuspended) +
          Number(hasDecision) +
          Number(hasCatalog)
    )
      throw new ApiError(502, errorCode, null);
    return row as GuardianJobView;
  }

  async function decideJob(
    id: string,
    decision: 'approve' | 'reject',
    key: string,
    reviewedSha256?: string,
  ): Promise<TransitionResult> {
    const { status, body } = await request('POST', jobsPath() + '/' + enc(id) + '/' + decision, {
      key,
      reviewedSha256,
    });
    const receipt = body as Partial<TransitionResult> | null;
    const code = 'invalid_decision_receipt';
    const job = readJob(receipt?.job, id, code);
    const expected = decision === 'approve' ? 'approved' : 'rejected';
    const audit = receipt?.intendedAudit;
    if (
      status !== 200 ||
      job.status !== expected ||
      !audit ||
      typeof audit.id !== 'string' ||
      !audit.id.trim() ||
      (job.decisionAuditId !== undefined && job.decisionAuditId !== audit.id) ||
      audit.familyId !== scopedFamilyId ||
      audit.actorGuardianId !== guardianId.trim() ||
      audit.kind !== 'review_' + expected ||
      audit.subjectRef !== id ||
      audit.at !== job.updatedAt ||
      audit.metadata?.previousStatus !== 'needs_review' ||
      audit.metadata.newStatus !== expected ||
      (receipt.note !== undefined && typeof receipt.note !== 'string')
    )
      throw new ApiError(502, code, null);
    return { job, intendedAudit: audit, ...(receipt.note !== undefined && { note: receipt.note }) };
  }

  const receiptPageSize = 10;
  const jobPageSize = 25;
  async function readJobs(params?: URLSearchParams) {
    const { status, body } = await request('GET', params ? jobsPath() + '?' + params : jobsPath());
    const list = body as { familyId?: unknown; jobs?: unknown; nextCursor?: unknown } | null;
    if (
      status !== 200 ||
      list?.familyId !== scopedFamilyId ||
      !Array.isArray(list.jobs) ||
      Object.keys(list).length !== (params ? 3 : 2) ||
      (params && list.jobs.length > jobPageSize)
    )
      throw new ApiError(502, 'invalid_job_list', null);

    const ids = new Set<string>();
    const jobs = list.jobs.map((value: unknown) => {
      const row = readJob(value);
      if (
        ids.has(row.id) ||
        (params && (row.status !== 'needs_review' || row.id === params.get('cursor')))
      )
        throw new ApiError(502, 'invalid_job_list', null);
      ids.add(row.id);
      return row;
    });
    const nextCursor = params ? list.nextCursor : null;
    if (
      nextCursor !== null &&
      (typeof nextCursor !== 'string' ||
        jobs.length !== jobPageSize ||
        nextCursor !== jobs.at(-1)?.id)
    )
      throw new ApiError(502, 'invalid_job_list', null);
    return { jobs, nextCursor };
  }

  function readReceipt(body: unknown, id: string) {
    const receipt = (body as { consent?: ConsentRecordView } | null)?.consent;
    if (receipt?.id !== id || !validReceipt(receipt))
      throw new ApiError(502, 'invalid_receipt_details', null);
    return receipt;
  }

  async function getReceipt(id: string) {
    const record = await request('GET', '/v1/consents/' + enc(id));
    if (record.status !== 200) throw new ApiError(502, 'invalid_receipt_details', null);
    return readReceipt(record.body, id);
  }

  async function listReceiptEnrollments(id: string) {
    const result = await request('GET', '/v1/consents/' + enc(id) + '/enrollments');
    const enrollments = (result.body as { enrollments?: EnrollmentView[] } | null)?.enrollments;
    if (
      result.status !== 200 ||
      !Array.isArray(enrollments) ||
      !enrollments.every(
        (item) =>
          item &&
          typeof item.id === 'string' &&
          item.id.trim() &&
          ['pending', 'active', 'revoked', 'deleted'].includes(item.status) &&
          (item.status === 'deleted' ? isReceiptTime(item.deletedAt) : item.deletedAt == null),
      ) ||
      new Set(enrollments.map((item) => item.id)).size !== enrollments.length
    )
      throw new ApiError(502, 'invalid_receipt_details', null);
    return enrollments;
  }

  const approvedLessonPageSize = 25;
  async function readApprovedLessons(
    params?: URLSearchParams,
    after?: RecordedPosition,
  ): Promise<ApprovedLessonPage> {
    const path = '/v1/families/' + enc(familyId.trim()) + '/approved-lessons';
    const { status, body } = await request('GET', params ? path + '?' + params : path);
    const catalog = body as {
      familyId?: unknown;
      media?: unknown;
      lessons?: unknown;
      nextCursor?: unknown;
    } | null;
    if (
      status !== 200 ||
      catalog?.familyId !== familyId.trim() ||
      catalog.media !== 'not_served' ||
      !Array.isArray(catalog.lessons) ||
      Object.keys(catalog).length !== (params ? 4 : 3)
    )
      throw new ApiError(502, 'invalid_approved_lessons', null);
    const nextCursor = params ? catalog.nextCursor : null;
    if (
      (params && catalog.lessons.length > approvedLessonPageSize) ||
      (nextCursor !== null &&
        (typeof nextCursor !== 'string' ||
          !nextCursor.trim() ||
          nextCursor === params?.get('cursor') ||
          catalog.lessons.length !== approvedLessonPageSize))
    )
      throw new ApiError(502, 'invalid_approved_lessons', null);
    const ids = new Set<string>();
    let previous = after;
    const lessons = catalog.lessons.map((value: unknown) => {
      const row = value as Partial<ApprovedLesson> | null;
      if (
        typeof row?.jobId !== 'string' ||
        !row.jobId.trim() ||
        ids.has(row.jobId) ||
        typeof row.sourceRef !== 'string' ||
        !isExternalSourceRef(row.sourceRef) ||
        !isReceiptTime(row.approvedAt) ||
        Object.keys(row).length !== 3
      )
        throw new ApiError(502, 'invalid_approved_lessons', null);
      const position = recordedPosition(row.jobId, row.approvedAt);
      if (previous && compareNewestFirst(previous, position) >= 0)
        throw new ApiError(502, 'invalid_approved_lessons', null);
      previous = position;
      ids.add(row.jobId);
      return { jobId: row.jobId, sourceRef: row.sourceRef, approvedAt: row.approvedAt };
    });
    return { lessons, nextCursor };
  }

  return {
    async reviewSummary() {
      const { status, body } = await request(
        'GET',
        '/v1/families/' + enc(scopedFamilyId) + '/review-summary',
        { includeUnlisted: true, includeStops: true },
      );
      const summary = body as (ReviewSummary & { familyId: string; media: string }) | null;
      if (
        status !== 200 ||
        summary?.familyId !== scopedFamilyId ||
        summary.media !== 'not_served' ||
        Object.keys(summary).length !==
          (summary.suspended === true ? 8 : 7) +
            Number('myCancellationOnly' in summary) +
            Number('unlistedApprovals' in summary) +
            Number('failedConversions' in summary) +
            Number('repeatedApprovalSources' in summary) ||
        ('failedConversions' in summary &&
          (typeof summary.failedConversions !== 'number' ||
            !Number.isSafeInteger(summary.failedConversions) ||
            summary.failedConversions < 0 ||
            summary.failedConversions > summary.stoppedConversions)) ||
        ('unlistedApprovals' in summary &&
          (typeof summary.unlistedApprovals !== 'number' ||
            !Number.isSafeInteger(summary.unlistedApprovals) ||
            summary.unlistedApprovals < 0 ||
            summary.unlistedApprovals > summary.pastDecisions - summary.approved)) ||
        ('repeatedApprovalSources' in summary &&
          (!Number.isSafeInteger(summary.repeatedApprovalSources) ||
            summary.repeatedApprovalSources < 1 ||
            summary.repeatedApprovalSources > Math.floor(summary.approved / 2))) ||
        ('myCancellationOnly' in summary &&
          (!Number.isSafeInteger(summary.myCancellationOnly) || summary.myCancellationOnly < 1)) ||
        ('suspended' in summary &&
          (summary.suspended !== true || summary.approved !== 0 || summary.readyToPrepare !== 0)) ||
        ![
          summary.readyToPrepare,
          summary.needsReview,
          summary.stoppedConversions,
          summary.pastDecisions,
          summary.approved,
        ].every((count) => Number.isSafeInteger(count) && count >= 0) ||
        summary.approved > summary.pastDecisions
      )
        throw new ApiError(502, 'invalid_review_summary', null);
      const { readyToPrepare, needsReview, stoppedConversions, pastDecisions, approved } = summary;
      return {
        readyToPrepare,
        myCancellationOnly: summary.myCancellationOnly ?? 0,
        repeatedApprovalSources: summary.repeatedApprovalSources ?? 0,
        // Older summaries cannot distinguish rejections from missing approvals in a gap.
        ...(pastDecisions === approved
          ? { unlistedApprovals: 0 }
          : summary.unlistedApprovals !== undefined && {
              unlistedApprovals: summary.unlistedApprovals,
            }),
        needsReview,
        stoppedConversions,
        ...(summary.failedConversions !== undefined && {
          failedConversions: summary.failedConversions,
        }),
        pastDecisions,
        approved,
        ...(summary.suspended && { suspended: true as const }),
      };
    },
    async health() {
      const r = await request('GET', '/health');
      return r.body as { ok: boolean; service: string };
    },
    async consentPolicy() {
      const { status, body } = await request('GET', '/v1/consent-policy');
      const policy = body as ConsentPolicy | null;
      if (
        status !== 200 ||
        policy?.synthetic !== true ||
        typeof policy.version !== 'string' ||
        !policy.version.trim() ||
        !policy.scopes ||
        typeof policy.scopes !== 'object' ||
        Array.isArray(policy.scopes) ||
        Object.keys(policy.scopes).length !== consentScopes.length ||
        !consentScopes.every(
          (scope) => typeof policy.scopes[scope] === 'string' && policy.scopes[scope].trim(),
        )
      )
        throw new ApiError(502, 'invalid_consent_policy', null);
      return policy;
    },
    async grantConsent(version, scopes, key) {
      if (
        !key.trim() ||
        !version.trim() ||
        !scopes.length ||
        new Set(scopes).size !== scopes.length ||
        !scopes.every((scope) => consentScopes.includes(scope))
      )
        throw new ApiError(400, 'invalid_grant', null);
      const { status, body } = await request('POST', '/v1/consents', {
        key,
        payload: { policyVersion: version, affirmed: true, scopes },
      });
      const receipt = (body as { consent?: ConsentRecordView } | null)?.consent;
      if (
        (status !== 200 && status !== 201) ||
        !receipt ||
        !validReceipt(receipt) ||
        // A replay may return a since-withdrawn grant. Creation cannot.
        (status === 201 && receipt.revokedAt !== null) ||
        !receipt.id.trim() ||
        receipt.policyVersion !== version ||
        receipt.scopes.length !== scopes.length ||
        !scopes.every((scope) => receipt.scopes.includes(scope))
      )
        throw new ApiError(502, 'invalid_grant_receipt', null);
      return receipt;
    },
    async listReceipts(anchors, status) {
      const last = anchors.at(-1);
      const cursor = last?.id ?? null;
      const params = new URLSearchParams({ limit: String(receiptPageSize) });
      if (status) params.set('status', status);
      if (cursor !== null) params.set('cursor', cursor);
      const r = await request('GET', '/v1/consents?' + params.toString());
      const page = r.body as ConsentPage | null;
      if (
        r.status !== 200 ||
        !Array.isArray(page?.consents) ||
        page.consents.length > receiptPageSize
      )
        throw new ApiError(502, 'invalid_receipt_list', null);

      const ids = new Set(anchors.flatMap((anchor) => anchor.ids));
      let previous = last && recordedPosition(last.id, last.grantedAt);
      for (const row of page.consents) {
        if (
          !validReceipt(row) ||
          !row.id.trim() ||
          ids.has(row.id) ||
          (status && (row.revokedAt === null) !== (status === 'active'))
        )
          throw new ApiError(502, 'invalid_receipt_list', null);
        const position = recordedPosition(row.id, row.grantedAt);
        if (previous && compareNewestFirst(previous, position) >= 0)
          throw new ApiError(502, 'invalid_receipt_list', null);
        previous = position;
        ids.add(row.id);
      }
      if (
        page.nextCursor !== null &&
        (typeof page.nextCursor !== 'string' || page.nextCursor !== page.consents.at(-1)?.id)
      )
        throw new ApiError(502, 'invalid_receipt_list', null);
      return page;
    },
    getReceipt,
    listReceiptEnrollments,
    async receiptDetails(id) {
      const [consent, enrollments] = await Promise.all([
        getReceipt(id),
        listReceiptEnrollments(id),
      ]);
      return { consent, enrollments };
    },
    async startEnrollment(consentId, key) {
      if (!consentId.trim() || !key.trim())
        throw new ApiError(400, 'invalid_enrollment_request', null);
      const { status, body } = await request(
        'POST',
        '/v1/consents/' + enc(consentId) + '/enrollments',
        { key },
      );
      const item = (body as { enrollment?: EnrollmentView } | null)?.enrollment;
      if (
        !item ||
        typeof item.id !== 'string' ||
        !item.id.trim() ||
        item.modality !== 'voice_and_face' ||
        !completeLifecycle(item) ||
        !(status === 200 || (status === 201 && item.status === 'pending'))
      )
        throw new ApiError(502, 'invalid_enrollment_receipt', null);
      return item;
    },
    async activateSample(selected) {
      const { id } = selected;
      const { status, body } = await request(
        'POST',
        '/v1/enrollments/' + enc(id) + '/activate-sample',
      );
      const item = (body as { enrollment?: EnrollmentView } | null)?.enrollment;
      if (
        status !== 200 ||
        !item ||
        !matchesEnrollment(selected, item) ||
        item.modality !== selected.modality ||
        item.status !== 'active' ||
        !isReceiptTime(item.createdAt) ||
        item.revokedAt !== null ||
        item.deletedAt !== null
      )
        throw new ApiError(502, 'invalid_activation_receipt', null);
    },
    async deleteLinkedEnrollment(selected) {
      const { id } = selected;
      const { status, body } = await request('POST', '/v1/enrollments/' + enc(id) + '/delete', {
        includeHidden: true,
        includeCancelled: true,
      });
      const item = (body as { enrollment?: EnrollmentView } | null)?.enrollment;
      if (
        status !== 200 ||
        !item ||
        !matchesEnrollment(selected, item) ||
        item.status !== 'deleted' ||
        !isReceiptTime(item.deletedAt)
      )
        throw new ApiError(502, 'invalid_deletion_receipt', null);
      return removalReceipt(item.deletedAt, body);
    },
    async revokeLinkedEnrollment(selected) {
      const { id } = selected;
      const { status, body } = await request('POST', '/v1/enrollments/' + enc(id) + '/revoke', {
        includeHidden: true,
        includeCancelled: true,
      });
      const item = (body as { enrollment?: EnrollmentView } | null)?.enrollment;
      if (
        status !== 200 ||
        !item ||
        !matchesEnrollment(selected, item) ||
        item.status !== 'revoked' ||
        !isReceiptTime(item.revokedAt) ||
        item.deletedAt !== null
      )
        throw new ApiError(502, 'invalid_revocation_receipt', null);
      return removalReceipt(item.revokedAt, body);
    },
    async previewEnrollmentImpact(id) {
      const { status, body } = await request('GET', '/v1/enrollments/' + enc(id) + '/impact', {
        includeStages: true,
      });
      const counts = body as EnrollmentImpact | null;
      if (
        status !== 200 ||
        !counts ||
        counts.enrollmentId !== id ||
        !validStages(counts, 3) ||
        ![counts.conversions, counts.approvedLessons].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        )
      )
        throw new ApiError(502, 'invalid_enrollment_impact', null);
      return counts;
    },
    async previewWithdrawal(id) {
      const { status, body } = await request(
        'GET',
        '/v1/consents/' + enc(id) + '/withdrawal-preview',
        { includeStages: true, includeTypes: true },
      );
      const counts = body as WithdrawalPreview | null;
      if (
        status !== 200 ||
        !counts ||
        counts.receiptId !== id ||
        !validStages(counts, counts.enrollmentTypes === undefined ? 4 : 5) ||
        !validEnrollmentTypes(counts) ||
        ![counts.enrollments, counts.conversions, counts.approvedLessons].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        )
      )
        throw new ApiError(502, 'invalid_withdrawal_preview', null);
      return counts;
    },
    async withdrawReceipt(selected) {
      const { id } = selected;
      const record = await request('POST', '/v1/consents/' + enc(id) + '/revoke?include=changes', {
        includeHidden: true,
      });
      if (record.status !== 200) throw new ApiError(502, 'invalid_withdrawal_receipt', null);
      const receipt = readReceipt(record.body, id);
      if (receipt.revokedAt === null || !sameConsentGrant(receipt, selected))
        throw new ApiError(502, 'invalid_withdrawal_receipt', null);
      // A confirmed receipt is authoritative even if the optional counts are unavailable.
      const changes = (record.body as { changes?: WithdrawalChanges }).changes;
      if (
        changes &&
        typeof changes === 'object' &&
        Object.keys(changes).length === 2 + Number('approvedLessonsHidden' in changes) &&
        [
          changes.enrollmentsRevoked,
          changes.conversionsCancelled,
          changes.approvedLessonsHidden === undefined ? 0 : changes.approvedLessonsHidden,
        ].every((n) => Number.isSafeInteger(n) && n >= 0)
      )
        return { consent: receipt, changes };
      return { consent: receipt };
    },
    async conversionTargets() {
      const { status, body } = await request('GET', '/v1/conversion-targets');
      const scoped = body as {
        familyId?: unknown;
        guardianId?: unknown;
        enrollmentIds?: unknown;
      } | null;
      const ids = scoped?.enrollmentIds;
      if (
        status !== 200 ||
        scoped?.familyId !== scopedFamilyId ||
        scoped.guardianId !== guardianId.trim() ||
        Object.keys(scoped).length !== 3 ||
        !Array.isArray(ids) ||
        !ids.every(
          (id: unknown) =>
            typeof id === 'string' &&
            id === id.trim() &&
            !/[\r\n]/.test(id) &&
            /[^\p{Z}\p{Cc}\p{Cf}]/u.test(id),
        ) ||
        new Set(ids).size !== ids.length
      )
        throw new ApiError(502, 'invalid_enrollment_receipt', null);
      return ids as string[];
    },
    queueConversion(sourceId, targetEnrollmentId, key, expectedSourceSha256) {
      return conversionReceipt('POST', sourceId, targetEnrollmentId, key, expectedSourceSha256);
    },
    findConversionReceipt(sourceId, targetEnrollmentId, key, expectedSourceSha256) {
      return conversionReceipt('GET', sourceId, targetEnrollmentId, key, expectedSourceSha256);
    },
    async hideApprovedLesson({ jobId, sourceRef, approvedAt }) {
      const { status, body } = await request(
        'POST',
        '/v1/families/' + enc(familyId.trim()) + '/approved-lessons/hide',
        { payload: { jobId, sourceRef, approvedAt } },
      );
      const receipt = body as {
        familyId?: unknown;
        jobId?: unknown;
        approvedAt?: unknown;
        catalogStatus?: unknown;
      } | null;
      if (
        status !== 200 ||
        receipt?.familyId !== familyId.trim() ||
        receipt.jobId !== jobId ||
        receipt.approvedAt !== approvedAt ||
        receipt.catalogStatus !== 'not_listed' ||
        Object.keys(receipt).length !== 4
      )
        throw new ApiError(502, 'invalid_catalog_removal', null);
    },
    async listApprovedLessons() {
      return (await readApprovedLessons()).lessons;
    },
    async listApprovedLessonsPage(cursor, after) {
      const params = new URLSearchParams({ limit: String(approvedLessonPageSize) });
      if (cursor !== undefined) params.set('cursor', cursor);
      return readApprovedLessons(params, after);
    },
    async listJobs() {
      return (await readJobs()).jobs;
    },
    async listPendingJobsPage(cursor) {
      const params = new URLSearchParams({ status: 'needs_review', limit: String(jobPageSize) });
      if (cursor !== undefined) params.set('cursor', cursor);
      return readJobs(params);
    },
    async getJob(id) {
      const { status, body } = await request('GET', jobsPath() + '/' + enc(id));
      if (status !== 200) throw new ApiError(502, 'invalid_job_details', null);
      return readJob(body, id);
    },
    async getJobActivity(id) {
      const { status, body } = await request('GET', jobsPath() + '/' + enc(id) + '/activity');
      const receipt = body as { familyId?: unknown; jobId?: unknown; events?: unknown } | null;
      if (
        status !== 200 ||
        receipt?.familyId !== familyId.trim() ||
        receipt.jobId !== id ||
        !Array.isArray(receipt.events) ||
        Object.keys(receipt).length !== 3
      )
        throw new ApiError(502, 'invalid_job_activity', null);

      return receipt.events.map((value: unknown) => {
        const event = value as Partial<JobActivityEvent> | null;
        if (
          typeof event?.id !== 'string' ||
          !event.id.trim() ||
          !event.kind ||
          !jobActivityKinds.includes(event.kind) ||
          !isReceiptTime(event.at) ||
          Object.keys(event).length !== 3
        )
          throw new ApiError(502, 'invalid_job_activity', null);
        return { id: event.id, kind: event.kind, at: event.at };
      });
    },
    async cancelQueuedLesson(selected) {
      const code = 'invalid_cancellation_receipt';
      if (
        selected.requestedByGuardianId !== guardianId.trim() ||
        selected.status !== 'queued' ||
        selected.kind !== 'convert' ||
        (!selected.canPrepareDemoReview && !selected.requesterCancelOnly)
      )
        throw new ApiError(409, 'illegal_job_status', null);
      const { status, body } = await request(
        'POST',
        '/families/' + enc(familyId.trim()) + '/jobs/' + enc(selected.id) + '/cancel',
      );
      const job = readJob((body as { job?: unknown } | null)?.job, selected.id, code);
      if (
        status !== 200 ||
        Object.keys(body as object).length !== 1 ||
        job.kind !== 'convert' ||
        job.status !== 'cancelled' ||
        job.errorCode !== 'requester_cancelled' ||
        !sameJobIdentity(selected, job)
      )
        throw new ApiError(502, code, null);
      return job;
    },
    async prepareDemoReview(selected) {
      if (selected.requesterCancelOnly) throw new ApiError(409, 'illegal_job_status', null);
      const { status, body } = await request(
        'POST',
        '/families/' + enc(familyId.trim()) + '/jobs/' + enc(selected.id) + '/prepare-demo-review',
      );
      const code = 'invalid_preparation_receipt';
      const job = readJob((body as { job?: unknown } | null)?.job, selected.id, code);
      if (
        status !== 200 ||
        job.kind !== 'convert' ||
        job.status !== 'needs_review' ||
        !sameJobIdentity(selected, job)
      )
        throw new ApiError(502, code, null);
    },
    approveJob(id, key, reviewedSha256) {
      return decideJob(id, 'approve', key, reviewedSha256);
    },
    rejectJob(id, key, reviewedSha256) {
      return decideJob(id, 'reject', key, reviewedSha256);
    },
    async getPreview(id) {
      const r = await request('GET', jobsPath() + '/' + enc(id) + '/preview', { preview: true });
      if (r.status !== 501) return { available: true };
      const stub = r.body as { error?: string; media?: string; jobId?: string } | null;
      const matched =
        stub?.error === 'not_implemented' && stub.media === 'not_served' && stub.jobId === id;
      return { available: false, reason: 'not_implemented', ...(matched && { demoJobId: id }) };
    },
    async revokeEnrollment(id) {
      const r = await request('POST', `/enrollments/${enc(id)}/revoke`);
      return r.body as Record<string, unknown>;
    },
    async deleteEnrollment(id) {
      const r = await request('POST', `/enrollments/${enc(id)}/delete`);
      return r.body as Record<string, unknown>;
    },
  };
}
