import { useLayoutEffect, useRef, useState } from 'react';
import { observePageVisibility } from './pageVisibility';
import type { EnrollmentView } from '../api/types';
import { ApiError, confirmsEnrollmentStart, type ReviewApiClient } from '../api/client';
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
  const [phase, setPhase] = useState<'confirm' | 'sending' | 'unknown' | 'refused' | 'expired'>(
    'confirm',
  );
  const [cause, setCause] = useState<unknown>();
  const key = useRef<string | null>(null);
  const committed = useRef<EnrollmentView | null>(null);
  const busy = useRef(false);

  const visible = useRef(false);
  const expired = useRef(false);
  useLayoutEffect(
    () =>
      observePageVisibility((shown) => {
        visible.current = shown;
        if (!shown && !busy.current && key.current === null) {
          expired.current = true;
          setPhase((current) => (current === 'confirm' ? 'expired' : current));
        }
      }),
    [],
  );

  async function submit() {
    if (!visible.current || expired.current) return;
    if (busy.current || (phase !== 'confirm' && phase !== 'unknown')) return;
    busy.current = true;
    setSubmitting(true);
    setPhase('sending');
    try {
      key.current ??= crypto.randomUUID();
      const created = (committed.current ??= await client.startEnrollment(consentId, key.current));
      // Recover the latest receipt and its scoped enrollment status, including a later withdrawal.
      const details = await client.receiptDetails(consentId);
      if (!details.enrollments.some((e) => confirmsEnrollmentStart(created, e)))
        throw new ApiError(502, 'enrollment_link_unconfirmed', null);
      complete(details, created.id);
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

  if (phase === 'expired') return <p role="status">{t('consent.enrollmentExpired')}</p>;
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
