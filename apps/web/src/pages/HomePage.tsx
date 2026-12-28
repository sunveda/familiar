import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { observePageVisibility } from './pageVisibility';
import type { ReviewSummary } from '../api/client';
import { ReviewNavigation } from '../review-navigation';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';

export function HomePage() {
  const { t } = useI18n();
  const { hasAuth, settings, pendingRegistrations } = useSettings();
  const navigation = useContext(ReviewNavigation);
  return (
    <section aria-labelledby="home-h">
      <h2 id="home-h">{t('home.heading')}</h2>
      <p>{t('home.body')}</p>
      {hasAuth && navigation && pendingRegistrations.size > 0 && (
        <button type="button" onClick={navigation.openPendingSources}>
          {t('home.pendingSources', { count: pendingRegistrations.size })}
        </button>
      )}
      {hasAuth && <FamilyProgress key={JSON.stringify(settings)} />}
      {!hasAuth && <p className="warn">{t('home.needSettings')}</p>}
    </section>
  );
}

const progressLists = [
  ['readyToPrepare', 'home.ready', 'queued'],
  ['myCancellationOnly', 'home.cancelOnly', 'cancelOnly'],
  ['needsReview', 'home.pending', 'pending'],
  ['approved', 'home.approved', 'approved'],
  ['repeatedApprovalSources', 'home.repeated', 'repeated'],
  ['pastDecisions', 'home.decided', 'decided'],
  ['stoppedConversions', 'home.stopped', 'stopped'],
] as const;

type Progress = {
  changedOnly?: boolean;
  current: ReviewSummary;
  previous?: ReviewSummary;
  received: Date;
};

function FamilyProgress() {
  const { t, locale } = useI18n();
  const { client } = useSettings();
  const navigation = useContext(ReviewNavigation);
  const [state, setState] = useState<Progress | 'idle' | 'loading' | 'error'>('idle');
  const checkButton = useRef<HTMLButtonElement>(null);
  const request = useRef(0);
  const visible = useRef(false);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    const stop = observePageVisibility((shown) => {
      visible.current = shown;
      if (!shown) {
        request.current++;
        returnFocus.current = false;
        setState('idle');
      }
    });
    return () => {
      stop();
      request.current++;
    };
  }, []);
  useLayoutEffect(() => {
    if (state === 'idle' && returnFocus.current) {
      returnFocus.current = false;
      checkButton.current?.focus();
    }
  }, [state]);
  function clear() {
    returnFocus.current = true;
    // A pending read must never put cleared results back on a shared screen.
    request.current++;
    setState('idle');
  }
  async function check() {
    if (!visible.current) return;
    const token = ++request.current;
    setState('loading');
    try {
      const current = await client.reviewSummary();
      if (token !== request.current) return;
      const received = new Date();
      setState(
        typeof state === 'object'
          ? { current, received, previous: state.current }
          : { current, received },
      );
    } catch {
      if (token === request.current) setState('error');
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
      <div className="row">
        <button
          ref={checkButton}
          type="button"
          onClick={() => void check()}
          disabled={state === 'loading'}
        >
          {t(state === 'idle' ? 'home.check' : 'consent.refresh')}
        </button>
        {state !== 'idle' && (
          <button type="button" onClick={clear}>
            {t('home.clear')}
          </button>
        )}
      </div>
      <div role="status">
        {state === 'loading' && <p>{t('home.checking')}</p>}
        {typeof state === 'object' && state.current.suspended && (
          <p className="warn">{t('home.suspended')}</p>
        )}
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
          <p className="muted">
            {t('home.received')}{' '}
            <time dateTime={state.received.toISOString()}>
              {state.received.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'medium' })}
            </time>
          </p>
          <p className="muted">{t('home.progressHint')}</p>
          {changes && changes.length > 0 && (
            <button
              type="button"
              aria-pressed={state.changedOnly ?? false}
              onClick={() =>
                setState((current) =>
                  typeof current === 'object' && current === state
                    ? { ...current, changedOnly: !current.changedOnly }
                    : current,
                )
              }
            >
              {t('home.changedLists', { count: changes.length })}
            </button>
          )}
          {state.changedOnly && <p className="muted">{t('home.changedListsHint')}</p>}
          <div className="row" aria-live={changes ? 'off' : 'polite'}>
            {progressLists
              .filter(([key]) =>
                state.changedOnly
                  ? state.previous?.[key] !== state.current[key]
                  : (key !== 'myCancellationOnly' && key !== 'repeatedApprovalSources') ||
                    state.current[key] > 0,
              )
              .map(([key, label, list]) => (
                <button key={key} type="button" onClick={() => navigation.openList(list)}>
                  {t(label, { count: state.current[key] })}
                </button>
              ))}
            {!state.changedOnly && state.current.pastDecisions > state.current.approved && (
              <button type="button" onClick={() => navigation.openList('absent')}>
                {t('home.checkAbsent')}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
