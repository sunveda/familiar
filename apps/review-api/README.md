# review-api (stub)

Guardian preview, approve/reject, and enrollment revoke. Kids do not use this API to skip review.

**No media streaming or biometric I/O in this stub.** Handlers return JSON descriptors only. Auth is the shared **stub** (`mode: 'stub'`). **Production auth is blocked / not ready** — not an IdP, OIDC, or JWT verifier. No secrets. Family isolation: `assertSameFamily` fail-closed. See [docs/auth-tenancy.md](../../docs/auth-tenancy.md).

Guardian sequence: [docs/guardian-flow.md](../../docs/guardian-flow.md). Convert gate: canonical `convertJobMayRun`.

## Intended routes

| Method | Path | Behavior |
| --- | --- | --- |
| `GET` | `/health` | Liveness |
| `POST` | `/v1/families/:familyId/approved-lessons/hide` | Any same-family demo guardian can submit the exact catalog row as JSON. A stale selection returns 409. An identical retry returns the original outcome. |
| `GET` | `/families/:familyId/jobs` | List jobs for that family; use `?status=needs_review&limit=25` for the paged review queue |
| `GET` | `/jobs/:id` | Job status + `previewReady`; stub tenancy (`x-family-id` must match) |
| `GET` | `/jobs/:id/preview` | Auth first: 401 → 404 → 403 → **501** (never streams preview bytes) |
| `GET` | `/jobs/:id/media` | Same ordering as preview; **501** only after auth + family check |
| `POST` | `/v1/families/:familyId/jobs/:jobId/approve` | Approve after checking current consent for staged lessons. Send an empty body and one [retry key](../../docs/api-contracts.md#retrying-a-guardian-decision). |
| `POST` | `/v1/families/:familyId/jobs/:jobId/reject` | Reject a pending review with the same request rules. |
| `POST` | `/jobs/:id/approve` | `needs_review` → `approved`; appends `review_approved` |
| `POST` | `/jobs/:id/reject` | `needs_review` → `rejected`; appends `review_rejected` |
| `GET` | `/v1/conversion-targets` | Suggest only this guardian’s currently consented conversion enrollment IDs. No job is created. |
| `POST` | `/v1/ingest-jobs/:id/conversions` | Queue a staged source from the local ingest service against an explicitly selected enrollment. Send `targetEnrollmentId` and an `Idempotency-Key`. The web demo includes `expectedSourceSha256` to reject a changed lesson. [Contract and retry behavior](../../docs/api-contracts.md#queue-a-conversion-from-a-staged-source). |
| `GET` | `/consent-policy` | Show the demo policy version and offered scopes |
| `GET` | `/consents` | List the current guardian’s receipts, newest first. Filter by `status=active` or `status=withdrawn` and page using `limit` and `cursor`. |
| `POST` | `/consents` | Record a guardian’s explicit scope selections |
| `GET` | `/consents/:id` | Reopen the granting guardian’s current receipt, including its withdrawal time |
| `POST` | `/consents/:id/revoke` | Withdraw consent, revoke bound enrollments and cancel unfinished conversions in this review store |
| `GET` | `/v1/consents/:id/enrollments` | Inspect enrollment statuses for an owned receipt, including after withdrawal. |
| `POST` | `/v1/consents/:id/enrollments` | Start a metadata-only enrollment with an empty body and a required retry key. Reuse the key and receipt to recover the current status. |
| `POST` | `/consents/:id/enrollments` | Start a pending enrollment using your own active voice and face consent. Send an empty body and use the same `Idempotency-Key` when retrying. |
| `GET` | `/families/:id/enrollments` | List the current guardian’s enrollment IDs, modalities, statuses and lifecycle timestamps, including deleted records |
| `POST` | `/v1/enrollments/:id/activate-sample` | Activate one pending demo enrollment with a server-generated marker. Send an empty body. A retry rechecks consent and returns the same active record. |
| `POST` | `/v1/enrollments/:id/revoke` | Revoke one owned enrollment with an empty body. Its unfinished local conversions are cancelled. The consent receipt stays active. |
| `POST` | `/enrollments/:id/revoke` | Shared state machine + fail closed for convert |
| `POST` | `/v1/enrollments/:id/delete` | Delete one owned enrollment with an empty body. A 503 means sample cleanup needs another attempt. Success returns lifecycle metadata, including the original deletion time. |
| `POST` | `/enrollments/:id/delete` | Owning guardian removes the sample and cancels unfinished conversions targeting the enrollment |

Stub headers (**not production auth** — production auth is blocked): **both** `x-family-id` and `x-guardian-id` on family-scoped routes. Parsed by `@familiar/shared` `resolveAuthContextFromHeaders`. Cross-family → 403 (`assertSameFamily`); missing ids → 401. Health is public. Preview/media authenticate and authorize **before** answering 501 (401 missing ids → 404 unknown job → 403 other family → 501); they never stream bytes. Do not add JWT/OIDC verification here.

In-memory store only. `AuditEvent`s append to the shared in-memory `AuditLog` (process lifetime, family-isolated `listByFamily`). Not durable; never log biometrics. See [docs/audit.md](../../docs/audit.md).

Set `FAMILIAR_DEMO_HISTORY=1` for [local demo history](../../docs/audit.md#local-demo-history) on a private development machine. The optional file records event kinds and local timing only.

### Suspend the demo family

Start the review service from the repository root with `npm run start -w @familiar/review-api -- --operator`. In its terminal, type `suspend demo-family` and press Return. Only the seeded family can be suspended from this terminal. The command is optional, has no HTTP equivalent and cannot resume a suspended family. Restarting the demo clears all in-memory data and reseeds the examples.

Try approving a lesson before suspension. Refresh the catalog afterward. The approval remains in decision history but leaves the catalog. Try preparing a queued job or approving another one. The review service refuses both. Guardians can still cancel a queued job, reject a pending review, withdraw consent, revoke an enrollment or delete its sample. These actions are separate from suspension.

The local control interrupts active child workers and guards new writes, including writes delayed by a source lookup. It leaves audit history intact. It cannot clear a screen already open on another device, control the standalone Python services or enforce a persistent production suspension.

### Local preparation worker

Preparing a staged lesson requires Python 3.11+ as `python3` on PATH. Start the service as usual. It launches one isolated Python process for the job, using the existing convert runner and mock backend. Only identifiers, eligibility fields and scope names cross the pipe. Lesson references, sample handles and stage results stay out of it. There is no separate worker server to start.

Simultaneous requests for the same queued job share the worker. A router handles up to four workers at once. A missing interpreter, full pool, broken handshake or five-second timeout leaves an otherwise eligible lesson queued and returns HTTP 503. After checking status, retry with the same job ID. Changing the job, enrollment or consent invalidates that attempt and signals the child to stop. Its slot stays occupied until the process closes. If eligibility was restored, retry the queued job after HTTP 503. Withdrawal or cancellation takes precedence. [Consent checks](../../docs/consent-gate.md#queued-job-identity)

### Consent at decision time

When a staged source enters this local queue, the store remembers the selected enrollment's guardian and consent receipt alongside the original job. Preparing and approving that lesson require the same source, family, requester, target, signer and receipt, plus current conversion permission. Another guardian in the family can still review the lesson.

A changed selection or invalid grant during approval cancels the pending job and returns HTTP 403 with `convert_refused`. The store records the refusal without issuing an approval receipt. Refresh the job to see its cancelled status. A guardian can still reject a pending job. Normal withdrawal and enrollment removal already cancel unfinished jobs.

A retry with an existing decision key returns the historical receipt. The approved catalog independently rechecks eligibility and the original selection before showing the lesson. Seeded metadata-only examples have no queue receipt and retain their separate review flow. The original binding lasts only for the life of this in-memory service.

## Run (after `npm install` at repo root)

```bash
npm run start -w @familiar/review-api
npm test -w @familiar/review-api
```


The local demo listens on `127.0.0.1:3000`. Set `REVIEW_API_PORT` to choose another port. One synthetic job starts in `needs_review`. List it, approve it, then inspect its new status.

```sh
base=http://127.0.0.1:3000
curl -sS -H 'x-family-id: demo-family' -H 'x-guardian-id: demo-guardian' "$base/families/demo-family/jobs"
curl -sS -X POST -H 'Idempotency-Key: demo-decision-1' -H 'x-family-id: demo-family' -H 'x-guardian-id: demo-guardian' "$base/jobs/demo-job/approve"
curl -sS -H 'x-family-id: demo-family' -H 'x-guardian-id: demo-guardian' "$base/jobs/demo-job"
```

Guardian clients can fetch `GET /v1/openapi.json` from the same server. To exercise the versioned receipt history with the built-in synthetic guardian:

```sh
curl -sS -H 'x-family-id: demo-family' -H 'x-guardian-id: demo-guardian' "$base/v1/consents?status=active&limit=10"
```

To grant a synthetic scope, submit the policy version from `GET /v1/consent-policy`. Reuse the grant key when retrying this same action.

```sh
curl -sS -X POST -H 'x-family-id: demo-family' -H 'x-guardian-id: demo-guardian' \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: preview-demo-1' \
  -d '{"policyVersion":"demo-only","affirmed":true,"scopes":["guardian_preview"]}' "$base/v1/consents"
```

Use the returned receipt ID in `POST /v1/consents/{id}/revoke` with the same guardian and family headers. It returns the withdrawn receipt. Both actions and their responses are in the [JSON contract](../../api/openapi.json).

Repeat the approval command to receive the original decision and audit metadata. Use a fresh key for each new decision.

To try withdrawal, restart the demo and run these commands before approving the job.

```sh
curl -sS -X POST -H 'x-family-id: demo-family' -H 'x-guardian-id: demo-guardian' "$base/consents/demo-consent/revoke"
curl -sS -H 'x-family-id: demo-family' -H 'x-guardian-id: demo-guardian' "$base/jobs/demo-job"
```

The first response lists `demo-enrollment` and `demo-job`. The job now shows `cancelled` and `consent_revoked`. Repeating the withdrawal returns the original timestamp and any newly affected IDs.

To try deletion, restart the demo and send the request below. The demo seeds three synthetic bytes in its in-memory sample store.

```sh
curl -sS -X POST -H 'x-family-id: demo-family' -H 'x-guardian-id: demo-guardian' "$base/enrollments/demo-enrollment/delete"
```

The guardian and family headers must match the enrollment. Success clears the sample reference and records a deletion receipt. Repeating the request returns that receipt. If the sample store fails, the API returns 503, keeps the enrollment revoked, and retains the reference so the same request can retry cleanup. Cancellation covers jobs held in this review process.

Restart the process to reset the example and try rejection. The service returns JSON metadata. The job's enrollment and source references are synthetic identifiers.
