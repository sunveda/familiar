import { useRef, useState } from 'react';
import { ApiError, type ReviewApiClient } from '../api/client';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';

type Result = { revokedAt: string } | { error: unknown } | 'unknown' | 'sending';

export function focusRevocationControl(element: HTMLElement | null) {
  element?.focus();
}

export function EnrollmentRevocation({
  client,
  id,
  cancel,
  onRevoked,
  setSubmitting,
}: {
  client: ReviewApiClient;
  id: string;
  cancel: () => void;
  onRevoked: (revokedAt: string) => Promise<void>;
  setSubmitting: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<Result>();
  const submitted = useRef(false);

  async function revoke() {
    if (submitted.current) return;
    submitted.current = true;
    setSubmitting(true);
    setResult('sending');
    try {
      const revokedAt = await client.revokeLinkedEnrollment(id);
      setResult({ revokedAt });
      await onRevoked(revokedAt);
    } catch (error) {
      setResult(
        error instanceof ApiError && [400, 401, 403, 404, 409].includes(error.status)
          ? { error }
          : 'unknown',
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (result === 'sending') return <p role="status">{t('consent.revokingOne', { id })}</p>;
  if (result === 'unknown')
    return (
      <p role="alert" ref={focusRevocationControl} tabIndex={-1}>
        {t('consent.revokeOneUnknown', { id })}
      </p>
    );
  if (result && 'error' in result)
    return (
      <p role="alert" ref={focusRevocationControl} tabIndex={-1}>
        {errorMessage(result.error, t)}
      </p>
    );
  if (result)
    return (
      <p role="status" ref={focusRevocationControl} tabIndex={-1}>
        {t('consent.revokedOne', { id })}{' '}
        <time dateTime={result.revokedAt}>{result.revokedAt}</time>
      </p>
    );
  return (
    <fieldset>
      <legend>{t('consent.revokeOnePrompt', { id })}</legend>
      <p>{t('consent.revokeOneEffect')}</p>
      <button type="button" ref={focusRevocationControl} onClick={cancel}>
        {t('review.cancel')}
      </button>{' '}
      <button type="button" onClick={revoke}>
        {t('consent.revokeOneConfirm')}
      </button>
    </fieldset>
  );
}
