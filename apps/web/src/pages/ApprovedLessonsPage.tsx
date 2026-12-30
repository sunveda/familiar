import { observePageVisibility } from './pageVisibility';
import { DateFields, RecordedTime, recordedUtcDay, utcWindow } from './DateFields';
import { useContext, useEffect, useRef, useState, type RefObject } from 'react';
import {
  recordedPosition,
  sameRecordedInstant,
} from '../../../../packages/shared/src/recorded-position';
import { ApiError, type ReviewApiClient } from '../api/client';
import type { ApprovedLesson, ApprovedLessonPage } from '../api/types';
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

// A UTC offset can move a recorded timestamp outside the date inputs' range.
const selectableDay = /^(?!0000)\d{4}-\d{2}-\d{2}$/;
type MatchDates = { from: string; through: string; days: Map<string, number> };
function ApprovalDays({
  source,
  dates,
  onDay,
}: {
  source: string;
  dates: MatchDates;
  onDay: (day: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const label = t('approved.dailyCounts') + ' · ' + source;
  return (
    <>
      <div>{t('approved.matchDates', { from: dates.from, through: dates.through })}</div>
      <div>{t('approved.distinctUtcDates', { count: dates.days.size })}</div>
      <button type="button" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('approved.dailyCounts')}
      </button>
      {open && (
        <ul aria-label={label}>
          {Array.from(dates.days, ([date, count]) => {
            const text = t(count === 1 ? 'approved.oneOnDate' : 'approved.manyOnDate', {
              date,
              count,
            });
            return (
              <li key={date}>
                {selectableDay.test(date) ? (
                  <button
                    type="button"
                    aria-label={text + ' · ' + source}
                    onClick={() => onDay(date)}
                  >
                    {text}
                  </button>
                ) : (
                  text
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

async function approvalDetails(client: ReviewApiClient, lesson: ApprovedLesson) {
  // getJob verifies family, job ID and the metadata-only response shape.
  const job = await client.getJob(lesson.jobId);
  if (
    job.kind !== 'convert' ||
    job.status !== 'approved' ||
    !job.catalogStatus ||
    !job.decisionAuditId ||
    job.sourceRef !== lesson.sourceRef ||
    job.updatedAt !== lesson.approvedAt ||
    !job.targetEnrollmentId?.trim()
  )
    throw new Error('Unverified approval');
  return job;
}

async function currentApproval(client: ReviewApiClient, lesson: ApprovedLesson) {
  const job = await approvalDetails(client, lesson);
  if (job.catalogStatus !== 'listed') throw new Error('Unlisted approval');
  return job;
}

function CheckListing({
  client,
  lesson,
  onChecked,
}: {
  client: ReviewApiClient;
  lesson: ApprovedLesson;
  onChecked: (listed: boolean) => void;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<'reading' | 'failed' | 'listed' | 'not_listed'>();
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function check() {
    if (document.hidden || state === 'reading') return;
    setState('reading');
    try {
      const job = await approvalDetails(client, lesson);
      if (!active.current || document.hidden) return;
      setState(job.catalogStatus);
      onChecked(job.catalogStatus === 'listed');
    } catch {
      if (active.current && !document.hidden) setState('failed');
    }
  }
  return (
    <div className="approval-check">
      <p role="alert">{t('approved.unconfirmed')}</p>
      <button type="button" aria-disabled={state === 'reading'} onClick={check}>
        {t('approved.checkListing', { id: lesson.jobId })}
      </button>
      <div role="status">
        {state === 'reading' && t('approved.readingRequester')}
        {state === 'failed' && t('approved.listingFailed')}
        {state === 'listed' && t('review.listed')}
        {state === 'not_listed' && t('review.notListed')}
      </div>
    </div>
  );
}

function HideActions({
  lesson,
  client,
  busy,
  keep,
  confirm,
}: {
  lesson: ApprovedLesson;
  client: ReviewApiClient;
  busy: boolean;
  keep: () => void;
  confirm: () => void;
}) {
  const { t } = useI18n();
  const { settings } = useSettings();
  const [status, setStatus] = useState<'checking' | 'mine' | 'other' | 'failed'>();
  const blocked = busy || status === 'checking' || status === 'failed';
  async function checkRequester() {
    if (busy || status === 'checking' || document.hidden) return;
    setStatus('checking');
    try {
      const job = await currentApproval(client, lesson);
      if (!document.hidden)
        setStatus(job.requestedByGuardianId === settings.guardianId.trim() ? 'mine' : 'other');
    } catch {
      if (!document.hidden) setStatus('failed');
    }
  }
  return (
    <>
      <div className="approval-check">
        <button
          type="button"
          disabled={busy}
          aria-disabled={busy || status === 'checking'}
          onClick={checkRequester}
        >
          {t(status ? 'approved.retryRequester' : 'approved.checkRequester')}
        </button>
        <div role="status">
          {status === 'checking' && t('approved.readingRequester')}
          {status === 'failed' && t('approved.failedRequester')}
          {status === 'mine' && t('approved.myRequest')}
          {status === 'other' && t('approved.otherRequest')}
        </div>
      </div>
      <div className="row">
        <button type="button" disabled={busy} onClick={keep}>
          {t('approved.keep')}
        </button>
        <button type="button" disabled={blocked} onClick={confirm}>
          {t('approved.confirmHide')}
        </button>
      </div>
    </>
  );
}

function CompareDecisions({
  client,
  first,
  second,
  focusDecision,
}: {
  client: ReviewApiClient;
  first: ApprovedLesson;
  second: ApprovedLesson;
  focusDecision?: ((jobId: string) => void) | undefined;
}) {
  const { t } = useI18n();
  const { settings } = useSettings();
  const [result, setResult] = useState<
    | 'loading'
    | 'failed'
    | {
        sameEnrollment: boolean;
        sameRequester: boolean;
        mine: 'both' | 'neither' | 'first' | 'second';
      }
  >();
  async function check() {
    if (document.hidden || result === 'loading') return;
    setResult('loading');
    try {
      const [a, b] = await Promise.all([
        currentApproval(client, first),
        currentApproval(client, second),
      ]);
      const guardian = settings.guardianId.trim();
      const firstMine = a.requestedByGuardianId === guardian;
      const secondMine = b.requestedByGuardianId === guardian;
      if (!document.hidden)
        setResult({
          mine: firstMine ? (secondMine ? 'both' : 'first') : secondMine ? 'second' : 'neither',
          sameEnrollment: a.targetEnrollmentId === b.targetEnrollmentId,
          sameRequester: a.requestedByGuardianId === b.requestedByGuardianId,
        });
    } catch {
      if (!document.hidden) setResult('failed');
    }
  }
  const own =
    typeof result === 'object' &&
    (result.mine === 'first' ? first : result.mine === 'second' ? second : undefined);
  return (
    <div className="approval-check">
      <button type="button" onClick={check} aria-disabled={result === 'loading'}>
        {t(result ? 'approved.recheckPair' : 'approved.checkPair')}
      </button>
      <div role="status">
        {result === 'loading' && t('approved.readingPair')}
        {result === 'failed' && t('approved.cannotCompare')}
        {typeof result === 'object' && (
          <>
            <p>
              {t(result.sameEnrollment ? 'approved.sameEnrollment' : 'approved.otherEnrollment')} ·{' '}
              {t(result.sameRequester ? 'approved.sameRequester' : 'approved.otherRequester')}
            </p>
            <p>
              {own
                ? t('approved.mineOne', { id: own.jobId })
                : t(result.mine === 'both' ? 'approved.mineBoth' : 'approved.mineNeither')}
            </p>
          </>
        )}
      </div>
      {own && focusDecision && (
        <button type="button" onClick={() => focusDecision(own.jobId)}>
          {t('approved.jumpMine')}
        </button>
      )}
    </div>
  );
}

type CatalogPage = ApprovedLessonPage & {
  changes?: { added: Set<string>; removed: number };
  additionsOnly?: boolean;
};

function approvalKey({ jobId, sourceRef, approvedAt }: ApprovedLesson) {
  return JSON.stringify([jobId, sourceRef, approvedAt]);
}

function compareCatalog(previous: Set<string>, lessons: ApprovedLesson[]) {
  const added = new Set<string>();
  for (const lesson of lessons) {
    if (!previous.has(approvalKey(lesson))) added.add(lesson.jobId);
  }
  return { added, removed: previous.size - (lessons.length - added.size) };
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
    origin?.from === 'approved'
      ? (origin.catalogSearch ?? null)
      : navigation?.repeatedApprovals
        ? { query: '', from: '', through: '', repeatedOnly: true, groupBySource: 'newest' }
        : null,
  );
  const searching = search !== null;
  const searchInput = useRef<HTMLInputElement>(null);
  const sourceFilter = useRef<HTMLSelectElement>(null);
  const dateToggle = useRef<HTMLButtonElement>(null);
  const priorGrouping = useRef<HTMLInputElement>(null);
  const backToFilters = useRef<HTMLButtonElement>(null);
  const comparison = search?.compareApproval;
  const startMarker = useRef<HTMLElement>(null);
  function updateSearch(fields: Partial<CatalogSearch>) {
    returnToLesson.current = undefined;
    if (search)
      setSearch({
        ...search,
        ...(('exactSource' in fields || 'groupBySource' in fields) && { expandedFrom: null }),
        ...fields,
      });
  }
  const [result, setResult] = useState<CatalogPage | { error: unknown }>();
  const [selectedLesson, setSelectedLesson] = useState<ApprovedLesson>();
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [outcome, setOutcome] = useState<{ hidden: string } | { uncertain: ApprovedLesson }>();
  const reload = useRef<((previous?: Set<string>) => void) | undefined>(undefined);
  const hiddenIds = useRef(new Set<string>());
  const question = useRef<HTMLHeadingElement>(null);
  const returnHide = useRef<string | undefined>(undefined);
  const hideButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selectedLesson) question.current?.focus();
    else if (returnHide.current) {
      hideButton.current?.focus();
      returnHide.current = undefined;
    }
  }, [selectedLesson]);

  async function hideLesson() {
    if (!selectedLesson || writing.current || document.hidden) return;
    writing.current = true;
    setBusy(true);
    try {
      await client.hideApprovedLesson(selectedLesson);
      hiddenIds.current.add(selectedLesson.jobId);
      if (reload.current) setOutcome({ hidden: selectedLesson.jobId });
    } catch {
      if (reload.current) setOutcome({ uncertain: selectedLesson });
    } finally {
      writing.current = false;
      setBusy(false);
      setSelectedLesson(undefined);
      setResult(undefined);
      if (reload.current) {
        heading.current?.focus();
        reload.current();
      }
    }
  }
  const returnToLesson = useRef(origin?.from === 'approved' ? origin : undefined);
  const decisionButtons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (searching && returnToLesson.current === undefined) {
      (comparison ? backToFilters.current : searchInput.current)?.focus();
    }
  }, [searching, comparison]);
  useEffect(() => {
    if (!result || 'error' in result || returnToLesson.current === undefined) return;
    const { id } = returnToLesson.current;
    returnToLesson.current = undefined;
    if (document.activeElement === heading.current) {
      (decisionButtons.current.get(id) ?? backToFilters.current)?.focus();
    }
  }, [result, heading]);

  useEffect(() => {
    let generation = 0;
    function showVerifiedPage(page: CatalogPage) {
      if (page.lessons.some((row) => hiddenIds.current.has(row.jobId)))
        throw new ApiError(502, 'invalid_catalog_removal', null);
      // Check the full response before applying local search filters or restoring focus.
      const selected = returnToLesson.current;
      if (selected) {
        const returned = page.lessons.find((lesson) => lesson.jobId === selected.id);
        if (
          returned &&
          (returned.sourceRef !== selected.sourceRef || returned.approvedAt !== selected.approvedAt)
        )
          throw new ApiError(502, 'approval_return_changed', null);
      }
      setResult(page);
    }
    async function read(request: number, previous?: Set<string>) {
      try {
        if (searching) {
          const lessons = await client.listApprovedLessons();
          if (request === generation)
            showVerifiedPage({
              lessons,
              nextCursor: null,
              changes: previous && compareCatalog(previous, lessons),
            });
          return;
        }
        const anchor = anchors.at(-1);
        const page = await client.listApprovedLessonsPage(anchor?.cursor, anchor?.after);
        if (request !== generation) return;
        if (
          (page.nextCursor !== null && anchors.some((a) => a.cursor === page.nextCursor)) ||
          page.lessons.some((lesson) => anchors.some((a) => a.jobIds.has(lesson.jobId)))
        )
          throw new ApiError(502, 'invalid_approved_lessons', null);
        showVerifiedPage(page);
      } catch (error) {
        if (request === generation) setResult({ error });
      }
    }

    // Eligibility can change in another tab. Ignore late results even if a
    // newer read has already finished when the old request resolves.
    const stop = observePageVisibility((visible) => {
      generation++;
      reload.current = visible ? (previous) => void read(++generation, previous) : undefined;
      if (visible && !writing.current) void read(generation);
      else {
        setResult(undefined);
        setSelectedLesson(undefined);
        setOutcome(undefined);
      }
    });
    return () => {
      generation++;
      reload.current = undefined;
      stop();
    };
  }, [client, anchors, searching]);

  function showPage(nextAnchors: CatalogAnchor[]) {
    setOutcome(undefined);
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
  const range = utcWindow(search);
  const invalidRange = range.invalid;
  // Count across all eligible jobs before applying the text and UTC filters.
  const approvals = new Map<string, number>();
  if (searching && page) {
    for (const { sourceRef } of page.lessons) {
      approvals.set(sourceRef, (approvals.get(sourceRef) ?? 0) + 1);
    }
  }
  // A day opened from a group keeps its original bounds. Recompute neighbors
  // from current eligible lessons so a refresh or search never revives a stale date.
  const parent = search?.expandedFrom;
  const selectedDay =
    search?.exactSource &&
    search.from === search.through &&
    parent?.from !== undefined &&
    parent.through !== undefined &&
    selectableDay.test(search.from) &&
    (!parent.from || search.from >= parent.from) &&
    (!parent.through || search.from <= parent.through)
      ? search.from
      : undefined;
  const days = new Map<string, number>();
  const filtered = searching
    ? page?.lessons.filter(({ jobId, sourceRef, approvedAt }) => {
        if (comparison) return sourceRef === comparison.sourceRef;
        if (page.additionsOnly && !page.changes?.added.has(jobId)) return false;
        if (search.exactSource && sourceRef !== search.exactSource) return false;
        if (search.repeatedOnly && (approvals.get(sourceRef) ?? 0) < 2) return false;
        if (query && !jobId.includes(query) && !sourceRef.includes(query)) return false;
        if (selectedDay && parent) {
          const day = recordedUtcDay(approvedAt);
          if (
            selectableDay.test(day) &&
            (!parent.from || day >= parent.from) &&
            (!parent.through || day <= parent.through)
          )
            days.set(day, (days.get(day) ?? 0) + 1);
        }
        return range.includes(jobId, approvedAt);
      })
    : page?.lessons;
  const grouping = search?.groupBySource ?? 'all';
  const matchedCounts = new Map<string, number>();
  const oldest = new Map<string, ApprovedLesson>();
  const newest = new Map<string, ApprovedLesson>();
  const multipleDates = grouping !== 'all' && search?.multipleUtcDates;
  const minimumDates = search?.minimumUtcDates ?? 2;
  const thresholds = new Set([2]);
  const matchDates = new Map<string, MatchDates>();
  const requireTwo = search?.repeatedOnly && search.requireTwoMatches;
  let earlierDay: string | undefined;
  let laterDay: string | undefined;
  if (selectedDay) {
    for (const [day, count] of days) {
      if (requireTwo && count < 2) continue;
      if (day < selectedDay && (!earlierDay || day > earlierDay)) earlierDay = day;
      if (day > selectedDay && (!laterDay || day < laterDay)) laterDay = day;
    }
  }
  function moveToDay(day: string) {
    updateSearch({ from: day, through: day });
    sourceFilter.current?.focus();
  }
  let matches = filtered;
  if (filtered && !comparison && (grouping !== 'all' || requireTwo)) {
    // The catalog is newest first, then lowest job ID. Replace the oldest
    // only on a different instant so both endpoints use the same tie-break.
    for (const lesson of filtered) {
      const source = lesson.sourceRef;
      matchedCounts.set(source, (matchedCounts.get(source) ?? 0) + 1);
      if (grouping === 'all') continue;
      if (!newest.has(source)) newest.set(source, lesson);
      const prior = oldest.get(source);
      if (!prior || !sameRecordedInstant(prior.approvedAt, lesson.approvedAt)) {
        oldest.set(source, lesson);
      }
    }
    const chosen = grouping === 'oldest' ? oldest : newest;
    if (multipleDates) {
      // The filtered catalog remains newest first, even when sources are interleaved.
      for (const { sourceRef, approvedAt } of filtered) {
        const day = recordedUtcDay(approvedAt);
        const dates = matchDates.get(sourceRef);
        if (!dates)
          matchDates.set(sourceRef, { from: day, through: day, days: new Map([[day, 1]]) });
        else {
          dates.from = day;
          dates.days.set(day, (dates.days.get(day) ?? 0) + 1);
        }
      }
      for (const dates of matchDates.values())
        if (dates.days.size > 2) thresholds.add(dates.days.size);
    }
    matches = filtered.filter(
      (lesson) =>
        (!multipleDates || (matchDates.get(lesson.sourceRef)?.days.size ?? 0) >= minimumDates) &&
        (!requireTwo || (matchedCounts.get(lesson.sourceRef) ?? 0) >= 2) &&
        (grouping === 'all' || chosen.get(lesson.sourceRef) === lesson),
    );
    if (grouping !== 'all' && search?.mostMatchesFirst) {
      matches.sort(
        (a, b) => (matchedCounts.get(b.sourceRef) ?? 0) - (matchedCounts.get(a.sourceRef) ?? 0),
      );
    }
  }
  function openMatches(source: string, day?: string) {
    if (!search || grouping === 'all') return;
    updateSearch({
      exactSource: source,
      groupBySource: 'all',
      // One day of a qualifying group can contain just one approval.
      ...(day && { from: day, through: day, requireTwoMatches: false }),
      expandedFrom: {
        groupBySource: grouping,
        exactSource: search.exactSource ?? '',
        ...(day && {
          from: search.from,
          through: search.through,
          requireTwoMatches: !!search.requireTwoMatches,
        }),
      },
    });
    sourceFilter.current?.focus();
  }
  function expandMatches(source: string) {
    const total = matchedCounts.get(source);
    if (!total || total < 2 || grouping === 'all') return null;
    const label = t('approved.expandMatches', { total });
    return (
      <button type="button" aria-label={label + ' · ' + source} onClick={() => openMatches(source)}>
        {label}
      </button>
    );
  }
  function compareMatch(lesson: ApprovedLesson) {
    const target = (grouping === 'oldest' ? newest : oldest).get(lesson.sourceRef);
    if (!target || target === lesson) return null;
    return (
      <button
        type="button"
        onClick={() => updateSearch({ compareApproval: lesson, compareWith: target })}
      >
        {t(grouping === 'oldest' ? 'approved.compareNewest' : 'approved.compareOldest', {
          id: target.jobId,
        })}
      </button>
    );
  }
  const last = page?.lessons.at(-1);
  const older =
    page?.nextCursor && last
      ? {
          cursor: page.nextCursor,
          after: recordedPosition(last.jobId, last.approvedAt),
          jobIds: new Set(page.lessons.map((lesson) => lesson.jobId)),
        }
      : undefined;

  // A refresh can leave other versions of a source visible after the starting approval disappears.
  const exactMatch = (target?: ApprovedLesson | null) =>
    target &&
    matches?.find(
      (lesson) =>
        lesson.jobId === target.jobId &&
        lesson.sourceRef === target.sourceRef &&
        lesson.approvedAt === target.approvedAt,
    );
  const startingApproval = exactMatch(comparison);
  const partner = exactMatch(search?.compareWith);
  const paired = startingApproval && partner && partner !== startingApproval;
  const alternatives =
    startingApproval && (!search?.compareWith || paired)
      ? matches?.filter((lesson) => lesson !== startingApproval)
      : undefined;
  const index = partner && alternatives ? alternatives.indexOf(partner) : -1;
  const previous = alternatives?.[index - 1];
  const next = alternatives?.[index + 1];
  const visible = paired
    ? matches?.filter((lesson) => lesson === startingApproval || lesson === partner)
    : matches;
  if (selectedLesson) {
    // A single page cannot establish the number of other eligible approvals.
    const otherCount =
      searching && page ? (approvals.get(selectedLesson.sourceRef) ?? 1) - 1 : undefined;
    return (
      <section>
        <h3 ref={question} tabIndex={-1}>
          {t('approved.question')}
        </h3>
        <p>{selectedLesson.sourceRef}</p>
        <p>
          {t('approved.job')} {selectedLesson.jobId}
        </p>
        <RecordedTime timestamp={selectedLesson.approvedAt} />
        <p>{t('approved.note')}</p>
        {otherCount !== undefined && <p>{t('approved.otherCount', { count: otherCount })}</p>}
        {!comparison && otherCount !== 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              returnToLesson.current = undefined;
              setSelectedLesson(undefined);
              if (!searching) setResult(undefined);
              setSearch({
                ...(search ?? { query: '', from: '', through: '', repeatedOnly: false }),
                compareApproval: selectedLesson,
              });
            }}
          >
            {t('approved.checkSource')}
          </button>
        )}
        <HideActions
          lesson={selectedLesson}
          client={client}
          busy={busy}
          confirm={hideLesson}
          keep={() => {
            returnHide.current = selectedLesson.jobId;
            setSelectedLesson(undefined);
          }}
        />
      </section>
    );
  }
  if (busy) return <p role="status">{t('approved.loading')}</p>;
  return (
    <>
      <p>{t('approved.description')}</p>
      {outcome && 'hidden' in outcome && page && (
        <p role="status">{t('approved.hidden', { id: outcome.hidden })}</p>
      )}
      {outcome && 'uncertain' in outcome && result && (
        <CheckListing
          client={client}
          lesson={outcome.uncertain}
          onChecked={(listed) => {
            if (!page) return;
            // Absence on a single page says nothing about the remaining pages.
            const selected = outcome.uncertain;
            const row = page.lessons.find((item) => item.jobId === selected.jobId);
            if (
              row
                ? !listed ||
                  row.approvedAt !== selected.approvedAt ||
                  row.sourceRef !== selected.sourceRef
                : searching && listed
            ) {
              setResult((previous) =>
                previous === page
                  ? { error: new ApiError(502, 'invalid_approved_lessons', null) }
                  : previous,
              );
            }
          }}
        />
      )}
      <div className="row">
        <button
          type="button"
          disabled={!result}
          onClick={() => {
            if (!searching) return showPage([]);
            setOutcome(undefined);
            setResult(undefined);
            reload.current?.(page && new Set(page.lessons.map(approvalKey)));
            heading.current?.focus();
          }}
        >
          {t(!searching && anchors.length ? 'approved.newest' : 'consent.refresh')}
        </button>
        <button
          type="button"
          onClick={() => {
            returnToLesson.current = undefined;
            setResult(undefined);
            setSearch(searching ? null : { query: '', from: '', through: '', repeatedOnly: false });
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
      {comparison && (
        <>
          <p>{t(paired ? 'approved.pairHint' : 'approved.compareHint')}</p>
          {alternatives && alternatives.length > 1 && (
            <label>
              {t('approved.choosePartner')}
              <select
                value={partner?.jobId ?? ''}
                onChange={(event) => {
                  const selected = alternatives.find(
                    (lesson) => lesson.jobId === event.target.value,
                  );
                  if (selected) updateSearch({ compareWith: selected });
                }}
              >
                {!partner && (
                  <option value="" disabled>
                    {t('approved.pickApproval')}
                  </option>
                )}
                {alternatives.map(({ jobId, approvedAt }) => (
                  <option key={jobId} value={jobId}>
                    {jobId} · {approvedAt}
                  </option>
                ))}
              </select>
            </label>
          )}
          {partner && alternatives && alternatives.length > 1 && (
            <>
              <p role="status">
                {t('approved.partnerPosition', {
                  id: partner.jobId,
                  position: index + 1,
                  total: alternatives.length,
                })}
              </p>
              <div className="row">
                <button
                  type="button"
                  aria-disabled={!previous}
                  onClick={() => previous && updateSearch({ compareWith: previous })}
                >
                  {t('approved.previousMatch')}
                </button>
                <button
                  type="button"
                  aria-disabled={!next}
                  onClick={() => next && updateSearch({ compareWith: next })}
                >
                  {t('approved.nextMatch')}
                </button>
              </div>
            </>
          )}
          {startingApproval && visible?.length === 2 && (!search?.compareWith || paired) && (
            <CompareDecisions
              key={JSON.stringify(visible)}
              client={client}
              first={visible[0]!}
              second={visible[1]!}
              focusDecision={
                navigation ? (id) => decisionButtons.current.get(id)?.focus() : undefined
              }
            />
          )}
          {visible?.length && !startingApproval ? (
            <p role="status">{t('approved.startMissing')}</p>
          ) : null}
          {startingApproval && search?.compareWith && !partner && (
            <p role="status">{t('approved.partnerMissing')}</p>
          )}
          <div className="row">
            {search?.compareWith && !!matches?.length && (
              <button
                type="button"
                onClick={() => {
                  updateSearch({ compareWith: null });
                  backToFilters.current?.focus();
                }}
              >
                {t(paired ? 'approved.showAllSource' : 'approved.clearPair')}
              </button>
            )}
            <button
              type="button"
              ref={backToFilters}
              onClick={() => updateSearch({ compareApproval: null, compareWith: null })}
            >
              {t('approved.backToFilters')}
            </button>
            {startingApproval && visible && visible.length > 1 && (
              <button type="button" onClick={() => startMarker.current?.focus()}>
                {t('approved.jumpStart', {
                  position: visible.indexOf(startingApproval) + 1,
                  total: visible.length,
                })}
              </button>
            )}
          </div>
        </>
      )}
      {searching && !comparison && (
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
          {page && (approvals.size > 0 || search.exactSource) && (
            <label>
              {t('sources.exact')}
              <select
                ref={sourceFilter}
                value={search.exactSource ?? ''}
                onChange={(event) => updateSearch({ exactSource: event.target.value })}
              >
                <option value="">{t('sources.allRefs')}</option>
                {search.exactSource && !approvals.has(search.exactSource) && (
                  <option value={search.exactSource} disabled>
                    {t('approved.missingSource')}
                  </option>
                )}
                {[...approvals.keys()].sort().map((source) => (
                  <option key={source} value={source}>
                    {source}
                  </option>
                ))}
              </select>
            </label>
          )}
          {earlierDay && (
            <button type="button" onClick={() => moveToDay(earlierDay)}>
              {t('approved.earlierDay', { date: earlierDay })}
            </button>
          )}
          {laterDay && (
            <button type="button" onClick={() => moveToDay(laterDay)}>
              {t('approved.laterDay', { date: laterDay })}
            </button>
          )}
          {search.expandedFrom && (
            <button
              type="button"
              onClick={() => {
                if (!search.expandedFrom) return;
                updateSearch(search.expandedFrom);
                priorGrouping.current?.focus();
              }}
            >
              {t('approved.backToGroup')}
            </button>
          )}
          <label className="approval-filter">
            <input
              type="checkbox"
              checked={search.repeatedOnly}
              onChange={(event) =>
                updateSearch({ repeatedOnly: event.target.checked, requireTwoMatches: false })
              }
              aria-describedby="approval-count-help"
            />
            {t('approved.repeatedOnly')}
          </label>
          <p id="approval-count-help">{t('approved.countHint')}</p>
          {search.repeatedOnly && (
            <button
              type="button"
              aria-pressed={!!requireTwo}
              onClick={() => updateSearch({ requireTwoMatches: !requireTwo })}
            >
              {t('approved.requireTwoMatches')}
            </button>
          )}
          <fieldset>
            <legend>{t('approved.groupView')}</legend>
            <label className="approval-filter">
              <input
                type="radio"
                name="approval-view"
                checked={grouping === 'all'}
                onChange={() =>
                  updateSearch({
                    groupBySource: 'all',
                    mostMatchesFirst: false,
                    multipleUtcDates: false,
                    minimumUtcDates: 2,
                  })
                }
              />
              {t('approved.allMatches')}
            </label>
            <label className="approval-filter">
              <input
                type="radio"
                name="approval-view"
                ref={search.expandedFrom?.groupBySource === 'newest' ? priorGrouping : undefined}
                checked={grouping === 'newest'}
                onChange={() => updateSearch({ groupBySource: 'newest' })}
              />
              {t('approved.latestMatch')}
            </label>
            <label className="approval-filter">
              <input
                type="radio"
                name="approval-view"
                ref={search.expandedFrom?.groupBySource === 'oldest' ? priorGrouping : undefined}
                checked={grouping === 'oldest'}
                onChange={() => updateSearch({ groupBySource: 'oldest' })}
              />
              {t('approved.oldestMatch')}
            </label>
          </fieldset>
          {grouping !== 'all' && (
            <>
              <button
                type="button"
                ref={dateToggle}
                aria-pressed={!!search.multipleUtcDates}
                onClick={() =>
                  updateSearch({ multipleUtcDates: !search.multipleUtcDates, minimumUtcDates: 2 })
                }
              >
                {t('approved.multipleUtcDates')}
              </button>
              {multipleDates && (thresholds.size > 1 || minimumDates > 2) && (
                <label>
                  {t('approved.minimumUtcDates')}
                  <select
                    value={minimumDates}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      if (!thresholds.has(value)) return;
                      // The select disappears when only the default remains available.
                      if (thresholds.size === 1) dateToggle.current?.focus();
                      updateSearch({ minimumUtcDates: value });
                    }}
                  >
                    {[...new Set([...thresholds, minimumDates])]
                      .sort((a, b) => a - b)
                      .map((days) => (
                        <option key={days} value={days}>
                          {days}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              <button
                type="button"
                aria-pressed={!!search.mostMatchesFirst}
                onClick={() => updateSearch({ mostMatchesFirst: !search.mostMatchesFirst })}
              >
                {t('approved.mostMatchesFirst')}
              </button>
            </>
          )}
          <DateFields
            kind="approved"
            dates={search}
            invalidRange={invalidRange}
            update={updateSearch}
          />
          {(search.query ||
            search.from ||
            search.through ||
            search.exactSource ||
            search.repeatedOnly ||
            grouping !== 'all' ||
            page?.additionsOnly) && (
            <button
              type="button"
              onClick={() => {
                updateSearch({
                  query: '',
                  from: '',
                  through: '',
                  exactSource: '',
                  repeatedOnly: false,
                  requireTwoMatches: false,
                  mostMatchesFirst: false,
                  multipleUtcDates: false,
                  minimumUtcDates: 2,
                  groupBySource: 'all',
                });
                if (page?.additionsOnly)
                  setResult((current) =>
                    current === page ? { ...page, additionsOnly: false } : current,
                  );
                searchInput.current?.focus();
              }}
            >
              {t('review.clearFilters')}
            </button>
          )}
        </>
      )}
      {page?.changes && (
        <p aria-live="polite">
          {t('approved.refreshChanges', {
            added: page.changes.added.size,
            removed: page.changes.removed,
          })}
        </p>
      )}
      {!comparison && !!page?.changes?.added.size && (
        <button
          type="button"
          aria-pressed={!!page.additionsOnly}
          onClick={() =>
            setResult((current) =>
              current === page ? { ...page, additionsOnly: !page.additionsOnly } : current,
            )
          }
        >
          {t('approved.onlyAdded')}
        </button>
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
      ) : comparison && !visible?.length ? (
        <p role="status">{t('approved.compareEmpty')}</p>
      ) : invalidRange ? null : !result.lessons.length ? (
        <p role="status">
          {t(!searching && anchors.length ? 'approved.emptyPage' : 'approved.empty')}
        </p>
      ) : !visible?.length ? (
        <p role="status">{t('approved.noMatch')}</p>
      ) : (
        <table role="table" className="approved-lessons" aria-labelledby="approved-title">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">
                {t('sources.reference')}
              </th>
              <th role="columnheader" scope="col">
                {t('approved.job')}
              </th>
              <th role="columnheader" scope="col">
                {t('approved.at')}
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {visible.map((lesson) => (
              <tr role="row" key={lesson.jobId}>
                <td role="cell">
                  <span className="approval-label" aria-hidden="true">
                    {t('sources.reference')}
                  </span>
                  {lesson === startingApproval && (
                    <div>
                      <strong className="comparison-start" ref={startMarker} tabIndex={-1}>
                        {t('approved.startHere')}
                      </strong>
                    </div>
                  )}
                  {page?.changes?.added.has(lesson.jobId) && (
                    <div>
                      <strong>{t('approved.added')}</strong>
                    </div>
                  )}
                  <span>{lesson.sourceRef}</span>
                  {startingApproval &&
                    !search?.compareWith &&
                    visible.length > 2 &&
                    lesson !== startingApproval && (
                      <div>
                        <button
                          type="button"
                          aria-label={t('approved.pairJob', { id: lesson.jobId })}
                          onClick={() => {
                            updateSearch({ compareWith: lesson });
                            backToFilters.current?.focus();
                          }}
                        >
                          {t('approved.pair')}
                        </button>
                      </div>
                    )}
                  {searching && !comparison && (approvals.get(lesson.sourceRef) ?? 0) > 1 && (
                    <>
                      <div>{t('approved.count', { total: approvals.get(lesson.sourceRef)! })}</div>
                      {matchDates.has(lesson.sourceRef) && (
                        <ApprovalDays
                          source={lesson.sourceRef}
                          dates={matchDates.get(lesson.sourceRef)!}
                          onDay={(day) => openMatches(lesson.sourceRef, day)}
                        />
                      )}
                      {expandMatches(lesson.sourceRef)}
                      <button
                        type="button"
                        aria-label={t('approved.compareJob', { id: lesson.jobId })}
                        onClick={() => updateSearch({ compareApproval: lesson })}
                      >
                        {t('approved.compare')}
                      </button>
                      {compareMatch(lesson)}
                    </>
                  )}
                </td>
                <td role="cell">
                  <span className="approval-label" aria-hidden="true">
                    {t('approved.job')}
                  </span>
                  {navigation ? (
                    <button
                      type="button"
                      ref={(node) => {
                        if (node) decisionButtons.current.set(lesson.jobId, node);
                        else decisionButtons.current.delete(lesson.jobId);
                      }}
                      aria-label={t('approved.openDecision', { id: lesson.jobId })}
                      onClick={() =>
                        navigation.openJob({
                          id: lesson.jobId,
                          from: 'approved',
                          sourceRef: lesson.sourceRef,
                          approvedAt: lesson.approvedAt,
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
                <td role="cell">
                  <span className="approval-label" aria-hidden="true">
                    {t('approved.at')}
                  </span>
                  <RecordedTime timestamp={lesson.approvedAt} />
                  <button
                    type="button"
                    ref={returnHide.current === lesson.jobId ? hideButton : undefined}
                    onClick={() => setSelectedLesson(lesson)}
                  >
                    {t('approved.hide', { id: lesson.jobId })}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
