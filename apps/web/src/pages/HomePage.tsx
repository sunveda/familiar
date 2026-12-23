import { useContext, useState } from 'react';
import type { ReviewSummary } from '../api/client';
import { ReviewNavigation } from '../review-navigation';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';

export function HomePage() {
  const { t } = useI18n();
  const { hasAuth, settings } = useSettings();
  return (
    <section aria-labelledby="home-h">
      <h2 id="home-h">{t('home.heading')}</h2>
      <p>{t('home.body')}</p>
      {hasAuth && <FamilyProgress key={JSON.stringify(settings)} />}
      {!hasAuth && <p className="warn">{t('home.needSettings')}</p>}
    </section>
  );
}

const progressLists = [
  ['readyToPrepare', 'home.ready', 'queued'],
  ['needsReview', 'home.pending', 'pending'],
  ['approved', 'home.approved', 'approved'],
  ['pastDecisions', 'home.decided', 'decided'],
  ['stoppedConversions', 'home.stopped', 'stopped'],
] as const;

type Progress = { current: ReviewSummary; previous?: ReviewSummary };

function FamilyProgress() {
  const { t } = useI18n();
  const { client } = useSettings();
  const navigation = useContext(ReviewNavigation);
  const [state, setState] = useState<Progress | 'idle' | 'loading' | 'error'>('idle');
  async function check() {
    setState('loading');
    try {
      const current = await client.reviewSummary();
      setState(typeof state === 'object' ? { current, previous: state.current } : { current });
    } catch {
      setState('error');
    }
  }
  if (!navigation) return null;
  const previous = typeof state === 'object' && state.previous;
  const changes =
    typeof state === 'object' && previous
      ? progressLists.flatMap(([key, label]) => {
          const difference = state.current[key] - previous[key];
          return difference === 0
            ? []
            : [
                t(difference > 0 ? 'home.more' : 'home.fewer', {
                  label: t(label, { count: state.current[key] }),
                  amount: Math.abs(difference),
                }),
              ];
        })
      : null;
  return (
    <section aria-labelledby="family-progress">
      <h3 id="family-progress">{t('home.progress')}</h3>
      <button type="button" onClick={() => void check()} disabled={state === 'loading'}>
        {t(state === 'idle' ? 'home.check' : 'consent.refresh')}
      </button>
      <div role="status">
        {state === 'loading' && <p>{t('home.checking')}</p>}
        {changes && (
          <p>
            {changes.length
              ? t('home.changed', { changes: changes.join(' ') })
              : t('home.unchanged')}
          </p>
        )}
      </div>
      {state === 'error' && (
        <p role="alert" className="err">
          {t('home.progressError')}
        </p>
      )}
      {typeof state === 'object' && (
        <>
          <p className="muted">{t('home.progressHint')}</p>
          <div className="row" aria-live={changes ? 'off' : 'polite'}>
            {progressLists.map(([key, label, list]) => (
              <button key={key} type="button" onClick={() => navigation.openList(list)}>
                {t(label, { count: state.current[key] })}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
