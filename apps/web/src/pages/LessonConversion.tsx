import { useContext, useEffect, useId, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import type { IngestJob } from '../api/ingest';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';
import { ReviewNavigation } from '../review-navigation';

interface Attempt {
  key: string;
  target: string;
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

function remember(slot: string, attempt: Attempt | null) {
  try {
    if (attempt) sessionStorage.setItem(slot, JSON.stringify(attempt));
    else sessionStorage.removeItem(slot);
  } catch {
    // When tab storage is unavailable the mounted form still holds the same retry key.
  }
}

function focusOnOpen(node: HTMLFieldSetElement | null) {
  node?.focus();
}

export function LessonConversion({ source, disabled }: { source: IngestJob; disabled: boolean }) {
  const { settings } = useSettings();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const slot =
    'familiar.dev.pendingConversion.' +
    JSON.stringify([settings.baseUrl, settings.familyId, settings.guardianId, source.id]);
  return (
    <>
      <button
        ref={opener}
        type="button"
        aria-expanded={open}
        aria-label={t('sources.chooseFor', { id: source.id })}
        disabled={disabled || open}
        onClick={() => setOpen(true)}
      >
        {t('sources.choose')}
      </button>
      {open && (
        <ConversionForm
          key={slot}
          slot={slot}
          sourceId={source.id}
          disabled={disabled}
          close={() => {
            setOpen(false);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
    </>
  );
}

function ConversionForm({
  slot,
  sourceId,
  disabled,
  close,
}: {
  slot: string;
  sourceId: string;
  disabled: boolean;
  close: () => void;
}) {
  const { t } = useI18n();
  const { client } = useSettings();
  const navigation = useContext(ReviewNavigation);
  const id = useId();
  const [attempt, setAttempt] = useState<Attempt | null>(() => readAttempt(slot));
  const [target, setTarget] = useState(attempt?.target ?? '');
  const [suggestions, setSuggestions] = useState<string[]>();
  const [listFailed, setListFailed] = useState(false);
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState<{ cause: unknown }>();
  const [jobId, setJobId] = useState<string>();
  const receipt = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let current = true;
    client.activeEnrollmentIds().then(
      (ids) => {
        if (current) setSuggestions(ids);
      },
      () => {
        if (current) setListFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [client]);
  useEffect(() => {
    if (jobId) {
      // Retire the key only once a mounted form has rendered the receipt.
      remember(slot, null);
      receipt.current?.focus();
    }
  }, [jobId, slot]);

  useEffect(() => {
    if (error && !attempt) remember(slot, null);
  }, [error, attempt, slot]);

  async function submit() {
    if (busy.current || disabled || !target.trim() || jobId) return;
    busy.current = true;
    setSending(true);
    setError(undefined);
    try {
      const write = attempt ?? { target: target.trim(), key: crypto.randomUUID() };
      setAttempt(write);
      setTarget(write.target);
      remember(slot, write);
      const job = await client.queueConversion(sourceId, write.target, write.key);
      setAttempt(null);
      setJobId(job);
    } catch (cause) {
      // The service replays a successful receipt before evaluating a fresh refusal.
      if (cause instanceof ApiError && [400, 401, 403, 404, 409, 413, 415].includes(cause.status)) {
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
            {navigation && (
              <button
                type="button"
                onClick={() => navigation.openJob({ id: jobId, from: 'sources' })}
              >
                {t('sources.openReviewJob')}
              </button>
            )}{' '}
          </>
        ) : (
          <>
            <label>
              {t('sources.target')}
              <input
                list={id}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                aria-describedby={id + '-hint'}
                disabled={sending || attempt !== null || disabled}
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
            {listFailed && <p role="status">{t('sources.targetUnavailable')}</p>}
            {error && <p role="alert">{errorMessage(error.cause, t)}</p>}
            {attempt && !sending && <p role="status">{t('sources.queueUnknown')}</p>}
            <button type="submit" disabled={disabled || sending || !target.trim()}>
              {t(
                sending ? 'sources.queueSending' : attempt ? 'sources.retryQueue' : 'sources.queue',
              )}
            </button>{' '}
          </>
        )}
        <button type="button" disabled={sending} onClick={close}>
          {t(jobId || attempt ? 'sources.close' : 'review.cancel')}
        </button>
      </fieldset>
    </form>
  );
}
