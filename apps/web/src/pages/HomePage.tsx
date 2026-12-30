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
  ['rejected', 'home.rejected', 'rejected'],
  ['unlistedApprovals', 'home.unlisted', 'absent'],
  ['stoppedConversions', 'home.stopped', 'stopped'],
  ['failedConversions', 'home.failed', 'failed'],
  ['cancelledConversions', 'home.cancelled', 'cancelled'],
] as const;

// Past decisions contain only approvals and rejections. Older servers may omit
// the number of approvals outside the catalog, so never infer it from the gap.
function progressCounts(summary: ReviewSummary) {
  const { pastDecisions, approved, unlistedApprovals } = summary;
  return {
    ...summary,
    failedConversions: summary.stoppedConversions === 0 ? 0 : summary.failedConversions,
    cancelledConversions:
      summary.stoppedConversions === 0
        ? 0
        : summary.failedConversions === undefined
          ? undefined
          : summary.stoppedConversions - summary.failedConversions,
    rejected:
      unlistedApprovals === undefined ? undefined : pastDecisions - approved - unlistedApprovals,
  };
}

function optionalList(key: (typeof progressLists)[number][0]) {
  return (
    key === 'failedConversions' ||
    key === 'cancelledConversions' ||
    key === 'rejected' ||
    key === 'myCancellationOnly' ||
    key === 'repeatedApprovalSources' ||
    key === 'unlistedApprovals'
  );
}

