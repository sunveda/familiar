import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import type { IngestJob } from '../api/ingest';
import { errorMessage, queueRetrySeconds } from '../errors';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';

import { observePageVisibility } from './pageVisibility';

interface Attempt {
  key: string;
  target: string;
}

// A source ID can be reused after an ingest restart. Keep the complete
// selection in the scope without writing the lesson reference to tab storage.
const prefix = 'familiar.dev.pendingConversion.';
async function sourceDigest(source: IngestJob) {
  const selected = JSON.stringify([source.id, source.sourceRef, source.requestedByGuardianId]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(selected));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
async function conversionSlot(identity: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  return prefix + 'v2.' + btoa(String.fromCharCode(...new Uint8Array(digest)));
}

function readAttempt(slot: string): Attempt | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(slot) ?? 'null') as Attempt | null;
    return value &&
      typeof value.key === 'string' &&
      value.key &&
      typeof value.target === 'string' &&
      value.target.trim()
      ? value
      : null;
  } catch {
    return null;
  }
}

function isSaved(slot: string, attempt: Attempt) {
  const saved = readAttempt(slot);
  return saved?.key === attempt.key && saved.target === attempt.target;
}

function remember(slot: string, attempt: Attempt | null) {
  try {
    if (attempt) sessionStorage.setItem(slot, JSON.stringify(attempt));
    else sessionStorage.removeItem(slot);
  } catch {
    // When tab storage is unavailable the mounted form still holds the same retry key.
  }
}

// Inspect only this row's scoped slot. Never fetch a receipt or retry on render.
function usePendingConversion(identity: string, enabled: boolean, source: IngestJob) {
  const [pending, setPending] = useState(false);
  useLayoutEffect(() => {
    setPending(false);
    if (!enabled) return;
    try {
      if (!sessionStorage.length) return;
    } catch {
      return;
    }
    let generation = 0;
    const stop = observePageVisibility((visible) => {
      const visit = ++generation;
      setPending(false);
      if (!visible) return;
      void conversionSlot(identity).then(
        (slot) => {
          if (visit === generation) setPending(!!readAttempt(slot));
        },
        () => {
          // The form reports unavailable Web Crypto on explicit open.
        },
      );
    });
    return () => {
      generation++;
      stop();
    };
  }, [identity, enabled, source]);
  return pending && enabled;
}

function focusOnOpen(node: HTMLFieldSetElement | null) {
  node?.focus();
}

