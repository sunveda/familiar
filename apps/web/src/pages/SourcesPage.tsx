import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { isExternalSourceRef } from '../../../../packages/shared/src/source-ref';
import { ApiError } from '../api/client';
import type { IngestJob } from '../api/ingest';
import { errorMessage } from '../errors';
import {
  ReviewNavigation,
  type SourceAnchor,
  type SourceRegistrant,
  type SourceSearch,
} from '../review-navigation';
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

function sourceIdentity(job: IngestJob) {
  return JSON.stringify([job.id, job.sourceRef, job.requestedByGuardianId]);
}

const matchLabels = {
  queued: 'sources.showQueued',
  staged: 'sources.showStaged',
  failed: 'sources.showFailed',
} as const;

const matchStatuses = ['queued', 'staged', 'failed'] as const;
const emptyCounts = {
  total: 0,
  queued: 0,
  staged: 0,
  failed: 0,
  mine: 0,
  others: 0,
  mine_queued: 0,
  mine_staged: 0,
  mine_failed: 0,
};

function registrantOf(job: IngestJob, guardianId: string) {
  return job.requestedByGuardianId === guardianId ? 'mine' : 'others';
}

function countRegistrations(jobs: IngestJob[], guardianId: string) {
  const counts = new Map<string, typeof emptyCounts>();
  for (const job of jobs) {
    const { sourceRef, status } = job;
    const entry = counts.get(sourceRef) ?? { ...emptyCounts };
    entry.total++;
    entry[status]++;
    const owner = registrantOf(job, guardianId);
    entry[owner]++;
    if (owner === 'mine') entry[`mine_${status}`]++;
    counts.set(sourceRef, entry);
  }
  return counts;
}

function sourceHistory(jobs: IngestJob[], status: IngestJob['status'] | '', guardianId: string) {
  return {
    counts: countRegistrations(jobs, guardianId),
    jobs: jobs.filter((item) => !status || item.status === status).reverse(),
    nextCursor: null,
  };
}

type PendingFilter = 'all' | 'missing' | 'changed' | IngestJob['status'];

function registrationChanges(before = emptyCounts, now = emptyCounts) {
  return matchStatuses.flatMap((status) => {
    const mine = before[`mine_${status}`];
    const current = now[`mine_${status}`];
    return [
      { owner: 'mine', status, from: mine, to: current },
      { owner: 'others', status, from: before[status] - mine, to: now[status] - current },
    ].filter(({ from, to }) => from !== to);
  });
}

