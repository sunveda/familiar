import { useContext, useEffect, useRef, useState, type RefObject } from 'react';
import { recordedPosition } from '../../../../packages/shared/src/recorded-position';
import { ApiError, type ReviewApiClient } from '../api/client';
import type { ApprovedLessonPage } from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { ReviewNavigation, type CatalogAnchor } from '../review-navigation';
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
        <Catalog key={JSON.stringify(settings)} client={client} heading={heading} />
      ) : (
        <p className="warn">{t('home.needSettings')}</p>
      )}
    </section>
  );
}

function Catalog({
  client,
  heading,
}: {
  client: ReviewApiClient;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const { t } = useI18n();
  const navigation = useContext(ReviewNavigation);
  const origin = navigation?.initialJob;
  const [anchors, setAnchors] = useState<CatalogAnchor[]>(() =>
    origin?.from === 'approved' ? origin.catalogAnchors : [],
  );
  const [result, setResult] = useState<ApprovedLessonPage | { error: unknown }>();
  const returnToLesson = useRef(origin?.from === 'approved' ? origin.id : undefined);
  const decisionButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!result || 'error' in result || returnToLesson.current === undefined) return;
    returnToLesson.current = undefined;
    if (document.activeElement === heading.current) decisionButton.current?.focus();
  }, [result, heading]);

  useEffect(() => {
    let current = true;
    async function read() {
      try {
        const anchor = anchors.at(-1);
        const page = await client.listApprovedLessonsPage(anchor?.cursor, anchor?.after);
        if (!current) return;
        if (
          (page.nextCursor !== null && anchors.some((a) => a.cursor === page.nextCursor)) ||
          page.lessons.some((lesson) => anchors.some((a) => a.jobIds.has(lesson.jobId)))
        )
          throw new ApiError(502, 'invalid_approved_lessons', null);
        setResult(page);
      } catch (error) {
        if (current) setResult({ error });
      }
    }
    void read();
    return () => {
      current = false;
    };
  }, [client, anchors]);

  function showPage(nextAnchors: CatalogAnchor[]) {
    if (nextAnchors.at(-1) !== anchors.at(-1)) returnToLesson.current = undefined;
    setResult(undefined);
    setAnchors(nextAnchors);
    heading.current?.focus();
  }
  const canRetryPage =
    anchors.length > 0 &&
    result &&
    'error' in result &&
    result.error instanceof ApiError &&
    (result.error.code === 'network_error' || result.error.status >= 500);
  const page = result && 'lessons' in result ? result : undefined;
  const last = page?.lessons.at(-1);
  const older =
    page?.nextCursor && last
      ? {
          cursor: page.nextCursor,
          after: recordedPosition(last.jobId, last.approvedAt),
          jobIds: new Set(page.lessons.map((lesson) => lesson.jobId)),
        }
      : undefined;

  return (
    <>
      <p>{t('approved.description')}</p>
      <div className="row">
        <button type="button" disabled={!result} onClick={() => showPage([])}>
          {t(anchors.length ? 'approved.newest' : 'consent.refresh')}
        </button>
        {anchors.length > 0 && (page || canRetryPage) && (
          <button type="button" onClick={() => showPage([...anchors])}>
            {t(canRetryPage ? 'approved.retryPage' : 'approved.refreshPage')}
          </button>
        )}
        {anchors.length > 0 && (
          <button type="button" disabled={!result} onClick={() => showPage(anchors.slice(0, -1))}>
            {t('approved.newer')}
          </button>
        )}
        {older && (
          <button type="button" onClick={() => showPage([...anchors, older])}>
            {t('approved.older')}
          </button>
        )}
      </div>
      {!result ? (
        <p role="status">{t('approved.loading')}</p>
      ) : 'error' in result ? (
        <p className="err" role="alert">
          {errorMessage(result.error, t)}
        </p>
      ) : !result.lessons.length ? (
        <p role="status">{t(anchors.length ? 'approved.emptyPage' : 'approved.empty')}</p>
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
                      ref={
                        origin?.from === 'approved' && lesson.jobId === origin.id
                          ? decisionButton
                          : undefined
                      }
                      aria-label={t('approved.openDecision', { id: lesson.jobId })}
                      onClick={() =>
                        navigation.openJob({
                          id: lesson.jobId,
                          from: 'approved',
                          catalogAnchors: anchors,
                        })
                      }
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
