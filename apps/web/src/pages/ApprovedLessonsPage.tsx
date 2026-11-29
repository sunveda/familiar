import { useContext, useEffect, useRef, useState } from 'react';
import type { ReviewApiClient } from '../api/client';
import type { ApprovedLesson } from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { ReviewNavigation } from '../review-navigation';
import { useSettings } from '../settings-context';

export function ApprovedLessonsPage() {
  const { t } = useI18n();
  const { settings, hasAuth, client } = useSettings();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section aria-labelledby="approved-title">
      <h2 id="approved-title" tabIndex={-1} ref={heading}>
        {t('nav.approved')}
      </h2>
      {hasAuth ? (
        <Catalog key={JSON.stringify(settings)} client={client} />
      ) : (
        <p className="warn">{t('home.needSettings')}</p>
      )}
    </section>
  );
}

function Catalog({ client }: { client: ReviewApiClient }) {
  const { t } = useI18n();
  const navigation = useContext(ReviewNavigation);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ lessons: ApprovedLesson[] } | { error: unknown }>();
  useEffect(() => {
    let current = true;
    client.listApprovedLessons().then(
      (lessons) => {
        if (current) setResult({ lessons });
      },
      (error) => {
        if (current) setResult({ error });
      },
    );
    return () => {
      current = false;
    };
  }, [client, revision]);

  return (
    <>
      <p>{t('approved.description')}</p>
      <button
        type="button"
        disabled={!result}
        onClick={() => {
          setResult(undefined);
          setRevision((n) => n + 1);
        }}
      >
        {t('consent.refresh')}
      </button>
      {!result ? (
        <p role="status">{t('approved.loading')}</p>
      ) : 'error' in result ? (
        <p className="err" role="alert">
          {errorMessage(result.error, t)}
        </p>
      ) : !result.lessons.length ? (
        <p role="status">{t('approved.empty')}</p>
      ) : (
        <table className="approved-lessons" aria-labelledby="approved-title">
          <thead>
            <tr>
              <th scope="col">{t('sources.reference')}</th>
              <th scope="col">{t('approved.job')}</th>
              <th scope="col">{t('approved.at')}</th>
            </tr>
          </thead>
          <tbody>
            {result.lessons.map((lesson) => (
              <tr key={lesson.jobId}>
                <td>{lesson.sourceRef}</td>
                <td>
                  {navigation ? (
                    <button
                      type="button"
                      aria-label={t('approved.openDecision', { id: lesson.jobId })}
                      onClick={() => navigation.openJob(lesson.jobId, 'approved')}
                    >
                      {lesson.jobId}
                    </button>
                  ) : (
                    lesson.jobId
                  )}
                </td>
                <td>
                  <time dateTime={lesson.approvedAt}>{lesson.approvedAt}</time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
