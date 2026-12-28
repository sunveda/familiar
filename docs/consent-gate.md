# Convert / consent gate (source of truth)

This is an **engineering** map of the fail-closed convert check. It is not legal advice and does not invent product policy. See [consent.md](./consent.md) for principles and the pre-capture legal checklist.

## Canonical vs mirrored

| Check | Role |
| --- | --- |
| TypeScript `convertJobMayRun` in [`packages/shared/src/types.ts`](../packages/shared/src/types.ts) | **Canonical** domain rule. Shared types and TS tests lock the intended gate. |
| Python `queue_convert_job` in [`apps/convert/src/familiar_convert/pipeline.py`](../apps/convert/src/familiar_convert/pipeline.py) | **Mirror** used by the convert stub at queue time. Must refuse the same cases. |

Do not treat a green Python test as permission to weaken the TS helper, or the reverse. When the gate changes, update **both** implementations, the shared case table, and this doc in the same PR.

Python `queue_convert_job` is convert-only (it has no `job.kind`). The TS helper also returns `false` when `job.kind !== 'convert'`. That extra TS branch has no Python counterpart; document new TS-only branches here if they appear.

## Shared case table

Cross-language cases live in [`packages/shared/fixtures/convert-gate-cases.json`](../packages/shared/fixtures/convert-gate-cases.json).

- TS: `packages/shared/src/convert-gate.test.ts`
- Python: `apps/convert/tests/test_pipeline.py` (explicit fail-closed tests **plus** the fixture)

Adding a refuse/allow case without both test runners is how the implementations drift.

## What the gate checks (v0)

A convert job may run only if **all** of these hold:

1. Job kind is `convert` (TS; Python function is convert-only)
2. The requester and explicit target carry nonblank identifiers. The selected target matches the ID inside the loaded enrollment
3. Job, enrollment, and consent share the same nonblank `familyId`
4. Enrollment is bound to that `ConsentRecord` by its nonblank receipt ID and by a nonblank guardian ID identifying the same subject on both records. Identifiers are compared exactly and each must contain a character outside the Unicode separator, control and format categories.
5. The stored consent explicitly records `revokedAt: null`. A missing field cannot establish active consent
6. Enrollment status is `active` and the stored enrollment explicitly records both `revokedAt: null` and `deletedAt: null`
7. Consent scopes are a list of strings including the exact `inference_on_family_content` grant

Missing or contradictory removal fields block activation, activation retries, conversion and approved lesson access. Guardians can still revoke or delete the enrollment. Both operations preserve a recorded revocation time even when the stored status is stale. Python callers should use `ConvertRequest.from_records` to check both fields. Direct requests require an explicit `enrollment_removal_clear=True` after checking the source enrollment.

## In-family profile selection (product lock)

A family may enroll any number of consented voice+face profiles. Convert output follows the enrollment the user **explicitly chooses** for that job (`targetEnrollmentId`). It is **not** automatic “any family member ↔ any other face.”

- `requestedByGuardianId` **may differ** from `enrollment.guardianId` when both are in the same family (`job.familyId === enrollment.familyId`) and the chosen enrollment is `active` with unrevoked consent that includes `inference_on_family_content`.
- Cross-family targeting is refused.
- Missing `targetEnrollmentId` or a revoked/deleted/inactive enrollment is refused.
- Do **not** add `requestedByGuardianId === enrollment.guardianId`; that would contradict this lock.

Kids are not enrollment targets in v1 (`KidProfile` is never `targetEnrollmentId`). Auth/tenancy (`AuthContext`) is a **separate** stub — production auth is blocked — and must not weaken this gate. Family isolation stays `assertSameFamily` fail-closed ([auth-tenancy.md](./auth-tenancy.md)).

Ingest staging does **not** queue convert. After an ingest job is `staged`, convert still requires an explicit `targetEnrollmentId` and this gate (`queueConvertFromIngest` in TypeScript; Python ingest calls `queue_convert_job`). The convert app’s own queue (`queueConvertJob` / `queue_convert_job_in_store`) uses the same rule. Status stubs after queue (`queued` → `running` → `needs_review`) do not run inference.

The Python convert service checks its current enrollment and consent records on queue, start, before each mock backend stage and before publishing to guardian review. If consent is withdrawn during the last stage, it discards the stage results and records one refusal. The worker observes cancellation before dispatching the next stage. These checks see changes in the same process-local store. The local guardian demo now runs [an isolated mock worker](../apps/convert/src/review_worker.py) for each staged lesson. The child checks the queue snapshot with the Python gate and requests fresh authorization over its private pipe before each placeholder stage. The review service checks its current store at both requests and again on publication. Writing the watched job, enrollment or consent record immediately invalidates the attempt and requests termination of the local child, even during a stage. Work already performed cannot be undone. Restoring a record cannot revive an invalidated attempt. The separately launched HTTP convert service still has its own store. Distributed workers will need shared persistence or reliable delivery.

### Queued job identity

In the Python worker, the store remembers the family, requester, target enrollment, enrolled guardian, receipt ID and lesson reference at queue time. The requester may still select another consenting guardian in the same family. This check compares the original choice with the current records after the normal eligibility check. It leaves the shared eligibility rules unchanged.

A new receipt or replacement lesson needs a fresh job. Reusing a job ID cannot overwrite the original choice. Copies of job metadata without that private in-memory record cannot run. Changes before dispatch or review cancel the job and produce a refusal under the original requester, without publishing receipt IDs or partial stage results. This compares identifiers only. Production workers will need durable, immutable source versions and receipt records.

## Abuse / rate-limit hooks

Convert may take a **disabled / no-op** abuse hook after the consent gate. Real detection is not implemented. A hook must not allow a job the consent gate refused. Fail-closed consent always wins.

The [review API queue](api-contracts.md#queue-a-conversion-from-a-staged-source) also applies its own rolling admission limit only to eligible new lessons. Existing receipt lookups and replays remain available while the window is full.

The Python worker calls a configured hook once at start and once before each simulated stage. It releases the store lock so that a guardian can cancel or withdraw consent while a check is pending. After the hook returns, the worker reloads the job, checks its status, and checks the current consent and original selection again. A cancellation stands. A changed selection, withdrawn permission, callback failure or response other than an explicit boolean true prevents dispatch. The worker never includes exception text or partial stage results in the refusal. This ordering applies to the local worker and leaves the shared eligibility rules unchanged.

## `AuditEvent` emit points (in-memory stub)

Process-lifetime log: [`createAuditLog`](../packages/shared/src/audit.ts). Not durable. See [audit.md](./audit.md). [`AuditEvent`](../packages/shared/src/types.ts) is metadata-only — never log biometrics. Emit at least:

| Event kind | When |
| --- | --- |
| `consent_granted` / `consent_revoked` | Consent create or withdraw |
| `enrollment_revoked` / `enrollment_deleted` | Enrollment revoke or artifact delete |
| `convert_refused` / `convert_queued` | Convert gate refuse or queue |
| `review_approved` / `review_rejected` | Guardian review decision |

Enrollment status machine: [`packages/shared/src/enrollment.ts`](../packages/shared/src/enrollment.ts) (`pending` → `active` → `revoked` or `deleted`). Guardian sequence: [guardian-flow.md](./guardian-flow.md).
