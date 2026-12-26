import { Fragment, useState } from 'react';
import type { ReviewApiClient, WithdrawalPreview } from '../api/client';
import { useI18n } from '../i18n';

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
  const [result, setResult] = useState<'idle' | 'loading' | 'failed' | Snapshot>('idle');
  async function check() {
    if (result === 'loading') return;
    setResult('loading');
    try {
      const current = await client.previewWithdrawal(receiptId);
      setResult(typeof result === 'object' ? { current, previous: result.current } : { current });
    } catch {
      setResult('failed');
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
        onClick={() => onConfirm(typeof result === 'object' ? result.current : undefined)}
      >
        {t('consent.withdrawConfirm')}
      </button>
    </fieldset>
  );
}