type Progress = {
  filter?: 'all' | 'changed' | 'nonempty';
  current: ReturnType<typeof progressCounts>;
  comparing?: boolean;
  previous?: ReturnType<typeof progressCounts>;
  priorTime?: Date;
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
    // Keep the trigger focusable during the read. A native disabled button
    // loses keyboard focus before the status announcement in both browsers.
    if (!visible.current || state === 'loading') return;
    const token = ++request.current;
    setState('loading');
    try {
      const current = progressCounts(await client.reviewSummary());
      if (token !== request.current) return;
      const received = new Date();
      setState(
        typeof state === 'object'
          ? { current, received, previous: state.current, priorTime: state.received }
          : { current, received },
      );
    } catch {
      if (token === request.current) setState('error');
    }
  }
  if (!navigation) return null;
  const changedOnly = typeof state === 'object' && state.filter === 'changed';
  const hideEmpty = typeof state === 'object' && state.filter === 'nonempty';
  const canHideEmpty =
    typeof state === 'object' &&
    progressLists.some(([key]) => !optionalList(key) && state.current[key] === 0) &&
    progressLists.some(([key]) => (state.current[key] ?? 0) > 0);
  const previous = typeof state === 'object' && state.previous;
  const missingBreakdown =
    typeof state === 'object' && previous
      ? state.current.unlistedApprovals === undefined
        ? previous.unlistedApprovals === undefined
          ? 'home.missingBoth'
          : 'home.missingCurrent'
        : previous.unlistedApprovals === undefined
          ? 'home.missingPrevious'
          : null
      : null;
  // A missing breakdown is distinct from a verified zero. A stable total
  // can hide a change in the split between failures and cancellations.
  const missingStops =
    typeof state === 'object' && previous
      ? state.current.failedConversions === undefined
        ? previous.failedConversions === undefined
          ? 'home.missingBothStops'
          : 'home.missingCurrentStops'
        : previous.failedConversions === undefined
          ? 'home.missingPreviousStops'
          : null
      : null;
  const changes =
    typeof state === 'object' && previous
      ? progressLists.flatMap(([key, label]) => {
          const count = state.current[key];
          const prior = previous[key];
          if (count === undefined || prior === undefined) return [];
          const difference = count - prior;
          return difference === 0
            ? []
            : [
                t(difference > 0 ? 'home.more' : 'home.fewer', {
                  label: t(label, { count }),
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
          aria-disabled={state === 'loading'}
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
        {typeof state === 'object' &&
          previous &&
          previous.suspended !== state.current.suspended && (
            <p>{t(state.current.suspended ? 'home.newSuspension' : 'home.checkAccess')}</p>
          )}
        {changes && (
          <p>
            {changes.length
              ? t('home.changed', { changes: changes.join(' ') })
              : missingBreakdown || missingStops
                ? t('home.comparable')
                : t('home.unchanged')}
          </p>
        )}
        {missingBreakdown && <p>{t(missingBreakdown)}</p>}
        {missingStops && <p>{t(missingStops)}</p>}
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
          {state.previous && state.priorTime && (
            <>
              <button
                type="button"
                aria-expanded={!!state.comparing}
                onClick={() =>
                  setState((current) =>
                    current === state ? { ...state, comparing: !state.comparing } : current,
                  )
                }
              >
                {t('home.compareChecks')}
              </button>
              {state.comparing && (
                <section aria-label={t('home.compareChecks')}>
                  <p>
                    {t('home.previousTime')}{' '}
                    <time dateTime={state.priorTime.toISOString()}>
                      {state.priorTime.toLocaleString(locale, {
                        dateStyle: 'medium',
                        timeStyle: 'medium',
                      })}
                    </time>
                  </p>
                  <p>{t('home.order')}</p>
                  <p>
                    {t('home.pauseComparison', {
                      before: t(
                        state.previous.suspended ? 'home.pauseReported' : 'home.pauseNotReported',
                      ),
                      after: t(
                        state.current.suspended ? 'home.pauseReported' : 'home.pauseNotReported',
                      ),
                    })}
                  </p>
                  <ul>
                    {progressLists.map(([key, label]) => {
                      const before = state.previous?.[key];
                      const after = state.current[key];
                      return (
                        <li key={key}>
                          {t(
                            key === 'unlistedApprovals'
                              ? 'home.unlistedPair'
                              : key === 'rejected'
                                ? 'home.rejectedPair'
                                : label,
                            {
                              count: t('home.pair', {
                                before: before ?? t('home.unknown'),
                                after: after ?? t('home.unknown'),
                              }),
                            },
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </>
          )}
          <p className="muted">{t('home.progressHint')}</p>
          {!previous && state.current.failedConversions === undefined && (
            <p className="muted">{t('home.unknownStops')}</p>
          )}
          {canHideEmpty && (
            <button
              type="button"
              aria-pressed={hideEmpty}
              onClick={() =>
                setState((current) =>
                  current === state
                    ? { ...state, filter: hideEmpty ? 'all' : 'nonempty' }
                    : current,
                )
              }
            >
              {t('home.hideEmpty')}
            </button>
          )}
          {changes && changes.length > 0 && (
            <button
              type="button"
              aria-pressed={changedOnly}
              onClick={() =>
                setState((current) =>
                  typeof current === 'object' && current === state
                    ? { ...current, filter: changedOnly ? 'all' : 'changed' }
                    : current,
                )
              }
            >
              {t('home.changedLists', { count: changes.length })}
            </button>
          )}
          {hideEmpty && <p role="status">{t('home.hideEmptyHint')}</p>}
          {changedOnly && <p className="muted">{t('home.changedListsHint')}</p>}
          <div className="row" aria-live={changes ? 'off' : 'polite'}>
            {progressLists.map(([key, label, list]) => {
              const count = state.current[key];
              const prior = state.previous?.[key];
              if (count === undefined) return null;
              if (
                changedOnly
                  ? prior === undefined || prior === count
                  : (hideEmpty || optionalList(key)) && count === 0
              )
                return null;
              return (
                <button key={key} type="button" onClick={() => navigation.openList(list)}>
                  {t(label, { count })}
                </button>
              );
            })}
            {!changedOnly && state.current.unlistedApprovals === undefined && (
              <>
                <button type="button" onClick={() => navigation.openList('absent')}>
                  {t('home.checkAbsent')}
                </button>
                <button type="button" onClick={() => navigation.openList('rejected')}>
                  {t('home.checkRejected')}
                </button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
