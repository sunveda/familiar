import { useRef, useState } from 'react';
import { ApiError, type ReviewApiClient } from '../api/client';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';

export type EnrollmentOperation = { id: string; action: 'revoke' | 'delete' };
type Result = { at: string } | { error: unknown } | 'cleanupFailed' | 'unknown' | 'sending';

export function focusControl(element: HTMLElement | null) {
  element?.focus();
}

export function EnrollmentAction({
  client,
  operation,
  cancel,
  complete,
  setSubmitting,
}: {
  client: ReviewApiClient;
  operation: EnrollmentOperation;
  cancel: () => void;
  complete: (at: string) => Promise<void>;
  setSubmitting: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<Result>();
  const submitted = useRef(false);
  const { id, action } = operation;
  const deleting = action === 'delete';

  async function submit() {
    if (submitted.current) return;
    submitted.current = true;
    setSubmitting(true);
    setResult('sending');
    try {
      const at = deleting
        ? await client.deleteLinkedEnrollment(id)
        : await client.revokeLinkedEnrollment(id);
      setResult({ at });
      await complete(at);
    } catch (error) {
      if (
        deleting &&
        error instanceof ApiError &&
        error.status === 503 &&
        error.code === 'artifact_cleanup_failed'
      ) {
        submitted.current = false;
        setResult('cleanupFailed');
      } else {
        setResult(
          error instanceof ApiError && [400, 401, 403, 404, 409].includes(error.status)
            ? { error }
            : 'unknown',
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (result === 'sending')
    return (
      <p role="status">{t(deleting ? 'consent.deletingOne' : 'consent.revokingOne', { id })}</p>
    );
  if (result === 'cleanupFailed')
    return (
      <>
        <p role="alert" ref={focusControl} tabIndex={-1}>
          {t('consent.cleanupFailed', { id })}
        </p>
        <button type="button" onClick={submit}>
          {t('consent.retryCleanup', { id })}
        </button>
      </>
    );
  if (result === 'unknown')
    return (
      <p role="alert" ref={focusControl} tabIndex={-1}>
        {t(deleting ? 'consent.deleteOneUnknown' : 'consent.revokeOneUnknown', { id })}
      </p>
    );
  if (result && 'error' in result)
    return (
      <p role="alert" ref={focusControl} tabIndex={-1}>
        {errorMessage(result.error, t)}
      </p>
    );
  if (result)
    return (
      <p role="status" ref={focusControl} tabIndex={-1}>
        {t(deleting ? 'consent.deletedOne' : 'consent.revokedOne', { id })}{' '}
        <time dateTime={result.at}>{result.at}</time>
      </p>
    );
  return (
    <fieldset>
      <legend>{t(deleting ? 'consent.deleteOnePrompt' : 'consent.revokeOnePrompt', { id })}</legend>
      <p>{t(deleting ? 'consent.deleteOneEffect' : 'consent.revokeOneEffect')}</p>
      <button type="button" ref={focusControl} onClick={cancel}>
        {t('review.cancel')}
      </button>{' '}
      <button type="button" onClick={submit}>
        {t(deleting ? 'consent.deleteOneConfirm' : 'consent.revokeOneConfirm')}
      </button>
    </fieldset>
  );
}
