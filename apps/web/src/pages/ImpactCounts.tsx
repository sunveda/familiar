import { Fragment } from 'react';
import type { WithdrawalPreview } from '../api/client';
import { useI18n } from '../i18n';

type Counts = Pick<WithdrawalPreview, 'conversions' | 'approvedLessons'> & { enrollments?: number };

const fields = [
  ['enrollments', 'consent.impactEnrollments'],
  ['conversions', 'consent.impactConversions'],
  ['approvedLessons', 'consent.impactLessons'],
] as const;

export function ImpactCounts({ current, previous }: { current: Counts; previous?: Counts }) {
  const { t } = useI18n();
  const metrics = fields.filter(([field]) => current[field] !== undefined);
  return (
    <>
      <dl className="withdrawal-impact">
        {metrics.map(([field, label]) => (
          <Fragment key={field}>
            <dt>{t(label)}</dt>
            <dd>
              {current[field]}
              {previous?.[field] !== undefined && current[field] !== previous[field] && (
                <small>{t('consent.previousCount', { count: previous[field] })}</small>
              )}
            </dd>
          </Fragment>
        ))}
      </dl>
      {previous && metrics.every(([field]) => current[field] === previous?.[field]) && (
        <p>
          {t(
            current.enrollments === undefined
              ? 'consent.enrollmentCountsUnchanged'
              : 'consent.countsUnchanged',
          )}
        </p>
      )}
      <p>{t('consent.impactSnapshot')}</p>
    </>
  );
}
