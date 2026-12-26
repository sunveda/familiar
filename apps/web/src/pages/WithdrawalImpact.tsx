import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import type { ReviewApiClient, WithdrawalPreview } from '../api/client';
import { useI18n } from '../i18n';
import { observePageVisibility } from './pageVisibility';

const metrics = [
  ['enrollments', 'consent.impactEnrollments'],
  ['conversions', 'consent.impactConversions'],
  ['approvedLessons', 'consent.impactLessons'],
] as const;

type Snapshot = { current: WithdrawalPreview; previous?: WithdrawalPreview };

function focusCancel(button: HTMLButtonElement | null) {
  button?.focus();
}

// Mounted only during confirmation for one receipt. Closing the prompt
// discards its snapshot, including a response that arrives after cancellation.
export function WithdrawalImpact({
  client,
  receiptId,
  onCancel,
  onConfirm,
}: {
  client: ReviewApiClient;
  receiptId: string;
  onCancel: () => void;
  onConfirm: (preview?: WithdrawalPreview) => void;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<'idle' | 'loading' | 'failed' | 'expired' | Snapshot>(
    'idle',
  );
  const visible = useRef(false);
  const visit = useRef(0);

  useLayoutEffect(() => {
    const stop = observePageVisibility((active) => {
      visible.current = active;
      if (active) return;
      visit.current++;
      setResult((old) => (old === 'loading' || typeof old === 'object' ? 'expired' : old));
    });
    return () => {
      stop();
      visible.current = false;
      visit.current++;
    };
  }, []);

  async function check() {
    if (!visible.current || result === 'loading') return;
    const started = visit.current;
    setResult('loading');
    try {
      const current = await client.previewWithdrawal(receiptId);
      // A restored tab may have already completed a newer check for the same receipt.
      if (visit.current !== started) return;
      setResult(typeof result === 'object' ? { current, previous: result.current } : { current });
    } catch {
      if (visit.current === started) setResult('failed');
    }
  }
  return (
    <fieldset>
      <legend>{t('consent.withdrawPrompt', { id: receiptId })}</legend>
      <p>{t('consent.withdrawEffect')}</p>
      <button type="button" onClick={check} aria-disabled={result === 'loading'}>
        {t(
          result === 'idle'
            ? 'consent.previewImpact'
            : result === 'loading'
              ? 'consent.checkingImpact'
              : 'consent.refreshImpact',
        )}
      </button>
      <div role="status" aria-atomic="true">
        {result === 'expired' && <p>{t('consent.impactExpired')}</p>}
        {result === 'failed' && <p>{t('consent.impactUnavailable')}</p>}
        {typeof result === 'object' && (
          <>
            <dl className="withdrawal-impact">
              {metrics.map(([field, label]) => (
                <Fragment key={field}>
                  <dt>{t(label)}</dt>
                  <dd>
                    {result.current[field]}
                    {result.previous && result.current[field] !== result.previous[field] && (
                      <small>{t('consent.previousCount', { count: result.previous[field] })}</small>
                    )}
                  </dd>
                </Fragment>
              ))}
            </dl>
            {result.previous &&
              metrics.every(([field]) => result.current[field] === result.previous?.[field]) && (
                <p>{t('consent.countsUnchanged')}</p>
              )}
            <p>{t('consent.impactSnapshot')}</p>
          </>
        )}
      </div>
      <button type="button" ref={focusCancel} onClick={onCancel}>
        {t('review.cancel')}
      </button>{' '}
      <button
        type="button"
        onClick={() => {
          if (visible.current) onConfirm(typeof result === 'object' ? result.current : undefined);
        }}
      >
        {t('consent.withdrawConfirm')}
      </button>
    </fieldset>
  );
}
