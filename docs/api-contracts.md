# API contracts (as implemented)

Derived from code in [`apps/review-api/src/index.ts`](../apps/review-api/src/index.ts), [`apps/ingest/.../http.py`](../apps/ingest/src/familiar_ingest/http.py) and [`apps/convert/.../http.py`](../apps/convert/src/familiar_convert/http.py). These are **stub, in-memory** HTTP surfaces: no persistence, no ML, no media. All example ids and values are synthetic.

The local review service publishes its OpenAPI 3.1 contract at `GET /v1/openapi.json`. Clients can read the synthetic policy, list and reopen receipts, grant consent, withdraw their own receipt and inspect their enrollment statuses. Each operation requires the claimed family and guardian headers. Receipt responses carry `Cache-Control: private, no-store`. [OpenAPI document](../api/openapi.json)

Send the current policy version, affirmative selection and chosen scopes to `POST /v1/consents` with a fresh `Idempotency-Key` per grant. A retry with the same scopes returns the current receipt, including a later withdrawal. A different selection with the same key returns 409. Call `POST /v1/consents/{id}/revoke` to withdraw a receipt. That action returns the updated receipt and preserves the original withdrawal time on retry. The unversioned family-scoped demo withdrawal still returns cascade details.

For a confirmation summary, the owner can call `POST /v1/consents/{id}/revoke?include=changes`. A verified response may add `changes` with counts of enrollments revoked and conversions cancelled by that request. A repeat normally reports two zeros and retains the original withdrawal time. This response never includes job or enrollment IDs. The service omits counts for inconsistent ownership. The default response and later reads contain only the receipt.

A guardian can inspect the enrollments attached to one receipt with `GET /v1/consents/{id}/enrollments`. Read the list before withdrawal to identify pending or active enrollments, then refresh it to see their current statuses. Previously deleted records retain their deletion timestamps. An owned receipt can have an empty list.

Start a pending enrollment with `POST /v1/consents/{id}/enrollments`. Send an empty body and a fresh `Idempotency-Key` after selecting an active receipt with both voice and face enrollment scopes. The first successful request returns 201. A retry with the same key and receipt returns 200 with the current status, including revocation. A fresh attempt on a withdrawn receipt returns 409.

Call `GET /v1/conversion-targets` to obtain `{familyId, guardianId, enrollmentIds}` for the requesting guardian. The service checks the current explicit consent and [conversion gate](consent-gate.md) for each owned profile. It omits IDs that would change when trimmed or entered in a single-line field. This private, uncached snapshot grants no permission. A conversion request still needs an explicit enrollment ID and the service checks consent again. A parent can supply a known in-family ID even when it belongs to another guardian, whose enrollments are never listed here.

Call `GET /v1/enrollments` to list the current guardian's enrollments, then `GET /v1/enrollments/{id}` to refresh a status after withdrawal. Encode the ID as one URL path segment. Both return lifecycle metadata (ID, modality, status and timestamps) in the claimed family. An empty list returns 200. A missing or foreign enrollment returns 404. The loopback demo seeds `demo-enrollment` for `demo-guardian` in `demo-family`.

To activate a local demo enrollment, send an empty `POST /v1/enrollments/{id}/activate-sample`. The service checks ownership, the explicitly affirmed demo policy and the current enrollment scopes. It writes one generated marker and returns the active lifecycle metadata. Retrying rechecks consent. A storage outage returns HTTP 503 and leaves the enrollment pending. Inference requires its own consent scope.

Before revoking or deleting a single enrollment, its owner can read `GET /v1/enrollments/{id}/impact`. The response contains only `enrollmentId`, `conversions` and `approvedLessons`. It counts unfinished conversions and currently eligible approvals targeting this enrollment within the family. The read is private and has no side effects. Another guardian or family receives HTTP 404. Actions always check current records independently.

To revoke one enrollment, send an empty `POST /v1/enrollments/{id}/revoke` as its owning guardian. The response contains its lifecycle metadata and original revocation time. Pending and active enrollments can be revoked. A deleted enrollment returns 409. The receipt stays active and siblings retain their status. Each call cancels any queued, running or review-pending conversions for that enrollment in the local review store. The separate Python services have their own in-memory stores.

On the same individual revoke and delete endpoints, send `X-Include-Cancelled-Conversions: 1` to request `conversionsCancelled`. This optional nonnegative integer counts only unfinished conversion jobs newly cancelled by that call for the selected enrollment and family. It includes cancellation during the revocation phase of deletion. A cleanup retry can return zero even if the previous request cancelled jobs. No job IDs are returned. This option is independent of the catalog count and does not change the error body or the default receipt.

On either individual enrollment removal endpoint, send `X-Include-Hidden-Lessons: 1` to request `approvedLessonsHidden` beside the returned enrollment. The service compares eligible lessons for this enrollment immediately before and after the synchronous operation. The count excludes siblings, previously hidden lessons and unapproved jobs. Repeating a successful removal can return zero. Missing catalog evidence omits the count. Cleanup errors return no count. The default response still contains only the enrollment.

