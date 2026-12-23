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

function FamilyProgress() {
  const { t } = useI18n();
  const { client } = useSettings();
  const navigation = useContext(ReviewNavigation);
  const [state, setState] = useState<ReviewSummary | 'idle' | 'loading' | 'error'>('idle');
  async function check() {
    setState('loading');
    try {
      setState(await client.reviewSummary());
    } catch {
      setState('error');
    }
  }
  if (!navigation) return null;
  return (
    <section aria-labelledby="family-progress">
      <h3 id="family-progress">{t('home.progress')}</h3>
      <button type="button" onClick={() => void check()} disabled={state === 'loading'}>
        {t(state === 'idle' ? 'home.check' : 'consent.refresh')}
      </button>
      {state === 'loading' && <p role="status">{t('home.checking')}</p>}
      {state === 'error' && (
        <p role="alert" className="err">
          {t('home.progressError')}
        </p>
      )}
      {typeof state === 'object' && (
        <>
          <p className="muted">{t('home.progressHint')}</p>
          <div aria-live="polite" className="row">
            <button type="button" onClick={() => navigation.openList('queued')}>
              {t('home.ready', { count: state.readyToPrepare })}
            </button>
            <button type="button" onClick={() => navigation.openList('pending')}>
              {t('home.pending', { count: state.needsReview })}
            </button>
            <button type="button" onClick={() => navigation.openList('approved')}>
              {t('home.approved', { count: state.approved })}
            </button>
            <button type="button" onClick={() => navigation.openList('decided')}>
              {t('home.decided', { count: state.pastDecisions })}
            </button>
            <button type="button" onClick={() => navigation.openList('stopped')}>
              {t('home.stopped', { count: state.stoppedConversions })}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