export function LessonConversion({
  source,
  refresh,
  disabled,
  openJob,
}: {
  source: IngestJob;
  refresh?: () => void;
  disabled: boolean;
  openJob?: (id: string, targetEnrollmentId: string) => void;
}) {
  const { settings } = useSettings();
  const { t } = useI18n();
  const opener = useRef<HTMLButtonElement>(null);
  const context = [settings.baseUrl, settings.familyId, settings.guardianId, source.id];
  const identity = JSON.stringify([...context, source.sourceRef, source.requestedByGuardianId]);
  const [selection, setSelection] = useState<{
    identity: string;
    slot: string;
    legacy: boolean;
    digest: string;
  }>();
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const [changed, setChanged] = useState(false);
  // Each successful list read supplies fresh rows. Filters keep the same objects.
  useLayoutEffect(() => setChanged(false), [source]);
  const open = selection?.identity === identity;
  const hint = useId();
  const pending = usePendingConversion(identity, !disabled && !open && !changed, source);
  async function choose() {
    setOpening(true);
    setFailed(false);
    try {
      const [slot, digest] = await Promise.all([conversionSlot(identity), sourceDigest(source)]);
      const legacy = !!readAttempt(prefix + JSON.stringify(context));
      setSelection({ identity, slot, legacy, digest });
    } catch {
      setFailed(true);
    } finally {
      setOpening(false);
    }
  }
  if (changed)
    return (
      <>
        <p role="alert">{t('error.conversion_source_changed')}</p>
        <button type="button" disabled={!refresh} onClick={refresh}>
          {t('sources.refreshLesson')}
        </button>
      </>
    );
  return (
    <>
      <button
        ref={opener}
        type="button"
        aria-expanded={open}
        aria-describedby={pending ? hint : undefined}
        aria-label={t('sources.chooseFor', { id: source.id })}
        disabled={disabled || opening || open}
        onClick={() => void choose()}
      >
        {t('sources.choose')}
      </button>
      {pending && <p id={hint}>{t('sources.pendingQueueHint')}</p>}
      {failed && <p role="alert">{t('sources.cannotIdentify')}</p>}
      {open && selection.legacy && <p role="alert">{t('sources.legacyAttempt')}</p>}
      {open && (
        <ConversionForm
          key={selection.slot}
          slot={selection.slot}
          openJob={openJob}
          sourceId={source.id}
          digest={selection.digest}
          rejectSource={() => {
            setSelection(undefined);
            setChanged(true);
          }}
          disabled={disabled}
          close={() => {
            setSelection(undefined);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
    </>
  );
}

function ConversionForm({
  slot,
  digest,
  sourceId,
  disabled,
  close,
  rejectSource,
  openJob,
}: {
  slot: string;
  digest: string;
  sourceId: string;
  disabled: boolean;
  close: () => void;
  rejectSource: () => void;
  openJob?: (id: string, targetEnrollmentId: string) => void;
}) {
  const { t } = useI18n();
  const { client } = useSettings();
  const id = useId();
  const [attempt, setAttempt] = useState<Attempt | null>(() => readAttempt(slot));
  // The editable choice expires per visit. A sent request retains its own identity.
  const [choice, setChoice] = useState('');
  const [unsaved, setUnsaved] = useState(false);
  const target = attempt?.target ?? choice;
  const active = useRef(false);
  const generation = useRef(0);
  const [visit, setVisit] = useState<number | null>(null);
  const targetField = useRef<HTMLInputElement>(null);
  const [suggestions, setSuggestions] = useState<string[]>();
  const [listFailed, setListFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const listed = suggestions?.includes(choice.trim());
  const loadingTargets = !suggestions && !listFailed;
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState<{ cause: unknown }>();
  const [jobId, setJobId] = useState<string>();
  const receipt = useRef<HTMLParagraphElement>(null);
  const delivered = useRef(false);

  useLayoutEffect(() => {
    const stop = observePageVisibility((visible) => {
      active.current = visible;
      if (!visible) {
        generation.current++;
        setChoice('');
      }
      setVisit(visible ? generation.current : null);
    });
    return () => {
      active.current = false;
      stop();
    };
  }, []);

  useLayoutEffect(() => {
    if (attempt && !jobId && visit !== null && !disabled) {
      setUnsaved(!isSaved(slot, attempt));
    }
  }, [attempt, jobId, visit, disabled, slot, sending, checking]);

  useLayoutEffect(() => {
    setSuggestions(undefined);
    setListFailed(false);
    if (visit === null || attempt) return;
    let current = true;
    client.conversionTargets().then(
      (ids) => {
        if (current && visit === generation.current) setSuggestions(ids);
      },
      () => {
        if (current && visit === generation.current) setListFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [client, visit, attempt, refresh]);
  useEffect(() => {
    if (jobId && !disabled && visit !== null && active.current && !delivered.current) {
      delivered.current = true;
      // Search and refresh keep hidden rows mounted. Only retire a visible receipt.
      remember(slot, null);
      const focused = document.activeElement;
      if (focused === document.body || receipt.current?.closest('form')?.contains(focused)) {
        receipt.current?.focus();
      }
    }
  }, [jobId, slot, visit, disabled]);

  useEffect(() => {
    if (error && !attempt) remember(slot, null);
  }, [error, attempt, slot]);

  async function findReceipt() {
    if (
      !attempt ||
      !active.current ||
      visit !== generation.current ||
      busy.current ||
      disabled ||
      jobId
    )
      return;
    busy.current = true;
    setChecking(true);
    setError(undefined);
    try {
      setJobId(await client.findConversionReceipt(sourceId, attempt.target, attempt.key, digest));
    } catch (cause) {
      // A lookup can race the original write. Even a miss must keep its retry key.
      setError({
        cause:
          cause instanceof ApiError && cause.status === 404
            ? new ApiError(404, 'conversion_receipt_missing', null)
            : cause,
      });
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }

  async function submit() {
    if (
      !active.current ||
      visit !== generation.current ||
      busy.current ||
      disabled ||
      !target.trim() ||
      jobId
    )
      return;
    busy.current = true;
    setSending(true);
    setError(undefined);
    let write: Attempt | undefined;
    try {
      write = attempt ?? { target: target.trim(), key: crypto.randomUUID() };
      setAttempt(write);
      remember(slot, write);
      const job = await client.queueConversion(sourceId, write.target, write.key, digest);
      setJobId(job);
    } catch (cause) {
      // The service replays a successful receipt before evaluating a fresh refusal.
      // A proxy can also return 429. Only this service's explicit rejection
      // retires a fresh write. Keep an earlier uncertain attempt recoverable.
      if (!attempt && queueRetrySeconds(cause) !== undefined) setAttempt(null);
      if (cause instanceof ApiError && [400, 401, 403, 404, 409, 413, 415].includes(cause.status)) {
        if (cause.status === 409 && cause.code === 'conversion_source_changed') {
          // The form will unmount. Retire only the rejected write, never a later one.
          if (write && readAttempt(slot)?.key === write.key) remember(slot, null);
          rejectSource();
          return;
        }
        setAttempt(null);
      }
      setError({ cause });
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  return (
    <form
      className="lesson-conversion"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset tabIndex={-1} ref={focusOnOpen}>
        <legend>{t('sources.chooseFor', { id: sourceId })}</legend>
        {jobId ? (
          <>
            <p tabIndex={-1} role="status" ref={receipt}>
              {t('sources.queueReceipt', { job: jobId, source: sourceId, target })}
            </p>
            {openJob && (
              <button type="button" onClick={() => openJob(jobId, target)}>
                {t('sources.openReviewJob')}
              </button>
            )}{' '}
          </>
        ) : (
          <>
            <label>
              {t('sources.target')}
              <input
                ref={targetField}
                list={id}
                value={target}
                onChange={(e) => {
                  if (active.current && visit === generation.current) setChoice(e.target.value);
                }}
                aria-describedby={id + '-hint'}
                disabled={visit === null || sending || attempt !== null || disabled}
                required
                autoComplete="off"
              />
            </label>
            <datalist id={id}>
              {suggestions?.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
            <p id={id + '-hint'}>{t('sources.targetHint')}</p>
            {!!visit && !attempt && !choice && <p role="status">{t('sources.targetExpired')}</p>}
            {visit !== null && !attempt && (
              <button
                type="button"
                disabled={disabled || sending || loadingTargets}
                onClick={() => {
                  if (!active.current || visit !== generation.current || busy.current) return;
                  if (listed) setChoice('');
                  setRefresh((value) => value + 1);
                }}
              >
                {t(
                  loadingTargets
                    ? 'sources.checkTargets'
                    : listed
                      ? 'sources.clearAndRefreshTargets'
                      : 'sources.refreshTargets',
                )}
              </button>
            )}
            {listFailed && <p role="status">{t('sources.targetUnavailable')}</p>}
            {visit !== null &&
              !attempt &&
              suggestions &&
              (suggestions.length ? (
                <details>
                  <summary>{t('sources.myTargets', { count: suggestions.length })}</summary>
                  <ul className="review-list">
                    {suggestions.map((item) => (
                      <li key={item}>
                        <button
                          type="button"
                          disabled={disabled || sending}
                          onClick={() => {
                            if (!active.current || visit !== generation.current || busy.current)
                              return;
                            setChoice(item);
                            targetField.current?.focus();
                          }}
                        >
                          {t('sources.chooseTarget', { id: item })}
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : (
                <p role="status">{t('sources.noTargets')}</p>
              ))}
            {error && <p role="alert">{errorMessage(error.cause, t)}</p>}
            {attempt && !sending && (
              <>
                <p role="status">
                  {t(
                    checking
                      ? 'sources.checkQueue'
                      : unsaved
                        ? 'sources.queueUnsaved'
                        : 'sources.queueUnknown',
                  )}
                </p>
                <button
                  type="button"
                  disabled={visit === null || disabled || checking}
                  onClick={() => void findReceipt()}
                >
                  {t('sources.findQueue')}
                </button>{' '}
              </>
            )}
            <button
              type="submit"
              disabled={visit === null || disabled || sending || checking || !target.trim()}
            >
              {t(
                sending ? 'sources.queueSending' : attempt ? 'sources.retryQueue' : 'sources.queue',
              )}
            </button>{' '}
          </>
        )}
        <button type="button" disabled={sending || checking} onClick={close}>
          {t(jobId || attempt ? 'sources.close' : 'review.cancel')}
        </button>
      </fieldset>
    </form>
  );
}