To delete an enrollment, its owner sends an empty `POST /v1/enrollments/{id}/delete`. A successful response contains the deleted enrollment’s lifecycle metadata. The local service cancels unfinished conversions for that enrollment and clears its sample reference once storage confirms removal. If storage fails, the response is HTTP 503 with `artifact_cleanup_failed`. Retry the same request to finish cleanup. Subsequent successful requests return the original deletion time.

Pass the returned `nextCursor` to the next consent list request with URL query encoding. Encode a receipt ID as one path segment for a detail request. A missing or foreign receipt returns 404. A withdrawn receipt retains its original grant details and reports its withdrawal timestamp.

### Suspended family in the local review service

[Local operator suspension](../apps/review-api/README.md#suspend-the-demo-family) blocks consent grants, enrollment creation and activation, conversion queue requests, preparation and approval, including approval retries. An otherwise valid request returns HTTP 403 with `family_suspended`. Conversion targets and the approved catalog return no eligible items. Queued jobs retain their status without preparation eligibility. A source lookup or worker response that arrives after suspension cannot publish new work.

Signed-in demo guardians can still check history, reject a job, cancel their queue entries, withdraw consent, revoke or delete enrollments. Stub identity headers cannot start or clear a suspension. Suspension is independent of these actions and lasts until process exit.

### Queue a conversion from a staged source

The local review process admits up to ten new lessons for a family in any 60 seconds. This demo setting applies across guardians and targets. It counts successful queue writes even if a lesson is later cancelled. Replaying an existing receipt, reading it, or failing a consent or source check uses no slot.

After source and consent checks pass, a full window returns HTTP 429 with `{"error":"family_queue_limit","retryAfterSeconds":7}` and a matching `Retry-After` header in whole seconds. The delay is rounded up and availability can change. The refusal records a metadata-only `convert_refused` event and creates neither a job nor a receipt. This process-local control resets on restart. It does not limit incoming requests or protect multiple service instances.

Send `POST /v1/ingest-jobs/{id}/conversions` to the local review service with the family and guardian headers, a fresh `Idempotency-Key` and `{"targetEnrollmentId":"demo-enrollment"}`. The source ID comes from the ingest service. The review service fetches it over loopback and checks the current enrollment and its linked consent before queueing. A guardian may select another enrolled parent in the same family.

The web demo also sends `expectedSourceSha256`, the lowercase hexadecimal SHA-256 of the UTF-8 bytes of `JSON.stringify([id, sourceRef, requestedByGuardianId])` from the selected row. These are exact strings, including the guardian who registered the source. This value checks the selection and cannot authorize a conversion. The server still obtains the job from ingest and checks family, staging, enrollment and consent.

For a new submission a mismatch returns HTTP 409 `conversion_source_changed` without a job or receipt. A protected receipt includes `sourceSha256` on both POST and GET. A matching retry returns the historical receipt. Changing or dropping the precondition on the same retry key returns HTTP 409 `idempotency_conflict`. Older clients can omit the field on a fresh submission and get the original response shape without a selection check.

A successful submission returns HTTP 201 with `jobId`, `ingestJobId`, `targetEnrollmentId` and the original `queued` status. Retry an interrupted submission with the same key, source and target to recover its receipt. Read `GET /v1/families/{familyId}/jobs/{jobId}` for the current state, including cancellation after withdrawal.

For read-only recovery, send `GET /v1/ingest-jobs/{id}/conversions` with the original `Idempotency-Key`, family and guardian headers. Send no query parameters or body. HTTP 200 returns the original private, uncached receipt. Check the source and target against the interrupted request. A different guardian, family, source or key gets the same 404 as a missing record. The in-memory receipt can disappear on restart, and an in-flight write might not have recorded it yet. This lookup creates no job, calls no ingest service and does not establish current eligibility.

### Prepare a queued lesson for guardian review

Use the conversion `jobId` returned by the queue call. The family list and job detail include `canPrepareDemoReview: true` on queued lessons eligible for preparation. Send an empty `POST /families/{familyId}/jobs/{jobId}/prepare-demo-review` with the same family and guardian headers. This route is relative to the review service root. The job's existing queue receipt ties it to the staged source. The service checks the job ID, family, kind, source, enrollment, requesting guardian and creation timestamp against the original queued lesson. The web client checks the same fields in the returned job. Status and update time may change. A mismatched or malformed job requires a fresh status check before the guardian can proceed.

During preparation the queue entry stays visible. Concurrent requests share one local worker. HTTP 503 with `worker_unavailable` indicates the worker could not finish. Read the current status before retrying the same job.

HTTP 200 returns `{"job": …}` with the original ID, `status: "needs_review"`, `previewReady: true` and `media: "not_served"`. The service checks the selected parent’s enrollment and consent before advancing the synthetic job. The job ID identifies the attempt. A retry while consent is still valid and the job awaits review returns its original preparation timestamp. A failed consent check cancels the unfinished job and returns HTTP 403 with `convert_refused`. A job already cancelled by withdrawal returns HTTP 409 with `illegal_job_status`. Following an interrupted request, read `GET /v1/families/{familyId}/jobs/{jobId}` for the current state. A guardian approves or rejects in a separate step. [OpenAPI contract](../api/openapi.json)

## 1. Common conventions

| Item | Behavior |
| --- | --- |
| Transport | JSON over HTTP. Review-api is Node `http` (default port from `REVIEW_API_PORT`, else 3000, the workspace `start` command launches the loopback-only synthetic review demo). Ingest and convert are Python `BaseHTTPRequestHandler` factories (`create_handler(store)`); the loopback services run with `python3 -m familiar_ingest` or `python3 -m familiar_convert` using the respective package source on `PYTHONPATH`. |
| Auth (stub) | Headers `x-guardian-id` and `x-family-id`, both required, whitespace-only = missing. **Proves nothing**: anyone who sets headers can claim any pair. Mode is always `stub`. Production auth is blocked. |
| Auth order | Missing guardian reported first (`401 {"error":"missing_guardian"}`), then missing family (`401 {"error":"missing_family"}`). |
| Family isolation | `assertSameFamily` / `assert_same_family`: a path `familyId` must equal the header family, else `403 {"error":"wrong_family","familyId":"<path id>"}`. Job/enrollment routes compare the record's family to the header family. |
| Trailing slash | Tolerated. Unknown route (after auth) → `404 {"error":"not_found"}`. |
| Errors | `{ "error": "<code>", ...context }`. |

### Status codes

| Code | Meaning in these services |
| --- | --- |
| `200` | OK. `201` on create (ingest job, convert job). |
| `400` | Validation/gate refusal: `invalid_source_ref`, `missing_target_enrollment`, `convert_refused` (Python); review-api rejects an invalid retry key with `invalid_idempotency_key` and uses 400 for other flow errors (`consent_revoked`, `consent_not_bound`, `missing_enrollment_scopes`, `missing_required_field`). |
| `401` | `missing_guardian`, `missing_family`. |
| `403` | `wrong_family`. |
| `404` | `not_found` (record missing, or wrong `kind` for the service, or unknown route). |
| `409` | `illegal_job_status`, `illegal_transition`, `already_deleted`, `idempotency_conflict` (review-api); `illegal_job_status`, `kid_profile_not_target` (Python). |
| `501` | Review-api media/preview routes, only after stub auth, job lookup and family check pass (order 401 → 404 → 403 → 501). |

## 2. review-api (TypeScript)

| Method | Path | Auth | Success | Errors |
| --- | --- | --- | --- | --- |
| GET | `/consent-policy` | stub guardian | `200` with the synthetic version and offered scope descriptions | 401 |
| POST | `/consents` | stub guardian | `201` with the guardian's consent record, or `200` on a matching keyed retry | 400, 401, 409, 413, 415 |
| GET | `/consents` | granting guardian and family | `200 {"consents": […], "nextCursor": …}` | 400 invalid query or cursor, 401 missing identity |
| GET | `/consents/:id` | granting guardian and family | `200 {"consent": …}` containing the current grant and withdrawal time, with `Cache-Control: private, no-store` | 400 malformed ID, 401 missing identity, 404 unknown or outside the guardian’s scope |
| POST | `/consents/:id/revoke` | family-scoped stub | `200` with consent ID, original withdrawal time, newly revoked enrollment IDs, cancelled local job IDs and a metadata-only audit event | 401, 403, 404 |
| GET | `/health` | none | `200 {"ok":true,"service":"review-api","ml":false,"media":"not_served"}` | none |
| GET | `/jobs/:id/media`, `/jobs/:id/preview` | stub (401 missing ids → 404 unknown job → 403 other family) | n/a | **`501` only after those checks pass** `{"error":"not_implemented","detail":"…","media":"not_served","jobId":"…"}` |
| GET | `/v1/families/:familyId/jobs`, `/families/:familyId/jobs` | stub | `200 {"familyId","jobs":[GuardianJobView]}` for all job kinds in that family. A paged request adds `nextCursor`. | 400 invalid path/query/cursor, 401, 403 |
| GET | `/v1/families/:familyId/jobs/:jobId` | family-scoped stub | `200 GuardianJobView` | 400 malformed path, 401 missing identity, 403 wrong family path, 404 unknown or other-family job |
| GET | `/jobs/:id` | stub | `200 GuardianJobView` | 401, 403, 404 |
| POST | `/families/:familyId/jobs/:jobId/cancel` | same-family requester stub, empty request without query | 200 with the cancelled job, including on retry. Other terminal outcomes stay intact. | 400, 401, 403, 404, 409 |
| POST | `/families/:familyId/jobs/:jobId/prepare-demo-review` | family-scoped stub | `200 {"job": …}` with a synthetic lesson awaiting review | 400, 401, 403, 404, 409, 503 |
| POST | `/v1/families/:familyId/jobs/:jobId/approve` | stub + key | `200 {"job","intendedAudit","note"}` | 400, 401, 403, 404, 409 |
| POST | `/v1/families/:familyId/jobs/:jobId/reject` | stub + key | `200 {"job","intendedAudit"}` | 400, 401, 403, 404, 409 |
| POST | `/jobs/:id/approve` | stub | `200 {"job","intendedAudit","note"}` | 400 `invalid_idempotency_key`, 401, 403, 404, 409 `illegal_job_status` or `idempotency_conflict` |
| POST | `/jobs/:id/reject` | stub | `200 {"job","intendedAudit"}` | 400 `invalid_idempotency_key`, 401, 403, 404, 409 `illegal_job_status` or `idempotency_conflict` |
| POST | `/consents/:id/enrollments` | owning guardian and family | Empty body. Creates a pending voice-and-face record (`201`), or returns its current state on a matching keyed retry (`200`). | 400 unexpected body or invalid key, 401 missing identity, 403 insufficient scopes, 404 unknown or foreign receipt, 409 withdrawn consent or conflicting key |
| GET | `/families/:familyId/enrollments` | owning guardian and family | Lifecycle metadata for this guardian’s enrollments | 401, 403 |
| POST | `/enrollments/:id/revoke` | stub | `200 {"enrollmentId","status","revokedAt","intendedAudit","convertJobs":"fail_closed","convertJobMayRun"}` | 401, 403, 404, 409 |
| POST | `/enrollments/:id/delete` | stub, owning guardian | `200 {"enrollmentId","status","deletedAt","artifactRef","intendedAudit","convertJobs","convertJobMayRun"}` | 401, 403, 404, 409, 503 |

`GuardianJobView` = `Job` plus `previewReady` (`true` only when `status === 'needs_review'`) and `media: "not_served"`.

The individual job response can also include the recorded decision audit ID. [Read one guardian job](#read-one-guardian-job)

Error bodies on the original job and enrollment routes: job routes `{"error":"…","jobId":"…"}`; enrollment routes `{"error":"…","enrollmentId":"…","convertJobs":"fail_closed"}`.

Caveats, stated plainly:

- Media/preview routes authenticate first (401 → 404 → 403) and then answer `501`; no bytes are ever served. When real media is served, it stays behind guardian auth ([ADR 0008](./adr/0008-guardian-review-before-release.md)).
- Approve/reject require only a same-family caller; there is no check that the caller is a guardian record (no directory exists) and no kid/guardian distinction beyond claimed headers.
- Consent withdrawal uses the same-family route above. Retrying preserves the withdrawal time and also repairs unfinished local conversions that were added after withdrawal. The local grant route accepts explicit affirmation for the current demo policy. Guardians can create pending metadata from their own active consent. Capture sessions and activation are planned. [Withdrawal behavior](./consent.md)
- `convertJobMayRun` in revoke/delete responses is computed via a probe job; after revoke/delete it is `false`.

### Consent history

`GET /consents` returns `{ consents, nextCursor }` under the current stub family and guardian headers. Each row has the same fields as the individual receipt. Results are newest first by grant instant, including fractional seconds and leap seconds. Receipts granted at the same instant sort by ascending ID. Responses preserve the original timestamp and UTC offset. Omit `status` to include all receipts, or use `active` or `withdrawn`. The default page size is 25 and `limit` accepts 1–100. Pass the URL-encoded last receipt ID from `nextCursor` to continue. A null cursor ends the list.

Withdrawing a receipt between page requests preserves its position as a cursor. Refresh from the first page to see new grants. Authentication precedes query validation. Unknown and out-of-scope cursors share the same `400 invalid_consent_cursor` response. Invalid filters, limits, unknown parameters and repeated parameters return `400 invalid_consent_query`.

### Confirm the catalog change

To include the catalog count in a withdrawal summary, send `X-Include-Hidden-Lessons: 1` with `POST /v1/consents/{id}/revoke?include=changes`. The optional `changes.approvedLessonsHidden` counts eligible lessons for this receipt that disappear from the family catalog between the reads immediately before and after the synchronous local withdrawal. Already hidden lessons and other receipts do not count. No lesson identifiers leave the service. An unavailable catalog observation omits this field without blocking withdrawal. A repeat counts only changes during that request. Without the header the existing two-count response is unchanged.

### Check a withdrawal before confirming

`GET /v1/consents/{id}/withdrawal-preview` uses the same local guardian and family headers as receipt detail. Encode the entire receipt ID as one path segment. The private, uncached response contains only `receiptId` and three nonnegative counts.

- `enrollments` counts active and pending enrollments that would be revoked.
- `conversions` counts queued, running and review-pending conversions that would be cancelled. The withdrawal also stops stale work on previously revoked or deleted bindings.
- `approvedLessons` counts lessons currently visible in the family list through the existing decision and consent checks. Their decision history stays intact.

The service returns 401 for missing identity, 400 for malformed encoding and 404 when an active owned receipt cannot be confirmed, including inconsistent enrollment ownership. This read does not write audit events. Counts can change before confirmation. The withdrawal endpoint independently reads current state and accepts no preview as authorization.

### Paging the guardian queue

Send `GET /v1/families/{familyId}/jobs` with the family and guardian headers to read the complete family queue in store insertion order. It returns `familyId` and `jobs`, including ingest, convert and review jobs. The local service also serves the original `GET /families/{familyId}/jobs` route. The versioned route sends `Cache-Control: private, no-store` on all responses. [OpenAPI contract](../api/openapi.json)

For one page of pending reviews, append `?status=needs_review&limit=25`. Supplying `status`, `limit` or `cursor` adds a `nextCursor` field to the response. Pass its URL-encoded job ID as `cursor` with the same filter to continue. A null cursor marks the final page. The page size defaults to 25 and accepts unpadded decimal integers from 1 through 100. The status filter accepts any declared job status.

Each request reads current job states. A guardian can approve the last job on a page and continue past it because its queue position stays the same. Start from the first page to see earlier jobs newly awaiting review. Both identity headers and family authorization are checked before query validation. Missing identity returns HTTP 401, a family mismatch returns 403 with `wrong_family` and the requested `familyId`, and a blank, unknown or other-family cursor returns 400 with `invalid_job_cursor`. Repeated recognized parameters, invalid limits and unknown statuses return 400 with `invalid_job_query`. The service ignores unrecognized query names.

Encode each family, job, consent or enrollment identifier as one URL path segment (for example with `encodeURIComponent`). The API decodes the identifier once, including literal percent signs, Unicode and embedded slashes. An authenticated request with a malformed escape returns HTTP 400 and `invalid_resource_id`.

### Read one guardian job

Send `GET /v1/families/{familyId}/jobs/{jobId}` with the guardian and family headers. Encode each identifier as a separate path segment. HTTP 200 returns the current job as a bare object, with the original `GET /jobs/{jobId}` fields. For approved conversions, both detail routes add `catalogStatus` (`listed` or `not_listed`) using the same guardian audit and current consent checks as the catalog. This value describes that read only. Job lists and decision receipts omit it. For an approved or rejected job, the response includes `decisionAuditId` when a guardian recorded the matching change from `needs_review` for this family, job and exact update time. Repeated matching decisions retain the first valid receipt. If both approval and rejection appear at that instant, including equivalent offsets or fractional seconds with different trailing zeroes, the service omits the ID, excludes the lesson from the catalog and rejects that pagination anchor. The receipt itself must still match the original timestamp exactly. The activity history remains available. An approved or rejected seed job can have no recorded decision ID. When the ID is absent, the web client offers to read the job again without resubmitting the decision. The same read refreshes catalog membership when applicable. [OpenAPI contract](../api/openapi.json)

All responses from the versioned detail route carry `Cache-Control: private, no-store`. Missing identity headers return HTTP 401 before path validation. A malformed path escape returns 400 with `invalid_resource_id`. A family path that differs from the family header returns 403 with `wrong_family`. Once the family matches, both an unknown job and a job owned by another family return 404 with `not_found`. Each error body contains only `error`.

### Check a guardian job preview

The web review page checks `GET /v1/families/{familyId}/jobs/{jobId}/preview` before enabling a demo decision. It uses the same identity, path encoding, cache controls and error responses as the family job detail. For an authorized job the local backend returns HTTP 501 with the requested job ID, `error: "not_implemented"`, `media: "not_served"` and a descriptive message. The existing `GET /jobs/{jobId}/preview` remains available.

### Retrying a guardian decision

Use the family job URL with `/approve` or `/reject` appended. Encode each ID as one path segment. Send an empty POST with both local identity headers and one `Idempotency-Key` (1–128 characters). A missing, empty, repeated or oversized key, query parameters or a nonempty body returns 400. Responses use `Cache-Control: private, no-store`. A different family in the path returns 403. An unknown job and another family's job both return 404.

The local web client includes one `X-Reviewed-Job-SHA256` header on both decisions. It is lowercase hex SHA-256 of UTF-8 `JSON.stringify([id, familyId, kind, requestedByGuardianId, sourceRef, targetEnrollmentId, createdAt, updatedAt, status, errorCode])` for the job read before confirmation. Preserve nulls and the original timestamp strings. A malformed or repeated header returns 400 `invalid_review_selection`. For a new decision, a mismatch returns 409 `review_selection_changed` without writing a decision, receipt or audit event. An exact retry checks the original pre-decision fingerprint because the decision itself changes the job. A different fingerprint on a used key returns 409 `idempotency_conflict`. Older clients can omit this precondition. It supplies no authorization or consent.

Generate a fresh opaque key for each decision. If a response is lost, retry the same job and action with that key. The store returns the original 200 receipt, including its timestamp and audit event, without recording a second decision. Keys are scoped to family and guardian for this process only. Reuse for another job or the opposite action returns 409 `idempotency_conflict`. A new decision on a terminal job returns 409 `illegal_job_status`.

Approval rechecks the current consent and enrollment for a staged lesson. If this check fails, the job is cancelled and the service returns 403 `convert_refused`. Replayed approvals describe past decisions only. Read the current approved lessons list for eligibility. The demo never serves media.

Legacy `/jobs/{id}/approve` and `/jobs/{id}/reject` still accept requests without a key. Keyed requests share receipts with the versioned routes so a client can retry after upgrading.

Example, approve:

```http
POST /v1/families/fam_demo_1/jobs/convert_1/approve HTTP/1.1
Idempotency-Key: demo-approval-1
x-guardian-id: grd_demo_1
x-family-id: fam_demo_1
```

```json
{
  "job": { "id": "convert_1", "familyId": "fam_demo_1", "requestedByGuardianId": "grd_demo_1",
           "kind": "convert", "status": "approved", "targetEnrollmentId": "enr_demo_2",
           "sourceRef": "library:demo/lesson-1", "createdAt": "2026-01-01T00:00:00.000Z",
           "updatedAt": "2026-01-01T00:05:00.000Z", "errorCode": null,
           "previewReady": false, "media": "not_served" },
  "intendedAudit": { "id": "audit_intended_review_approved_convert_1", "familyId": "fam_demo_1",
                     "actorGuardianId": "grd_demo_1", "kind": "review_approved",
                     "at": "2026-01-01T00:05:00.000Z", "subjectRef": "convert_1",
                     "metadata": { "previousStatus": "needs_review", "newStatus": "approved" } },
  "note": "Kids must not see output until status is approved."
}
```

Example, wrong family: `GET /families/fam_other/jobs` with `x-family-id: fam_demo_1` → `403 {"error":"wrong_family","familyId":"fam_other"}`.

## 3. ingest (Python)

| Method | Path | Success | Errors |
| --- | --- | --- | --- |
| GET | `/health` | `200 {"ok":true,"service":"ingest","ml":false,"media":"not_stored"}` (no auth) | |
| GET | `/families/:familyId/jobs` | `200 {"familyId","jobs":[Job],"media":"not_stored"}` (ingest-kind only) | 400, 401, 403 |
| GET | `/jobs/:id` | `200 Job` (the bare job object, not wrapped) | 401, 403, 404 |
| POST | `/families/:familyId/jobs` body `{"sourceRef": "..."}` | `201 {"job","media":"not_stored"}` | 400 `invalid_source_ref`, 401, 403 |
| POST | `/jobs/:id/stage` | `200 {"job","media":"not_stored"}` | 403, 404, 409 `illegal_job_status`, 400 `invalid_source_ref` |
| POST | `/jobs/:id/fail` body `{"errorCode"?}` (default `staging_failed`) | `200 {"job","media":"not_stored"}` | 403, 404, 409 |
| POST | `/jobs/:id/convert` body `{"targetEnrollmentId": "..."}` | `200 {"job","intendedAudit"}` (new convert job, `queued`) | 400 `missing_target_enrollment` / `convert_refused` (body may include `intendedAudit`), 409 `illegal_job_status` / `kid_profile_not_target`, 403, 404 |

An unfiltered request without paging returns all registrations in insertion order. Supplying any of `limit`, `cursor` or `status` returns newest first with an extra `nextCursor` field. For example, `GET /families/fam_1/jobs?status=queued&limit=10` returns up to ten matching registrations. URL-encode the last returned ID from `nextCursor` as the next exclusive `cursor` and keep the same status. A null cursor marks the end. A cursor remains valid after its source changes status.

Use each option once. The limit accepts 1–100 in decimal without leading zeros and defaults to 10. Status accepts `queued`, `staged` or `failed`. Invalid options and extra parameters on paged requests return 400 `invalid_ingest_query`. Blank, malformed, unknown and out-of-family cursors return 400 `invalid_ingest_cursor`.

Nuances: POST routes authenticate before routing, so an unauthenticated `POST` to an unknown path is `401`, not `404`. Malformed JSON bodies are not handled by `_read_json` (raises); treat as undefined behavior, fix before any real use. Convert refusal when the enrollment or consent record is missing returns `convert_refused` (400), not `not_found`.

```http
POST /families/fam_demo_1/jobs HTTP/1.1
x-guardian-id: grd_demo_1
x-family-id: fam_demo_1
content-type: application/json

{ "sourceRef": "library:demo/lesson-1" }
```

```json
{ "job": { "id": "ingest_1", "familyId": "fam_demo_1", "requestedByGuardianId": "grd_demo_1",
           "kind": "ingest", "status": "queued", "targetEnrollmentId": null,
           "sourceRef": "library:demo/lesson-1", "createdAt": "2026-01-01T00:00:00.000Z",
           "updatedAt": "2026-01-01T00:00:00.000Z", "errorCode": null },
  "media": "not_stored" }
```

Registration accepts an optional `Idempotency-Key` header of up to 128 characters. While the process is running, the same family and guardian can replay that key with the same trimmed reference to receive the current job status (HTTP 200). Using the key with a different reference returns HTTP 409 with `idempotency_conflict`. A new registration returns HTTP 201.

Refused example: `{"sourceRef":"file:///tmp/a.mp4"}` → `400 {"error":"invalid_source_ref","familyId":"fam_demo_1"}`. Valid schemes: `http`, `https`, `s3`, `gs`, `library`, `external`; refused: empty, contains `..` or `\`, starts with `/` or `./`, no scheme, other schemes. Fixture: [`source-ref-cases.json`](../packages/shared/fixtures/source-ref-cases.json).

## 4. convert (Python)

| Method | Path | Success | Errors |
| --- | --- | --- | --- |
| GET | `/health` | `200 {"ok":true,"service":"convert","ml":false,"inference":"not_run","media":"not_processed"}` (no auth) | |
| GET | `/families/:familyId/jobs` | `200 {"familyId","jobs":[Job],"ml":false,"inference":"not_run"}` | 401, 403 |
| GET | `/jobs/:id` | `200 {"job","ml":false,"inference":"not_run"}` | 401, 403, 404 |
| POST | `/families/:familyId/jobs` body `{"targetEnrollmentId", "sourceRef"?}` | `201 {"job","intendedAudit","ml":false,"inference":"not_run"}` | 400 `missing_target_enrollment` / `convert_refused` (+`intendedAudit`), 409 `kid_profile_not_target`, 401, 403 |
| POST | `/jobs/:id/run` | `200 {"job",…}` `queued → running` | 400 `convert_refused`, 403, 404, 409 |
| POST | `/jobs/:id/complete` | `200 {"job",…}` `running → needs_review` | 400 `convert_refused`, 403, 404, 409 |
| POST | `/jobs/:id/fail` body `{"errorCode"?}` | `200 {"job",…}` `running → failed` | 403, 404, 409 |
| POST | `/jobs/:id/cancel` | `200 {"job",…}` `queued\|running → cancelled` | 403, 404, 409 |

Note: ingest `GET /jobs/:id` returns the bare job but convert wraps it as `{"job": …}`; clients must handle both until a unified contract exists.

```http
POST /families/fam_demo_1/jobs HTTP/1.1
x-guardian-id: grd_demo_1
x-family-id: fam_demo_1
content-type: application/json

{ "targetEnrollmentId": "enr_demo_2", "sourceRef": "library:demo/lesson-1" }
```

Refused with a revoked enrollment → `400 {"error":"convert_refused","familyId":"fam_demo_1","intendedAudit":{"kind":"convert_refused","subjectRef":"convert_1","metadata":{"reason":"convertJobMayRun","targetEnrollmentId":"enr_demo_2"}, …}}`. Metadata `reason` is `enrollment_missing`, `consent_missing` or `convertJobMayRun` depending on which lookup failed.

## 5. Shared TypeScript surface (not HTTP)

Exported from `packages/shared`: `convertJobMayRun`, `activateEnrollment`, `revokeEnrollment`, `deleteEnrollment`, `grantConsent`, `revokeConsent`, `queueConvertJob`, `startConvertJob`, `completeConvertJob`, `failConvertJob`, `cancelConvertJob`, `queueConvertFromIngest`, `isExternalSourceRef`, `resolveAuthContext[FromHeaders]`, `assertSameFamily`, `httpStatusForAuthError`, `createAuditLog`, `validateAuditEvent`. Merged in PR #23/#24 (stubs): convert backend interface and runner (Python); encrypted artifact store (`packages/shared/src/artifact-store.ts`).

## 6. Future: OpenAPI and planned endpoints

Remaining work:

- Expand the consent OpenAPI 3.1 contract to the other services and generate TypeScript, Swift and Kotlin clients ([ADR 0009](./adr/0009-client-stack.md), [clients.md](./clients.md#2-shared-api-contract)); versioned under `/v1`; conformance tests against the Python and TS servers.
- Unify response envelopes (ingest bare job vs convert wrapped), structured error schema, pagination for other list routes, idempotency keys on additional POST routes.
- Replace stub headers with IdP-verified bearer tokens; derive `guardianId`/`familyId` from the token, never from client-supplied headers.
- New endpoints: family/guardian/kid-profile management, consent grant, production withdrawal with verified identity, enrollment create/activate with capture upload sessions, presigned upload initiation and completion, job output preview/stream (guardian-auth only), release.
- Rate limiting and malformed-body handling (`400`).

### Read the approved lesson catalog

`GET /v1/families/{familyId}/review-summary` accepts the same local guardian headers and no query parameters. A private, uncached response contains `familyId`, `readyToPrepare` (currently eligible queued demo conversions), `needsReview` (the pending queue), `stoppedConversions` (failed or cancelled conversions only), `pastDecisions` (all jobs with approved or rejected status), `approved` (the current eligible catalog) and `media: "not_served"`. Counts cover all pages. Optional `repeatedApprovalSources` counts distinct, case-sensitive source references with two or more currently eligible approvals. Omit it at zero. It cannot exceed half of `approved`. Hidden lessons and ineligible decisions do not contribute. Clients can request a breakdown with `X-Include-Unlisted-Approvals: 1`. Without that exact value the response retains its earlier shape. Responses vary on that header and stay private and uncached. On request, when `pastDecisions` exceeds `approved`, the service includes `unlistedApprovals`, the number of jobs in approved status minus eligible lessons. It is zero when rejections account for the whole difference and cannot exceed that difference. If an older service omits the field when a gap exists, the count is unknown. The eligible catalog is a subset of approved jobs, so `approved` cannot exceed `pastDecisions`. Do not add these two counts together. The summary omits source references, identifiers for individual jobs, audit details and media. The counts confer no permission to act. Opening a queue reads current data and all action checks still apply.

Send `X-Include-Stop-Counts: 1` on the family summary to receive `failedConversions`, an integer from zero through `stoppedConversions`. Subtract it from the stopped total to get cancellations. These two groups partition the stopped conversions. An absent breakdown for a positive total leaves both groups unknown. The response varies by both optional headers and contains no failure details. Older clients receive the original fields.

`GET /v1/families/{familyId}/approved-lessons` returns the currently eligible lesson metadata for the authenticated family. Each item contains `jobId`, `sourceRef` and `approvedAt`, ordered by most recent approval. With no query, the complete response contains only `familyId`, `lessons` and `media: "not_served"`. The service checks the recorded approval, current linked enrollment and consent on every call. It returns an empty list when no lesson qualifies. Guardian review history retains the original decision when a lesson later loses eligibility.

The catalog preserves the recorded `approvedAt` string, including its UTC offset and fractional seconds. It orders approvals by the instant they represent, newest first. For the 2016 leap second, the order is `2017-01-01T00:00:00Z`, then `2016-12-31T23:59:60Z`, then `2016-12-31T23:59:59.9999Z`. The timestamps `2017-01-01T05:29:60+05:30` and `2016-12-31T23:59:60Z` represent the same leap second. When approval instants are equal, job IDs sort in ascending order.

To request a page, append `?limit=25`. The server accepts unpadded decimal limits from 1 through 100. Each page adds `nextCursor`. If it is a string, pass it unchanged as the URL-encoded `cursor` query value. A request with only `cursor` uses a limit of 25. A null cursor marks the final page, including an empty page.

The cursor records a position in the approval order for this family. The next read starts strictly after the original approval instant and job ID, even if the lesson at that position has since lost eligibility. Each page rechecks its lessons against current consent and enrollment. Withdrawn lessons disappear from subsequent reads. To see new approvals that sort before the cursor, start again from the first page.

Both identity headers and the path's family scope are checked before the query. Missing identity returns HTTP 401, a malformed family identifier returns 400 with `invalid_resource_id`, and a different family in the path returns 403 with `wrong_family`. Unknown or repeated query parameters and invalid limits return 400 with `invalid_approved_lesson_query`. Empty, malformed, unknown and other-family cursors all return 400 with `invalid_approved_lesson_cursor`. [OpenAPI contract](../api/openapi.json)

### Read recorded activity for one job

Send `GET /v1/families/{familyId}/jobs/{jobId}/activity` with the guardian and family headers. Encode each ID as a separate path segment. For a known job, HTTP 200 returns `familyId`, `jobId` and `events`. Each event contains only `id`, `kind` and `at`. The service returns conversion queueing, conversion refusal, review approval and review rejection records from this job’s family. The OpenAPI contract lists their wire names. [API schema](../api/openapi.json)

Events appear in the order the local review service recorded them, earliest append first. A repeated event ID can describe a separate append. An empty list means the service has no qualifying entries for that job. The read uses the process-lifetime audit log and leaves job state untouched. A malformed path identifier returns HTTP 400, missing identity headers return 401, and a family path that differs from the header returns 403. Missing jobs and jobs owned by another family both return 404. If the activity store cannot complete the read, the service returns HTTP 503 with `activity_unavailable`. Retry the read to retrieve the recorded entries.
