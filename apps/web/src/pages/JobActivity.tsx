import {
  compareOldestFirst,
  recordedPosition,
  sameRecordedInstant,
} from '../../../../packages/shared/src/recorded-position';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ApiError, type ReviewApiClient } from '../api/client';
import type { JobActivityEvent } from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { DateFields, RecordedTime, utcWindow } from './DateFields';

// WebKit may move keyboard focus without scrolling the target into view
// after a shortcut spans several screens of the same history.
function reveal(target: HTMLElement) {
  target.focus();
  target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

type FocusEntry = (index: number, trigger: HTMLElement) => void;

const comparedFields = ['id', 'kind', 'at'] as const;
type Difference = { index: number; fields: (typeof comparedFields)[number][] };

type Change =
  | { kind: 'unchanged' | 'ambiguous' }
  | { kind: 'revised'; differences: Difference[]; previous: number; current: number }
  | { kind: 'added'; start: number; count: number };
type ActivityResult =
  | { events: JobActivityEvent[]; change?: Change }
  | { pending: true; previous?: JobActivityEvent[] }
  | { error: unknown };

// Only an unchanged prefix with unique IDs establishes appended records.
function changes(previous: JobActivityEvent[], current: JobActivityEvent[]): Change {
  // Keep field names and positions only. Comparing the same position never
  // establishes that the records refer to the same event.
  const differences: Difference[] = [];
  for (let index = 0; index < Math.min(previous.length, current.length); index++) {
    const fields = comparedFields.filter((key) => previous[index]![key] !== current[index]![key]);
    if (fields.length) differences.push({ index, fields });
  }
  if (differences.length || current.length < previous.length)
    return { kind: 'revised', differences, previous: previous.length, current: current.length };
  if (current.length === previous.length) return { kind: 'unchanged' };
  if (new Set(current.map((event) => event.id)).size !== current.length)
    return { kind: 'ambiguous' };
  return { kind: 'added', start: previous.length, count: current.length - previous.length };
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

// The lookup is mounted only while this successful read is visible. Neither the
// query nor a match belongs to a later refresh, retry, job or family.
function EventLookup({
  positions,
  focusEntry,
}: {
  positions: Map<string, number[]>;
  focusEntry: FocusEntry;
}) {
  const { t } = useI18n();
  const hint = useId();
  const field = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<
    'activity.enterId' | 'activity.noId' | 'activity.repeatedId'
  >();
  return (
    <form
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        const input = field.current;
        if (!input) return;
        const id = input.value;
        const matches = positions.get(id);
        const index = matches?.[0];
        if (index === undefined || matches?.length !== 1) {
          setError(
            !id.trim() ? 'activity.enterId' : !matches ? 'activity.noId' : 'activity.repeatedId',
          );
          input.focus();
          return;
        }
        setError(undefined);
        input.value = '';
        focusEntry(index, input);
      }}
    >
      <label>
        {t('activity.lookupId')}
        <input
          type="search"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          ref={field}
          onChange={() => setError(undefined)}
          aria-invalid={!!error}
          aria-describedby={hint}
        />
      </label>
      <p id={hint} role="status">
        {t(error ?? 'activity.localLookup')}
      </p>
      <button type="submit">{t('activity.find')}</button>
    </form>
  );
}

