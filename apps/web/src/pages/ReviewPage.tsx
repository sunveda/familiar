import { useContext, useEffect, useRef, useState } from 'react';
import { ApiError, type ReviewApiClient } from '../api/client';
import type { GuardianJobView } from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';
import { JobActivity } from './JobActivity';
import { ReviewNavigation, type ReviewSelection } from '../review-navigation';

export function ReviewPage() {
  const { t } = useI18n();
  const { settings, client, hasAuth } = useSettings();
  const initialJob = useContext(ReviewNavigation)?.initialJob ?? null;
  return (
    <section aria-labelledby="review-title">
      <h2 id="review-title">{t('review.heading')}</h2>
      {hasAuth ? (
        <Queue
          key={JSON.stringify([settings, initialJob?.id, initialJob?.from])}
          client={client}
          initialJob={initialJob}
        />
      ) : (
        <p className="warn">{t('home.needSettings')}</p>
      )}
    </section>
  );
}

interface QueueAnchor {
  cursor: string;
  jobIds: ReadonlySet<string>;
}

function Queue({
  client,
  initialJob,
}: {
  client: ReviewApiClient;
  initialJob: ReviewSelection | null;
}) {
  const { t } = useI18n();
  const [view, setView] = useState<'pending' | 'queued' | 'decided'>(
    initialJob?.from === 'approved' ? 'decided' : initialJob ? 'queued' : 'pending',
  );
  const [anchors, setAnchors] = useState<QueueAnchor[]>([]);
  const [page, setPage] = useState<{ jobs: GuardianJobView[]; nextCursor: string | null }>();
  const [selected, setSelected] = useState(initialJob?.id ?? null);
  const navigation = useContext(ReviewNavigation);
  const [error, setError] = useState<{ cause: unknown }>();
  const filter = useRef<HTMLSelectElement>(null);
  const returningJob = useRef<string | null>(null);
  const jobButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (selected === null && returningJob.current !== null) filter.current?.focus();
  }, [selected]);

  useEffect(() => {
    if (!page || returningJob.current === null) return;
    returningJob.current = null;
    if (document.activeElement === filter.current) jobButton.current?.focus();
  }, [page]);
  useEffect(() => {
    if (selected !== null) return;
    let current = true;
    setError(undefined);
    setPage(undefined);
    async function read() {
      try {
        const result =
          view === 'pending'
            ? await client.listPendingJobsPage(anchors.at(-1)?.cursor)
            : { jobs: await client.listJobs(), nextCursor: null };
        if (!current) return;
        if (result.jobs.some((job) => anchors.some((anchor) => anchor.jobIds.has(job.id))))
          throw new ApiError(502, 'invalid_job_list', null);
        setPage(result);
      } catch (cause) {
        if (current) setError({ cause });
      }
    }
    void read();
    return () => {
      current = false;
    };
  }, [client, selected, view, anchors]);

  if (selected !== null) {
    const backToCatalog = initialJob?.from === 'approved' ? navigation?.backToApproved : undefined;
    return (
      <JobReview
        key={selected}
        client={client}
        id={selected}
        history={view === 'decided'}
        backLabel={
          backToCatalog
            ? 'approved.back'
            : view === 'decided'
              ? 'review.backHistory'
              : 'review.back'
        }
        back={
          backToCatalog ??
          (() => {
            returningJob.current = selected;
            setPage(undefined);
            setSelected(null);
          })
        }
      />
    );
  }
  function showPage(next: QueueAnchor[], retry = false) {
    if (!retry) returningJob.current = null;
    setPage(undefined);
    setError(undefined);
    setAnchors(next);
    filter.current?.focus();
  }
  const cause = error?.cause;
  const canRetryPage =
    view === 'pending' &&
    anchors.length > 0 &&
    cause instanceof ApiError &&
    (cause.status === 0 || [408, 429, 500, 502, 503, 504].includes(cause.status));
  const nextCursor = page?.nextCursor;
  const visible = page?.jobs.filter((job) => {
    if (view === 'queued') return canPrepare(job);
    if (view === 'pending') return job.status === 'needs_review';
    return job.status === 'approved' || job.status === 'rejected';
  });
  return (
    <>
      <label>
        {t('review.show')}
        <select
          ref={filter}
          value={view}
          onChange={(event) => {
            returningJob.current = null;
            setAnchors([]);
            setView(event.target.value as typeof view);
          }}
        >
          <option value="pending">{t('status.needs_review')}</option>
          <option value="queued">{t('review.queued')}</option>
          <option value="decided">{t('review.decided')}</option>
        </select>
      </label>
      {error ? (
        <p className="err" role="alert">
          {errorMessage(error.cause, t)}
        </p>
      ) : !visible ? (
        <p role="status">{t('review.loading')}</p>
      ) : !visible.length ? (
        <p role="status">
          {t(
            view === 'decided'
              ? 'review.noHistory'
              : view === 'queued'
                ? 'review.noQueued'
                : anchors.length
                  ? 'review.emptyPage'
                  : 'review.empty',
          )}
        </p>
      ) : (
        <ul className="review-list">
          {visible.map((job) => (
            <li key={job.id}>
              <button
                type="button"
                ref={job.id === returningJob.current ? jobButton : undefined}
                onClick={() => setSelected(job.id)}
              >
                {job.id}
              </button>
              {view === 'decided' && <span>{t(`status.${job.status}`)}</span>}
              <span>
                {t('review.enrollment')} · {job.targetEnrollmentId ?? '—'}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canRetryPage && (
        <button type="button" onClick={() => showPage([...anchors], true)}>
          {t('review.retryPage')}
        </button>
      )}
      {anchors.length > 0 && (
        <button type="button" onClick={() => showPage(anchors.slice(0, -1))}>
          {t('review.previous')}
        </button>
      )}
      {nextCursor && (
        <button
          type="button"
          onClick={() =>
            showPage([
              ...anchors,
              { cursor: nextCursor, jobIds: new Set(page.jobs.map((job) => job.id)) },
            ])
          }
        >
          {t('review.next')}
        </button>
      )}
      <button type="button" onClick={() => showPage([])}>
        {t('review.refresh')}
      </button>
    </>
  );
}

function canPrepare(job: GuardianJobView) {
  return (
    job.kind === 'convert' &&
    job.status === 'queued' &&
    job.canPrepareDemoReview === true &&
    !!job.targetEnrollmentId &&
    !!job.sourceRef &&
    job.media === 'not_served'
  );
}

function JobReview({
  client,
  id,
  history,
  backLabel,
  back,
}: {
  client: ReviewApiClient;
  id: string;
  history: boolean;
  backLabel: 'approved.back' | 'review.backHistory' | 'review.back';
  back: () => void;
}) {
  const { t } = useI18n();
  const [job, setJob] = useState<GuardianJobView>();
  const [previewState, setPreviewState] = useState<'checking' | 'demo' | 'unavailable'>('checking');
  const [error, setError] = useState<{ cause: unknown }>();
  const [refresh, setRefresh] = useState(0);
  const [choice, setChoice] = useState<'approve' | 'reject'>();
  const [busy, setBusy] = useState(false);
  const preparing = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [id]);
  const [audit, setAudit] = useState<string>();
  const [keys] = useState(() => new Map<string, string>());

  useEffect(() => {
    let current = true;
    setJob(undefined);
    setError(undefined);
    setPreviewState('checking');
    setChoice(undefined);
    setAudit(undefined);
    async function read() {
      const updated = await client.getJob(id);
      if (!current) return;
      setJob(updated);
      setAudit(updated.decisionAuditId);
      if (
        !history &&
        updated.status === 'needs_review' &&
        updated.previewReady &&
        updated.media === 'not_served'
      ) {
        const preview = await client.getPreview(id);
        if (current)
          setPreviewState(!preview.available && preview.demoJobId === id ? 'demo' : 'unavailable');
      } else setPreviewState('unavailable');
    }
    read().catch((cause: unknown) => {
      if (current) setError({ cause });
    });
    return () => {
      current = false;
    };
  }, [client, id, refresh, history]);

  async function prepare() {
    if (busy || preparing.current || history || !job || !canPrepare(job)) return;
    preparing.current = true;
    setBusy(true);
    try {
      await client.prepareDemoReview(job);
      // Read again before showing any decision: consent could have changed in the meantime.
      setJob(undefined);
      setRefresh((n) => n + 1);
    } catch (cause) {
      setError({ cause });
    } finally {
      preparing.current = false;
      setBusy(false);
    }
  }

  async function decide() {
    if (history || !choice || previewState !== 'demo' || job?.status !== 'needs_review' || busy)
      return;
    setBusy(true);
    try {
      const key = keys.get(choice) ?? crypto.randomUUID();
      keys.set(choice, key);
      const result =
        choice === 'approve' ? await client.approveJob(id, key) : await client.rejectJob(id, key);
      setJob(result.job);
      setAudit(result.intendedAudit.id);
    } catch (cause) {
      setError({ cause });
    } finally {
      setChoice(undefined);
      setBusy(false);
    }
  }

  return (
    <div className="review-detail">
      <button type="button" disabled={busy} onClick={back}>
        {t(backLabel)}
      </button>
      <h3 tabIndex={-1} ref={heading}>
        {id}
      </h3>
      {job && (
        <>
          <dl>
            <dt>{t('review.status')}</dt>
            <dd role="status">{t(`status.${job.status}`)}</dd>
            <dt>{t('review.enrollment')}</dt>
            <dd>{job.targetEnrollmentId ?? '—'}</dd>
            <dt>{t('review.source')}</dt>
            <dd>{job.sourceRef ?? '—'}</dd>
          </dl>
          {!history && !error && canPrepare(job) && (
            <>
              <p>{t('review.prepareNote')}</p>
              <button type="button" disabled={busy} onClick={prepare}>
                {t('review.prepare')}
              </button>
            </>
          )}
          {audit && <p role="status">{t('review.recorded', { id: audit })}</p>}
          {!busy && !error && <JobActivity key={job.status} client={client} jobId={id} />}
        </>
      )}
      {error ? (
        <>
          <p className="err" role="alert">
            {errorMessage(error.cause, t)}
          </p>
          <button type="button" onClick={() => setRefresh((n) => n + 1)}>
            {t('review.refresh')}
          </button>
        </>
      ) : !job ? (
        <p role="status">{t('review.loading')}</p>
      ) : (
        !history &&
        job.status === 'needs_review' && (
          <>
            <p className="warn">{t('review.noMedia')}</p>
            {previewState === 'checking' && <p role="status">{t('review.loading')}</p>}
            {previewState === 'unavailable' && <p role="status">{t('review.noDecision')}</p>}
            {previewState === 'demo' &&
              (choice ? (
                <div>
                  <p>
                    {t(choice === 'approve' ? 'review.confirmApprove' : 'review.confirmReject', {
                      id,
                    })}
                  </p>
                  <div className="row">
                    <button type="button" disabled={busy} onClick={decide}>
                      {t('review.confirm')}
                    </button>
                    <button type="button" disabled={busy} onClick={() => setChoice(undefined)}>
                      {t('review.cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="row">
                  <button type="button" onClick={() => setChoice('approve')}>
                    {t('review.approve')}
                  </button>
                  <button type="button" onClick={() => setChoice('reject')}>
                    {t('review.reject')}
                  </button>
                </div>
              ))}
          </>
        )
      )}
    </div>
  );
}
