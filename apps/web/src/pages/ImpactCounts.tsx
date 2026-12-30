import { Fragment } from 'react';
import type { WithdrawalPreview } from '../api/client';
import { useI18n } from '../i18n';

type Counts = Pick<
  WithdrawalPreview,
  'conversions' | 'approvedLessons' | 'conversionStages' | 'enrollmentTypes'
> & {
  enrollments?: number;
};

const types = [
  ['voice', 'consent.typeVoice'],
  ['face', 'consent.typeFace'],
  ['voice_and_face', 'consent.typeBoth'],
  ['unknown', 'consent.typeUnknown'],
] as const;

const stages = [
  ['queued', 'consent.impactQueued'],
  ['running', 'consent.impactRunning'],
  ['needs_review', 'consent.impactReview'],
] as const;

const fields = [
  ['enrollments', 'consent.impactEnrollments'],
  ['conversions', 'consent.impactConversions'],
  ['approvedLessons', 'consent.impactLessons'],
] as const;

export function ImpactCounts({ current, previous }: { current: Counts; previous?: Counts }) {
  const { t } = useI18n();
  const metrics = fields.filter(([field]) => current[field] !== undefined);
  const breakdown = current.conversionStages;
  const prior = previous?.conversionStages;
  const currentTypes = current.enrollmentTypes;
  const priorTypes = previous?.enrollmentTypes;
  const changed =
    (breakdown && prior && stages.some(([key]) => breakdown[key] !== prior[key])) ||
    (currentTypes && priorTypes && types.some(([key]) => currentTypes[key] !== priorTypes[key]));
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
      {currentTypes && (
        <>
          <p>{t('consent.impactTypes')}</p>
          <dl className="withdrawal-impact">
            {types.map(([key, label]) => (
              <Fragment key={key}>
                <dt>{t(label)}</dt>
                <dd>
                  {currentTypes[key]}
                  {priorTypes && priorTypes[key] !== currentTypes[key] && (
                    <small>{t('consent.previousCount', { count: priorTypes[key] })}</small>
                  )}
                </dd>
              </Fragment>
            ))}
          </dl>
        </>
      )}
      {breakdown && (
        <>
          <p>{t('consent.impactBreakdown')}</p>
          <dl className="withdrawal-impact">
            {stages.map(([key, label]) => (
              <Fragment key={key}>
                <dt>{t(label)}</dt>
                <dd>
                  {breakdown[key]}
                  {prior && prior[key] !== breakdown[key] && (
                    <small>{t('consent.previousCount', { count: prior[key] })}</small>
                  )}
                </dd>
              </Fragment>
            ))}
          </dl>
        </>
      )}
      {previous && !changed && metrics.every(([field]) => current[field] === previous?.[field]) && (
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
