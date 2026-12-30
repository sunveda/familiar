import { useId, useLayoutEffect, useRef, useState } from 'react';
import { observePageVisibility } from './pageVisibility';
import {
  ApiError,
  enrollmentDatesConflict,
  isReceiptTime,
  type EnrollmentImpact,
  type EnrollmentSelection,
  type ReviewApiClient,
} from '../api/client';
import { errorMessage } from '../errors';
import { ImpactCounts } from './ImpactCounts';
import { useI18n } from '../i18n';

export type EnrollmentOperation = EnrollmentSelection & {
  action: 'activate' | 'revoke' | 'delete';
  unverified: boolean;
  receiptWarning: 'consent.withdrawnLink' | 'consent.missingScope' | null;
};

export function EnrollmentTime({ at, event }: { at: unknown; event: 'created' | 'revoked' }) {
  const { t } = useI18n();
  if (!isReceiptTime(at)) return null;
  return (
    <span>
      {t(event === 'created' ? 'consent.enrollmentCreated' : 'consent.enrollmentRevoked')}{' '}
      <time dateTime={at}>{at}</time>
    </span>
  );
}

// Older list responses may omit the type. Never infer it from the receipt's scopes.
export function enrollmentTypeKey(modality: unknown) {
  switch (modality) {
    case 'voice':
      return 'consent.typeVoice';
    case 'face':
      return 'consent.typeFace';
    case 'voice_and_face':
      return 'consent.typeBoth';
    default:
      return 'consent.typeUnknown';
  }
}

export const operationCopy = {
  activate: {
    label: 'consent.activateOne',
    prompt: 'consent.activateOnePrompt',
    effect: 'consent.activateOneEffect',
    confirm: 'consent.activateOneConfirm',
    sending: 'consent.activatingOne',
    unknown: 'consent.activateOneUnknown',
    done: 'consent.activatedOne',
  },
  revoke: {
    label: 'consent.revokeOne',
    prompt: 'consent.revokeOnePrompt',
    effect: 'consent.revokeOneEffect',
    confirm: 'consent.revokeOneConfirm',
    sending: 'consent.revokingOne',
    unknown: 'consent.revokeOneUnknown',
    done: 'consent.revokedOne',
  },
  delete: {
    label: 'consent.deleteOne',
    prompt: 'consent.deleteOnePrompt',
    effect: 'consent.deleteOneEffect',
    confirm: 'consent.deleteOneConfirm',
    sending: 'consent.deletingOne',
    unknown: 'consent.deleteOneUnknown',
    done: 'consent.deletedOne',
  },
} as const;
export type EnrollmentConfirmation = {
  at: string | null;
  approvedLessonsHidden?: number;
  lessonEstimate?: number;
  conversionsCancelled?: number;
  conversionEstimate?: number;
};

export function RemovalCounts({ confirmation }: { confirmation: EnrollmentConfirmation }) {
  const { t } = useI18n();
  function metric(label: string, count?: number, estimate?: number) {
    if (count === undefined) return null;
    return (
      <>
        <strong className="removed-lessons">
          {label} ({count})
        </strong>
        {estimate !== undefined && estimate !== count && (
          <small>{t('consent.lastEstimate', { count: estimate })}</small>
        )}
      </>
    );
  }
  return (
    <>
      {metric(
        t('consent.cancelledHere'),
        confirmation.conversionsCancelled,
        confirmation.conversionEstimate,
      )}
      {metric(
        t('consent.lessonsHidden'),
        confirmation.approvedLessonsHidden,
        confirmation.lessonEstimate,
      )}
    </>
  );
}

type Result =
  | (EnrollmentConfirmation & { refreshNeeded?: boolean })
  | { error: unknown }
  | 'cleanupFailed'
  | 'unknown'
  | 'sending';

export function focusControl(element: HTMLElement | null) {
  element?.focus();
}

type EnrollmentSnapshot = { current: EnrollmentImpact; previous?: EnrollmentImpact };