// Keep a snapshot only while the panel is open. Closing it or changing
// settings unmounts the reader, so an older reply cannot refill a new panel.
function PendingRegistrations({
  references,
  draft,
  fillDraft,
  checkReference,
  syncSearch,
}: {
  references: string[];
  draft: string;
  fillDraft: (ref: string) => void;
  checkReference: (ref: string) => void;
  syncSearch: ((jobs: IngestJob[]) => void) | undefined;
}) {
  const { t } = useI18n();
  const { ingest, settings } = useSettings();
  const [state, setState] = useState<
    | 'idle'
    | 'loading'
    | 'error'
    | {
        filter: PendingFilter;
        counts: ReturnType<typeof countRegistrations>;
        changes: Map<string, ReturnType<typeof registrationChanges>> | null;
      }
  >('idle');
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function checkAll() {
    setState('loading');
    try {
      const wanted = new Set(references);
      const jobs = await ingest.list();
      if (!active.current) return;
      const counts = countRegistrations(
        jobs.filter((job) => wanted.has(job.sourceRef)),
        settings.guardianId.trim(),
      );
      // Compare adjacent complete reads only. Keep no job IDs or guardian IDs in this panel.
      const changes = new Map<string, ReturnType<typeof registrationChanges>>();
      if (typeof state === 'object') {
        for (const ref of references) {
          const rows = registrationChanges(state.counts.get(ref), counts.get(ref));
          if (rows.length) changes.set(ref, rows);
        }
      }
      syncSearch?.(jobs);
      setState({ filter: 'all', counts, changes: typeof state === 'object' ? changes : null });
    } catch {
      setState('error');
    }
  }
  // A reference can have matches in several states. Count it once per option.
  const checked = typeof state === 'object' ? state : null;
  const filter = checked?.filter ?? 'all';
  const visible =
    !checked || filter === 'all'
      ? references
      : references.filter((reference) => {
          if (filter === 'changed') return checked.changes?.has(reference);
          const entry = checked.counts.get(reference);
          return filter === 'missing' ? !entry : !!entry && entry[filter] > 0;
        });
  return (
    <>
      <p>{t('sources.checkPendingHint')}</p>
      {syncSearch && <p>{t('sources.checkUpdatesSearch')}</p>}
      <button type="button" disabled={state === 'loading'} onClick={() => void checkAll()}>
        {t('sources.checkAllPending')}
      </button>
      {state === 'loading' && <p role="status">{t('sources.checkingPending')}</p>}
      {state === 'error' && <p role="alert">{t('sources.pendingUnavailable')}</p>}
      {checked && (
        <>
          <p role="status">
            {t('sources.pendingSummary', { found: checked.counts.size, total: references.length })}
          </p>
          {checked.changes && (
            <p role="status">{t('sources.pendingChanges', { count: checked.changes.size })}</p>
          )}
          <label>
            {t('sources.pendingFilter')}
            <select
              value={checked.filter}
              onChange={(event) =>
                setState({ ...checked, filter: event.target.value as PendingFilter })
              }
            >
              <option value="all">
                {t('sources.allRefs')} ({references.length})
              </option>
              {checked.changes && (
                <option value="changed">
                  {t('sources.changedCounts')} ({checked.changes.size})
                </option>
              )}
              <option value="missing">
                {t('sources.noHistory')} ({references.length - checked.counts.size})
              </option>
              {matchStatuses.map((status) => (
                <option key={status} value={status}>
                  {t(`status.${status}`)} (
                  {[...checked.counts.values()].filter((entry) => entry[status] > 0).length})
                </option>
              ))}
            </select>
          </label>
          <p role="status">
            {t('sources.pendingVisible', { count: visible.length, total: references.length })}
          </p>
        </>
      )}
      <ul className="review-list">
        {visible.map((reference) => (
          <li key={reference}>
            <button
              type="button"
              disabled={!!draft && draft !== reference}
              onClick={() => {
                fillDraft(reference);
                checkReference(reference);
              }}
            >
              {t('sources.checkPending', { reference })}
            </button>
            {draft && draft !== reference && (
              <button type="button" onClick={() => checkReference(reference)}>
                {t('sources.findPending', { reference })}
              </button>
            )}
            {checked && (
              <>
                <p>{t('sources.byGuardian', checked.counts.get(reference) ?? emptyCounts)}</p>
                <p>{t('sources.breakdown', checked.counts.get(reference) ?? emptyCounts)}</p>
                {checked.changes?.get(reference)?.map(({ owner, status, from, to }) => (
                  <p key={owner + status}>
                    {t('sources.countChange', {
                      owner: t(owner === 'mine' ? 'sources.mine' : 'sources.others'),
                      status: t(`status.${status}`),
                      from,
                      to,
                    })}
                  </p>
                ))}
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function Sources() {
  const { t } = useI18n();
  const { ingest, settings, pendingRegistrations } = useSettings();
  const [page, setPage] = useState<{
    jobs: IngestJob[];
    nextCursor: string | null;
    request: SourceAnchor[];
    counts?: ReadonlyMap<string, typeof emptyCounts>;
  }>();
  const guardianId = settings.guardianId.trim();
  const navigation = useContext(ReviewNavigation);
  const origin = navigation?.initialJob?.from === 'sources' ? navigation.initialJob : null;
  const [status, setStatus] = useState<IngestJob['status'] | ''>(origin?.sourceStatus ?? '');
  const [anchors, setAnchors] = useState<SourceAnchor[]>(origin?.sourceAnchors ?? []);
  const [query, setQuery] = useState(origin?.sourceQuery);
  const [exactReference, setExactReference] = useState(origin?.exactReference ?? false);
  const [repeatedOnly, setRepeatedOnly] = useState(origin?.repeatedOnly ?? false);
  const [registrant, setRegistrant] = useState<SourceRegistrant>(origin?.registrant ?? 'all');
  const [previousSearch, setPreviousSearch] = useState<SourceSearch | undefined>(
    origin?.previousSearch,
  );
  const searching = query !== undefined;
  const term = query?.trim();
  const returningSource = useRef(origin?.sourceKey);
  const returnTrigger = useRef<Element | null>(null);
  const sourceRow = useRef<HTMLLIElement>(null);
  // A refresh keeps the rows mounted but makes them unavailable until this read succeeds.
  const currentPage = page?.request === anchors ? page : undefined;
  const [source, setSource] = useState(origin?.resumeCheckedReference ? origin.sourceRef : '');
  const [showPending, setShowPending] = useState(
    () => !!navigation?.showPendingSources && pendingRegistrations.size > 0,
  );
  const referenceHint = useId();
  const validSource = isExternalSourceRef(source);
  const invalidSource = !!source.trim() && !validSource;
  const [busy, setBusy] = useState(true);
  const [needsRead, setNeedsRead] = useState(false);
  const [error, setError] = useState<{ cause: unknown }>();
  const [notice, setNotice] = useState<{ job: IngestJob; action: 'registered' | 'staged' }>();
  const result = useRef<HTMLParagraphElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const focusList = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const writing = useRef(false);

  // Move focus in the same commit that reveals the refreshed rows.
  useLayoutEffect(() => {
    if (busy) return;
    if (returningSource.current && currentPage) {
      returningSource.current = undefined;
      if (
        document.activeElement === document.querySelector('main') ||
        document.activeElement === returnTrigger.current
      ) {
        (sourceRow.current ?? listHeading.current)?.focus();
      }
    } else if (notice) result.current?.focus();
    else if (focusList.current) listHeading.current?.focus();
    focusList.current = false;
  }, [busy, notice, currentPage]);

  useEffect(() => {
    let current = true;
    async function read() {
      try {
        const loaded = searching
          ? sourceHistory(await ingest.list(), status, guardianId)
          : await ingest.listPage(anchors.at(-1)?.cursor, status || undefined);
        if (!current) return;
        // Full-family searches intentionally include registrations on previous pages.
        if (!searching && loaded.jobs.some((job) => anchors.some((a) => a.jobIds.has(job.id))))
          throw new ApiError(502, 'invalid_ingest_response', null);
        setPage({ ...loaded, request: anchors });
        setNeedsRead(false);
      } catch (cause) {
        if (current) {
          setError({ cause });
          setNeedsRead(true);
        }
      } finally {
        if (current) setBusy(false);
      }
    }
    void read();
    return () => {
      current = false;
    };
  }, [ingest, anchors, status, searching, guardianId]);

  function readPage(nextAnchors: SourceAnchor[], keepReceipt = false) {
    if (returningSource.current) returnTrigger.current = document.activeElement;
    setBusy(true);
    if (nextAnchors.at(-1) !== anchors.at(-1)) {
      returningSource.current = undefined;
      setPage(undefined);
    }
    setError(undefined);
    if (!keepReceipt) setNotice(undefined);
    focusList.current = !keepReceipt;
    setAnchors(nextAnchors);
  }

  function restoreSearch() {
    if (!previousSearch || busy) return;
    setQuery(previousSearch.query);
    setExactReference(previousSearch.exactReference);
    setRepeatedOnly(previousSearch.repeatedOnly);
    setRegistrant(previousSearch.registrant);
    setStatus(previousSearch.status);
    setPage(undefined);
    readPage([...previousSearch.anchors]);
    // Keep focus on a persistent element during the read. If the user moves
    // away, the existing focus guard leaves their new selection alone.
    listHeading.current?.focus();
    focusList.current = false;
    returnTrigger.current = listHeading.current;
    returningSource.current = previousSearch.sourceKey;
    setPreviousSearch(undefined);
  }

  function checkReference(reference: string, originRow?: IngestJob) {
    // Rechecking a draft must not overwrite the way back to the original search.
    const alreadyShowingAll =
      exactReference &&
      term === reference.trim() &&
      !repeatedOnly &&
      registrant === 'all' &&
      !status;
    if (query !== undefined && (originRow || (!previousSearch && !alreadyShowingAll))) {
      setPreviousSearch({
        query,
        exactReference,
        repeatedOnly,
        registrant,
        status,
        anchors,
        ...(originRow && { sourceKey: sourceIdentity(originRow) }),
      });
    }
    // A fresh family read never sends the typed reference or retries a write.
    setShowPending(false);
    setQuery(reference.trim());
    setExactReference(true);
    setRepeatedOnly(false);
    setRegistrant('all');
    setStatus('');
    returningSource.current = undefined;
    setPage(undefined);
    readPage(status ? [] : [...anchors]);
  }

  async function save(target?: IngestJob) {
    if (busy || writing.current || needsRead || !currentPage || (!target && !validSource)) return;
    writing.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      if (target) {
        const job = await ingest.stage(target);
        setNotice({ job, action: 'staged' });
        if (status === 'queued') {
          setPage(undefined);
          readPage([...anchors], true);
          return;
        }
        const jobs = currentPage.jobs.map((row) => (row.id === job.id ? job : row));
        // A queued-only view reloads above. All-status search already has the full family list.
        setPage({
          ...currentPage,
          jobs,
          ...(currentPage.counts && !status && { counts: countRegistrations(jobs, guardianId) }),
        });
      } else {
        setShowPending(false);
        const ref = source.trim();
        const key = pendingRegistrations.get(ref) ?? crypto.randomUUID();
        pendingRegistrations.set(ref, key);
        const job = await ingest.register(ref, key);
        // A response to an abandoned form cannot confirm a receipt to the guardian.
        if (!mounted.current) return;
        pendingRegistrations.delete(ref);
        setSource('');
        setQuery(undefined);
        setPreviousSearch(undefined);
        setExactReference(false);
        setRepeatedOnly(false);
        setRegistrant('all');
        setNotice({ job, action: 'registered' });
        readPage([], true);
        return;
      }
    } catch (cause) {
      if (!mounted.current) return;
      const rejected =
        cause instanceof ApiError && cause.status === 400 && cause.code === 'invalid_source_ref';
      if (!target && rejected) pendingRegistrations.delete(source.trim());
      setError({ cause });
      setNeedsRead(!rejected);
    } finally {
      writing.current = false;
    }
    setBusy(false);
  }

  const disabled = busy || needsRead || !currentPage;
  const checked =
    exactReference && validSource && term === source.trim() && currentPage?.counts && !disabled
      ? (currentPage.counts.get(term) ?? emptyCounts)
      : undefined;
  const registrations = (item: IngestJob) => page?.counts?.get(item.sourceRef)?.total ?? 0;
  const registeredBy = (item: IngestJob) => registrantOf(item, guardianId);

  function showMatches(nextStatus: typeof status, nextRegistrant: SourceRegistrant) {
    setRegistrant(nextRegistrant);
    setRepeatedOnly(false);
    setStatus(nextStatus);
    returningSource.current = undefined;
    setPage(undefined);
    readPage(nextStatus === status ? [...anchors] : []);
  }
  const matches = (item: IngestJob) =>
    (registrant === 'all' || registeredBy(item) === registrant) &&
    (!repeatedOnly || registrations(item) > 1) &&
    (exactReference
      ? item.sourceRef === term
      : !term || item.id.includes(term) || item.sourceRef.includes(term));
  const receiptOutsideList = notice && page && !page.jobs.some((row) => row.id === notice.job.id);
  function sourceAction(item: IngestJob) {
    if (item.status === 'staged')
      return (
        <LessonConversion
          source={item}
          disabled={disabled}
          openJob={
            navigation
              ? (id, targetEnrollmentId) =>
                  navigation.openJob({
                    id,
                    from: 'sources',
                    sourceRef: item.sourceRef,
                    targetEnrollmentId,
                    requestedByGuardianId: guardianId,
                    sourceKey: sourceIdentity(item),
                    sourceAnchors: anchors,
                    ...(query !== undefined && {
                      sourceQuery: query,
                      // A search interrupted by a typed check stays on this page.
                      ...(previousSearch?.sourceKey && { previousSearch }),
                      // Reuse only the exact reference already in the receipt. Never carry another
                      // draft or let an uncertain registration resume without its retry key.
                      resumeCheckedReference:
                        !!checked && item.sourceRef === term && !pendingRegistrations.has(term),
                      exactReference,
                      repeatedOnly,
                      registrant,
                    }),
                    sourceStatus: status,
                  })
              : undefined
          }
        />
      );
    if (item.status === 'queued')
      return (
        <button
          type="button"
          disabled={disabled}
          aria-label={t('sources.stage', { id: item.id })}
          onClick={() => void save(item)}
        >
          {t('sources.stageLabel')}
        </button>
      );
    return null;
  }

  return (
    <>
      <p>{t('sources.description')}</p>
      {!disabled && pendingRegistrations.size > 0 && (
        <>
          <button
            type="button"
            aria-expanded={showPending}
            onClick={() => setShowPending(!showPending)}
          >
            {t('sources.unconfirmed', { count: pendingRegistrations.size })}
          </button>
          {showPending && (
            <PendingRegistrations
              references={[...pendingRegistrations.keys()]}
              draft={source.trim()}
              fillDraft={setSource}
              checkReference={checkReference}
              syncSearch={
                searching
                  ? (jobs) => {
                      // Reuse the validated list. A paged view must retain its cursor and rows.
                      setPage((current) =>
                        current?.request === anchors
                          ? { ...sourceHistory(jobs, status, guardianId), request: anchors }
                          : current,
                      );
                    }
                  : undefined
              }
            />
          )}
        </>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {!busy && pendingRegistrations.has(source.trim()) && (
          <p role="status">{t('sources.registrationRetry')}</p>
        )}
        <label>
          {t('sources.reference')}
          <input
            aria-invalid={invalidSource || undefined}
            aria-describedby={invalidSource ? referenceHint : undefined}
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="library:demo/lesson-1"
            disabled={disabled}
            autoComplete="off"
            required
          />
        </label>
        {invalidSource && <p id={referenceHint}>{t('error.invalid_source_ref')}</p>}
        <button
          type="button"
          disabled={disabled || !validSource}
          onClick={() => checkReference(source)}
        >
          {t('sources.check')}
        </button>
        {checked && (
          <>
            <p role="status">
              {t('sources.checked', { count: checked.total })}
              {checked.total > 0 && (
                <>
                  <br />
                  {t('sources.breakdown', checked)}
                  <br />
                  {t('sources.byGuardian', checked)}
                </>
              )}
            </p>
            {matchStatuses.map((target) =>
              checked[target] > 0 && (status !== target || registrant !== 'all' || repeatedOnly) ? (
                <button key={target} type="button" onClick={() => showMatches(target, 'all')}>
                  {t(matchLabels[target])}
                </button>
              ) : null,
            )}
            {(['mine', 'others'] as const).map((target) =>
              checked[target] > 0 && (status || registrant !== target || repeatedOnly) ? (
                <button key={target} type="button" onClick={() => showMatches('', target)}>
                  {t(target === 'mine' ? 'sources.showMine' : 'sources.showOthers')}
                </button>
              ) : null,
            )}
            {checked.mine > 0 &&
              checked.others > 0 &&
              matchStatuses.some((key) => checked[key] > 0 && checked[key] < checked.total) && (
                <details>
                  <summary>{t('sources.byStatusAndGuardian')}</summary>
                  {matchStatuses.map((key) => {
                    const own = checked[`mine_${key}`];
                    return (['mine', 'others'] as const).map((owner) => {
                      const count = owner === 'mine' ? own : checked[key] - own;
                      if (!count) return null;
                      return (
                        <button
                          key={key + owner}
                          type="button"
                          disabled={status === key && registrant === owner && !repeatedOnly}
                          onClick={() => showMatches(key, owner)}
                        >
                          {t(owner === 'mine' ? 'sources.mineInStatus' : 'sources.othersInStatus', {
                            status: t(`status.${key}`),
                            count,
                          })}
                        </button>
                      );
                    });
                  })}
                </details>
              )}
          </>
        )}
        <button type="submit" disabled={disabled || !validSource}>
          {t('sources.register')}
        </button>
      </form>
      {error && (
        <p role="alert">
          {errorMessage(error.cause, t)} {needsRead && t('sources.recover')}
        </p>
      )}
      <p className="source-result" role="status" ref={result} tabIndex={-1}>
        {notice
          ? t(notice.action === 'registered' ? 'sources.registered' : 'sources.staged', {
              id: notice.job.id,
            })
          : busy
            ? t('sources.busy')
            : ''}
      </p>
      {receiptOutsideList && (
        <div key={sourceIdentity(notice.job)} hidden={!currentPage} inert={!currentPage}>
          {sourceAction(notice.job)}
        </div>
      )}
      <h3 ref={listHeading} tabIndex={-1}>
        {t('sources.list')}
      </h3>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setPreviousSearch(undefined);
          setQuery(searching ? undefined : '');
          setExactReference(false);
          setRepeatedOnly(false);
          setRegistrant('all');
          setPage(undefined);
          returningSource.current = undefined;
          readPage([...anchors]);
        }}
      >
        {t(searching ? 'sources.closeSearch' : 'sources.searchAll')}
      </button>
      {currentPage &&
        !disabled &&
        exactReference &&
        term &&
        term !== source.trim() &&
        pendingRegistrations.has(term) && <p role="status">{t('sources.pendingHistory')}</p>}
      {previousSearch && searching && (
        <button type="button" disabled={busy} onClick={restoreSearch}>
          {t('sources.restoreSearch')}
        </button>
      )}
      {searching && (
        <>
          <label>
            {t('sources.matchMode')}
            <select
              value={exactReference ? 'exact' : 'partial'}
              onChange={(e) => setExactReference(e.target.value === 'exact')}
            >
              <option value="partial">{t('sources.partial')}</option>
              <option value="exact">{t('sources.exact')}</option>
            </select>
          </label>
          <label>
            {t(exactReference ? 'sources.exact' : 'sources.search')}
            <input
              type="search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <label>
            {t('sources.registrant')}
            <select
              value={registrant}
              onChange={(event) => setRegistrant(event.target.value as SourceRegistrant)}
            >
              <option value="all">{t('sources.everyone')}</option>
              <option value="mine">{t('sources.mine')}</option>
              <option value="others">{t('sources.others')}</option>
            </select>
          </label>
          <label>
            {t('sources.history')}
            <select
              value={repeatedOnly ? 'repeated' : 'all'}
              onChange={(event) => setRepeatedOnly(event.target.value === 'repeated')}
            >
              <option value="all">{t('sources.allRefs')}</option>
              <option value="repeated">{t('sources.repeated')}</option>
            </select>
          </label>
        </>
      )}
      <label>
        {t('sources.filter')}
        <select
          disabled={busy}
          value={status}
          onChange={(event) => {
            setStatus(event.target.value as typeof status);
            returningSource.current = undefined;
            setPage(undefined);
            readPage([]);
          }}
        >
          <option value="">{t('sources.all')}</option>
          <option value="queued">{t('status.queued')}</option>
          <option value="staged">{t('status.staged')}</option>
          <option value="failed">{t('status.failed')}</option>
        </select>
      </label>
      <div className="row">
        <button
          type="button"
          disabled={busy}
          onClick={() => readPage([...anchors], !!notice && (!currentPage || !!receiptOutsideList))}
        >
          {t('consent.refresh')}
        </button>
        {!searching && anchors.length > 0 && (
          <button type="button" disabled={busy} onClick={() => readPage(anchors.slice(0, -1))}>
            {t('sources.newer')}
          </button>
        )}
        {currentPage?.nextCursor && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              readPage([
                ...anchors,
                {
                  cursor: currentPage.nextCursor!,
                  jobIds: new Set(currentPage.jobs.map((row) => row.id)),
                },
              ])
            }
          >
            {t('sources.older')}
          </button>
        )}
        {!searching && (anchors.length > 1 || (!currentPage && error && anchors.length > 0)) && (
          <button type="button" disabled={busy} onClick={() => readPage([])}>
            {t('sources.newest')}
          </button>
        )}
      </div>
      {searching && currentPage && (
        <p role="status">
          {t('sources.matches', {
            shown: currentPage.jobs.filter(matches).length,
            total: currentPage.jobs.length,
          })}
        </p>
      )}
      {!searching && currentPage && !currentPage.jobs.length && (
        <p>
          {t(anchors.length ? 'sources.noOlder' : status ? 'sources.noMatching' : 'sources.empty')}
        </p>
      )}
      <ul className="review-list" hidden={!currentPage} inert={!currentPage}>
        {page?.jobs.map((item) => (
          <li
            key={sourceIdentity(item)}
            hidden={!matches(item)}
            inert={!matches(item)}
            tabIndex={-1}
            ref={
              matches(item) && sourceIdentity(item) === returningSource.current
                ? sourceRow
                : undefined
            }
          >
            <span>{item.sourceRef}</span>
            <small>{t(registeredBy(item) === 'mine' ? 'sources.mine' : 'sources.others')}</small>
            {searching && registrations(item) > 1 && (
              <>
                <small>{t('sources.times', { count: registrations(item) })}</small>
                {(!exactReference || status || registrant !== 'all' || repeatedOnly) && (
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={t('sources.allForJob', { id: item.id })}
                    onClick={() => checkReference(item.sourceRef, item)}
                  >
                    {t('sources.allForReference')}
                  </button>
                )}
              </>
            )}
            <span>
              {item.id} · {t(`status.${item.status}`)}
            </span>
            {sourceAction(item)}
          </li>
        ))}
      </ul>
    </>
  );
}
