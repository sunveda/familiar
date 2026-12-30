/**
 * Placeholder HTTP server. Does not serve video, embeddings, or secrets.
 *
 * `node --experimental-strip-types` is Node 22+; CI typechecks and unit-tests
 * this package. Tenancy uses the shared stub (mode: stub). Production auth is
 * blocked — not an IdP/OIDC/JWT verifier. Family isolation: assertSameFamily.
 */

import { createHash } from 'node:crypto';
import { reviewSelection } from '../../../packages/shared/src/review-selection';
import { isPastDecision, isStoppedConversion } from '../../../packages/shared/src/review-history';
import guardianContract from '../../../api/openapi.json';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import {
  JOB_STATUSES,
  convertJobMayRun,
  assertSameFamily,
  httpStatusForAuthError,
  resolveAuthContextFromHeaders,
  type AuthContext,
} from '../../../packages/shared/src/index';

import {
  approveJob,
  deleteEnrollmentInStore,
  getFamilyJob,
  listFamilyJobs,
  toJobView,
  mediaNotServedBody,
  rejectJob,
  measureHiddenLessons,
  previewConsentWithdrawal,
  previewEnrollmentImpact,
  revokeConsentInStore,
  revokeEnrollmentInStore,
} from './flow';
import { requestResourceId } from './request-id';
import { queueStagedSource, type IngestLookup } from './queue-staged-source';
import {
  cancelQueuedLesson,
  conversionProfile,
  createReviewPreparation,
} from './prepare-demo-review';
import { jobActivity } from './job-activity';
import { readJsonBody } from './json-body';
import { eligibleLessons, hideApprovedLesson, readApprovedLessons } from './approved-lessons';
import { consentHistory } from './consent-history';
import { demoConsentPolicy, grantFromRequest } from './grant';
import { activateSyntheticEnrollment } from './synthetic-activation';
import { enrollmentView, startEnrollment } from './start-enrollment';
import { createMemoryStore, type ReviewStore } from './store';

const port = Number(process.env.REVIEW_API_PORT ?? 3000);

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function pathname(url: string): string {
  const q = url.indexOf('?');
  return q === -1 ? url : (url.slice(0, q) ?? url);
}

function nowIso(): string {
  return new Date().toISOString();
}

function statusForFlowError(code: string): number {
  switch (code) {
    case 'not_found':
      return 404;
    case 'artifact_cleanup_failed':
      return 503;
    case 'family_suspended':
    case 'convert_refused':
    case 'wrong_family':
      return 403;
    case 'missing_guardian':
    case 'missing_family':
      return 401;
    case 'illegal_job_status':
    case 'illegal_transition':
    case 'already_deleted':
      return 409;
    default:
      return 400;
  }
}

function requireStubAuth(req: IncomingMessage, res: ServerResponse): AuthContext | null {
  // Claimed headers only. No JWT/OIDC verification (production auth is blocked).
  const result = resolveAuthContextFromHeaders(req.headers);
  if (!result.ok) {
    json(res, httpStatusForAuthError(result.errorCode), {
      error: result.errorCode,
    });
    return null;
  }
  return result.context;
}

function refuseWrongFamily(res: ServerResponse, extra: Record<string, string>): boolean {
  json(res, 403, { error: 'wrong_family', ...extra });
  return true;
}

function sendGuardianEnrollments(
  res: ServerResponse,
  store: ReviewStore,
  ctx: AuthContext,
  consentId?: string,
): void {
  res.setHeader('Cache-Control', 'private, no-store');
  const enrollments = store
    .listGuardianEnrollments(ctx.familyId, ctx.guardianId)
    .filter((enrollment) => consentId === undefined || enrollment.consentRecordId === consentId)
    .map(enrollmentView);
  json(res, 200, { enrollments });
}

