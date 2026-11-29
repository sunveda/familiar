import { useRef, useState } from 'react';
import { ApiError, type ReviewApiClient } from '../api/client';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';

type Details = Awaited<ReturnType<ReviewApiClient['receiptDetails']>>;

export function EnrollmentStart({
  client,
  consentId,
  setSubmitting,
  cancel,
  complete,
}: {
  client: ReviewApiClient;
  consentId: string;
  setSubmitting: (sending: boolean) => void;
  cancel: () => void;
  complete: (details: Details, id: string) => void;
}) {
  const { t } = useI18n();
  const [phase, setPhase] = useState<'confirm' | 'sending' | 'unknown' | 'refused'>('confirm');
  const [cause, setCause] = useState<unknown>();
  const key = useRef<string | null>(null);
  const committed = useRef<string | null>(null);
  const busy = useRef(false);

  async function submit() {
    if (busy.current || (phase !== 'confirm' && phase !== 'unknown')) return;
    busy.current = true;
    setSubmitting(true);
    setPhase('sending');
    try {
      key.current ??= crypto.randomUUID();
      if (!committed.current) {
        const created = await client.startEnrollment(consentId, key.current);
        committed.current = created.id;
      }
      // Recover the latest receipt and its scoped enrollment status, including a later withdrawal.
      const details = await client.receiptDetails(consentId);
      if (
        !details.enrollments.some(
          (e) => e.id === committed.current && e.modality === 'voice_and_face',
        )
      )
        throw new ApiError(502, 'enrollment_link_unconfirmed', null);
      complete(details, committed.current);
    } catch (error) {
      const refused =
        key.current === null ||
        (error instanceof ApiError && [400, 401, 403, 404, 409, 413, 415].includes(error.status));
      setCause(refused ? error : undefined);
      // A refused retry cannot settle an earlier write whose response was lost.
      setPhase(refused && phase === 'confirm' && !committed.current ? 'refused' : 'unknown');
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }

  return (
    <fieldset>
      <legend>{t('consent.enrollmentPrompt', { id: consentId })}</legend>
      <p>{t('consent.enrollmentNote')}</p>
      {phase === 'refused' && <p role="alert">{errorMessage(cause, t)}</p>}
      {phase === 'unknown' && (
        <p role="alert">
          {t('consent.enrollmentUnknown')}
          {cause !== undefined && <> {errorMessage(cause, t)}</>}
        </p>
      )}
      {phase === 'sending' && <p role="status">{t('consent.enrollmentSending')}</p>}
      {phase === 'confirm' && (
        <button type="button" onClick={cancel}>
          {t('review.cancel')}
        </button>
      )}{' '}
      {phase !== 'refused' && (
        <button type="button" disabled={phase === 'sending'} onClick={submit}>
          {t(phase === 'unknown' ? 'consent.retryEnrollment' : 'consent.enrollmentConfirm')}
        </button>
      )}
    </fieldset>
  );
}
