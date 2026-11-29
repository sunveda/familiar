import { useEffect, useId, useState } from 'react';
import { ApiError, type ReviewApiClient } from '../api/client';
import type { JobActivityEvent } from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';

type ActivityResult = { events: JobActivityEvent[] } | { error: unknown };

export function JobActivity({ client, jobId }: { client: ReviewApiClient; jobId: string }) {
  const { t } = useI18n();
  const id = useId();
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
              <button
                type="button"
                onClick={() => {
                  setResult(undefined);
                  setAttempt((n) => n + 1);
                }}
              >
                {t('activity.retry')}
              </button>
            </>
          ) : !result.events.length ? (
            <p role="status">{t('activity.empty')}</p>
          ) : (
            <ol>
              {result.events.map((event, index) => (
                <li key={index}>
                  {t(`activity.${event.kind}`)} · <time dateTime={event.at}>{event.at}</time> ·{' '}
                  {t('activity.eventId')} {event.id}
                </li>
              ))}
            </ol>
          ))}
      </section>
    </>
  );
}