// Both routes share the same in-memory receipts so a retry across a client
// upgrade cannot create a second decision or audit event.
function sendDecision(
  req: IncomingMessage,
  res: ServerResponse,
  store: ReviewStore,
  ctx: AuthContext,
  jobId: string,
  decision: 'approve' | 'reject',
  route: 'legacy' | 'family',
): void {
  const keys = req.headersDistinct['idempotency-key'];
  const versioned = route === 'family';
  const fail = (status: number, error: string) =>
    json(res, status, versioned ? { error } : { error, jobId });
  if (decision === 'approve' && store.isFamilySuspended(ctx.familyId))
    return fail(403, 'family_suspended');
  let receiptKey: string | undefined;
  const selections = req.headersDistinct['x-reviewed-job-sha256'];
  const expected = selections?.[0];
  let reviewedSha256: string | undefined;
  if (versioned || keys !== undefined || selections !== undefined) {
    // Verify access to the requested job even when returning an earlier decision.
    const current = store.getJob(jobId);
    if (!current) return fail(404, 'not_found');
    if (current.familyId !== ctx.familyId)
      return versioned ? fail(404, 'not_found') : fail(403, 'wrong_family');
    const key = keys?.[0];
    if (keys?.length !== 1 || !key || key.length > 128) return fail(400, 'invalid_idempotency_key');
    if (selections && (selections.length !== 1 || !expected || !/^[a-f0-9]{64}$/.test(expected)))
      return fail(400, 'invalid_review_selection');
    reviewedSha256 = createHash('sha256').update(reviewSelection(current)).digest('hex');
    receiptKey = JSON.stringify([ctx.familyId, ctx.guardianId, key]);
  }
  const prior = receiptKey ? store.reviewReceipts.get(receiptKey) : undefined;
  if (
    prior &&
    (prior.job.id !== jobId ||
      prior.decision !== decision ||
      (expected && prior.reviewedSha256 !== expected))
  ) {
    fail(409, 'idempotency_conflict');
    return;
  }

  let receipt = prior;
  if (!receipt) {
    if (expected && reviewedSha256 !== expected) return fail(409, 'review_selection_changed');
    const decide = decision === 'approve' ? approveJob : rejectJob;
    const result = decide(store, jobId, nowIso(), ctx.guardianId, ctx.familyId);
    if (!result.ok) {
      fail(statusForFlowError(result.errorCode), result.errorCode);
      return;
    }
    receipt = { decision, reviewedSha256, ...result.value };
    if (receiptKey) store.reviewReceipts.set(receiptKey, receipt);
  }
  json(res, 200, {
    job: receipt.job,
    intendedAudit: receipt.intendedAudit,
    ...(decision === 'approve'
      ? { note: 'Kids must not see output until status is approved.' }
      : {}),
  });
}

