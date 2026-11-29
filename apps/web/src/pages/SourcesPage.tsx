import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import type { IngestJob } from '../api/ingest';
import { errorMessage } from '../errors';
import { LessonConversion } from './LessonConversion';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';

export function SourcesPage() {
  const { settings, hasAuth } = useSettings();
  const { t } = useI18n();
  return (
    <section aria-labelledby="sources-heading">
      <h2 id="sources-heading">{t('sources.heading')}</h2>
      {hasAuth ? <Sources key={JSON.stringify(settings)} /> : <p>{t('home.needSettings')}</p>}
    </section>
  );
}

function Sources() {
  const { t } = useI18n();
  const { ingest } = useSettings();
  const [jobs, setJobs] = useState<IngestJob[]>([]);
  const [source, setSource] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(true);
  const [needsRead, setNeedsRead] = useState(false);
  const [error, setError] = useState<{ cause: unknown }>();
  const [notice, setNotice] = useState<{ id: string; action: 'registered' | 'staged' }>();
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (notice) result.current?.focus();
  }, [notice]);
  const attempt = useRef<{ source: string; key: string } | null>(null);

  useEffect(() => {
    let current = true;
    setBusy(true);
    setError(undefined);
    ingest
      .list()
      .then(
        (rows) => {
          if (current) {
            setJobs(rows);
            setNeedsRead(false);
          }
        },
        (cause) => {
          if (current) {
            setError({ cause });
            setNeedsRead(true);
          }
        },
      )
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [ingest, reload]);

  async function save(target?: IngestJob) {
    if (busy || needsRead) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      let saved: IngestJob;
      if (target) {
        saved = await ingest.stage(target);
      } else {
        const ref = source.trim();
        if (!attempt.current || attempt.current.source !== ref)
          attempt.current = { source: ref, key: crypto.randomUUID() };
        saved = await ingest.register(ref, attempt.current.key);
        attempt.current = null;
        setSource('');
      }
      setJobs((rows) => [...rows.filter((row) => row.id !== saved.id), saved]);
      setNotice({ id: saved.id, action: target ? 'staged' : 'registered' });
    } catch (cause) {
      setError({ cause });
      setNeedsRead(
        !(cause instanceof ApiError && cause.status === 400 && cause.code === 'invalid_source_ref'),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p>{t('sources.description')}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label>
          {t('sources.reference')}
          <input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="library:demo/lesson-1"
            disabled={busy || needsRead}
            autoComplete="off"
            required
          />
        </label>
        <button type="submit" disabled={busy || needsRead || !source.trim()}>
          {t('sources.register')}
        </button>
      </form>
      {error && (
        <p role="alert">
          {errorMessage(error.cause, t)} {needsRead && t('sources.recover')}
        </p>
      )}
      <p className="source-result" role="status" ref={result} tabIndex={-1}>
        {busy
          ? t('sources.busy')
          : notice
            ? t(notice.action === 'registered' ? 'sources.registered' : 'sources.staged', {
                id: notice.id,
              })
            : ''}
      </p>
      <h3>{t('sources.list')}</h3>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setNotice(undefined);
          setReload((n) => n + 1);
        }}
      >
        {t('consent.refresh')}
      </button>
      {!jobs.length && !busy && !error && <p>{t('sources.empty')}</p>}
      <ul className="review-list">
        {jobs.map((item) => (
          <li key={item.id}>
            <span>{item.sourceRef}</span>
            <span>
              {item.id} · {t(`status.${item.status}`)}
            </span>
            {item.status === 'staged' && (
              <LessonConversion source={item} disabled={busy || needsRead} />
            )}
            {item.status === 'queued' && (
              <button
                type="button"
                disabled={busy || needsRead}
                aria-label={t('sources.stage', { id: item.id })}
                onClick={() => void save(item)}
              >
                {t('sources.stageLabel')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
