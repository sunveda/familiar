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

type Change = 'unchanged' | 'revised' | { start: number; count: number };
type ActivityResult =
  | { events: JobActivityEvent[]; change?: Change }
  | { pending: true; previous?: JobActivityEvent[] }
  | { error: unknown };

// Only an unchanged prefix with unique IDs establishes appended records.
function changes(previous: JobActivityEvent[], current: JobActivityEvent[]): Change {
  if (
    previous.some((event, index) => {
      const next = current[index];
      return !next || next.id !== event.id || next.kind !== event.kind || next.at !== event.at;
    })
  )
    return 'revised';
  if (current.length === previous.length) return 'unchanged';
  if (new Set(current.map((event) => event.id)).size !== current.length) return 'revised';
  return { start: previous.length, count: current.length - previous.length };
}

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
  const refresh = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLOListElement>(null);
  function focusEntry(index: number) {
    const row = list.current?.children.item(index);
    if (row instanceof HTMLLIElement) row.focus();
  }
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<ActivityResult>();
  useEffect(() => {
    if (!open) return;
    let current = true;
    client.getJobActivity(jobId).then(
      (events) => {
        if (current)
          setResult((last) =>
            last && 'pending' in last && last.previous
              ? { events, change: changes(last.previous, events) }
              : { events },
          );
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
  const pending = result && 'pending' in result;
  const retry = (result && 'error' in result) || (receipt && !matching) || hide === 'uncertain';
  const change = result && 'events' in result ? result.change : undefined;
  const addedIndex = typeof change === 'object' && change.start > 0 ? change.start : -1;
  const added = events?.[addedIndex];
  const jumpAdded = added && added !== matching && added !== hide;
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
        {open && result && (
          <button
            type="button"
            ref={refresh}
            aria-disabled={pending}
            onClick={() => {
              if (pending) return;
              setResult(events ? { pending: true, previous: events } : { pending: true });
              setAttempt((n) => n + 1);
            }}
          >
            {t(pending ? 'activity.loading' : retry ? 'activity.retry' : 'activity.refresh')}
          </button>
        )}
        {change && (
          <p role="status">
            {typeof change === 'object'
              ? t('activity.appended', { count: change.count })
              : t(change === 'unchanged' ? 'activity.unchanged' : 'activity.revised')}
          </p>
        )}
        {open &&
          (!result || 'pending' in result ? (
            <p role="status">{t('activity.loading')}</p>
          ) : 'error' in result ? (
            <p role="alert" className="err">
              {result.error instanceof ApiError && [404, 405, 501].includes(result.error.status)
                ? t('activity.unavailable')
                : errorMessage(result.error, t)}
            </p>
          ) : !result.events.length && !receipt ? (
            <p role="status">{t('activity.empty')}</p>
          ) : (
            <>
              {receipt && !matching && (
                <p role="alert" className="err">
                  {t('activity.unmatched')}
                </p>
              )}
              {hide === 'uncertain' && (
                <p role="alert" className="err">
                  {t('activity.uncertainHide')}
                </p>
              )}
              {hide === 'none' && <p role="status">{t('activity.noHide')}</p>}
              {(matching || jumpAdded) && result.events.length > 1 && (
                <div className="row">
                  {jumpAdded && (
                    <button type="button" onClick={() => focusEntry(addedIndex)}>
                      {t('activity.jumpAdded', {
                        position: addedIndex + 1,
                        total: result.events.length,
                      })}
                    </button>
                  )}
                  {matching && (
                    <button
                      type="button"
                      onClick={() => focusEntry(result.events.indexOf(matching))}
                    >
                      {t('activity.jumpDecision', {
                        position: result.events.indexOf(matching) + 1,
                        total: result.events.length,
                      })}
                    </button>
                  )}
                  {typeof hide === 'object' && (
                    <button type="button" onClick={() => focusEntry(result.events.indexOf(hide))}>
                      {t('activity.jumpHide', {
                        position: result.events.indexOf(hide) + 1,
                        total: result.events.length,
                      })}
                    </button>
                  )}
                </div>
              )}
              {result.events.length > 0 && (
                <ol ref={list}>
                  {result.events.map((event, index) => (
                    <li
                      key={index}
                      tabIndex={
                        event === matching || event === hide || index === addedIndex
                          ? -1
                          : undefined
                      }
                    >
                      {typeof change === 'object' && index >= change.start && (
                        <strong>{t('activity.added')} · </strong>
                      )}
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
              {result.events.length > 1 && (
                <button type="button" onClick={() => refresh.current?.focus()}>
                  {t('activity.back')}
                </button>
              )}
            </>
          ))}
      </section>
    </>
  );
}