export function createRouter(
  store: ReviewStore,
  lookupIngest?: IngestLookup,
): (req: IncomingMessage, res: ServerResponse) => void {
  const prepareDemoReview = createReviewPreparation(store);
  return function router(req: IncomingMessage, res: ServerResponse): void {
    const url = pathname(req.url ?? '/');
    const method = req.method ?? 'GET';

    if (method === 'GET' && url === '/health') {
      json(res, 200, { ok: true, service: 'review-api', ml: false, media: 'not_served' });
      return;
    }

    if (method === 'GET' && url === '/v1/openapi.json') {
      json(res, 200, guardianContract);
      return;
    }

    const familyRead =
      method === 'GET' &&
      /^\/v1\/families\/([^/]+)\/(?:approved-lessons|jobs\/([^/]+)(?:\/(activity|preview))?|(?<summary>review-summary))\/?$/.exec(
        url,
      );
    const queueRead = method === 'GET' ? /^\/v1\/(families)\/([^/]+)\/(jobs)\/?$/.exec(url) : null;
    const decision =
      method === 'POST' &&
      /^\/v1\/families\/([^/]+)\/jobs\/([^/]+)\/(approve|reject)\/?$/.exec(url);
    const hide =
      method === 'POST' && /^\/v1\/families\/([^/]+)\/approved-lessons\/hide\/?$/.exec(url);
    const targets =
      method === 'GET' && (url === '/v1/conversion-targets' || url === '/v1/conversion-targets/');
    if (targets || familyRead || queueRead || decision || hide)
      res.setHeader('Cache-Control', 'private, no-store');
    const ctx = requireStubAuth(req, res);
    if (!ctx) {
      return;
    }

    if (targets) {
      // Only suggest the requester's own IDs. Queueing independently checks an
      // explicit choice, which may also belong to another parent in this family.
      const { familyId, guardianId } = ctx;
      const enrollmentIds: string[] = [];
      if (store.isFamilySuspended(familyId)) {
        json(res, 200, { familyId, guardianId, enrollmentIds });
        return;
      }
      for (const { id } of store.listGuardianEnrollments(familyId, guardianId)) {
        // A trimmed ID would select a different enrollment on submission.
        if (typeof id !== 'string' || !id || id !== id.trim() || /[\r\n]/.test(id)) continue;
        const { enrollment, consent } = conversionProfile(store, id);
        if (enrollment?.guardianId !== guardianId || !consent) continue;
        const target = {
          kind: 'convert' as const,
          familyId,
          requestedByGuardianId: guardianId,
          targetEnrollmentId: id,
        };
        if (convertJobMayRun(target, enrollment, consent)) enrollmentIds.push(id);
      }
      json(res, 200, { familyId, guardianId, enrollmentIds });
      return;
    }

    const familyRoute = familyRead || decision || hide;
    if (familyRoute) {
      let familyId: string;
      let jobId: string | undefined;
      try {
        familyId = decodeURIComponent(familyRoute[1]!);
        if (familyRoute[2] !== undefined) jobId = decodeURIComponent(familyRoute[2]);
      } catch {
        json(res, 400, { error: 'invalid_resource_id' });
        return;
      }
      if (!assertSameFamily(ctx, familyId).ok) {
        json(res, 403, { error: 'wrong_family' });
        return;
      }
      if (hide) {
        if (
          new URLSearchParams(req.url?.slice(url.length)).size ||
          req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
        ) {
          json(res, 400, { error: 'invalid_lesson_selection' });
          return;
        }
        void readJsonBody(req)
          .then(
            (value) => {
              const result = hideApprovedLesson(store, familyId, ctx.guardianId, value);
              json(res, result.status, result.body);
            },
            () => json(res, 400, { error: 'invalid_lesson_selection' }),
          )
          .catch(() => json(res, 503, { error: 'catalog_unavailable' }));
        return;
      }
      if (decision) {
        if (new URLSearchParams(req.url?.slice(url.length)).size) {
          json(res, 400, { error: 'invalid_decision_query' });
          return;
        }
        const action = decision[3] === 'approve' ? 'approve' : 'reject';
        // Do not act on the headers alone. Wait for the entire empty request,
        // including when the caller uses chunked transfer encoding.
        req.once('data', () => json(res, 400, { error: 'unexpected_body' }));
        req.once('end', () => {
          if (!res.writableEnded) sendDecision(req, res, store, ctx, jobId!, action, 'family');
        });
        return;
      }
      if (familyRoute.groups?.summary) {
        if (new URLSearchParams(req.url?.slice(url.length)).size) {
          json(res, 400, { error: 'invalid_summary_query' });
          return;
        }
        // Older clients reject unknown keys. Keep the prior shape unless explicitly requested.
        const includeUnlisted = req.headers['x-include-unlisted-approvals'] === '1';
        const includeStops = req.headers['x-include-stop-counts'] === '1';
        res.setHeader('Vary', 'X-Include-Unlisted-Approvals, X-Include-Stop-Counts');
        let readyToPrepare = 0;
        let myCancellationOnly = 0;
        let needsReview = 0;
        let stoppedConversions = 0;
        let failedConversions = 0;
        let pastDecisions = 0;
        let historicalApprovals = 0;
        for (const job of store.listJobs(ctx.familyId)) {
          if (isPastDecision(job)) pastDecisions++;
          if (job.status === 'approved') historicalApprovals++;
          if (isStoppedConversion(job)) {
            stoppedConversions++;
            if (job.status === 'failed') failedConversions++;
          }
          if (job.status === 'needs_review') needsReview++;
          if (job.status === 'queued') {
            const view = toJobView(job, store);
            if (view.canPrepareDemoReview) readyToPrepare++;
            else if (view.requesterCancelOnly && job.requestedByGuardianId === ctx.guardianId)
              myCancellationOnly++;
          }
        }
        const eligible = eligibleLessons(store, ctx.familyId);
        const bySource = new Map<string, number>();
        let repeatedApprovalSources = 0;
        for (const { sourceRef } of eligible.values()) {
          const count = (bySource.get(sourceRef) ?? 0) + 1;
          bySource.set(sourceRef, count);
          if (count === 2) repeatedApprovalSources++;
        }
        json(res, 200, {
          familyId: ctx.familyId,
          ...(store.isFamilySuspended(ctx.familyId) && { suspended: true }),
          readyToPrepare,
          ...(myCancellationOnly > 0 && { myCancellationOnly }),
          needsReview,
          stoppedConversions,
          ...(includeStops && { failedConversions }),
          pastDecisions,
          approved: eligible.size,
          ...(includeUnlisted &&
            pastDecisions > eligible.size && {
              unlistedApprovals: historicalApprovals - eligible.size,
            }),
          ...(repeatedApprovalSources > 0 && { repeatedApprovalSources }),
          media: 'not_served',
        });
        return;
      }
      if (jobId !== undefined && familyRoute[3] !== 'activity') {
        const detail = getFamilyJob(store, jobId, ctx.familyId);
        if (!detail.ok) json(res, 404, { error: 'not_found' });
        else if (familyRoute[3] === 'preview') json(res, 501, { ...mediaNotServedBody, jobId });
        else json(res, 200, detail.value);
        return;
      }
      const result =
        jobId === undefined
          ? readApprovedLessons(
              store,
              ctx.familyId,
              new URLSearchParams(req.url?.slice(url.length)),
            )
          : jobActivity(store, ctx.familyId, jobId);
      json(res, result.status, result.body);
      return;
    }

    if (method === 'GET' && (url === '/consent-policy' || url === '/v1/consent-policy')) {
      json(res, 200, demoConsentPolicy);
      return;
    }

    if (method === 'GET' && (url === '/consents' || url === '/v1/consents')) {
      res.setHeader('Cache-Control', 'private, no-store');
      const result = consentHistory(store, ctx, new URLSearchParams(req.url?.slice(url.length)));
      json(res, result.status, result.body);
      return;
    }

    if (method === 'POST' && (url === '/consents' || url === '/v1/consents')) {
      res.setHeader('Cache-Control', 'private, no-store');
      if (url === '/v1/consents' && !req.headers['idempotency-key']) {
        json(res, 400, { error: 'invalid_idempotency_key' });
        return;
      }
      void grantFromRequest(req, ctx, store).then(
        ({ status, body }) => json(res, status, body),
        () => json(res, 500, { error: 'grant_not_recorded' }),
      );
      return;
    }

    if (method === 'GET' && (url === '/v1/enrollments' || url === '/v1/enrollments/')) {
      sendGuardianEnrollments(res, store, ctx);
      return;
    }

    const prepare = /^\/families\/([^/]+)\/jobs\/([^/]+)\/(prepare-demo-review|cancel)\/?$/.exec(
      url,
    );
    if (method === 'POST' && prepare) {
      res.setHeader('Cache-Control', 'private, no-store');
      let familyId: string;
      let jobId: string;
      try {
        familyId = decodeURIComponent(prepare[1]!);
        jobId = decodeURIComponent(prepare[2]!);
      } catch {
        json(res, 400, { error: 'invalid_resource_id' });
        return;
      }
      if (!assertSameFamily(ctx, familyId).ok) {
        json(res, 403, { error: 'wrong_family' });
        return;
      }
      req.once('data', () => json(res, 400, { error: 'unexpected_body' }));
      req.once('end', () => {
        if (res.writableEnded) return;
        if (prepare[3] === 'cancel') {
          if (new URLSearchParams(req.url?.slice(url.length)).size) {
            json(res, 400, { error: 'invalid_cancel_query' });
            return;
          }
          const result = cancelQueuedLesson(store, jobId, ctx);
          if (result.ok) json(res, 200, { job: toJobView(result.job) });
          else json(res, result.status, { error: result.error });
          return;
        }
        void prepareDemoReview(jobId, ctx).then(
          (result) => {
            if (result.ok) json(res, 200, { job: toJobView(result.job, store) });
            else json(res, result.status, { error: result.error });
          },
          () => json(res, 503, { error: 'worker_unavailable' }),
        );
      });
      return;
    }

    // Match the raw route first so an escaped slash stays inside its identifier.
    const resource =
      queueRead ??
      /^\/(families|jobs|enrollments|consents)\/([^/]+)(?:\/([^/]+))?\/?$/.exec(url) ??
      /^\/v1\/(ingest-jobs)\/([^/]+)\/(conversions)\/?$/.exec(url) ??
      /^\/v1\/(consents)\/([^/]+)(?:\/(revoke|enrollments|withdrawal-preview))?\/?$/.exec(url) ??
      /^\/v1\/(enrollments)\/([^/]+)(?:\/(revoke|delete|activate-sample|impact))?\/?$/.exec(url);
    if (!resource) {
      json(res, 404, { error: 'not_found' });
      return;
    }
    const [, collection, encodedId, action] = resource;
    let id: string;
    try {
      id = decodeURIComponent(encodedId!);
    } catch {
      json(res, 400, { error: 'invalid_resource_id' });
      return;
    }

    if (method === 'GET' && collection === 'ingest-jobs' && action === 'conversions') {
      res.setHeader('Cache-Control', 'private, no-store');
      const key = requestResourceId('convert', req, ctx, true);
      if (new URLSearchParams(req.url?.slice(url.length)).size) {
        json(res, 400, { error: 'invalid_receipt_query' });
      } else if (!key) {
        json(res, 400, { error: 'invalid_idempotency_key' });
      } else {
        const receipt = store.conversionReceipts.get(key);
        if (receipt && receipt.ingestJobId === id) json(res, 200, receipt);
        else json(res, 404, { error: 'not_found' });
      }
      return;
    }

    if (method === 'POST' && collection === 'ingest-jobs' && action === 'conversions') {
      res.setHeader('Cache-Control', 'private, no-store');
      void queueStagedSource(req, ctx, store, id, lookupIngest).then(
        ({ status, body }) => {
          if (status === 429 && 'retryAfterSeconds' in body)
            res.setHeader('Retry-After', String(body.retryAfterSeconds));
          json(res, status, body);
        },
        () => json(res, 500, { error: 'conversion_not_recorded' }),
      );
      return;
    }

    const enrollmentMutation =
      method === 'POST' &&
      (action === 'revoke' || action === 'delete' || action === 'activate-sample');
    if (
      collection === 'enrollments' &&
      url.startsWith('/v1/') &&
      ((method === 'GET' && (!action || action === 'impact')) || enrollmentMutation)
    ) {
      res.setHeader('Cache-Control', 'private, no-store');
      const enrollment = store.getEnrollment(id);
      if (
        !enrollment ||
        enrollment.familyId !== ctx.familyId ||
        enrollment.guardianId !== ctx.guardianId
      ) {
        json(res, 404, { error: 'not_found' });
        return;
      }
      if (action === 'impact') {
        json(
          res,
          200,
          previewEnrollmentImpact(
            store,
            enrollment,
            req.headers['x-include-conversion-stages'] === '1',
          ),
        );
        return;
      }
      if (!enrollmentMutation) {
        json(res, 200, { enrollment: enrollmentView(enrollment) });
        return;
      }
      req.once('data', () => json(res, 400, { error: 'unexpected_body' }));
      req.once('end', () => {
        if (res.writableEnded) return;
        if (action === 'activate-sample') {
          const result = activateSyntheticEnrollment(store, id, ctx, nowIso());
          json(res, result.status, result.body);
          return;
        }
        const mutate = action === 'delete' ? deleteEnrollmentInStore : revokeEnrollmentInStore;
        // Measure at the write boundary. A guardian's earlier preview may already be stale.
        const measure =
          req.headers['x-include-hidden-lessons'] === '1'
            ? measureHiddenLessons(store, ctx.familyId, enrollment.consentRecordId, id)
            : undefined;
        const result = mutate(store, id, nowIso(), ctx.guardianId, ctx.familyId);
        if (result.ok)
          json(res, 200, {
            enrollment: enrollmentView(result.value.enrollment),
            approvedLessonsHidden: measure?.(),
            ...(req.headers['x-include-cancelled-conversions'] === '1' && {
              conversionsCancelled: result.value.conversionsCancelled,
            }),
          });
        else json(res, statusForFlowError(result.errorCode), { error: result.errorCode });
      });
      return;
    }

    // Media/preview: authenticate (401) → job exists (404) → same family (403)
    // → only then 501. Auth and authorization happen before the not-implemented
    // answer so unauthenticated callers learn nothing. No bytes are ever served.
    if (method === 'GET' && collection === 'jobs' && (action === 'media' || action === 'preview')) {
      const jobId = id;
      const found = getFamilyJob(store, jobId, ctx.familyId);
      if (!found.ok) {
        json(res, statusForFlowError(found.errorCode), { error: found.errorCode, jobId });
        return;
      }
      json(res, 501, { ...mediaNotServedBody, jobId });
      return;
    }

    if (method === 'GET' && collection === 'families' && action === 'enrollments') {
      if (!assertSameFamily(ctx, id).ok) {
        res.setHeader('Cache-Control', 'private, no-store');
        refuseWrongFamily(res, { familyId: id });
        return;
      }
      sendGuardianEnrollments(res, store, ctx);
      return;
    }

    if (method === 'GET' && collection === 'families' && action === 'jobs') {
      const same = assertSameFamily(ctx, id);
      if (!same.ok) {
        refuseWrongFamily(res, { familyId: id });
        return;
      }
      const params = new URLSearchParams(req.url?.slice(url.length));
      if (['status', 'limit', 'cursor'].some((key) => params.has(key))) {
        const limit = params.get('limit') ?? '25';
        const filter = params.get('status');
        const cursor = params.get('cursor');
        const status = JOB_STATUSES.find((value) => value === filter);
        if (
          ['status', 'limit', 'cursor'].some((key) => params.getAll(key).length > 1) ||
          !/^(?:[1-9]\d?|100)$/.test(limit) ||
          (filter !== null && !status)
        ) {
          json(res, 400, { error: 'invalid_job_query' });
          return;
        }
        const jobs = store.listJobs(ctx.familyId);
        const anchor = cursor === null ? -1 : jobs.findIndex((job) => job.id === cursor);
        if (cursor !== null && (cursor === '' || anchor === -1)) {
          json(res, 400, { error: 'invalid_job_cursor' });
          return;
        }
        const page = [];
        const size = Number(limit);
        let nextCursor: string | null = null;
        for (let i = anchor + 1; i < jobs.length; i++) {
          const job = jobs[i]!;
          if (status && job.status !== status) continue;
          if (page.length === size) {
            nextCursor = page[page.length - 1]!.id;
            break;
          }
          page.push(toJobView(job, store));
        }
        json(res, 200, { familyId: ctx.familyId, jobs: page, nextCursor });
        return;
      }
      json(res, 200, { familyId: ctx.familyId, jobs: listFamilyJobs(store, ctx.familyId) });
      return;
    }

    if (
      method === 'POST' &&
      collection === 'jobs' &&
      (action === 'approve' || action === 'reject')
    ) {
      sendDecision(req, res, store, ctx, id, action, 'legacy');
      return;
    }

    if (method === 'GET' && collection === 'jobs' && action === undefined) {
      res.setHeader('Cache-Control', 'private, no-store');
      const result = getFamilyJob(store, id, ctx.familyId);
      if (!result.ok) {
        json(res, statusForFlowError(result.errorCode), { error: result.errorCode, jobId: id });
        return;
      }
      json(res, 200, result.value);
      return;
    }

    if (method === 'POST' && collection === 'consents' && action === 'enrollments') {
      res.setHeader('Cache-Control', 'private, no-store');
      const result = startEnrollment(req, ctx, store, id, url.startsWith('/v1/'));
      json(res, result.status, result.body);
      return;
    }

    const previewWithdrawal =
      method === 'GET' && action === 'withdrawal-preview' && url.startsWith('/v1/');
    const withdrawOwnReceipt = method === 'POST' && action === 'revoke' && url.startsWith('/v1/');
    const readLinkedEnrollments =
      method === 'GET' && action === 'enrollments' && url.startsWith('/v1/');
    if (
      collection === 'consents' &&
      ((method === 'GET' && !action) ||
        readLinkedEnrollments ||
        previewWithdrawal ||
        withdrawOwnReceipt)
    ) {
      res.setHeader('Cache-Control', 'private, no-store');
      const consent = store.getConsent(id);
      if (!consent || consent.familyId !== ctx.familyId || consent.guardianId !== ctx.guardianId) {
        json(res, 404, { error: 'not_found' });
        return;
      }
      if (previewWithdrawal) {
        const preview = previewConsentWithdrawal(
          store,
          consent,
          req.headers['x-include-conversion-stages'] === '1',
          req.headers['x-include-enrollment-types'] === '1',
        );
        if (!preview) json(res, 404, { error: 'not_found' });
        else json(res, 200, preview);
        return;
      }
      if (readLinkedEnrollments) {
        sendGuardianEnrollments(res, store, ctx, consent.id);
        return;
      }
      if (!withdrawOwnReceipt) {
        json(res, 200, { consent });
        return;
      }
    }

    if (method === 'POST' && collection === 'consents' && action === 'revoke') {
      const include = new URLSearchParams(req.url?.slice(url.length)).getAll('include');
      const wantsChanges = withdrawOwnReceipt && include.length === 1 && include[0] === 'changes';
      const measure =
        wantsChanges && req.headers['x-include-hidden-lessons'] === '1'
          ? measureHiddenLessons(store, ctx.familyId, id)
          : undefined;
      const result = revokeConsentInStore(store, id, nowIso(), ctx.guardianId, ctx.familyId);
      if (!result.ok) {
        json(res, statusForFlowError(result.errorCode), { error: result.errorCode, consentId: id });
        return;
      }
      if (withdrawOwnReceipt) {
        const { consent, revokedEnrollments, cancelledJobIds } = result.value;
        // Report only committed work. Withhold counts on inconsistent ownership
        // without preventing withdrawal or exposing identifiers from the cascade.
        const summarize =
          wantsChanges &&
          store
            .listEnrollmentsByConsent(id)
            .every(
              (item) =>
                item.familyId !== consent.familyId || item.guardianId === consent.guardianId,
            );
        json(res, 200, {
          consent,
          ...(summarize && {
            changes: {
              enrollmentsRevoked: revokedEnrollments.length,
              conversionsCancelled: cancelledJobIds.length,
              approvedLessonsHidden: measure?.(),
            },
          }),
        });
        return;
      }
      const { consent, revokedEnrollments, cancelledJobIds, intendedAudit } = result.value;
      json(res, 200, {
        consentId: consent.id,
        revokedAt: consent.revokedAt,
        revokedEnrollmentIds: revokedEnrollments.map((e) => e.id),
        cancelledJobIds,
        intendedAudit,
      });
      return;
    }

    if (method === 'POST' && collection === 'enrollments' && action === 'revoke') {
      const result = revokeEnrollmentInStore(store, id, nowIso(), ctx.guardianId, ctx.familyId);
      if (!result.ok) {
        json(res, statusForFlowError(result.errorCode), {
          error: result.errorCode,
          enrollmentId: id,
          convertJobs: 'fail_closed',
        });
        return;
      }
      json(res, 200, {
        enrollmentId: result.value.enrollment.id,
        status: result.value.enrollment.status,
        revokedAt: result.value.enrollment.revokedAt,
        intendedAudit: result.value.intendedAudit,
        convertJobs: result.value.convertJobs,
        convertJobMayRun: result.value.convertJobMayRun,
      });
      return;
    }

    if (method === 'POST' && collection === 'enrollments' && action === 'delete') {
      res.setHeader('Cache-Control', 'private, no-store');
      const result = deleteEnrollmentInStore(store, id, nowIso(), ctx.guardianId, ctx.familyId);
      if (!result.ok) {
        json(res, statusForFlowError(result.errorCode), {
          error: result.errorCode,
          enrollmentId: id,
          convertJobs: 'fail_closed',
        });
        return;
      }
      json(res, 200, {
        enrollmentId: result.value.enrollment.id,
        status: result.value.enrollment.status,
        deletedAt: result.value.enrollment.deletedAt,
        artifactRef: result.value.enrollment.artifactRef,
        intendedAudit: result.value.intendedAudit,
        convertJobs: result.value.convertJobs,
        convertJobMayRun: result.value.convertJobMayRun,
      });
      return;
    }

    json(res, 404, { error: 'not_found' });
  };
}

const defaultStore = createMemoryStore();
const router = createRouter(defaultStore);

const server = createServer(router);

if (process.argv[1] && process.argv[1].endsWith('index.ts')) {
  server.listen(port, () => {
    process.stdout.write(`review-api stub listening on ${port}\n`);
  });
}

export { router };
export { createMemoryStore };
