import { useState } from 'react';
import type { ReviewApiClient, WithdrawalPreview } from '../api/client';
import { useI18n } from '../i18n';

// Mounted only during confirmation for one receipt. Closing the prompt
// discards its snapshot, including a response that arrives after cancellation.
export function WithdrawalImpact({
  client,
  receiptId,
}: {
  client: ReviewApiClient;
  receiptId: string;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<'idle' | 'loading' | 'failed' | WithdrawalPreview>('idle');
  async function check() {
    if (result === 'loading') return;
    setResult('loading');
    try {
      setResult(await client.previewWithdrawal(receiptId));
    } catch {
      setResult('failed');
    }
  }
  return (
    <div>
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
              <dt>{t('consent.impactEnrollments')}</dt>
              <dd>{result.enrollments}</dd>
              <dt>{t('consent.impactConversions')}</dt>
              <dd>{result.conversions}</dd>
              <dt>{t('consent.impactLessons')}</dt>
              <dd>{result.approvedLessons}</dd>
            </dl>
            <p>{t('consent.impactSnapshot')}</p>
          </>
        )}
      </div>
    </div>
  );
}