// This read is advisory. A slow or unavailable preview must never delay removal.
function AffectedLessons({
  impact,
  check,
}: {
  impact: EnrollmentSnapshot | 'loading' | 'failed' | undefined;
  check: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <button type="button" onClick={check} aria-disabled={impact === 'loading'}>
        {t(
          !impact
            ? 'consent.checkLessons'
            : impact === 'loading'
              ? 'consent.checkingImpact'
              : 'consent.refreshImpact',
        )}
      </button>
      <div role="status" aria-atomic="true">
        {impact === 'failed' && <p>{t('consent.lessonCheckFailed')}</p>}
        {typeof impact === 'object' && <ImpactCounts {...impact} />}
      </div>
    </>
  );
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
  complete: (confirmation: EnrollmentConfirmation) => Promise<boolean>;
  setSubmitting: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<Result>();
  const submitted = useRef(false);
  const [expired, setExpired] = useState(false);
  // Block a stale click synchronously, before React removes the confirmation.
  const left = useRef(false);
  useLayoutEffect(
    () =>
      observePageVisibility((visible) => {
        if (!visible) {
          left.current = true;
          setExpired(true);
        }
      }),
    [],
  );
  const { id, action } = operation;
  const descriptionId = useId();
  const description = (
    <p className="enrollment-history" id={descriptionId}>
      <span>{t(enrollmentTypeKey(operation.modality))}</span>{' '}
      {operation.unverified && <strong>{t('consent.unverifiedStatus')}</strong>}{' '}
      {operation.receiptWarning && <strong>{t(operation.receiptWarning)}</strong>}{' '}
      <EnrollmentTime event="created" at={operation.createdAt} />{' '}
      {!operation.unverified && <EnrollmentTime event="revoked" at={operation.revokedAt} />}{' '}
      {enrollmentDatesConflict(operation) && <strong>{t('consent.enrollmentDateConflict')}</strong>}
    </p>
  );
  const copy = operationCopy[action];

  const [impact, setImpact] = useState<EnrollmentSnapshot | 'loading' | 'failed'>();
  async function check() {
    if (impact === 'loading') return;
    setImpact('loading');
    try {
      const current = await client.previewEnrollmentImpact(id);
      setImpact(typeof impact === 'object' ? { current, previous: impact.current } : { current });
    } catch {
      setImpact('failed');
    }
  }

  async function submit() {
    if (submitted.current || left.current) return;
    // Snapshot only a visible estimate. A cleanup retry has no preview of its own.
    const estimate =
      !result && typeof impact === 'object' && impact.current.enrollmentId === id
        ? impact.current
        : undefined;
    submitted.current = true;
    setImpact(undefined);
    setSubmitting(true);
    setResult('sending');
    try {
      let confirmation: EnrollmentConfirmation = { at: null };
      if (operation.action === 'activate') await client.activateSample(operation);
      else if (operation.action === 'revoke')
        confirmation = await client.revokeLinkedEnrollment(operation);
      else confirmation = await client.deleteLinkedEnrollment(operation);
      // Keep activation pending until the reread can confirm the selected grant.
      if (action !== 'activate') {
        if (estimate) {
          confirmation = { ...confirmation };
          if (
            confirmation.approvedLessonsHidden !== undefined &&
            estimate.approvedLessons !== confirmation.approvedLessonsHidden
          )
            confirmation.lessonEstimate = estimate.approvedLessons;
          if (
            confirmation.conversionsCancelled !== undefined &&
            estimate.conversions !== confirmation.conversionsCancelled
          )
            confirmation.conversionEstimate = estimate.conversions;
        }
        setResult(confirmation);
      }
      // A read failure cannot undo the server's confirmed write.
      if (!(await complete(confirmation).catch(() => false)))
        setResult(action === 'activate' ? 'unknown' : { ...confirmation, refreshNeeded: true });
    } catch (error) {
      if (
        action === 'delete' &&
        error instanceof ApiError &&
        error.status === 503 &&
        error.code === 'artifact_cleanup_failed'
      ) {
        submitted.current = false;
        setResult('cleanupFailed');
      } else {
        setResult(
          error instanceof ApiError &&
            ([400, 401, 403, 404, 409].includes(error.status) ||
              (action === 'activate' &&
                error.status === 503 &&
                error.code === 'sample_unavailable'))
            ? { error }
            : 'unknown',
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (result === 'sending') return <p role="status">{t(copy.sending, { id })}</p>;
  // Preserve outcomes for writes already sent, including an incomplete deletion.
  if (expired && !result)
    return (
      <p role="status" ref={focusControl} tabIndex={-1}>
        {t('consent.operationExpired', { id })}
      </p>
    );
  if (result === 'cleanupFailed')
    return (
      <>
        <p role="alert" ref={focusControl} tabIndex={-1}>
          {t(expired ? 'consent.cleanupExpired' : 'consent.cleanupFailed', { id })}
        </p>
        {description}
        {!expired && (
          <button type="button" onClick={submit} aria-describedby={descriptionId}>
            {t('consent.retryCleanup', { id })}
          </button>
        )}
      </>
    );
  if (result === 'unknown')
    return (
      <p role="alert" ref={focusControl} tabIndex={-1}>
        {t(copy.unknown, { id })}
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
      <p className="enrollment-confirmation" role="status" ref={focusControl} tabIndex={-1}>
        {t(copy.done, { id })} {result.at && <time dateTime={result.at}>{result.at}</time>}
        <RemovalCounts confirmation={result} />
        {result.refreshNeeded && <span>{t('consent.refreshConfirmed')}</span>}
      </p>
    );
  return (
    <fieldset aria-describedby={descriptionId}>
      <legend>{t(copy.prompt, { id })}</legend>
      {description}
      <p>{t(copy.effect)}</p>
      {action !== 'activate' && <AffectedLessons impact={impact} check={check} />}
      <button type="button" ref={focusControl} onClick={cancel}>
        {t('review.cancel')}
      </button>{' '}
      <button type="button" onClick={submit}>
        {t(copy.confirm)}
      </button>
    </fieldset>
  );
}
