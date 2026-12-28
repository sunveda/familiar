# Audit log (in-memory stub)

Familiar records **metadata-only** `AuditEvent`s so consent, enrollment, convert, and review actions are traceable. This slice is an **in-memory, process-lifetime** append-only list. It is **not durable**. A production store (Postgres, cloud sink, etc.) is TBD.

This is not a biometric store and not an enrollment artifact store.

## What is stored

[`AuditEvent`](../packages/shared/src/types.ts) fields only:

- `id`, `familyId`, `actorGuardianId`, `kind`, `at`
- `subjectRef` — opaque consent / enrollment / job id (never a path to samples)
- `metadata` — primitive flags and ids (`previousStatus`, `targetEnrollmentId`, …)

Canonical implementation: [`createAuditLog`](../packages/shared/src/audit.ts) (`append`, `listByFamily`, `listByJob`). Thin Python adapters live in `apps/convert` and `apps/ingest` for those process stubs.

## What must never be logged

`append` **rejects** payloads whose keys look like biometric or secret content, including:

`embedding`, `sample`, `audio`, `faceBytes`, `privateKey`, plus related aliases (`embeddings`, `secret`, `password`, `token`, media/model extensions).

Nested objects in `metadata` are also refused. Do not log voice/face samples, embeddings, media bytes, or secrets.

## Family isolation

`listByFamily(familyId)` returns only events with that `familyId`. It never returns another family’s events. Callers must not use a process-wide dump as a tenancy API.

## Emit points (this slice)

| Kind | Where it appends |
| --- | --- |
| `consent_granted` / `consent_revoked` | Shared `grantConsent` / `revokeConsent`; review-api store wrappers |
| `enrollment_created` | Local guardian starts a pending enrollment. Includes the consent receipt ID, modality and status. |
| `enrollment_revoked` / `enrollment_deleted` | review-api revoke/delete (shared enrollment machine unchanged) |
| `convert_cancelled` | Local review service, once per conversion cancelled by its requester |
| `convert_queued` / `convert_refused` | Shared convert queue + ingest handoff; Python convert/ingest stores |
| `review_approved` / `review_rejected` | review-api approve/reject |
| `lesson_hidden` | One catalog removal per approved job, with its original decision ID. The activity view exposes only event ID, kind and time. |

Convert still fail-closes via `convertJobMayRun` / `queue_convert_job` **before** any audit append. A missing audit write does not allow a refused job.

## Local demo history

To inspect the order of accepted review API events after a restart, run the synthetic demo on a private POSIX development machine with

```sh
FAMILIAR_DEMO_HISTORY=1 npm start -w @familiar/review-api
```

Each process creates a new random `.jsonl` file under `~/.familiar-demo-history/`. The directory must belong to the current user with no group or other access. Startup fails if it cannot open a private file. Leave the variable unset or use `0` to disable recording. Existing files remain until you delete them locally.

Each line contains a one-based sequence number, the local UTC recording time and an allowed event kind. For example,

```json
{"sequence":1,"recordedAt":"2026-12-28T00:00:00.000Z","kind":"artifact_stored"}
```

This diagnostic combines synthetic events across the demo process. Keep it private. There is no HTTP reader. It omits identities, identifiers, request timestamps, metadata and Python-only events. The service never reads these files or restores consent and decisions. It flushes each row synchronously for low-volume local testing. A write error issues a warning and stops recording for that run. The in-memory audit log, withdrawal and cleanup remain available. Discard incomplete runs.

## Production store (out of scope)

When a durable sink exists, keep the same event shape and forbidden-key checks. Do not weaken consent, convert, or enrollment gates to “get audit working.”

## Kind parity (TS ↔ Python)

`packages/shared/fixtures/audit-kinds.json` lists the allowed `AuditEventKind` values and forbidden metadata keys. TS (`audit.test` parity test) and the Python mirrors in `apps/convert` and `apps/ingest` (`test_audit_parity.py`) fail if `types.ts`, `audit.ts`, either `audit.py`, or the fixture diverge. Adding a kind (for example `artifact_stored` / `artifact_access_denied` from the enrollment artifact store work) means updating all of them in one change.
