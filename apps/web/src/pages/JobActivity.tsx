import {
  compareOldestFirst,
  recordedPosition,
  sameRecordedInstant,
} from '../../../../packages/shared/src/recorded-position';
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, type ReviewApiClient } from '../api/client';
import type { JobActivityEvent } from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';

type ActivityResult = { events: JobActivityEvent[] } | { error: unknown };

// The receipt must identify one row. A conflicting decision at the recorded
// time or a reused event ID makes attribution ambiguous. Keep every row visible.
function matchReceipt(events: JobActivityEvent[], receipt: JobActivityEvent) {
  const candidates = events.filter(
    (event) =>
      event.id === receipt.id ||
      ((event.kind === 'review_approved' || event.kind === 'review_rejected') &&
        sameRecordedInstant(event.at, receipt.at)),
  );
  const [only] = candidates;
  return candidates.length === 1 &&
    only?.id === receipt.id &&
    only.at === receipt.at &&
    only.kind === receipt.kind
    ? only
    : undefined;
}

// The activity endpoint exposes neither the actor nor the current catalog.
// Only mark the sequence when record order and strictly ordered times agree.
function laterHide(events: JobActivityEvent[], approval: JobActivityEvent) {
  const hides = events.filter((event) => event.kind === 'lesson_hidden');
  if (!hides.length) return 'none';
  const [hide] = hides;
  if (
    !hide ||
    hides.length !== 1 ||
    events.some(
      (event) =>
        event !== approval &&
        (event.kind === 'review_approved' || event.kind === 'review_rejected'),
    ) ||
    events.some((event) => event !== hide && event.id === hide.id) ||
    events.indexOf(hide) < events.indexOf(approval) ||
    compareOldestFirst(recordedPosition('', approval.at), recordedPosition('', hide.at)) >= 0
  )
    return 'uncertain';
  return hide;
}

export function JobActivity({
  client,
  jobId,
  receipt,
}: {
  client: ReviewApiClient;
  jobId: string;
  receipt?: JobActivityEvent;
}) {
  const { t } = useI18n();
  const id = useId();
  const decisionRow = useRef<HTMLLIElement>(null);
  const hideRow = useRef<HTMLLIElement>(null);
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<ActivityResult>();
  useEffect(() => {
    if (!open) return;
    let current = true;
    client.getJobActivity(jobId).then(
      (events) => {
        if (current) setResult({ events });
      },
      (error) => {
        if (current) setResult({ error });
      },
    );
    return () => {
      current = false;
    };
  }, [open, client, jobId, attempt]);
  const events = result && 'events' in result ? result.events : undefined;
  const matching = events && receipt ? matchReceipt(events, receipt) : undefined;
  const hide =
    events && matching?.kind === 'review_approved' ? laterHide(events, matching) : undefined;
  const retry = (
    <button
      type="button"
      onClick={() => {
        setResult(undefined);
        setAttempt((n) => n + 1);
      }}
    >
      {t('activity.retry')}
    </button>
  );
  return (
    <>
      <button
        type="button"
        aria-controls={id}
        aria-expanded={open}
        onClick={() => {
          setResult(undefined);
          setOpen(!open);
        }}
      >
        {t(open ? 'activity.hide' : 'activity.show')}
      </button>
      <section id={id} aria-label={t('activity.title')} hidden={!open}>
        {open &&
          (!result ? (
            <p role="status">{t('activity.loading')}</p>
          ) : 'error' in result ? (
            <>
              <p role="alert" className="err">
                {result.error instanceof ApiError && [404, 405, 501].includes(result.error.status)
                  ? t('activity.unavailable')
                  : errorMessage(result.error, t)}
              </p>
              {retry}
            </>
          ) : !result.events.length && !receipt ? (
            <p role="status">{t('activity.empty')}</p>
          ) : (
            <>
              {receipt && !matching && (
                <>
                  <p role="alert" className="err">
                    {t('activity.unmatched')}
                  </p>
                  {retry}
                </>
              )}
              {hide === 'uncertain' && (
                <>
                  <p role="alert" className="err">
                    {t('activity.uncertainHide')}
                  </p>
                  {retry}
                </>
              )}
              {hide === 'none' && <p role="status">{t('activity.noHide')}</p>}
              {matching && result.events.length > 1 && (
                <div className="row">
                  <button type="button" onClick={() => decisionRow.current?.focus()}>
                    {t('activity.jumpDecision', {
                      position: result.events.indexOf(matching) + 1,
                      total: result.events.length,
                    })}
                  </button>
                  {typeof hide === 'object' && (
                    <button type="button" onClick={() => hideRow.current?.focus()}>
                      {t('activity.jumpHide', {
                        position: result.events.indexOf(hide) + 1,
                        total: result.events.length,
                      })}
                    </button>
                  )}
                </div>
              )}
              {result.events.length > 0 && (
                <ol>
                  {result.events.map((event, index) => (
                    <li
                      key={index}
                      ref={event === matching ? decisionRow : event === hide ? hideRow : undefined}
                      tabIndex={event === matching || event === hide ? -1 : undefined}
                    >
                      {t(`activity.${event.kind}`)} · <time dateTime={event.at}>{event.at}</time> ·{' '}
                      {t('activity.eventId')} {event.id}
                      {event === hide && (
                        <>
                          {' '}
                          · <strong>{t('activity.afterApproval')}</strong>
                        </>
                      )}
                      {event === matching && (
                        <>
                          {' '}
                          · <strong>{t('activity.matched')}</strong>
                        </>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </>
          ))}
      </section>
    </>
  );
}
