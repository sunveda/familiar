import type { IncomingMessage } from 'node:http';
import {
  consentHasEnrollmentScopes,
  consentIsActive,
  createAuditEvent,
  type AuthContext,
  type Enrollment,
} from '../../../packages/shared/src/index';
import type { ReviewStore } from './store';
import { requestResourceId } from './request-id';

export function enrollmentView({
  id,
  modality,
  status,
  createdAt,
  revokedAt,
  deletedAt,
}: Enrollment) {
  return { id, modality, status, createdAt, revokedAt, deletedAt };
}

export function startEnrollment(
  req: IncomingMessage,
  ctx: AuthContext,
  store: ReviewStore,
  consentId: string,
  requireKey: boolean,
) {
  const consent = store.getConsent(consentId);
  if (!consent || consent.guardianId !== ctx.guardianId || consent.familyId !== ctx.familyId) {
    return { status: 404, body: { error: 'not_found' } };
  }
  if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0) {
    req.resume();
    return { status: 400, body: { error: 'unexpected_body' } };
  }
  const id = requestResourceId('enrollment', req, ctx, requireKey);
  if (!id) return { status: 400, body: { error: 'invalid_idempotency_key' } };
  if (store.isFamilySuspended(ctx.familyId))
    return { status: 403, body: { error: 'family_suspended' } };
  const existing = store.getEnrollment(id);
  if (existing) {
    if (
      existing.consentRecordId !== consentId ||
      existing.familyId !== ctx.familyId ||
      existing.guardianId !== ctx.guardianId
    ) {
      return { status: 409, body: { error: 'idempotency_conflict' } };
    }
    return { status: 200, body: { enrollment: enrollmentView(existing) } };
  }
  if (!consentIsActive(consent)) return { status: 409, body: { error: 'consent_revoked' } };
  if (
    consent.affirmationMethod !== 'explicit_ui' ||
    !consentHasEnrollmentScopes(consent, 'voice_and_face')
  ) {
    return { status: 403, body: { error: 'insufficient_consent' } };
  }
  const at = new Date().toISOString();
  const enrollment: Enrollment = {
    id,
    familyId: ctx.familyId,
    guardianId: ctx.guardianId,
    consentRecordId: consentId,
    status: 'pending',
    modality: 'voice_and_face',
    artifactRef: null,
    createdAt: at,
    revokedAt: null,
    deletedAt: null,
  };
  const audit = store.recordIntendedAudit(
    createAuditEvent({
      kind: 'enrollment_created',
      familyId: ctx.familyId,
      actorGuardianId: ctx.guardianId,
      at,
      subjectRef: id,
      metadata: {
        consentRecordId: consentId,
        modality: enrollment.modality,
        status: enrollment.status,
      },
    }),
  );
  if (!audit.ok) return { status: 500, body: { error: 'enrollment_not_recorded' } };
  store.putEnrollment(enrollment);
  return { status: 201, body: { enrollment: enrollmentView(enrollment) } };
}
