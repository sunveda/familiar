import { activateEnrollment, type AuthContext } from '../../../packages/shared/src/index';
import { demoConsentPolicy } from './grant';
import { enrollmentView } from './start-enrollment';
import type { ReviewStore } from './store';

const markerType = 'application/vnd.familiar.synthetic-enrollment';

export function activateSyntheticEnrollment(
  store: ReviewStore,
  id: string,
  ctx: AuthContext,
  at: string,
) {
  const enrollment = store.getEnrollment(id);
  if (
    !enrollment ||
    enrollment.guardianId !== ctx.guardianId ||
    enrollment.familyId !== ctx.familyId
  )
    return { status: 404, body: { error: 'not_found' } };
  if (store.isFamilySuspended(ctx.familyId))
    return { status: 403, body: { error: 'family_suspended' } };
  if (enrollment.status !== 'pending' && enrollment.status !== 'active')
    return { status: 409, body: { error: 'illegal_transition' } };
  const consent = store.getConsent(enrollment.consentRecordId);
  if (
    !consent ||
    consent.affirmationMethod !== 'explicit_ui' ||
    consent.policyVersion !== demoConsentPolicy.version
  )
    return { status: 403, body: { error: 'insufficient_consent' } };
  const transition = activateEnrollment(enrollment, consent, at, {
    familyId: ctx.familyId,
    acceptActive: true,
  });
  if (!transition.ok)
    return transition.errorCode === 'consent_revoked' ||
      transition.errorCode === 'illegal_transition'
      ? { status: 409, body: { error: transition.errorCode } }
      : { status: 403, body: { error: 'insufficient_consent' } };
  if (enrollment.status === 'active') {
    if (enrollment.artifactRef?.contentType !== markerType)
      return { status: 409, body: { error: 'illegal_transition' } };
    return { status: 200, body: { enrollment: enrollmentView(enrollment) } };
  }
  if (enrollment.artifactRef) return { status: 409, body: { error: 'illegal_transition' } };
  if (!store.syntheticSamples) return { status: 503, body: { error: 'sample_unavailable' } };
  let sample;
  try {
    sample = store.syntheticSamples.put({
      familyId: ctx.familyId,
      enrollmentId: id,
      actorGuardianId: ctx.guardianId,
      at,
      contentType: markerType,
      bytes: Uint8Array.of(1, 2, 3),
    });
  } catch {
    return { status: 503, body: { error: 'sample_unavailable' } };
  }
  if (!sample.ok) return { status: 503, body: { error: 'sample_unavailable' } };
  const active = { ...transition.enrollment, artifactRef: sample.artifactRef };
  store.putEnrollment(active);
  return { status: 200, body: { enrollment: enrollmentView(active) } };
}
