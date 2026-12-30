import { RegistrationBreakdown } from './RegistrationBreakdown';
import { type Ref, useImperativeHandle, useId, useLayoutEffect, useRef, useState } from 'react';
import type { IngestJob } from '../api/ingest';
import { useReceiptChecks } from './useReceiptChecks';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';
import {
  countRegistrations,
  emptyCounts,
  matchStatuses,
  registrationChanges,
} from './source-history';

const receiptGroups = ['receiptFound', 'receiptMissing', 'receiptUnchecked'] as const;
type ReceiptGroup = (typeof receiptGroups)[number];

const guardianGroups = ['onlyMe', 'onlyOthers', 'together'] as const;
type PendingFilter =
  'all' | 'missing' | 'changed' | IngestJob['status'] | (typeof guardianGroups)[number];

function guardianGroup(entry: typeof emptyCounts) {
  if (!entry.mine) return 'onlyOthers';
  return entry.others ? 'together' : 'onlyMe';
}

// Keep a snapshot only while the panel is open. Closing it or changing
// settings unmounts the reader, so an older reply cannot refill a new panel.
export function PendingRegistrations({
  ref,
  references,
  draft,
  fillDraft,
  checkReference,
  findReceipt,
  syncSearch,
}: {
  ref: Ref<() => void>;
  references: string[];
  draft: string;
  fillDraft: (ref: string) => void;
  checkReference: (ref: string) => void;
  findReceipt: (ref: string) => Promise<void>;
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
  const receipts = useReceiptChecks();
  const checking = receipts.snapshot?.state === 'running';
  const lookupButtons = useRef(new Map<string, HTMLButtonElement>());
  const receiptMenu = useRef<HTMLDivElement>(null);
  const statusId = useId();
  const [exact, setExact] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function checkAll() {
    if (state === 'loading') return;
    receipts.clear();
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
  function filterReference(reference: string) {
    receipts.clear();
    setQuery(reference);
    setExact(!!reference);
    if (checked) setState({ ...checked, filter: 'all' });
    search.current?.focus();
  }
  useImperativeHandle(ref, () => () => {
    if (draft && references.includes(draft)) filterReference(draft);
  });
  const filter = checked?.filter ?? 'all';
  const historyMatches =
    !checked || filter === 'all'
      ? references
      : references.filter((reference) => {
          if (filter === 'changed') return checked.changes?.has(reference);
          const entry = checked.counts.get(reference);
          if (filter === 'missing') return !entry;
          if (!entry) return false;
          if (filter === 'onlyMe' || filter === 'onlyOthers' || filter === 'together') {
            return guardianGroup(entry) === filter;
          }
          return entry[filter] > 0;
        });
  const term = query.trim();
  const partial = term.toLowerCase();
  // An empty exact search must never offer to check the entire list.
  const visible = exact
    ? historyMatches.filter((reference) => !!term && reference === term)
    : partial
      ? historyMatches.filter((reference) => reference.toLowerCase().includes(partial))
      : historyMatches;
  // Jump within a settled snapshot without refetching or narrowing the batch.
  const settled = receipts.snapshot && !checking;
  const groups: Record<ReceiptGroup, string[]> = {
    receiptFound: [],
    receiptMissing: [],
    receiptUnchecked: [],
  };
  const next = new Map<string, string>();
  if (settled)
    for (const reference of visible) {
      const list = groups[receipts.snapshot?.results.get(reference) ?? 'receiptUnchecked'];
      const previous = list.at(-1);
      if (previous) next.set(previous, reference);
      list.push(reference);
    }
  function jump(reference: string) {
    lookupButtons.current.get(reference)?.focus();
  }
  return (
    <>
      <p>{t('sources.lookupHint')}</p>
      <p>{t('sources.checkPendingHint')}</p>
      {syncSearch && <p>{t('sources.checkUpdatesSearch')}</p>}
      <label>
        {t('sources.pendingSearch')}
        <input
          ref={search}
          type="search"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            receipts.clear();
            setQuery(event.target.value);
          }}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={exact}
          onChange={(event) => {
            receipts.clear();
            setExact(event.target.checked);
          }}
        />
        {t('sources.pendingExact')}
      </label>
      <p>{t(exact ? 'sources.pendingExactHint' : 'sources.pendingSearchHint')}</p>
      <button type="button" aria-disabled={state === 'loading'} onClick={() => void checkAll()}>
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
              onChange={(event) => {
                receipts.clear();
                setState({ ...checked, filter: event.target.value as PendingFilter });
              }}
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
              {guardianGroups.map((group) => (
                <option key={group} value={group}>
                  {t(`sources.${group}`)} (
                  {
                    [...checked.counts.values()].filter((entry) => guardianGroup(entry) === group)
                      .length
                  }
                  )
                </option>
              ))}
              {matchStatuses.map((status) => (
                <option key={status} value={status}>
                  {t(`status.${status}`)} (
                  {[...checked.counts.values()].filter((entry) => entry[status] > 0).length})
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {(checked || term || exact) && (
        <p role="status">
          <span>
            {t('sources.pendingVisible', { count: visible.length, total: references.length })}
          </span>
          {visible.length === 0 &&
            ' ' + t(exact && !term ? 'sources.enterPendingExact' : 'sources.noPendingMatches')}
        </p>
      )}
      {(query || exact || filter !== 'all') && (
        <button type="button" onClick={() => filterReference('')}>
          {t('sources.clearPendingFilters')}
        </button>
      )}
      {visible.length > 0 && (
        <>
          <p>{t('sources.checkReceiptsHint')}</p>
          <button
            type="button"
            disabled={state === 'loading'}
            onClick={() => (checking ? receipts.clear() : void receipts.check(visible))}
          >
            {checking
              ? t('sources.stopReceipts')
              : t('sources.checkReceipts', { count: visible.length })}
          </button>
          {receipts.snapshot && (
            <p role="status">
              {t('sources.receiptsChecked', {
                count: receipts.snapshot.results.size,
                total: visible.length,
              })}
            </p>
          )}
          {receipts.snapshot?.state === 'stopped' && (
            <>
              <p role="alert">{t('sources.receiptsStopped')}</p>
              <button
                type="button"
                disabled={state === 'loading'}
                onClick={() => void receipts.check(visible, 'resume')}
              >
                {t('sources.resumeReceipts', {
                  count: visible.length - receipts.snapshot.results.size,
                })}
              </button>
            </>
          )}
          {settled && (
            <div ref={receiptMenu} role="group" aria-label={t('sources.receiptNavigation')}>
              <p>{t('sources.receiptJumpHint')}</p>
              {receiptGroups.map(
                (group) =>
                  groups[group].length > 0 && (
                    <button key={group} type="button" onClick={() => jump(groups[group][0]!)}>
                      {t(`sources.jump.${group}`, { count: groups[group].length })}
                    </button>
                  ),
              )}
            </div>
          )}
        </>
      )}
      <ul className="review-list">
        {visible.map((reference, index) => (
          <li key={reference}>
            {(settled || receipts.snapshot?.results.has(reference)) && (
              <p id={statusId + index}>
                {t(`sources.${receipts.snapshot?.results.get(reference) ?? 'receiptUnchecked'}`)}
              </p>
            )}
            <button
              type="button"
              onClick={() => void findReceipt(reference)}
              aria-describedby={settled ? statusId + index : undefined}
              ref={(button) => {
                if (button) lookupButtons.current.set(reference, button);
                else lookupButtons.current.delete(reference);
              }}
            >
              {t('sources.lookupPending', { reference })}
            </button>
            {next.has(reference) && (
              <button type="button" onClick={() => jump(next.get(reference)!)}>
                {t('sources.nextReceiptStatus')}
              </button>
            )}
            {settled && (
              <button
                type="button"
                onClick={() => receiptMenu.current?.querySelector('button')?.focus()}
              >
                {t('sources.backToReceiptSummary')}
              </button>
            )}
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
                <RegistrationBreakdown counts={checked.counts.get(reference) ?? emptyCounts} />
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
