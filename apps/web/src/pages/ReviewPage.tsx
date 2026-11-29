import { useEffect, useState } from 'react';
import type { ReviewApiClient } from '../api/client';
import type { GuardianJobView } from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';

export function ReviewPage() {
  const { t } = useI18n();
  const { settings, client, hasAuth } = useSettings();
  return (
    <section aria-labelledby="review-title">
      <h2 id="review-title">{t('review.heading')}</h2>
      {hasAuth ? (
        <Queue key={JSON.stringify(settings)} client={client} />
      ) : (
        <p className="warn">{t('home.needSettings')}</p>
      )}
    </section>
  );
}

function Queue({ client }: { client: ReviewApiClient }) {
  const { t } = useI18n();
  const [view, setView] = useState<'pending' | 'decided'>('pending');
  const [jobs, setJobs] = useState<GuardianJobView[]>();
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<{ cause: unknown }>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let current = true;
    setError(undefined);
    setJobs(undefined);
    client.listJobs().then(
      (items) => {
        if (current) setJobs(items);
      },
      (cause) => {
        if (current) setError({ cause });
      },
    );
    return () => {
      current = false;
    };
  }, [client, refresh]);

  if (selected !== null) {
    return (
      <JobReview
        key={selected}
        client={client}
        id={selected}
        history={view === 'decided'}
        back={() => {
          setRefresh((n) => n + 1);
          setSelected(null);
        }}
      />
    );
  }
  const visible = jobs?.filter((job) =>
    view === 'pending'
      ? job.status === 'needs_review'
      : job.status === 'approved' || job.status === 'rejected',
  );
  return (
    <>
      <label>
        {t('review.show')}
        <select
          value={view}
          onChange={(event) => setView(event.target.value === 'decided' ? 'decided' : 'pending')}
        >
          <option value="pending">{t('status.needs_review')}</option>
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
        <p role="status">{t(view === 'decided' ? 'review.noHistory' : 'review.empty')}</p>
      ) : (
        <ul className="review-list">
          {visible.map((job) => (
            <li key={job.id}>
              <button type="button" onClick={() => setSelected(job.id)}>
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
      <button type="button" onClick={() => setRefresh((n) => n + 1)}>
        {t('review.refresh')}
      </button>
    </>
  );
}

function JobReview({
  client,
  id,
  history,
  back,
}: {
  client: ReviewApiClient;
  id: string;
  history: boolean;
  back: () => void;
}) {
  const { t } = useI18n();
  const [job, setJob] = useState<GuardianJobView>();
  const [previewState, setPreviewState] = useState<'checking' | 'demo' | 'unavailable'>('checking');
  const [error, setError] = useState<{ cause: unknown }>();
  const [refresh, setRefresh] = useState(0);
  const [choice, setChoice] = useState<'approve' | 'reject'>();
  const [busy, setBusy] = useState(false);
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
      if (updated.id !== id) throw new Error('Unexpected job in review response');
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

  async function decide() {
    if (history || !choice || previewState !== 'demo' || job?.status !== 'needs_review' || busy)
      return;
    setBusy(true);
    try {
      const key = keys.get(choice) ?? crypto.randomUUID();
      keys.set(choice, key);
      const result =
        choice === 'approve' ? await client.approveJob(id, key) : await client.rejectJob(id, key);
      if (
        result.job.id !== id ||
        result.job.status !== (choice === 'approve' ? 'approved' : 'rejected')
      ) {
        throw new Error('Unexpected decision response');
      }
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
        {t(history ? 'review.backHistory' : 'review.back')}
      </button>
      <h3>{id}</h3>
      {job && (
        <>
          <dl>
            <dt>{t('review.status')}</dt>
            <dd>{t(`status.${job.status}`)}</dd>
            <dt>{t('review.enrollment')}</dt>
            <dd>{job.targetEnrollmentId ?? '—'}</dd>
            <dt>{t('review.source')}</dt>
            <dd>{job.sourceRef ?? '—'}</dd>
          </dl>
          {audit && <p role="status">{t('review.recorded', { id: audit })}</p>}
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
