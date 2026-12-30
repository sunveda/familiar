# Guardian UX flow (stub)

Engineering sketch of the caregiver path. **Not legal advice.** Japan/APPI and other capture gates stay checklist-only in [consent.md](./consent.md).

Kids never enroll. `KidProfile` is not an enrollment target and must not be used as `Job.targetEnrollmentId`.

## Sequence

```
1. Onboard     Guardian creates a Family space (and optional KidProfiles)
2. Consent     Affirmative UI → ConsentRecord (enrollment + inference scopes)
3. Enroll      Enrollment starts pending → active (opaque artifactRef only)
4. Ingest      Source video job: register opaque `sourceRef` (outside git); stub stages `queued` → `staged` (no download)
5. Convert     Queue stub: explicit per-job `targetEnrollmentId` (chosen enrolled parent) + `convertJobMayRun`. Status stubs `queued` → `running` → `needs_review` (no ML)
6. Review      Job is needs_review; guardian previewReady; no kid access
7. Kids see    Only after guardian approve (status approved)
```

Skipping a step is a bug. Ingest only stages an external ref; it does not pick a convert profile. Convert queue is stubbed (no inference): it still requires an explicit `targetEnrollmentId` and a passing gate — multi-profile families are allowed; automatic any↔any pairing is not. ML remains out of scope.

```
onboard → consent → enroll → ingest (stage ref) → convert (pick profile) → review → kids
```

## Enrollment status

Canonical transitions live in [`packages/shared/src/enrollment.ts`](../packages/shared/src/enrollment.ts).

| From | To | When |
| --- | --- | --- |
| `pending` | `active` | Unrevoked, same-family `ConsentRecord` with enrollment scopes |
| `pending` | `revoked` or `deleted` | Withdraw or abandon before activation |
| `active` | `revoked` or `deleted` | Guardian revoke / delete |
| `revoked` | `deleted` | Invalidate leftover artifact refs |

**Illegal:** any → `pending` (create-only); `deleted` → anything (terminal); `revoked` → `active` (no reactivation — create a new enrollment); `active` → `pending`. Activate without consent, with the wrong family, or on a deleted record **fails closed**.

The loopback demo exercises activation with an empty `POST /v1/enrollments/{id}/activate-sample`. After validating the guardian’s current demo receipt, it puts a fixed three-byte marker in the synthetic artifact store. Deletion erases that marker. Actual capture is a separate integration.

If a guardian leaves the tab before confirming a linked enrollment action, the demo clears that confirmation. Use **Refresh** on the receipt and select the action again if it is still available. A request already sent keeps its result. If cleanup was incomplete, refresh before retrying deletion. Returning to the tab never submits an action.

Delete **nulls** `artifactRef`. This repo never stores sample bytes.

## Review (guardian only)

In the local demo, choosing approval or rejection opens a final check for the selected job. Verify the source reference, target enrollment, requesting guardian, request time and last status update. A requester can be different from the guardian who owns the enrollment. The page moves focus to the question. Cancel returns focus to the chosen action without sending a decision. Confirm sends the existing reviewed job digest. Leaving the tab clears the pending choice and returning requires a fresh read.

Use **Search all pending reviews** or the queued demo list to find a lesson by its original request date. Both UTC dates are inclusive. By default these filters use the job creation time even if the status changed later. They combine with text and enrollment in the current tab, and returning from a lesson keeps the selection. Closing search restores the previous pending page and clears the dates. History views default to the last status update. Use **Filter and sort by** in any full list to switch between the two times while keeping the same dates.

[`apps/review-api`](../apps/review-api/) is a JSON stub:

- List jobs for a family
- `previewReady` is true only when status is `needs_review` (guardian flag — not kid-visible)
- Approve / reject transition `needs_review` → `approved` / `rejected` and append `review_*` events to the in-memory `AuditLog` (not durable; see [audit.md](./audit.md))
- Revoke/delete enrollment then **reuse** canonical `convertJobMayRun` (must be false)
- **No media.** Preview/media routes authenticate and family-check first (401 → 404 → 403) and then return 501; they never stream bytes

Auth is a **stub** (`mode: 'stub'`): `x-family-id` / `x-guardian-id` are claimed ids, not cryptographic proof. **Production auth is blocked / not ready** (no IdP, OIDC, or JWT verification). Family-scoped routes require both headers and refuse cross-family mismatch (`assertSameFamily`). See [auth-tenancy.md](./auth-tenancy.md).

## Convert lock (unchanged)

TypeScript `convertJobMayRun` is canonical; Python `queue_convert_job` is the mirror. [`apps/convert`](../apps/convert/) exposes a family-scoped JSON queue (list/get/queue/cancel + status stubs). Queue still fails closed on revoked, deleted, non-enrolled, missing selection, KidProfile targets, or wrong family. See [consent-gate.md](./consent-gate.md).
