import { useContext, useEffect, useRef, useState, type RefObject } from 'react';
import { recordedPosition } from '../../../../packages/shared/src/recorded-position';
import { ApiError, type ReviewApiClient } from '../api/client';
import type { ApprovedLessonPage } from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { ReviewNavigation, type CatalogAnchor, type CatalogSearch } from '../review-navigation';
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
  const [search, setSearch] = useState<CatalogSearch | null>(
    origin?.from === 'approved' ? (origin.catalogSearch ?? null) : null,
  );
  const searching = search !== null;
  const searchInput = useRef<HTMLInputElement>(null);
  const fromInput = useRef<HTMLInputElement>(null);
  function updateSearch(fields: Partial<CatalogSearch>) {
    returnToLesson.current = undefined;
    if (search) setSearch({ ...search, ...fields });
  }
  const [result, setResult] = useState<ApprovedLessonPage | { error: unknown }>();
  const returnToLesson = useRef(origin?.from === 'approved' ? origin.id : undefined);
  const decisionButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (searching && returnToLesson.current === undefined) searchInput.current?.focus();
  }, [searching]);
  useEffect(() => {
    if (!result || 'error' in result || returnToLesson.current === undefined) return;
    returnToLesson.current = undefined;
    if (document.activeElement === heading.current) decisionButton.current?.focus();
  }, [result, heading]);

  useEffect(() => {
    let current = true;
    async function read() {
      try {
        if (searching) {
          const lessons = await client.listApprovedLessons();
          if (current) setResult({ lessons, nextCursor: null });
          return;
        }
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
  }, [client, anchors, searching]);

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
  const query = search?.query.trim();
  const from = search?.from ? Date.parse(search.from + 'T00:00:00Z') / 60000 : -Infinity;
  const until = search?.through
    ? Date.parse(search.through + 'T00:00:00Z') / 60000 + 1440
    : Infinity;
  const invalidRange = !(from < until);
  const visible = searching
    ? page?.lessons.filter(({ jobId, sourceRef, approvedAt }) => {
        if (invalidRange || (query && !jobId.includes(query) && !sourceRef.includes(query)))
          return false;
        if (!search.from && !search.through) return true;
        // Match the catalog's ordering for offsets, leap seconds and sub-millisecond timestamps.
        const { utcMinute } = recordedPosition(jobId, approvedAt);
        return from <= utcMinute && utcMinute < until;
      })
    : page?.lessons;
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
        <button
          type="button"
          disabled={!result}
          onClick={() => showPage(searching ? [...anchors] : [])}
        >
          {t(!searching && anchors.length ? 'approved.newest' : 'consent.refresh')}
        </button>
        <button
          type="button"
          onClick={() => {
            returnToLesson.current = undefined;
            setResult(undefined);
            setSearch(searching ? null : { query: '', from: '', through: '' });
            if (searching) heading.current?.focus();
          }}
        >
          {t(searching ? 'review.closeSearch' : 'approved.searchAll')}
        </button>
        {!searching && anchors.length > 0 && (page || canRetryPage) && (
          <button type="button" onClick={() => showPage([...anchors])}>
            {t(canRetryPage ? 'approved.retryPage' : 'approved.refreshPage')}
          </button>
        )}
        {!searching && anchors.length > 0 && (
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
      {searching && (
        <>
          <label>
            {t('approved.searchLabel')}
            <input
              type="search"
              autoComplete="off"
              ref={searchInput}
              value={search.query}
              onChange={(event) => updateSearch({ query: event.target.value })}
            />
          </label>
          <div className="row">
            <label>
              {t('approved.from')}
              <input
                ref={fromInput}
                type="date"
                max="9999-12-31"
                autoComplete="off"
                value={search.from}
                aria-invalid={invalidRange}
                aria-describedby={invalidRange ? 'approved-range-error' : undefined}
                onChange={(event) => updateSearch({ from: event.target.value })}
              />
            </label>
            <label>
              {t('approved.through')}
              <input
                type="date"
                max="9999-12-31"
                autoComplete="off"
                value={search.through}
                aria-invalid={invalidRange}
                aria-describedby={invalidRange ? 'approved-range-error' : undefined}
                onChange={(event) => updateSearch({ through: event.target.value })}
              />
            </label>
          </div>
          {(search.from || search.through) && (
            <button
              type="button"
              onClick={() => {
                updateSearch({ from: '', through: '' });
                fromInput.current?.focus();
              }}
            >
              {t('approved.clearDates')}
            </button>
          )}
          {invalidRange && (
            <p className="err" role="alert" id="approved-range-error">
              {t('approved.invalidRange')}
            </p>
          )}
        </>
      )}
      {searching && page && !!visible?.length && (
        <p role="status">
          {t('approved.matches', { shown: visible.length, total: page.lessons.length })}
        </p>
      )}
      {!result ? (
        <p role="status">{t('approved.loading')}</p>
      ) : 'error' in result ? (
        <p className="err" role="alert">
          {errorMessage(result.error, t)}
        </p>
      ) : invalidRange ? null : !result.lessons.length ? (
        <p role="status">
          {t(!searching && anchors.length ? 'approved.emptyPage' : 'approved.empty')}
        </p>
      ) : !visible?.length ? (
        <p role="status">{t('approved.noMatch')}</p>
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
            {visible.map((lesson) => (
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
                          ...(searching && { catalogSearch: search }),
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