// Navigate by the server's original positions, even for repeated IDs or equal
// timestamps. Keep the receipt checks and all visible rows independent of this index.
function ActivityByKind({
  events,
  focusEntry,
}: {
  events: JobActivityEvent[];
  focusEntry: FocusEntry;
}) {
  const { t } = useI18n();
  const [occurrence, setOccurrence] = useState(0);
  const [selected, setSelected] = useState('');
  const [dates, setDates] = useState({ from: '', through: '' });
  const { positions, all, range } = useMemo(() => {
    const range = utcWindow(dates);
    const all: number[] = [];
    const groups = new Map<JobActivityEvent['kind'], number[]>();
    events.forEach(({ kind, id, at }, index) => {
      // Keep the selected kind available even when the date window contains no matches.
      const found = groups.get(kind) ?? [];
      groups.set(kind, found);
      if (!range.includes(id, at)) return;
      found.push(index);
      all.push(index);
    });
    return { positions: [...groups], all, range };
  }, [events, dates]);
  const group = positions.find(([kind]) => kind === selected);
  const indices = range.invalid ? undefined : (group?.[1] ?? (range.active ? all : undefined));
  const index = indices?.[occurrence];
  return (
    <div>
      <DateFields
        kind="activity"
        dates={dates}
        invalidRange={range.invalid}
        update={(fields) => {
          setDates((current) => ({ ...current, ...fields }));
          setOccurrence(0);
        }}
      />
      <label>
        {t('activity.browseKind')}
        <select
          autoComplete="off"
          value={selected}
          onChange={(event) => {
            setSelected(event.currentTarget.value);
            setOccurrence(0);
          }}
        >
          <option value="">{t(range.active ? 'activity.anyKind' : 'activity.chooseKind')}</option>
          {positions.map(([kind, rows]) => (
            <option key={kind} value={kind}>
              {t(`activity.${kind}`)} ({rows.length})
            </option>
          ))}
        </select>
      </label>
      {indices && (
        <div className="row">
          <p role="status">
            {group ? t(`activity.${group[0]}`) : t('activity.anyKind')} ·{' '}
            {t('activity.kindMatches', { count: indices.length, total: events.length })}
          </p>
          {indices.length > 0 && (
            <label>
              {t('activity.choosePosition')}
              <select
                autoComplete="off"
                value={occurrence}
                onChange={(e) => setOccurrence(Number(e.currentTarget.value))}
              >
                {indices.map((position, i) => (
                  <option key={position} value={i}>
                    {t('activity.kindPosition', { position: position + 1, total: events.length })}
                  </option>
                ))}
              </select>
            </label>
          )}
          {index !== undefined && (
            <button type="button" onClick={(e) => focusEntry(index, e.currentTarget)}>
              {t('activity.showPosition')}
            </button>
          )}
        </div>
      )}
    </div>
  );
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
  const [jump, setJump] = useState<{ index: number; trigger: HTMLElement }>();
  const focusEntry: FocusEntry = (index, trigger) => {
    const row = list.current?.children.item(index);
    if (!(row instanceof HTMLLIElement)) return;
    setJump({ index, trigger });
    reveal(row);
  };
  function returnToShortcut() {
    const source = jump?.trigger;
    // Preserve a panel the guardian closed after inspecting a row.
    const closed = source?.closest('details:not([open])');
    const target = closed ? closed.querySelector('summary') : source;
    const destination = target?.isConnected ? target : refresh.current;
    if (destination) reveal(destination);
    setJump(undefined);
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
  // Positions are local to this successful read. Never collapse the audit rows
  // or treat an explicitly selected occurrence as a verified receipt.
  const positions = useMemo(() => {
    const byId = new Map<string, number[]>();
    events?.forEach((event, index) => {
      const existing = byId.get(event.id);
      if (existing) existing.push(index);
      else byId.set(event.id, [index]);
    });
    return byId;
  }, [events]);
  // Compare adjacent recorded instants only. An ID must never break a time tie.
  const timeNotes = useMemo(() => {
    const notes = new Map<number, 'activity.tied' | 'activity.earlier'>();
    let previous: ReturnType<typeof recordedPosition> | undefined;
    events?.forEach(({ at }, index) => {
      const current = recordedPosition('', at);
      if (previous) {
        const order = compareOldestFirst(previous, current);
        if (order >= 0) notes.set(index, order === 0 ? 'activity.tied' : 'activity.earlier');
      }
      previous = current;
    });
    return notes;
  }, [events]);
  const repeated = [...positions].filter(([, indices]) => indices.length > 1);
  const matching = events && receipt ? matchReceipt(events, receipt) : undefined;
  const hide =
    events && matching?.kind === 'review_approved' ? laterHide(events, matching) : undefined;
  const pending = result && 'pending' in result;
  const retry = (result && 'error' in result) || (receipt && !matching) || hide === 'uncertain';
  const change = result && 'events' in result ? result.change : undefined;
  const addedIndex = change?.kind === 'added' && change.start > 0 ? change.start : -1;
  const differences = change?.kind === 'revised' ? change.differences : [];
  const difference = differences[0]?.index ?? -1;
  const differing = events?.[difference];
  const jumpDifference = differing && differing !== matching && differing !== hide;
  const added = events?.[addedIndex];
  const jumpAdded = added && added !== matching && added !== hide;
  return (
    <>
      <button
        type="button"
        aria-controls={id}
        aria-expanded={open}
        onClick={() => {
          setJump(undefined);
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
              setJump(undefined);
              setResult(events ? { pending: true, previous: events } : { pending: true });
              setAttempt((n) => n + 1);
            }}
          >
            {t(pending ? 'activity.loading' : retry ? 'activity.retry' : 'activity.refresh')}
          </button>
        )}
        {change && (
          <p role="status">
            {change.kind === 'added'
              ? t('activity.appended', { count: change.count })
              : t(change.kind === 'unchanged' ? 'activity.unchanged' : 'activity.revised')}
            {change.kind === 'revised' && (
              <>
                {' '}
                {t(difference < 0 ? 'activity.shorter' : 'activity.firstDifference', {
                  previous: change.previous,
                  current: change.current,
                  position: difference + 1,
                })}
              </>
            )}
            {change.kind === 'ambiguous' && <> {t('activity.duplicate')}</>}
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
              {(matching || jumpAdded || jumpDifference) && result.events.length > 1 && (
                <div className="row">
                  {jumpDifference && (
                    <button type="button" onClick={(e) => focusEntry(difference, e.currentTarget)}>
                      {t('activity.jumpDifference', {
                        position: difference + 1,
                        total: result.events.length,
                      })}
                    </button>
                  )}
                  {jumpAdded && (
                    <button type="button" onClick={(e) => focusEntry(addedIndex, e.currentTarget)}>
                      {t('activity.jumpAdded', {
                        position: addedIndex + 1,
                        total: result.events.length,
                      })}
                    </button>
                  )}
                  {matching && (
                    <button
                      type="button"
                      onClick={(e) => focusEntry(result.events.indexOf(matching), e.currentTarget)}
                    >
                      {t('activity.jumpDecision', {
                        position: result.events.indexOf(matching) + 1,
                        total: result.events.length,
                      })}
                    </button>
                  )}
                  {typeof hide === 'object' && (
                    <button
                      type="button"
                      onClick={(e) => focusEntry(result.events.indexOf(hide), e.currentTarget)}
                    >
                      {t('activity.jumpHide', {
                        position: result.events.indexOf(hide) + 1,
                        total: result.events.length,
                      })}
                    </button>
                  )}
                </div>
              )}
              {result.events.length > 1 && (
                <>
                  <EventLookup positions={positions} focusEntry={focusEntry} />
                  <ActivityByKind events={result.events} focusEntry={focusEntry} />
                </>
              )}
              {differences.length > 0 && (
                <details>
                  <summary>{t('activity.inspectChanges', { count: differences.length })}</summary>
                  <p>{t('activity.changeHint')}</p>
                  <div className="row">
                    {differences.map(({ index, fields }) => (
                      <button
                        key={index}
                        type="button"
                        onClick={(e) => focusEntry(index, e.currentTarget)}
                      >
                        {t('activity.inspectChange', { position: index + 1 })} ·{' '}
                        {fields.map((field) => t(`activity.field.${field}`)).join(' · ')}
                      </button>
                    ))}
                  </div>
                </details>
              )}
              {timeNotes.size > 0 && (
                <details>
                  <summary>{t('activity.inspectTimes', { count: timeNotes.size })}</summary>
                  <p>{t('activity.timesHint')}</p>
                  <div className="row">
                    {[...timeNotes].map(([index, note]) => (
                      <button
                        key={index}
                        type="button"
                        onClick={(e) => focusEntry(index, e.currentTarget)}
                      >
                        {t('activity.timeEntry', { position: index + 1 })} · {t(note)}
                      </button>
                    ))}
                  </div>
                </details>
              )}
              {repeated.length > 0 && (
                <details>
                  <summary>{t('activity.inspectRepeats', { count: repeated.length })}</summary>
                  <p>{t('activity.repeatsHint')}</p>
                  {repeated.map(([eventId, indices]) => (
                    <div key={eventId}>
                      <p>
                        {t('activity.eventId')} <bdi>{eventId}</bdi>
                      </p>
                      <div className="row">
                        {indices.map((index) => (
                          <button
                            key={index}
                            type="button"
                            onClick={(e) => focusEntry(index, e.currentTarget)}
                          >
                            {t('activity.inspectPosition', {
                              position: index + 1,
                              total: result.events.length,
                            })}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </details>
              )}
              {result.events.length > 0 && (
                <ol ref={list}>
                  {result.events.map((event, index) => (
                    <li
                      key={index}
                      tabIndex={-1}
                      aria-keyshortcuts={jump?.index === index ? 'Escape' : undefined}
                      onKeyDown={(e) => {
                        if (
                          jump?.index !== index ||
                          e.key !== 'Escape' ||
                          e.nativeEvent.isComposing ||
                          e.altKey ||
                          e.ctrlKey ||
                          e.metaKey ||
                          e.shiftKey
                        )
                          return;
                        e.preventDefault();
                        e.stopPropagation();
                        returnToShortcut();
                      }}
                    >
                      {(positions.get(event.id)?.length ?? 0) > 1 && (
                        <strong>{t('activity.sharedId')} · </strong>
                      )}
                      {timeNotes.has(index) && <strong>{t(timeNotes.get(index)!)} · </strong>}
                      {index === difference && <strong>{t('activity.difference')} · </strong>}
                      {change?.kind === 'added' && index >= change.start && (
                        <strong>{t('activity.added')} · </strong>
                      )}
                      {t(`activity.${event.kind}`)} · <RecordedTime timestamp={event.at} /> ·{' '}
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
              {jump && (
                <button type="button" onClick={returnToShortcut}>
                  {t('activity.returnShortcut')}
                </button>
              )}
            </>
          ))}
      </section>
    </>
  );
}
