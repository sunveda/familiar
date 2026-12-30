import { reviewSelection, sameJobIdentity } from '../../../../packages/shared/src/review-selection';
import { observePageVisibility } from './pageVisibility';
import { DateFields, RecordedTime, recordedUtcDay, utcWindow, type DateRange } from './DateFields';
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  compareNewestFirst,
  compareOldestFirst,
  recordedPosition,
} from '../../../../packages/shared/src/recorded-position';
import {
  isPastDecision,
  isStoppedConversion,
} from '../../../../packages/shared/src/review-history';
import { ApiError, type ReviewApiClient } from '../api/client';
import type { GuardianJobView } from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';
import { JobActivity } from './JobActivity';
import { ReviewNavigation, type ReviewQueue, type ReviewSelection } from '../review-navigation';

export function ReviewPage() {
  const { t } = useI18n();
  const { settings, client, hasAuth } = useSettings();
  const navigation = useContext(ReviewNavigation);
  const initialJob = navigation?.initialJob ?? null;
  const initialQueue = navigation?.initialQueue ?? 'pending';
  return (
    <section aria-labelledby="review-title">
      <h2 id="review-title">{t('review.heading')}</h2>
      {hasAuth ? (
        <Queue
          key={JSON.stringify([settings, initialJob?.id, initialJob?.from, initialQueue])}
          client={client}
          initialJob={initialJob}
          initialQueue={initialQueue}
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

const queueLabels = {
  pending: { empty: 'review.empty', back: 'review.back' },
  queued: { empty: 'review.noQueued', back: 'review.back' },
  decided: { empty: 'review.noHistory', back: 'review.backHistory' },
  stopped: { empty: 'review.noStopped', back: 'review.backStopped' },
} as const;

const emptyOutcome = {
  approved: 'review.noApproved',
  listed: 'review.noListed',
  absent: 'review.noAbsent',
  rejected: 'review.noRejected',
  failed: 'review.noFailed',
  cancelled: 'review.noCancelled',
} as const;

function historyJobs(jobs: GuardianJobView[], view: 'decided' | 'stopped') {
  return jobs.filter((job) =>
    view === 'stopped' ? isStoppedConversion(job) : isPastDecision(job),
  );
}

function dateCounts(requested: number, updated: number, both: number) {
  return { requested, updated, both, distinct: requested + updated - both };
}

// Only project a range when requested. Computing both filtered lists for
// every row on initial render would make long histories expensive.
function JobDayAction({
  jobId,
  day,
  label,
  preview,
  include,
}: {
  jobId: string;
  day: string;
  label: string;
  preview: () => string | undefined;
  include: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const description = useId();
  const counts = open ? preview() : undefined;
  return (
    <span className="review-date-preview">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={description}
        aria-label={[t('review.previewDay'), day, jobId].join(' · ')}
        onClick={() => setOpen(!open)}
      >
        {t('review.previewDay')}
      </button>
      <small id={description} aria-live="polite" hidden={!counts}>
        {counts}
      </small>
      <button
        type="button"
        aria-label={label + ' · ' + jobId}
        aria-describedby={counts ? description : undefined}
        onClick={include}
      >
        {label}
      </button>
    </span>
  );
}

function utcDayGap(job: GuardianJobView) {
  // Compare UTC calendar dates, even when midnight falls between two adjacent instants.
  const day = (timestamp: string) => Math.floor(recordedPosition('', timestamp).utcMinute / 1440);
  return Math.abs(day(job.updatedAt) - day(job.createdAt));
}

function Queue({
  client,
  initialJob,
  initialQueue,
}: {
  initialQueue: ReviewQueue;
  client: ReviewApiClient;
  initialJob: ReviewSelection | null;
}) {
  const { t } = useI18n();
  const { settings } = useSettings();
  const [view, setView] = useState<keyof typeof queueLabels>(() => {
    if (initialJob) return initialJob.from === 'approved' ? 'decided' : 'queued';
    if (initialQueue === 'failed' || initialQueue === 'cancelled') return 'stopped';
    if (initialQueue === 'absent' || initialQueue === 'rejected') return 'decided';
    return initialQueue === 'cancelOnly' ? 'queued' : initialQueue;
  });
  const [outcome, setOutcome] = useState<'all' | keyof typeof emptyOutcome>(
    !initialJob &&
      (initialQueue === 'failed' ||
        initialQueue === 'cancelled' ||
        initialQueue === 'absent' ||
        initialQueue === 'rejected')
      ? initialQueue
      : 'all',
  );
  const [queueAction, setQueueAction] = useState<'all' | 'ready' | 'cancelOnly'>(
    initialJob
      ? 'all'
      : initialQueue === 'cancelOnly'
        ? 'cancelOnly'
        : initialQueue === 'queued'
          ? 'ready'
          : 'all',
  );
  const [dayMatch, setDayMatch] = useState<'all' | 'same' | 'different' | number>('all');
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const [dateBasis, setDateBasis] = useState<'createdAt' | 'updatedAt' | null>(null);
  const [sortOrder, setSortOrder] = useState<'listed' | 'oldest' | 'newest' | 'gap'>('listed');
  const [searchPending, setSearchPending] = useState(false);
  const paged = view === 'pending' && !searchPending;
  const [dates, setDates] = useState<DateRange>({ from: '', through: '' });
  const [originalDates, setOriginalDates] = useState<DateRange>();
  const dateChoice = useRef<HTMLSelectElement>(null);
  const [reasonFilter, setReasonFilter] = useState<'all' | CancelReason>('all');
  const byReason = view === 'stopped' && outcome === 'cancelled';
  const [jobSearch, setJobSearch] = useState('');
  const [enrollment, setEnrollment] = useState('');
  const [source, setSource] = useState('');
  const [requester, setRequester] = useState('');
  const [anchors, setAnchors] = useState<QueueAnchor[]>([]);
  const [page, setPage] = useState<{ jobs: GuardianJobView[]; nextCursor: string | null }>();
  const [selected, setSelected] = useState(initialJob?.id ?? null);
  const [sourceGroup, setSourceGroup] = useState<'all' | 'both' | 'unlisted'>('all');
  const bothOnly = sourceGroup === 'both';
  const unlistedOnly = sourceGroup === 'unlisted';
  const compareCatalog = view === 'decided' && (outcome === 'listed' || outcome === 'absent');
  const [catalog, setCatalog] = useState<{ jobs: GuardianJobView[]; ids: Set<string> | null }>();
  const checked = compareCatalog && page && catalog?.jobs === page.jobs ? catalog.ids : undefined;
  useEffect(() => {
    if (!compareCatalog || !page || selected !== null) return;
    let active = true;
    const jobs = page.jobs;
    async function compare() {
      try {
        const lessons = await client.listApprovedLessons();
        if (!active || document.hidden) return;
        const decisions = new Map(jobs.map((row) => [row.id, row]));
        const ids = new Set<string>();
        for (const lesson of lessons) {
          const row = decisions.get(lesson.jobId);
          if (
            row?.status !== 'approved' ||
            row.kind !== 'convert' ||
            row.sourceRef !== lesson.sourceRef ||
            row.updatedAt !== lesson.approvedAt
          )
            throw new Error('Inconsistent approval');
          ids.add(lesson.jobId);
        }
        setCatalog({ jobs, ids });
      } catch {
        if (active && !document.hidden) setCatalog({ jobs, ids: null });
      }
    }
    void compare();
    return () => {
      active = false;
    };
  }, [client, compareCatalog, page, selected]);
  const navigation = useContext(ReviewNavigation);
  const [error, setError] = useState<{ cause: unknown }>();
  const filter = useRef<HTMLSelectElement>(null);
  const results = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const dateJump = useId();
  const jumpAfterSwitch = useRef(false);
  const refocusJob = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // The keyed button survives even when its position or difference label changes.
    refocusJob.current?.focus();
    refocusJob.current = null;
  }, [dates, dateBasis]);
  useLayoutEffect(() => {
    if (!jumpAfterSwitch.current) return;
    jumpAfterSwitch.current = false;
    // Wait for the destination list to apply its own date order and catalog groups.
    (document.getElementById(dateJump + '-1') ?? filter.current)?.focus();
  }, [dateBasis, dateJump]);
  const returningJob = useRef<string | null>(null);
  const jobButton = useRef<HTMLButtonElement>(null);

  // Move focus in the same commit that reveals the list or its refreshed row.
  // A passive effect can leave a painted row with focus still on the filter.
  useLayoutEffect(() => {
    if (selected === null && returningJob.current !== null) filter.current?.focus();
  }, [selected]);

  useLayoutEffect(() => {
    if (!page || (compareCatalog && !checked) || returningJob.current === null) return;
    returningJob.current = null;
    if (document.activeElement === filter.current) jobButton.current?.focus();
  }, [page, compareCatalog, checked]);
  useEffect(() => {
    if (selected !== null) return;
    let generation = 0;
    async function read(request: number) {
      try {
        const result = paged
          ? await client.listPendingJobsPage(anchors.at(-1)?.cursor)
          : { jobs: await client.listJobs(), nextCursor: null };
        if (request !== generation) return;
        if (paged && result.jobs.some((job) => anchors.some((anchor) => anchor.jobIds.has(job.id))))
          throw new ApiError(502, 'invalid_job_list', null);
        if (searchPending) {
          setPage({
            jobs: result.jobs.filter((job) => job.status === 'needs_review'),
            nextCursor: null,
          });
          return;
        }
        setPage(
          view === 'decided' || view === 'stopped'
            ? { jobs: historyJobs(result.jobs, view), nextCursor: null }
            : result,
        );
      } catch (cause) {
        if (request === generation) setError({ cause });
      }
    }
    // A guardian can prepare, decide or cancel a job in another tab. Discard
    // both rows and pending replies while preserving this view's local filters.
    const stop = observePageVisibility((visible) => {
      generation++;
      setError(undefined);
      setPage(undefined);
      setCatalog(undefined);
      if (visible) void read(generation);
    });
    return () => {
      generation++;
      stop();
    };
  }, [client, selected, view, anchors, paged, searchPending]);

  const readOnly = view === 'decided' || view === 'stopped';
  const range = utcWindow(paged ? null : dates);
  const timeField = dateBasis ?? (readOnly ? 'updatedAt' : 'createdAt');
  const useUpdated = timeField === 'updatedAt';
  const timestamp = (job: GuardianJobView) => job[timeField];
  const order = readOnly && sortOrder === 'listed' ? 'newest' : sortOrder;
  const gaps = useMemo(
    () => new Map((paged ? [] : (page?.jobs ?? [])).map((job) => [job, utcDayGap(job)])),
    [page, paged],
  );
  // Preserve the server's cursor order. Only complete lists can be reordered locally.
  const ordered = useMemo(() => {
    if (!page || paged || order === 'listed') return page?.jobs;
    const compare = order === 'oldest' ? compareOldestFirst : compareNewestFirst;
    return page.jobs
      .map((job) => ({
        job,
        position: recordedPosition(job.id, job[timeField]),
        gap: order === 'gap' ? (gaps.get(job) ?? 0) : 0,
      }))
      .sort((a, b) => b.gap - a.gap || compare(a.position, b.position))
      .map(({ job }) => job);
  }, [page, paged, order, timeField, gaps]);
  const query = jobSearch.trim();
  const reasonQuery = query.toLowerCase();
  const candidates = ordered?.filter((job) => {
    if (view === 'queued')
      return (
        canPrepare(job) ||
        (job.requesterCancelOnly && job.requestedByGuardianId === settings.guardianId.trim())
      );
    return view !== 'pending' || job.status === 'needs_review';
  });
  // Retain an explicit choice after refresh even if its last matching job disappeared.
  const thresholds = new Set<number>();
  if (typeof dayMatch === 'number') thresholds.add(dayMatch);
  const sources = new Set<string>();
  if (source) sources.add(source);
  const requesters = new Set<string>();
  if (requester) requesters.add(requester);
  const enrollments = new Set<string>();
  if (enrollment) enrollments.add(enrollment);
  for (const job of candidates ?? []) {
    const gap = gaps.get(job);
    // A one-day minimum is already covered by Different UTC days.
    if (gap !== undefined && gap > 1) thresholds.add(gap);
    if (job.targetEnrollmentId) enrollments.add(job.targetEnrollmentId);
    if (job.sourceRef) sources.add(job.sourceRef);
    requesters.add(job.requestedByGuardianId);
  }
  const beforeDates =
    compareCatalog && !checked
      ? undefined
      : candidates?.filter((job) => {
          if (dayMatch !== 'all') {
            const gap = gaps.get(job) ?? 0;
            if (
              typeof dayMatch === 'number' ? gap < dayMatch : (gap === 0) !== (dayMatch === 'same')
            )
              return false;
          }
          if (queueAction === 'ready' && !canPrepare(job)) return false;
          if (queueAction === 'cancelOnly' && !job.requesterCancelOnly) return false;
          if (enrollment && job.targetEnrollmentId !== enrollment) return false;
          if (source && job.sourceRef !== source) return false;
          const reason = view === 'stopped' ? cancellationReasonKey(job) : null;
          return (
            (outcome === 'all' ||
              job.status === outcome ||
              (checked && job.kind === 'convert' && job.status === 'approved')) &&
            (job.id.includes(query) ||
              job.sourceRef?.includes(query) ||
              job.targetEnrollmentId?.includes(query) ||
              (reason && t(reason).toLowerCase().includes(reasonQuery)))
          );
        });
  function inRange(field: typeof timeField, window = range) {
    if (!window.active) return beforeDates;
    return beforeDates?.filter((job) => window.includes(job.id, job[field]));
  }
  const matching = inRange(timeField);
  // Count alternatives after the other filters, but before choosing a reason.
  const reasonTotals = new Map<CancelReason, number>();
  let cancellations = 0;
  if (byReason && matching && !range.invalid) {
    for (const job of matching) {
      if (requester && job.requestedByGuardianId !== requester) continue;
      const key = cancelReason(job);
      reasonTotals.set(key, (reasonTotals.get(key) ?? 0) + 1);
      cancellations++;
    }
  }
  // A filtered-out listing still establishes that this exact source is in the catalog.
  const catalogRefs = new Set<string>();
  if (checked && page) {
    for (const job of page.jobs) {
      if (job.sourceRef && checked.has(job.id)) catalogRefs.add(job.sourceRef);
    }
  }
  // Determine shared references after applying the requester to both groups.
  // The "mine" shortcut projects the result of choosing this guardian instead.
  function groupFor(owner: string, dated = matching) {
    const scoped =
      byReason && reasonFilter !== 'all'
        ? dated?.filter((job) => cancelReason(job) === reasonFilter)
        : dated;
    const rows = owner ? scoped?.filter((job) => job.requestedByGuardianId === owner) : scoped;
    if (!checked || !rows) return { visible: rows, otherCount: 0, bothCount: 0, unlistedCount: 0 };
    const listed = new Set<string>();
    const absent = new Set<string>();
    for (const job of rows) {
      if (job.sourceRef) (checked.has(job.id) ? listed : absent).add(job.sourceRef);
    }
    const shared = new Set([...listed].filter((ref) => absent.has(ref)));
    const unlisted = new Set([...absent].filter((ref) => !catalogRefs.has(ref)));
    const references = bothOnly ? shared : unlistedOnly ? unlisted : null;
    const matches = references
      ? rows.filter((job) => job.sourceRef && references.has(job.sourceRef))
      : rows;
    const unlistedBySource = new Map<string, number>();
    const otherBySource = new Map<string, number>();
    const visible = matches.filter((job) => {
      if (checked.has(job.id) === (outcome === 'listed')) {
        if (unlistedOnly && job.sourceRef) {
          unlistedBySource.set(job.sourceRef, (unlistedBySource.get(job.sourceRef) ?? 0) + 1);
        }
        return true;
      }
      if (job.sourceRef)
        otherBySource.set(job.sourceRef, (otherBySource.get(job.sourceRef) ?? 0) + 1);
      return false;
    });
    return {
      visible,
      otherCount: matches.length - visible.length,
      bothCount: shared.size,
      unlistedCount: unlisted.size,
      unlistedBySource,
      otherBySource,
    };
  }
  const guardian = settings.guardianId.trim();
  const {
    visible: dateMatches,
    otherCount,
    bothCount,
    unlistedCount,
    unlistedBySource,
    otherBySource,
  } = groupFor(requester);
  const otherField = useUpdated ? 'createdAt' : 'updatedAt';
  function otherDateResults(owner: string) {
    if (!range.active || range.invalid || error || !dateMatches) return null;
    // Recompute source groups for each range. A source can have both a listed
    // and an absent approval by request date but only one by update date.
    const other = groupFor(owner, inRange(otherField)).visible;
    return other ? new Map(other.map((job) => [job.id, job])) : null;
  }
  const otherJobs = otherDateResults(requester);
  function rowsForDate(rows: typeof dateMatches, other: typeof otherJobs) {
    return differencesOnly && other ? rows?.filter((job) => !other.has(job.id)) : rows;
  }
  const visible = rowsForDate(dateMatches, otherJobs);
  // Both identifiers must match. Count only the current filtered family results.
  type Counts = { total: number; approved: number; rejected: number };
  const pairs = new Map<string, Map<string, Counts>>();
  if (
    (view === 'stopped' || (view === 'decided' && outcome === 'all')) &&
    !(source && enrollment)
  ) {
    for (const { sourceRef, targetEnrollmentId, status } of visible ?? []) {
      if (!sourceRef || !targetEnrollmentId) continue;
      const targets = pairs.get(sourceRef) ?? new Map<string, Counts>();
      const counts = targets.get(targetEnrollmentId) ?? { total: 0, approved: 0, rejected: 0 };
      counts.total++;
      if (status === 'approved' || status === 'rejected') counts[status]++;
      targets.set(targetEnrollmentId, counts);
      pairs.set(sourceRef, targets);
    }
  }
  function focusSource(reference: string) {
    if (checked) setDifferencesOnly(false);
    returningJob.current = null;
    setSource(reference);
    results.current?.focus();
  }
  function switchGroup(reference: string) {
    setOutcome(outcome === 'listed' ? 'absent' : 'listed');
    focusSource(reference);
  }
  function sourceMatches(job: GuardianJobView) {
    const ref = job.sourceRef;
    if (!ref) return null;
    const target = job.targetEnrollmentId;
    const counts = target && pairs.get(ref)?.get(target);
    if (target && counts && counts.total > 1) {
      if (view === 'decided' && (!counts.approved || !counts.rejected)) return null;
      const label =
        view === 'stopped'
          ? t('review.compareStops', { count: counts.total })
          : t('review.compareDecisions', { approved: counts.approved, rejected: counts.rejected });
      return (
        <button
          type="button"
          aria-label={label + ' · ' + job.id}
          onClick={() => {
            setEnrollment(target);
            focusSource(ref);
          }}
        >
          {label}
        </button>
      );
    }
    if (source) return null;
    const matches = unlistedBySource?.get(ref);
    if (matches && matches > 1) {
      const label = t('review.compareUnlisted', { count: matches });
      return (
        <button type="button" aria-label={label + ' · ' + job.id} onClick={() => focusSource(ref)}>
          {label}
        </button>
      );
    }
    const count = otherBySource?.get(ref);
    if (!count) return null;
    const label = t(outcome === 'listed' ? 'review.missingForSource' : 'review.listedForSource', {
      count,
    });
    return (
      <button type="button" aria-label={label + ' · ' + job.id} onClick={() => switchGroup(ref)}>
        {label}
      </button>
    );
  }
  const mine =
    guardian === requester
      ? visible
      : rowsForDate(
          groupFor(guardian).visible,
          differencesOnly ? otherDateResults(guardian) : null,
        );
  if (selected !== null) {
    // Keep follow-up navigation inside the visible page or filtered queue.
    const index = visible?.findIndex((job) => job.id === selected) ?? -1;
    const previous = index > 0 ? visible?.[index - 1] : undefined;
    const next = index >= 0 ? visible?.[index + 1] : undefined;
    const backToCatalog = initialJob?.from === 'approved' ? navigation?.backToApproved : undefined;
    return (
      <JobReview
        key={selected}
        client={client}
        id={selected}
        listed={page?.jobs.find((row) => row.id === selected)}
        wasListed={checked?.has(selected)}
        origin={!page && initialJob?.id === selected ? initialJob : undefined}
        enrollment={enrollment}
        readOnly={readOnly}
        approvalResults={
          checked && visible && visible.length > 1 && index >= 0
            ? {
                position: index + 1,
                total: visible.length,
                previous: previous && (() => setSelected(previous.id)),
                next: next && (() => setSelected(next.id)),
              }
            : undefined
        }
        nextReview={
          !readOnly && next
            ? {
                after: view === 'queued' ? 'cancellation' : 'decision',
                label: t(
                  view === 'queued'
                    ? 'review.nextQueued'
                    : searchPending
                      ? 'review.nextMatch'
                      : 'review.nextOnPage',
                  { id: next.id },
                ),
                open: () => setSelected(next.id),
              }
            : undefined
        }
        backToSources={
          initialJob?.from === 'sources' && initialJob.id === selected
            ? navigation?.backToSources
            : undefined
        }
        backLabel={backToCatalog ? 'approved.back' : queueLabels[view].back}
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
    paged &&
    anchors.length > 0 &&
    cause instanceof ApiError &&
    (cause.status === 0 || [408, 429, 500, 502, 503, 504].includes(cause.status));
  const nextCursor = page?.nextCursor;
  function resetHistoryFilters() {
    setDifferencesOnly(false);
    returningJob.current = null;
    setJobSearch('');
    setReasonFilter('all');
    setOutcome('all');
    setSourceGroup('all');
    setCatalog(undefined);
  }
  function resetFilters() {
    resetHistoryFilters();
    setQueueAction('all');
    setDayMatch('all');
    setEnrollment('');
    setSource('');
    setRequester('');
    setOriginalDates(undefined);
    setDates({ from: '', through: '' });
  }

  function switchHistory() {
    resetHistoryFilters();
    setPage(undefined);
    setError(undefined);
    setView(view === 'stopped' ? 'decided' : 'stopped');
    filter.current?.focus();
  }

  function exactFilter(
    label: string,
    all: string,
    options: Set<string>,
    selectedValue: string,
    select: (value: string) => void,
  ) {
    if (paged || !options.size) return null;
    return (
      <label>
        {label}
        <select
          value={selectedValue}
          onChange={(event) => {
            returningJob.current = null;
            select(event.target.value);
          }}
        >
          <option value="">{all}</option>
          {[...options].sort().map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>
    );
  }
  const counts =
    !paged && !error && !range.invalid && visible && (visible.length || otherCount) && candidates
      ? { count: visible.length, total: candidates.length }
      : null;
  const findJob = t(useUpdated ? 'review.findRequest' : 'review.findUpdate');
  // Number only the differences in the current display order. Use local
  // positions for focus targets so job IDs never become DOM selectors.
  const differences = new Map<string, number>();
  if (otherJobs && visible) {
    for (const job of visible) {
      if (!otherJobs.has(job.id)) differences.set(job.id, differences.size + 1);
    }
  }
  function dateMembership(job: GuardianJobView) {
    const index = differences.get(job.id);
    if (!index) return <strong>{t('review.bothDates')}</strong>;
    const position = range.position(job.id, job[otherField]);
    let reason;
    if (position === 'before')
      reason = t(useUpdated ? 'review.requestBefore' : 'review.updateBefore');
    else if (position === 'after')
      reason = t(useUpdated ? 'review.requestAfter' : 'review.updateAfter');
    else if (position === 'inside' && bothOnly && checked)
      reason = t(useUpdated ? 'review.noRequestPair' : 'review.noUpdatePair');
    return (
      <span id={dateJump + '-label-' + index}>
        <strong>{t(useUpdated ? 'review.updateOnly' : 'review.requestOnly')}</strong>
        {reason && (
          <>
            {' '}
            <small>{reason}</small>
          </>
        )}
      </span>
    );
  }
  const both = (dateMatches?.length ?? 0) - differences.size;
  const onlyOther = otherJobs ? otherJobs.size - both : 0;
  function jumpToOtherList() {
    returningJob.current = null;
    jumpAfterSwitch.current = true;
    setDateBasis(otherField);
  }
  function differenceLink(id: string) {
    const index = differences.get(id);
    if (!index) return null;
    const last = index === differences.size;
    return (
      <>
        <button
          type="button"
          onClick={() =>
            document.getElementById(last ? dateJump : dateJump + '-' + (index + 1))?.focus()
          }
        >
          {last
            ? t('review.backDates')
            : t('review.nextDifference', { position: index + 1, count: differences.size })}
        </button>
        {last && onlyOther > 0 && (
          <button type="button" onClick={jumpToOtherList}>
            {t(useUpdated ? 'review.continueRequests' : 'review.continueUpdates', {
              count: onlyOther,
            })}
          </button>
        )}
      </>
    );
  }
  function widen(target: DateRange, index?: number) {
    setDifferencesOnly(false);
    returningJob.current = null;
    if (index) refocusJob.current = document.getElementById(dateJump + '-' + index);
    else dateChoice.current?.focus();
    // Keep one return point even after extending both ends from different lists.
    setOriginalDates(originalDates ?? dates);
    setDates(target);
  }
  const outsideDays = new Map<string, { day: string; boundary: keyof DateRange }>();
  const earlier = new Set<string>();
  const later = new Set<string>();
  function selectableDay(value: string) {
    // An offset can put a valid local timestamp outside the date picker's year range.
    const day = recordedUtcDay(value);
    return /^\d{4}-/.test(day) && !day.startsWith('0000-') ? day : null;
  }
  for (const job of visible ?? []) {
    if (!differences.has(job.id)) continue;
    const position = range.position(job.id, job[otherField]);
    if (position !== 'before' && position !== 'after') continue;
    const day = selectableDay(job[otherField]);
    if (!day) continue;
    const before = position === 'before';
    outsideDays.set(job.id, { day, boundary: before ? 'from' : 'through' });
    (before ? earlier : later).add(day);
  }
  function includeOtherDay(job: GuardianJobView) {
    const missing = outsideDays.get(job.id);
    if (!missing) return null;
    const { boundary, day } = missing;
    const label = t(useUpdated ? 'review.includeRequest' : 'review.includeUpdate', { day });
    return (
      <JobDayAction
        key={boundary + day}
        jobId={job.id}
        day={day}
        label={label}
        preview={() => {
          const counts = projectedCounts({ ...dates, [boundary]: day });
          return counts ? t('review.expandedCounts', counts) : undefined;
        }}
        include={() => widen({ ...dates, [boundary]: day }, differences.get(job.id))}
      />
    );
  }
  function projectedCounts(target: DateRange) {
    if (paged || error || !visible) return null;
    // Reapply the full filters to both lists. Intervening days can bring
    // other jobs into view and can change which catalog sources qualify.
    const window = utcWindow(target);
    const requests = groupFor(requester, inRange('createdAt', window)).visible;
    const updates = groupFor(requester, inRange('updatedAt', window)).visible;
    if (!requests || !updates) return null;
    const updatedIds = new Set(updates.map((job) => job.id));
    return dateCounts(
      requests.length,
      updates.length,
      requests.filter((job) => updatedIds.has(job.id)).length,
    );
  }
  const restored = originalDates && projectedCounts(originalDates);
  function includeDays(boundary: keyof DateRange) {
    const start = boundary === 'from';
    const days = start ? earlier : later;
    if (days.size < 2) return null;
    const day = [...days].reduce((a, b) => (start ? (a < b ? a : b) : a > b ? a : b));
    const key = start
      ? useUpdated
        ? 'review.earlierRequests'
        : 'review.earlierUpdates'
      : useUpdated
        ? 'review.laterRequests'
        : 'review.laterUpdates';
    return expandAction(boundary, { ...dates, [boundary]: day }, t(key, { day, count: days.size }));
  }
  function includeBothEnds() {
    if (!otherJobs || !dates.from || !dates.through) return null;
    // Include missing days from both filtered lists, even if a list contains
    // only one such day. Jobs outside both lists cannot set either boundary.
    const target = { ...dates };
    function include(day: string) {
      if (day < target.from) target.from = day;
      if (day > target.through) target.through = day;
    }
    for (const { day } of outsideDays.values()) include(day);
    for (const job of otherJobs.values()) {
      if (range.includes(job.id, job[timeField])) continue;
      const day = selectableDay(job[timeField]);
      if (day) include(day);
    }
    if (target.from === dates.from || target.through === dates.through) return null;
    return expandAction('both', target, t('review.expandBoth', target));
  }
  function expandAction(boundary: keyof DateRange | 'both', target: DateRange, label: string) {
    const preview = projectedCounts(target);
    if (!preview) return null;
    const description = dateJump + '-preview-' + boundary;
    return (
      <span className="review-date-preview">
        <button type="button" aria-describedby={description} onClick={() => widen(target)}>
          {label}
        </button>
        <small id={description}>{t('review.expandedCounts', preview)}</small>
      </span>
    );
  }
  function compareDates() {
    if (!otherJobs || !dateMatches) return null;
    return (
      <>
        <p aria-live="polite" aria-atomic="true">
          {t(
            'review.dateCounts',
            dateCounts(
              useUpdated ? otherJobs.size : dateMatches.length,
              useUpdated ? dateMatches.length : otherJobs.size,
              both,
            ),
          )}
        </p>
        {(both > 0 || differencesOnly) && (
          <label className="approval-filter">
            <input
              type="checkbox"
              checked={differencesOnly}
              onChange={(event) => {
                returningJob.current = null;
                setDifferencesOnly(event.target.checked);
              }}
            />
            {t('review.onlyDifferences')}
          </label>
        )}
        <p className="row">
          <button
            type="button"
            onClick={() => {
              returningJob.current = null;
              setDateBasis(otherField);
            }}
          >
            {t(useUpdated ? 'review.byRequest' : 'review.byUpdate')}
          </button>
          {includeDays('from')}
          {includeDays('through')}
          {includeBothEnds()}
          {differences.size > 0 && (
            <button
              id={dateJump}
              type="button"
              onClick={() => document.getElementById(dateJump + '-1')?.focus()}
            >
              {t('review.firstDifference', { count: differences.size })}
            </button>
          )}
          {onlyOther > 0 && (
            <button type="button" onClick={jumpToOtherList}>
              {t(useUpdated ? 'review.jumpRequests' : 'review.jumpUpdates', { count: onlyOther })}
            </button>
          )}
        </p>
      </>
    );
  }
  function emptyLabel() {
    const filtered =
      query ||
      dayMatch !== 'all' ||
      range.active ||
      enrollment ||
      source ||
      requester ||
      (byReason && reasonFilter !== 'all');
    if (searchPending && filtered) return 'review.noPendingMatch' as const;
    if (paged && anchors.length) return 'review.emptyPage' as const;
    if (view === 'queued') {
      if (filtered) return 'review.noQueuedMatch' as const;
      if (queueAction === 'ready') return 'review.noReady' as const;
      if (queueAction === 'cancelOnly') return 'review.noCancelOnly' as const;
    }
    if (unlistedOnly) return 'review.noUnlistedSources' as const;
    if (readOnly && filtered) return 'review.noSearchResults' as const;
    if (readOnly && outcome !== 'all') return emptyOutcome[outcome];
    return queueLabels[view].empty;
  }
  return (
    <>
      <label>
        {t('review.show')}
        <select
          ref={filter}
          value={view}
          onChange={(event) => {
            resetFilters();
            setPage(undefined);
            setError(undefined);
            setAnchors([]);
            setSortOrder('listed');
            setDateBasis(null);
            setSearchPending(false);
            setView(event.target.value as typeof view);
          }}
        >
          <option value="pending">{t('status.needs_review')}</option>
          <option value="queued">{t('review.queued')}</option>
          <option value="decided">{t('review.decided')}</option>
          <option value="stopped">{t('review.stopped')}</option>
        </select>
      </label>
      {counts && (
        <button type="button" onClick={() => results.current?.focus()}>
          {t('review.jumpResults', counts)}
        </button>
      )}
      {view === 'queued' && (
        <label>
          {t('review.queueAction')}
          <select
            value={queueAction}
            onChange={(event) => {
              returningJob.current = null;
              setQueueAction(event.target.value as typeof queueAction);
            }}
          >
            <option value="all">{t('review.allActions')}</option>
            <option value="ready">{t('review.readyAction')}</option>
            <option value="cancelOnly">{t('review.onlyCancelAction')}</option>
          </select>
        </label>
      )}
      {readOnly && (
        <label>
          {t(view === 'stopped' ? 'review.outcome' : 'review.decisionOutcome')}
          <select
            value={outcome}
            onChange={(event) => {
              returningJob.current = null;
              if (!compareCatalog || !['listed', 'absent'].includes(event.target.value)) {
                setCatalog(undefined);
                setSourceGroup('all');
              } else if (unlistedOnly && event.target.value !== 'absent') {
                setSourceGroup('all');
              }
              setReasonFilter('all');
              setOutcome(event.target.value as typeof outcome);
            }}
          >
            <option value="all">{t('review.allOutcomes')}</option>
            {(view === 'stopped'
              ? (['failed', 'cancelled'] as const)
              : (['approved', 'rejected'] as const)
            ).map((status) => (
              <option value={status} key={status}>
                {t(`status.${status}`)}
              </option>
            ))}
            {view === 'decided' && (
              <>
                <option value="listed">{t('review.approvedListed')}</option>
                <option value="absent">{t('review.approvedAbsent')}</option>
              </>
            )}
          </select>
        </label>
      )}
      {byReason && (
        <label>
          {t('review.reasonFilter')}
          <select
            value={reasonFilter}
            onChange={(event) => {
              returningJob.current = null;
              setReasonFilter(event.target.value as typeof reasonFilter);
            }}
          >
            <option value="all">
              {t('review.anyReason')}
              {matching && !range.invalid && !error ? ' (' + cancellations + ')' : ''}
            </option>
            {cancelReasons.map((key) => (
              <option key={key} value={key}>
                {t(reasonLabels[key])}
                {matching && !range.invalid && !error
                  ? ' (' + (reasonTotals.get(key) ?? 0) + ')'
                  : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      {compareCatalog && <p className="muted">{t('review.listingFilterHint')}</p>}
      {checked && !range.invalid && !unlistedOnly && (bothOnly || bothCount > 0) && (
        <label className="approval-filter">
          <input
            type="checkbox"
            checked={bothOnly}
            onChange={(event) => {
              returningJob.current = null;
              if (!event.target.checked && !bothCount) search.current?.focus();
              setSourceGroup(event.target.checked ? 'both' : 'all');
            }}
          />
          {t('review.bothGroups', { count: bothCount })}
        </label>
      )}
      {checked &&
        !range.invalid &&
        outcome === 'absent' &&
        !bothOnly &&
        (unlistedOnly || unlistedCount > 0) && (
          <label className="approval-filter">
            <input
              type="checkbox"
              checked={unlistedOnly}
              onChange={(event) => {
                returningJob.current = null;
                if (!event.target.checked && !unlistedCount) search.current?.focus();
                setSourceGroup(event.target.checked ? 'unlisted' : 'all');
              }}
            />
            {t('review.unlistedOnly', { count: unlistedCount })}
          </label>
        )}
      {view === 'pending' && (
        <button
          type="button"
          onClick={() => {
            resetFilters();
            setPage(undefined);
            setError(undefined);
            setSortOrder('listed');
            setDateBasis(null);
            setSearchPending(!searchPending);
          }}
        >
          {t(searchPending ? 'review.closeSearch' : 'review.searchPending')}
        </button>
      )}
      {!paged && (
        <label>
          {t('review.dateBasis')}
          <select
            ref={dateChoice}
            value={timeField}
            onChange={(event) => {
              returningJob.current = null;
              setDateBasis(event.target.value === 'updatedAt' ? 'updatedAt' : 'createdAt');
            }}
          >
            <option value="createdAt">{t('review.requestTime')}</option>
            <option value="updatedAt">{t('review.updateTime')}</option>
          </select>
        </label>
      )}
      {!paged && (
        <label>
          {t(useUpdated ? 'review.sortUpdated' : 'review.sortRequested')}
          <select
            value={order}
            onChange={(event) => {
              returningJob.current = null;
              setSortOrder(event.target.value as typeof sortOrder);
            }}
          >
            {!readOnly && <option value="listed">{t('review.asListed')}</option>}
            <option value="oldest">{t('review.oldest')}</option>
            <option value="newest">{t('review.newest')}</option>
            <option value="gap">{t('review.mostDaysApart')}</option>
          </select>
        </label>
      )}
      {!paged && (
        <label>
          {t(view === 'stopped' ? 'review.stoppedSearch' : 'review.historySearch')}
          <input
            type="search"
            ref={search}
            value={jobSearch}
            onChange={(event) => {
              returningJob.current = null;
              setJobSearch(event.target.value);
            }}
          />
        </label>
      )}
      {exactFilter(
        t('review.exactEnrollment'),
        t('review.allEnrollments'),
        enrollments,
        enrollment,
        setEnrollment,
      )}
      {!paged && mine && guardian && !range.invalid && (
        <label className="approval-filter">
          <input
            type="checkbox"
            checked={requester === guardian}
            onChange={(event) => {
              returningJob.current = null;
              setRequester(event.target.checked ? guardian : '');
            }}
          />
          {t('review.mine', { count: mine.length })}
        </label>
      )}
      {exactFilter(
        t('review.exactRequester'),
        t('review.allRequesters'),
        requesters,
        requester,
        setRequester,
      )}
      {exactFilter(t('sources.exact'), t('sources.allRefs'), sources, source, setSource)}
      {readOnly && source && enrollment && !range.invalid && (
        <>
          <p className="muted">{t('review.pairHint')}</p>
          <button type="button" onClick={switchHistory}>
            {t(view === 'stopped' ? 'review.pairDecisions' : 'review.pairStops')}
          </button>
          <button
            type="button"
            onClick={() => {
              returningJob.current = null;
              setSource('');
              setEnrollment('');
              search.current?.focus();
            }}
          >
            {t('review.clearPair')}
          </button>
        </>
      )}
      {!paged && (
        <label>
          {t('review.dayMatch')}
          <select
            value={dayMatch}
            onChange={(event) => {
              returningJob.current = null;
              const value = event.target.value;
              if (value === 'all' || value === 'same' || value === 'different') setDayMatch(value);
              else if (thresholds.has(Number(value))) setDayMatch(Number(value));
            }}
          >
            <option value="all">{t('review.anyDays')}</option>
            <option value="same">{t('review.sameDay')}</option>
            <option value="different">{t('review.differentDays')}</option>
            {[...thresholds]
              .sort((a, b) => a - b)
              .map((count) => (
                <option key={count} value={count}>
                  {t('review.minimumDays', { count })}
                </option>
              ))}
          </select>
        </label>
      )}
      {!paged && (
        <DateFields
          kind={useUpdated ? 'updated' : 'requested'}
          dates={dates}
          invalidRange={range.invalid}
          update={(fields) => {
            returningJob.current = null;
            setOriginalDates(undefined);
            setDates((current) => ({ ...current, ...fields }));
            setDifferencesOnly(false);
          }}
        />
      )}
      {!paged && originalDates && (
        <p className="review-date-preview">
          <button
            type="button"
            aria-describedby={restored ? dateJump + '-restore' : undefined}
            onClick={() => {
              returningJob.current = null;
              setDates(originalDates);
              setDifferencesOnly(false);
              setOriginalDates(undefined);
              dateChoice.current?.focus();
            }}
          >
            {originalDates.from && originalDates.through
              ? t('review.restoreDates', {
                  from: originalDates.from,
                  through: originalDates.through,
                })
              : originalDates.from
                ? t('review.restoreFrom', { day: originalDates.from })
                : t('review.restoreThrough', { day: originalDates.through })}
          </button>
          {restored && (
            <small id={dateJump + '-restore'}>{t('review.restoredCounts', restored)}</small>
          )}
        </p>
      )}
      {compareDates()}
      {!paged &&
        (jobSearch ||
          dayMatch !== 'all' ||
          enrollment ||
          requester ||
          source ||
          dates.from ||
          dates.through ||
          queueAction !== 'all' ||
          outcome !== 'all') && (
          <button
            type="button"
            onClick={() => {
              resetFilters();
              search.current?.focus();
            }}
          >
            {t('review.clearFilters')}
          </button>
        )}
      {counts && (
        <div className="review-results">
          {checked && source && (
            <button type="button" onClick={() => focusSource('')}>
              {t('review.clearSource')}
            </button>
          )}
          {otherCount > 0 && (
            <button type="button" onClick={() => switchGroup(source)}>
              {t(outcome === 'listed' ? 'review.showAbsent' : 'review.showListed', {
                count: otherCount,
              })}
            </button>
          )}
          <button type="button" onClick={() => filter.current?.focus()}>
            {t('review.backFilters')}
          </button>
          <h3 ref={results} tabIndex={-1} aria-live="polite" aria-atomic="true">
            {checked && (
              <>
                {t(
                  unlistedOnly
                    ? 'review.unlistedGroup'
                    : outcome === 'listed'
                      ? 'review.approvedListed'
                      : 'review.approvedAbsent',
                )}
                {source && (
                  <>
                    {' '}
                    · <bdi>{source}</bdi>
                  </>
                )}
                {' · '}
              </>
            )}
            {t('review.showing', counts)}
          </h3>
        </div>
      )}
      {error ? (
        <p className="err" role="alert">
          {errorMessage(error.cause, t)}
        </p>
      ) : checked === null ? (
        <p className="err" role="alert">
          {t('review.inconsistentCatalog')}
        </p>
      ) : !visible ? (
        <p role="status">{t('review.loading')}</p>
      ) : range.invalid ? null : differencesOnly &&
        otherJobs &&
        !visible.length &&
        dateMatches?.length ? (
        <p role="status">{t('review.allShared')}</p>
      ) : !visible.length ? (
        <p role="status">{t(emptyLabel())}</p>
      ) : (
        <ul className="review-list">
          {visible.map((job, index) => (
            <li key={job.id}>
              <button
                type="button"
                id={
                  differences.has(job.id)
                    ? dateJump + '-' + differences.get(job.id)
                    : otherJobs
                      ? dateJump + '-shared-' + index
                      : undefined
                }
                aria-describedby={
                  differences.has(job.id)
                    ? dateJump + '-label-' + differences.get(job.id)
                    : undefined
                }
                ref={job.id === returningJob.current ? jobButton : undefined}
                onClick={() => setSelected(job.id)}
              >
                {job.id}
              </button>
              {readOnly && <span>{t(`status.${job.status}`)}</span>}
              {view === 'queued' && (
                <span>
                  {t(job.requesterCancelOnly ? 'review.onlyCancelAction' : 'review.readyAction')}
                </span>
              )}
              {view === 'stopped' && <CancellationReason job={job} />}
              {!paged && (
                <span>
                  {t('review.requester')} · <bdi>{job.requestedByGuardianId}</bdi>
                </span>
              )}
              {!paged && job.sourceRef && (
                <span>
                  {t('review.source')} · {job.sourceRef}
                </span>
              )}
              {!paged && (
                <span>
                  {t(useUpdated ? 'review.updated' : 'review.requested')} ·{' '}
                  <RecordedTime timestamp={timestamp(job)} />
                </span>
              )}
              {!paged &&
                (otherJobs || dayMatch !== 'all' || order === 'gap') &&
                job.createdAt !== job.updatedAt && (
                  <span>
                    {t(useUpdated ? 'review.requested' : 'review.updated')} ·{' '}
                    <RecordedTime timestamp={job[otherField]} />
                  </span>
                )}
              {!paged && (order === 'gap' || typeof dayMatch === 'number') && (
                <span>
                  {t('review.dayGap')} · {gaps.get(job)}
                </span>
              )}
              {otherJobs && dateMembership(job)}
              <span>
                {t('review.enrollment')} · {job.targetEnrollmentId ?? '—'}
              </span>
              {otherJobs?.has(job.id) && (
                <button
                  type="button"
                  aria-label={findJob + ' · ' + job.id}
                  onClick={() => {
                    returningJob.current = null;
                    refocusJob.current = document.getElementById(dateJump + '-shared-' + index);
                    setDateBasis(otherField);
                  }}
                >
                  {findJob}
                </button>
              )}
              {differenceLink(job.id)}
              {includeOtherDay(job)}
              {sourceMatches(job)}
            </li>
          ))}
        </ul>
      )}
      {canRetryPage && (
        <button type="button" onClick={() => showPage([...anchors], true)}>
          {t('review.retryPage')}
        </button>
      )}
      {paged && anchors.length > 0 && (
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
      <button
        type="button"
        onClick={() =>
          showPage(
            searchPending ? [...anchors] : [],
            (readOnly || searchPending) && error !== undefined,
          )
        }
      >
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

// Status, permissions and receipts can change. A different lesson requires a fresh selection.
function checkSelection(selected: GuardianJobView, current: GuardianJobView) {
  if (!sameJobIdentity(selected, current))
    throw new ApiError(502, 'review_selection_changed', null);
}

function checkOrigin(origin: ReviewSelection, current: GuardianJobView) {
  if (
    current.kind !== 'convert' ||
    current.sourceRef !== origin.sourceRef ||
    (origin.from === 'sources'
      ? current.targetEnrollmentId !== origin.targetEnrollmentId ||
        current.requestedByGuardianId !== origin.requestedByGuardianId
      : current.status === 'approved' && current.updatedAt !== origin.approvedAt)
  )
    throw new ApiError(502, 'review_selection_changed', null);
}

function JobReview({
  client,
  id,
  listed,
  wasListed,
  origin,
  enrollment,
  readOnly,
  approvalResults,
  nextReview,
  backLabel,
  backToSources,
  back,
}: {
  client: ReviewApiClient;
  id: string;
  listed: GuardianJobView | undefined;
  wasListed: boolean | undefined;
  origin: ReviewSelection | undefined;
  enrollment: string;
  readOnly: boolean;
  approvalResults:
    | {
        position: number;
        total: number;
        previous: (() => void) | undefined;
        next: (() => void) | undefined;
      }
    | undefined;
  nextReview: { after: 'decision' | 'cancellation'; label: string; open: () => void } | undefined;
  backLabel: 'approved.back' | (typeof queueLabels)[keyof typeof queueLabels]['back'];
  back: () => void;
  backToSources?: () => void;
}) {
  const { t } = useI18n();
  const { settings } = useSettings();
  const [confirmStop, setConfirmStop] = useState(false);
  const cancellation = useRef<GuardianJobView | undefined>(undefined);
  const [job, setJob] = useState<GuardianJobView>();
  // A direct link supplies partial identity. Keep the full validated read for refreshes.
  const selection = useRef(listed);
  const [previewState, setPreviewState] = useState<
    'checking' | { reviewedSha256: string } | 'unavailable'
  >('checking');
  const [error, setError] = useState<{ cause: unknown }>();
  const [refresh, setRefresh] = useState(0);
  const [choice, setChoice] = useState<'approve' | 'reject'>();
  const confirmationId = useId();
  const confirmation = useRef<HTMLHeadingElement>(null);
  const approve = useRef<HTMLButtonElement>(null);
  const reject = useRef<HTMLButtonElement>(null);
  const cancelledChoice = useRef<typeof choice>(undefined);
  useEffect(() => {
    if (choice) confirmation.current?.focus();
    else if (cancelledChoice.current) {
      const action = cancelledChoice.current === 'approve' ? approve : reject;
      cancelledChoice.current = undefined;
      action.current?.focus();
    }
  }, [choice]);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const visit = useRef<symbol | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [id]);
  const [audit, setAudit] = useState<string>();
  // The catalog may change independently. A refresh must still describe the
  // decision that was verified in this detail view, even after a failed read.
  const decision = useRef<{ id: string; at: string; status: 'approved' | 'rejected' } | undefined>(
    undefined,
  );
  const [keys] = useState(() => new Map<string, string>());

  useEffect(() => {
    async function read(request: symbol) {
      const updated = await client.getJob(id);
      if (visit.current !== request) return;
      if (enrollment && updated.targetEnrollmentId !== enrollment)
        throw new ApiError(502, 'enrollment_filter_mismatch', null);
      if (origin) checkOrigin(origin, updated);
      if (
        wasListed !== undefined &&
        (updated.status !== 'approved' || updated.updatedAt !== listed?.updatedAt)
      )
        throw new ApiError(502, 'review_selection_changed', null);
      if (selection.current) checkSelection(selection.current, updated);
      else selection.current = updated;
      if (
        cancellation.current &&
        reviewSelection(cancellation.current) !== reviewSelection(updated)
      )
        throw new ApiError(502, 'invalid_cancellation_receipt', null);
      const known = decision.current;
      if (
        known &&
        (updated.status !== known.status ||
          updated.decisionAuditId !== known.id ||
          updated.updatedAt !== known.at)
      )
        throw new ApiError(502, 'invalid_decision_receipt', null);
      if (
        (updated.status === 'approved' || updated.status === 'rejected') &&
        updated.decisionAuditId
      ) {
        decision.current = {
          id: updated.decisionAuditId,
          at: updated.updatedAt,
          status: updated.status,
        };
      }
      setJob(updated);
      setAudit(updated.decisionAuditId);
      if (
        !readOnly &&
        updated.status === 'needs_review' &&
        updated.previewReady &&
        updated.media === 'not_served'
      ) {
        const preview = await client.getPreview(id);
        if (visit.current !== request) return;
        if (preview.available || preview.demoJobId !== id) {
          setPreviewState('unavailable');
          return;
        }
        const bytes = new TextEncoder().encode(reviewSelection(updated));
        const hash = await crypto.subtle.digest('SHA-256', bytes);
        if (visit.current !== request) return;
        setPreviewState({
          reviewedSha256: Array.from(new Uint8Array(hash), (byte) =>
            byte.toString(16).padStart(2, '0'),
          ).join(''),
        });
      } else setPreviewState('unavailable');
    }
    const stop = observePageVisibility((visible) => {
      const request = visible ? Symbol() : null;
      visit.current = request;
      setJob(undefined);
      setError(undefined);
      setConfirmStop(false);
      setPreviewState('checking');
      setChoice(undefined);
      setAudit(undefined);
      if (!request || writing.current) return;
      read(request).catch((cause: unknown) => {
        if (visit.current === request) setError({ cause });
      });
    });
    return () => {
      visit.current = null;
      stop();
    };
  }, [client, id, refresh, readOnly, enrollment, origin, listed, wasListed]);

  // A submitted write is allowed to settle. If the guardian has returned in
  // the meantime, only a new read may restore the detail and decision controls.
  function finishWrite(start: symbol) {
    writing.current = false;
    setBusy(false);
    if (visit.current && visit.current !== start) setRefresh((n) => n + 1);
  }

  const isRequester = job?.requestedByGuardianId === settings.guardianId.trim();
  async function updateQueuedLesson(cancel: boolean) {
    if (cancel !== confirmStop || (cancel && !isRequester)) return;
    const start = visit.current;
    if (!start || writing.current || readOnly || !job) return;
    if (!canPrepare(job) && !(cancel && job.requesterCancelOnly)) return;
    writing.current = true;
    setBusy(true);
    try {
      if (cancel) cancellation.current = await client.cancelQueuedLesson(job);
      else await client.prepareDemoReview(job);
      if (visit.current !== start) return;
      // Read again before showing any decision: consent could have changed in the meantime.
      setJob(undefined);
      setRefresh((n) => n + 1);
    } catch (cause) {
      if (visit.current === start) setError({ cause });
    } finally {
      finishWrite(start);
    }
  }

  async function decide() {
    const start = visit.current;
    if (
      !start ||
      writing.current ||
      readOnly ||
      !choice ||
      typeof previewState !== 'object' ||
      job?.status !== 'needs_review' ||
      (choice === 'approve' && job.approvalSuspended)
    )
      return;
    writing.current = true;
    setBusy(true);
    try {
      const key = keys.get(choice) ?? crypto.randomUUID();
      keys.set(choice, key);
      const result =
        choice === 'approve'
          ? await client.approveJob(id, key, previewState.reviewedSha256)
          : await client.rejectJob(id, key, previewState.reviewedSha256);
      checkSelection(job, result.job);
      if (result.job.status === 'approved' || result.job.status === 'rejected') {
        decision.current = {
          id: result.intendedAudit.id,
          at: result.intendedAudit.at,
          status: result.job.status,
        };
      }
      if (visit.current !== start) return;
      setJob(result.job);
      setAudit(result.intendedAudit.id);
    } catch (cause) {
      if (visit.current === start) setError({ cause });
    } finally {
      setChoice(undefined);
      finishWrite(start);
    }
  }

  const missingReceipt = job && isPastDecision(job) && !audit;
  return (
    <div className="review-detail">
      <button type="button" disabled={busy} onClick={back}>
        {t(backLabel)}
      </button>
      {backToSources && (
        <button type="button" disabled={busy} onClick={backToSources}>
          {t('sources.backToSource')}
        </button>
      )}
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
            {(readOnly || isStoppedConversion(job)) && <JobStatusDetails job={job} />}
          </dl>
          {!error &&
            job.kind === 'convert' &&
            job.status === 'approved' &&
            (job.catalogStatus || wasListed !== undefined || (!readOnly && audit)) && (
              <div>
                <p role="status">
                  {wasListed !== undefined &&
                    job.catalogStatus &&
                    wasListed !== (job.catalogStatus === 'listed') && (
                      <strong>{t('review.listingChanged')} </strong>
                    )}
                  {t(
                    !job.catalogStatus
                      ? 'review.catalogUnknown'
                      : job.catalogStatus === 'listed'
                        ? 'review.listed'
                        : 'review.notListed',
                  )}
                </p>
                {!missingReceipt && (
                  <button type="button" onClick={() => setRefresh((n) => n + 1)}>
                    {t(job.catalogStatus ? 'review.refreshCatalog' : 'review.checkCatalog')}
                  </button>
                )}
                {readOnly && approvalResults && (
                  <div>
                    <p role="status">
                      {t('review.approvalPosition', {
                        position: approvalResults.position,
                        total: approvalResults.total,
                      })}
                    </p>
                    <div className="row">
                      {approvalResults.previous && (
                        <button type="button" onClick={approvalResults.previous}>
                          {t('review.previousApproval')}
                        </button>
                      )}
                      {approvalResults.next && (
                        <button type="button" onClick={approvalResults.next}>
                          {t('review.nextApproval')}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          {!readOnly && !error && (canPrepare(job) || (job.requesterCancelOnly && isRequester)) && (
            <>
              {confirmStop && isRequester ? (
                <div role="group" aria-label={t('review.stopLesson')}>
                  <p role="status">{t('review.stopNote')}</p>
                  <button type="button" disabled={busy} onClick={() => setConfirmStop(false)}>
                    {t('review.keepLesson')}
                  </button>
                  <button type="button" disabled={busy} onClick={() => updateQueuedLesson(true)}>
                    {t('review.confirmStop')}
                  </button>
                </div>
              ) : (
                <>
                  {job.requesterCancelOnly ? (
                    <p className="warn">{t('review.cancelOnly')}</p>
                  ) : (
                    <>
                      <p>{t('review.prepareNote')}</p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => updateQueuedLesson(false)}
                      >
                        {t('review.prepare')}
                      </button>
                    </>
                  )}
                  {isRequester && (
                    <button type="button" disabled={busy} onClick={() => setConfirmStop(true)}>
                      {t('review.stopLesson')}
                    </button>
                  )}
                </>
              )}
            </>
          )}
          {missingReceipt && !busy && !error && (
            <div>
              <p className="warn" role="status">
                {t('review.noReceipt')}
              </p>
              <button type="button" onClick={() => setRefresh((n) => n + 1)}>
                {t('review.refreshReceipt')}
              </button>
            </div>
          )}
          {audit && <p role="status">{t('review.recorded', { id: audit })}</p>}
          {nextReview &&
            !readOnly &&
            !busy &&
            !error &&
            (nextReview.after === 'cancellation'
              ? cancellation.current &&
                job.status === 'cancelled' &&
                job.errorCode === 'requester_cancelled'
              : audit && isPastDecision(job)) && (
              <button type="button" onClick={nextReview.open}>
                {nextReview.label}
              </button>
            )}
          {!busy && !error && (
            <JobActivity
              key={job.status}
              client={client}
              jobId={id}
              receipt={
                audit && (job.status === 'approved' || job.status === 'rejected')
                  ? {
                      id: audit,
                      at: job.updatedAt,
                      kind: job.status === 'approved' ? 'review_approved' : 'review_rejected',
                    }
                  : undefined
              }
            />
          )}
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
        !readOnly &&
        job.status === 'needs_review' && (
          <>
            <p className="warn">{t('review.noMedia')}</p>
            {job.approvalSuspended && (
              <p role="status" className="warn">
                {t('review.suspended')}
              </p>
            )}
            {previewState === 'checking' && <p role="status">{t('review.loading')}</p>}
            {previewState === 'unavailable' && <p role="status">{t('review.noDecision')}</p>}
            {typeof previewState === 'object' &&
              (choice ? (
                <div role="group" aria-labelledby={confirmationId} className="review-confirmation">
                  <h4
                    id={confirmationId}
                    ref={confirmation}
                    tabIndex={-1}
                    aria-describedby={confirmationId + '-details'}
                  >
                    {t(choice === 'approve' ? 'review.confirmApprove' : 'review.confirmReject', {
                      id,
                    })}
                  </h4>
                  <dl id={confirmationId + '-details'}>
                    <dt>{t('review.source')}</dt>
                    <dd>
                      <bdi>{job.sourceRef ?? '—'}</bdi>
                    </dd>
                    <dt>{t('review.enrollment')}</dt>
                    <dd>
                      <bdi>{job.targetEnrollmentId ?? '—'}</bdi>
                    </dd>
                    <dt>{t('review.requester')}</dt>
                    <dd>
                      <bdi>{job.requestedByGuardianId}</bdi>
                    </dd>
                    <dt>{t('review.requestedAt')}</dt>
                    <dd>
                      <RecordedTime timestamp={job.createdAt} />
                    </dd>
                    <dt>{t('review.updated')}</dt>
                    <dd>
                      <RecordedTime timestamp={job.updatedAt} />
                    </dd>
                  </dl>
                  <div className="row">
                    <button type="button" disabled={busy} onClick={decide}>
                      {t('review.confirm')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        cancelledChoice.current = choice;
                        setChoice(undefined);
                      }}
                    >
                      {t('review.cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="row">
                  {!job.approvalSuspended && (
                    <button ref={approve} type="button" onClick={() => setChoice('approve')}>
                      {t('review.approve')}
                    </button>
                  )}
                  <button ref={reject} type="button" onClick={() => setChoice('reject')}>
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

function JobStatusDetails({ job }: { job: GuardianJobView }) {
  const { t } = useI18n();
  return (
    <>
      <dt>{t('review.updated')}</dt>
      <dd>
        <time dateTime={job.updatedAt}>{job.updatedAt}</time>
      </dd>
      <CancellationReason job={job} details />
    </>
  );
}

const reasonLabels = {
  requester_cancelled: 'review.byRequester',
  consent_revoked: 'review.byWithdrawal',
  enrollment_revoked: 'review.byRevocation',
  enrollment_deletion_requested: 'review.byRemoval',
  unknown: 'review.unknownReason',
} as const;
type CancelReason = keyof typeof reasonLabels;
const cancelReasons = Object.keys(reasonLabels) as CancelReason[];

function cancelReason(job: GuardianJobView): CancelReason {
  return job.kind === 'convert' &&
    job.status === 'cancelled' &&
    typeof job.errorCode === 'string' &&
    Object.hasOwn(reasonLabels, job.errorCode)
    ? (job.errorCode as CancelReason)
    : 'unknown';
}
function cancellationReasonKey(job: GuardianJobView) {
  const code = cancelReason(job);
  return code !== 'unknown' ? (`review.${code}` as const) : null;
}

function CancellationReason({ job, details = false }: { job: GuardianJobView; details?: boolean }) {
  const { t } = useI18n();
  const key = cancellationReasonKey(job);
  if (!key) return null;
  const reason = t(key);
  return details ? (
    <>
      <dt>{t('review.cancellationReason')}</dt>
      <dd>{reason}</dd>
    </>
  ) : (
    <span>{reason}</span>
  );
}
