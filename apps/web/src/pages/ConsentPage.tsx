import { observePageVisibility } from './pageVisibility';
import { WithdrawalImpact } from './WithdrawalImpact';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import {
  ApiError,
  enrollmentDatesConflict,
  matchesConfirmedTime,
  matchesEnrollment,
  consentGrantChanges,
  type ReviewApiClient,
  type ReceiptAnchor,
  type WithdrawalChanges,
  type WithdrawalPreview,
} from '../api/client';
import type {
  ConsentPage as ReceiptList,
  ConsentRecordView,
  ReceiptStatus,
  EnrollmentView,
} from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';
import { ConsentGrant } from './ConsentGrant';
import {
  EnrollmentAction,
  EnrollmentTime,
  enrollmentTypeKey,
  focusControl,
  operationCopy,
  type EnrollmentOperation,
  RemovalCounts,
  type EnrollmentConfirmation,
} from './EnrollmentAction';
import { EnrollmentStart } from './EnrollmentStart';

const statusOptions = [
  ['active', 'consent.statusActive'],
  ['pending', 'consent.statusPending'],
  ['unverified', 'consent.statusUnknown'],
  ['revoked', 'consent.statusRevoked'],
  ['deleted', 'consent.deletedLinked'],
] as const;

function displayedStatus(item: EnrollmentView) {
  return unverifiedStatus(item) ? 'unverified' : item.status;
}

const typeOptions = [
  ['voice', 'consent.onlyVoice'],
  ['face', 'consent.onlyFace'],
  ['voice_and_face', 'consent.combined'],
  ['unknown', 'consent.unknownType'],
] as const;

function matchesType(item: EnrollmentView, filter: string) {
  return (
    filter === 'all' ||
    (filter === 'unknown'
      ? enrollmentTypeKey(item.modality) === 'consent.typeUnknown'
      : item.modality === filter)
  );
}

function hasSampleScopes(
  modality: EnrollmentView['modality'],
  scopes: ConsentRecordView['scopes'],
) {
  const voice = scopes.includes('voice_enrollment');
  const face = scopes.includes('face_enrollment');
  return (
    (modality === 'voice' && voice) ||
    (modality === 'face' && face) ||
    (modality === 'voice_and_face' && voice && face)
  );
}

// Older lists can omit lifecycle fields. Keep removal available, but never
// infer an active or pending state from an incomplete or contradictory row.
function unverifiedStatus(item: EnrollmentView) {
  return (
    (item.status === 'pending' || item.status === 'active') &&
    (item.revokedAt !== null || item.deletedAt !== null)
  );
}

function receiptWarning(item: EnrollmentView, consent: ConsentRecordView) {
  if (item.status !== 'pending' && item.status !== 'active') return null;
  if (consent.revokedAt !== null) return 'consent.withdrawnLink' as const;
  if (!matchesType(item, 'unknown') && !hasSampleScopes(item.modality, consent.scopes))
    return 'consent.missingScope' as const;
  return null;
}

const warningOptions = [
  ['unknown', 'consent.warningUnknown', (item: EnrollmentView) => matchesType(item, 'unknown')],
  ['status', 'consent.warningStatus', unverifiedStatus],
  ['dates', 'consent.warningDates', enrollmentDatesConflict],
  ['receipt', 'consent.warningReceipt', receiptWarning],
] as const;

function enrollmentOperations(
  item: EnrollmentView,
  consent: ConsentRecordView,
): EnrollmentOperation[] {
  if (item.status === 'deleted') return [];
  const actions: EnrollmentOperation[] = [];
  const selected = {
    id: item.id,
    modality: item.modality,
    createdAt: item.createdAt,
    revokedAt: item.revokedAt,
    unverified: unverifiedStatus(item),
    receiptWarning: receiptWarning(item, consent),
  };
  if (
    item.status === 'pending' &&
    item.id.trim() &&
    !selected.unverified &&
    consent.revokedAt === null &&
    hasSampleScopes(item.modality, consent.scopes)
  ) {
    actions.push({ ...selected, action: 'activate' });
  }
  if (item.status !== 'revoked') actions.push({ ...selected, action: 'revoke' });
  actions.push({ ...selected, action: 'delete' });
  return actions;
}

export function ConsentPage() {
  const { client, hasAuth, settings } = useSettings();
  const { t } = useI18n();
  return (
    <section aria-labelledby="consent-heading">
      <h2 id="consent-heading">{t('consent.heading')}</h2>
      {hasAuth ? (
        <History key={JSON.stringify(settings)} client={client} />
      ) : (
        <p className="warn">{t('home.needSettings')}</p>
      )}
    </section>
  );
}

function History({ client }: { client: ReviewApiClient }) {
  const [status, setStatus] = useState<ReceiptStatus>();
  const [granting, setGranting] = useState(false);
  const filter = useRef<HTMLSelectElement>(null);
  const lookup = useRef<HTMLInputElement>(null);
  const fromLookup = useRef(false);
  const [invalidId, setInvalidId] = useState(false);
  useLayoutEffect(
    () =>
      observePageVisibility((active) => {
        if (!active && lookup.current) {
          lookup.current.value = '';
          setInvalidId(false);
        }
      }),
    [],
  );
  const [anchors, setAnchors] = useState<ReceiptAnchor[]>([]);
  const [id, select] = useState<string | null>(null);
  const view = granting ? 'grant' : id === null ? 'history' : 'receipt';
  const previousView = useRef(view);
  const backButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (previousView.current === view) return;
    previousView.current = view;
    if (view === 'history') {
      if (fromLookup.current) lookup.current?.focus();
      else filter.current?.focus();
      fromLookup.current = false;
      setInvalidId(false);
    }
    if (view === 'receipt') backButton.current?.focus();
  }, [view]);
  const [submitting, setSubmitting] = useState(false);
  const [revision, refresh] = useState(0);
  const cursor = anchors.at(-1)?.id ?? null;
  const { t } = useI18n();
  function showPage(nextAnchors: ReceiptAnchor[]) {
    setAnchors(nextAnchors);
    filter.current?.focus();
  }

  if (granting)
    return (
      <ConsentGrant
        client={client}
        back={(grantAttempted) => {
          setGranting(false);
          if (grantAttempted) {
            setStatus(undefined);
            setAnchors([]);
          }
        }}
        open={(value) => {
          setGranting(false);
          setStatus(undefined);
          setAnchors([]);
          select(value);
        }}
      />
    );
  return (
    <>
      {id === null && (
        <button type="button" onClick={() => setGranting(true)}>
          {t('consent.newGrant')}
        </button>
      )}
      {id !== null && (
        <button ref={backButton} type="button" disabled={submitting} onClick={() => select(null)}>
          {t('consent.back')}
        </button>
      )}
      {id === null && (
        <label>
          {t('consent.filterStatus')}
          <select
            ref={filter}
            value={status ?? ''}
            onChange={(event) => {
              const selected = event.currentTarget.value;
              setStatus(selected === 'active' || selected === 'withdrawn' ? selected : undefined);
              setAnchors([]);
            }}
          >
            <option value="">{t('consent.allReceipts')}</option>
            <option value="active">{t('consent.activeReceipts')}</option>
            <option value="withdrawn">{t('consent.withdrawnReceipts')}</option>
          </select>
        </label>
      )}
      {id === null && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const value = lookup.current?.value.trim();
            if (!value || value === '.' || value === '..' || /[\u0000-\u001f\u007f]/.test(value)) {
              setInvalidId(true);
              lookup.current?.focus();
              return;
            }
            fromLookup.current = true;
            select(value);
          }}
        >
          <label>
            {t('consent.exactId')}
            <input
              ref={lookup}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={invalidId}
              aria-describedby={invalidId ? 'receipt-lookup-error' : 'receipt-lookup-hint'}
              onChange={() => setInvalidId(false)}
            />
          </label>
          <p id="receipt-lookup-hint">{t('consent.lookupHint')}</p>
          {invalidId && (
            <p id="receipt-lookup-error" role="alert">
              {t('consent.invalidId')}
            </p>
          )}
          <button type="submit">{t('consent.lookup')}</button>
        </form>
      )}
      <ReceiptResults
        key={JSON.stringify([status, cursor, id, revision])}
        client={client}
        setSubmitting={setSubmitting}
        id={id}
        status={status}
        anchors={anchors}
        select={select}
        next={(value) => showPage([...anchors, value])}
      />
      <div className="row">
        {id === null && anchors.length > 1 && (
          <button type="button" onClick={() => showPage([])}>
            {t('consent.newest')}
          </button>
        )}
        {id === null && anchors.length > 0 && (
          <button type="button" onClick={() => showPage(anchors.slice(0, -1))}>
            {t('consent.prev')}
          </button>
        )}
        <button type="button" disabled={submitting} onClick={() => refresh((n) => n + 1)}>
          {t('consent.refresh')}
        </button>
      </div>
    </>
  );
}

type Result =
  | { page: ReceiptList }
  | {
      consent: ConsentRecordView;
      enrollments?: EnrollmentView[] | null;
      activationGrantChanged?: ReturnType<typeof consentGrantChanges>;
      startGrantChanged?: ReturnType<typeof consentGrantChanges>;
      changes?: WithdrawalChanges;
      estimate?: WithdrawalPreview;
    }
  | { withdrawalUnknown: true }
  | { error: unknown };

function ReceiptDates({ receipt }: { receipt: ConsentRecordView }) {
  const { t } = useI18n();
  return (
    <>
      <dt>{t('consent.granted')}</dt>
      <dd>
        <time dateTime={receipt.grantedAt}>{receipt.grantedAt}</time>
      </dd>
      {receipt.revokedAt && (
        <>
          <dt>{t('consent.withdrawnAt')}</dt>
          <dd>
            <time dateTime={receipt.revokedAt}>{receipt.revokedAt}</time>
          </dd>
        </>
      )}
    </>
  );
}

// Only receipt history may omit the linked list. Enrollment operations still
// require the full, validated pair from receiptDetails.
async function readHistoryReceipt(client: ReviewApiClient, id: string) {
  const [consent, enrollments] = await Promise.all([
    client.getReceipt(id),
    client.listReceiptEnrollments(id).catch((error: unknown) => {
      if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) return null;
      throw error;
    }),
  ]);
  return { consent, enrollments };
}

function ReceiptResults({
  client,
  setSubmitting,
  id,
  anchors,
  status,
  select,
  next,
}: {
  client: ReviewApiClient;
  setSubmitting: (busy: boolean) => void;
  id: string | null;
  anchors: ReceiptAnchor[];
  status: ReceiptStatus | undefined;
  select: (value: string) => void;
  next: (value: ReceiptAnchor) => void;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<Result>();
  const restoreEnrollmentFocus = useRef<EnrollmentOperation | null>(null);
  const [completed, setCompleted] = useState<(EnrollmentOperation & EnrollmentConfirmation) | null>(
    null,
  );
  const [operation, setOperation] = useState<EnrollmentOperation | null>(null);
  const [starting, setStarting] = useState(false);
  const [startedId, setStartedId] = useState<string | null>(null);
  const linkedHeading = useRef<HTMLHeadingElement>(null);
  const [warningFilter, setWarningFilter] = useState('off');
  const warningsOnly = warningFilter !== 'off';
  const [statusFilter, setStatusFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [deletionFilter, setDeletionFilter] = useState('all');
  const restoreWithdrawFocus = useRef(false);
  const [withdrawal, setWithdrawal] = useState<'idle' | 'confirm' | 'sending'>('idle');
  // An action owns its prompt, pending write and outcome. Never replace
  // those with a background read or resubmit them when the tab returns.
  const actionOwnsView = useEffectEvent(() =>
    Boolean(
      operation ||
      starting ||
      withdrawal !== 'idle' ||
      completed ||
      startedId ||
      (result && ('withdrawalUnknown' in result || 'estimate' in result)),
    ),
  );
  useEffect(() => {
    let visit = 0;
    let needsRead = true;
    function read(visible: boolean) {
      if (!visible) {
        if (actionOwnsView()) return;
        visit++;
        needsRead = true;
        setResult(undefined);
        return;
      }
      if (!needsRead) return;
      needsRead = false;
      const current = ++visit;
      const request =
        id === null
          ? client.listReceipts(anchors, status).then((page) => ({ page }))
          : readHistoryReceipt(client, id);
      request.then(
        (data) => {
          if (current === visit) setResult(data);
        },
        (error) => {
          if (current === visit) setResult({ error });
        },
      );
    }
    const stop = observePageVisibility(read);
    return () => {
      visit++;
      stop();
    };
  }, [client, anchors, id, status]);

  async function withdraw(selected: ConsentRecordView, preview?: WithdrawalPreview) {
    const receiptId = selected.id;
    if (withdrawal !== 'confirm') return;
    setWithdrawal('sending');
    setSubmitting(true);
    let confirmation: Awaited<ReturnType<ReviewApiClient['withdrawReceipt']>>;
    try {
      confirmation = await client.withdrawReceipt(selected);
    } catch (error) {
      if (error instanceof ApiError && [400, 401, 403, 404].includes(error.status))
        setResult({ error });
      else setResult({ withdrawalUnknown: true });
      return;
    } finally {
      setSubmitting(false);
      setWithdrawal('idle');
    }
    // The service has confirmed withdrawal. Show its receipt even if the second read fails.
    setStatusFilter('all');
    setTypeFilter('all');
    setWarningFilter('off');
    setCompleted(null);
    // Only compare fields the server confirmed for this receipt.
    const estimate = confirmation.changes && preview?.receiptId === receiptId ? preview : undefined;
    setResult({ ...confirmation, estimate });
    const enrollments = await client.listReceiptEnrollments(receiptId).catch(() => null);
    setResult({ ...confirmation, estimate, enrollments });
  }

  if (withdrawal === 'sending') return <p role="status">{t('consent.withdrawing')}</p>;
  if (result && 'withdrawalUnknown' in result)
    return <p role="alert">{t('consent.withdrawalUnknown')}</p>;
  if (!result) return <p role="status">{t('consent.loading')}</p>;
  if ('error' in result) return <p role="alert">{errorMessage(result.error, t)}</p>;
  if ('page' in result) {
    const { consents, nextCursor } = result.page;
    return (
      <>
        {consents.length ? (
          <ul className="review-list">
            {consents.map((receipt) => (
              <li key={receipt.id}>
                <button type="button" onClick={() => select(receipt.id)}>
                  {receipt.id}
                </button>
                <span>
                  {t(receipt.revokedAt === null ? 'consent.active' : 'consent.withdrawn')}
                </span>
                <dl className="receipt-dates">
                  <ReceiptDates receipt={receipt} />
                </dl>
              </li>
            ))}
          </ul>
        ) : anchors.length > 0 ? (
          <p>{t('consent.noOlderReceipts')}</p>
        ) : (
          <p>{t(status ? 'consent.noMatchingReceipts' : 'consent.none')}</p>
        )}
        {nextCursor !== null && (
          <button
            type="button"
            onClick={() =>
              next({
                id: nextCursor,
                grantedAt: consents[consents.length - 1]!.grantedAt,
                ids: consents.map((row) => row.id),
              })
            }
          >
            {t('consent.next')}
          </button>
        )}
      </>
    );
  }
  const { consent, enrollments } = result;
  function showReceiptWarning(item: EnrollmentView) {
    const warning = receiptWarning(item, consent);
    return warning && <strong>{t(warning)}</strong>;
  }
  const withdrawn = consent.revokedAt !== null;
  const remaining = enrollments?.filter((item) => item.status !== 'deleted');
  const filteringStatus = !withdrawn && statusFilter !== 'all';
  const byStatus = filteringStatus
    ? enrollments?.filter((item) => displayedStatus(item) === statusFilter)
    : !withdrawn || deletionFilter === 'all'
      ? enrollments
      : deletionFilter === 'remaining'
        ? remaining
        : enrollments?.filter((item) => item.status === 'deleted');
  const warnings = enrollments?.filter((item) =>
    warningOptions.some(([, , matches]) => matches(item, consent)),
  );
  const selectedWarning = warningOptions.find(([value]) => value === warningFilter);
  const visible = warningsOnly
    ? selectedWarning
      ? warnings?.filter((item) => selectedWarning[2](item, consent))
      : warnings
    : byStatus?.filter((item) => matchesType(item, typeFilter));
  const filteringLinked =
    warningsOnly ||
    typeFilter !== 'all' ||
    filteringStatus ||
    (withdrawn && deletionFilter !== 'all');
  const difference = result.startGrantChanged ?? result.activationGrantChanged;
  if (operation)
    return (
      <EnrollmentAction
        client={client}
        operation={operation}
        cancel={() => {
          restoreEnrollmentFocus.current = operation;
          setOperation(null);
        }}
        complete={async (confirmation) => {
          const { at } = confirmation;
          // Keep the confirmed time on screen if the separate receipt read fails.
          const details = await client.receiptDetails(consent.id).catch(() => null);
          const item = details?.enrollments.find((e) => e.id === operation.id);
          if (!details || !item || !matchesEnrollment(operation, item)) return false;
          if (operation.action === 'activate') {
            if (item.status === 'pending' || item.modality !== operation.modality) return false;
            const activationGrantChanged = consentGrantChanges(details.consent, consent);
            setResult({ ...details, activationGrantChanged });
            setCompleted(
              !activationGrantChanged &&
                item.status === 'active' &&
                !unverifiedStatus(item) &&
                details.consent.revokedAt === null
                ? { ...operation, at }
                : null,
            );
            setOperation(null);
            return true;
          }
          if (
            operation.action === 'delete'
              ? item.status !== 'deleted' || !matchesConfirmedTime(item.deletedAt, at)
              : (item.status !== 'revoked' && item.status !== 'deleted') ||
                !matchesConfirmedTime(item.revokedAt, at)
          )
            return false;
          setResult(details);
          setCompleted({ ...operation, ...confirmation });
          setOperation(null);
          return true;
        }}
        setSubmitting={setSubmitting}
      />
    );
  if (starting)
    return (
      <EnrollmentStart
        client={client}
        consentId={consent.id}
        setSubmitting={setSubmitting}
        cancel={() => setStarting(false)}
        complete={(details, enrollmentId) => {
          const startGrantChanged = consentGrantChanges(details.consent, consent);
          setResult({ ...details, startGrantChanged });
          setStatusFilter('all');
          setTypeFilter('all');
          setWarningFilter('off');
          setStartedId(startGrantChanged ? null : enrollmentId);
          setStarting(false);
        }}
      />
    );
  return (
    <div className="review-detail">
      <h3>{consent.id}</h3>
      <dl>
        <dt>{t('review.status')}</dt>
        <dd>{t(consent.revokedAt === null ? 'consent.active' : 'consent.withdrawn')}</dd>
        <ReceiptDates receipt={consent} />
        <dt>{t('consent.policy')}</dt>
        <dd>{consent.policyVersion}</dd>
        <dt>{t('consent.scopes')}</dt>
        <dd>{consent.scopes.map((scope) => t(`consent.${scope}`)).join(' · ')}</dd>
      </dl>
      {difference && (
        <div role="alert" tabIndex={-1} ref={focusControl}>
          {t(
            result.startGrantChanged
              ? 'consent.startGrantChanged'
              : 'consent.activationGrantChanged',
          )}
          <ul>
            {difference.policy !== null && (
              <li>
                {t('consent.priorPolicy')} · {difference.policy}
              </li>
            )}
            {difference.grantedAt !== null && (
              <li>
                {t('consent.priorGranted')} ·{' '}
                <time dateTime={difference.grantedAt}>{difference.grantedAt}</time>
              </li>
            )}
            {difference.added.length > 0 && (
              <li>
                {t('consent.addedPurposes')} ·{' '}
                {difference.added.map((scope) => t(`consent.${scope}`)).join(' · ')}
              </li>
            )}
            {difference.removed.length > 0 && (
              <li>
                {t('consent.removedPurposes')} ·{' '}
                {difference.removed.map((scope) => t(`consent.${scope}`)).join(' · ')}
              </li>
            )}
          </ul>
        </div>
      )}
      {result.changes && (
        <div role="status" ref={focusControl} tabIndex={-1}>
          <h3>{t('consent.confirmedChanges')}</h3>
          <dl className="withdrawal-impact">
            <dt>{t('consent.revokedCount')}</dt>
            <dd>
              {result.changes.enrollmentsRevoked}
              {result.estimate &&
                result.estimate.enrollments !== result.changes.enrollmentsRevoked && (
                  <small>{t('consent.lastEstimate', { count: result.estimate.enrollments })}</small>
                )}
            </dd>
            <dt>{t('consent.cancelledCount')}</dt>
            <dd>
              {result.changes.conversionsCancelled}
              {result.estimate &&
                result.estimate.conversions !== result.changes.conversionsCancelled && (
                  <small>{t('consent.lastEstimate', { count: result.estimate.conversions })}</small>
                )}
            </dd>
            {result.changes.approvedLessonsHidden !== undefined && (
              <>
                <dt>{t('consent.lessonsHidden')}</dt>
                <dd>
                  {result.changes.approvedLessonsHidden}
                  {result.estimate &&
                    result.estimate.approvedLessons !== result.changes.approvedLessonsHidden && (
                      <small>
                        {t('consent.lastEstimate', { count: result.estimate.approvedLessons })}
                      </small>
                    )}
                </dd>
              </>
            )}
          </dl>
        </div>
      )}
      <h3 ref={linkedHeading} tabIndex={-1}>
        {t('consent.linked')}
      </h3>
      {warnings && (warnings.length > 0 || warningsOnly) && (
        <>
          <label>
            <input
              type="checkbox"
              checked={warningsOnly}
              onChange={(event) => setWarningFilter(event.currentTarget.checked ? 'all' : 'off')}
              aria-describedby="warning-filter-description"
            />
            {t('consent.warningsOnly', { count: warnings.length })}
          </label>
          <p id="warning-filter-description">{t('consent.warningTypes')}</p>
          {warningsOnly && (
            <label>
              {t('consent.warningFilter')}
              <select
                value={warningFilter}
                onChange={(event) => setWarningFilter(event.currentTarget.value)}
                aria-describedby="warning-filter-description"
              >
                <option value="all">{t('consent.warningAll', { count: warnings.length })}</option>
                {warningOptions.map(([value, label, matches]) => (
                  <option key={value} value={value}>
                    {t(label, { count: warnings.filter((item) => matches(item, consent)).length })}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {!withdrawn && enrollments && (enrollments.length > 1 || filteringStatus) && (
        <label>
          {t('consent.statusFilter')}
          <select
            disabled={warningsOnly}
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.currentTarget.value)}
          >
            <option value="all">{t('consent.allLinked', { count: enrollments.length })}</option>
            {statusOptions.map(([status, label]) => (
              <option key={status} value={status}>
                {t(label, {
                  count: enrollments.filter((item) => displayedStatus(item) === status).length,
                })}
              </option>
            ))}
          </select>
        </label>
      )}
      {withdrawn && !!enrollments?.length && remaining && (
        <>
          <p>{t('consent.separateDeletion')}</p>
          <label>
            {t('consent.deletionFilter')}
            <select
              disabled={warningsOnly}
              value={deletionFilter}
              onChange={(event) => setDeletionFilter(event.currentTarget.value)}
            >
              <option value="all">{t('consent.allLinked', { count: enrollments.length })}</option>
              <option value="remaining">
                {t('consent.remainingLinked', { count: remaining.length })}
              </option>
              <option value="deleted">
                {t('consent.deletedLinked', { count: enrollments.length - remaining.length })}
              </option>
            </select>
          </label>
        </>
      )}
      {enrollments && (enrollments.length > 1 || typeFilter !== 'all') && byStatus && (
        <>
          <label>
            {t('consent.typeFilter')}
            <select
              disabled={warningsOnly}
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.currentTarget.value)}
            >
              <option value="all">{t('consent.allTypes', { count: byStatus.length })}</option>
              {typeOptions.map(([type, label]) => (
                <option key={type} value={type}>
                  {t(label, { count: byStatus.filter((item) => matchesType(item, type)).length })}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {enrollments && visible && filteringLinked && (
        <>
          <p aria-live="polite" aria-atomic="true">
            {t('consent.visibleLinked', { shown: visible.length, total: enrollments.length })}
          </p>
          <button
            type="button"
            onClick={() => {
              setWarningFilter('off');
              setStatusFilter('all');
              setTypeFilter('all');
              setDeletionFilter('all');
              linkedHeading.current?.focus();
            }}
          >
            {t('consent.clearLinkedFilters')}
          </button>
        </>
      )}
      {!withdrawn && enrollments && filteringLinked && <p>{t('consent.filterScope')}</p>}
      {completed && (
        <p role="status" className="enrollment-confirmation" ref={focusControl} tabIndex={-1}>
          {t(operationCopy[completed.action].done, {
            id: completed.id,
          })}{' '}
          {completed.at && <time dateTime={completed.at}>{completed.at}</time>}{' '}
          <RemovalCounts confirmation={completed} />
        </p>
      )}
      {startedId && <p role="status">{t('consent.enrollmentReturned', { id: startedId })}</p>}
      {enrollments === undefined ? (
        <p role="status">{t('consent.loading')}</p>
      ) : enrollments === null ? (
        <p role="alert">
          {t(withdrawn ? 'consent.linkedUnavailable' : 'consent.linkedReadFailed')}
        </p>
      ) : warningsOnly && !visible?.length ? (
        <p role="status">{t('consent.noWarnings')}</p>
      ) : visible?.length ? (
        <ul className="review-list">
          {visible.map((item) => (
            <li key={item.id}>
              <span>{item.id}</span>
              {unverifiedStatus(item) ? (
                <>
                  <strong>{t('consent.unverifiedStatus')}</strong>
                  <span>{t('consent.checkRemoval')}</span>
                </>
              ) : (
                <span>{t(`consent.${item.status}`)}</span>
              )}
              <span>{t(enrollmentTypeKey(item.modality))}</span>
              {showReceiptWarning(item)}
              <EnrollmentTime event="created" at={item.createdAt} />
              {(item.status === 'revoked' || item.status === 'deleted') &&
                !(completed?.action === 'revoke' && completed.id === item.id) &&
                !matchesConfirmedTime(item.revokedAt, item.deletedAt ?? null) && (
                  <EnrollmentTime event="revoked" at={item.revokedAt} />
                )}
              {item.status === 'deleted' &&
                item.deletedAt &&
                !(completed?.action === 'delete' && completed.id === item.id) && (
                  <span>
                    {t('consent.enrollmentDeleted')}{' '}
                    <time dateTime={item.deletedAt}>{item.deletedAt}</time>
                  </span>
                )}
              {enrollmentDatesConflict(item) && (
                <strong>{t('consent.enrollmentDateConflict')}</strong>
              )}
              {withdrawal === 'idle' &&
                enrollmentOperations(item, consent)
                  .filter((choice) => !result.startGrantChanged || choice.action !== 'activate')
                  .map((choice) => (
                    <button
                      key={choice.action}
                      type="button"
                      ref={(button) => {
                        if (
                          button &&
                          restoreEnrollmentFocus.current?.id === item.id &&
                          restoreEnrollmentFocus.current.action === choice.action
                        ) {
                          button.focus();
                          restoreEnrollmentFocus.current = null;
                        }
                      }}
                      onClick={() => setOperation(choice)}
                    >
                      {t(operationCopy[choice.action].label, {
                        id: item.id,
                      })}
                    </button>
                  ))}
            </li>
          ))}
        </ul>
      ) : enrollments.length ? (
        <p role="status">
          {t(
            !withdrawn || byStatus?.length
              ? 'consent.noTypeMatch'
              : deletionFilter === 'remaining'
                ? 'consent.noneRemaining'
                : 'consent.noneDeleted',
          )}
        </p>
      ) : (
        <p>{t('consent.noLinked')}</p>
      )}
      {withdrawal === 'idle' &&
        enrollments != null &&
        !result.startGrantChanged &&
        consent.revokedAt === null &&
        consent.scopes.includes('voice_enrollment') &&
        consent.scopes.includes('face_enrollment') && (
          <button type="button" onClick={() => setStarting(true)}>
            {t('consent.startEnrollment')}
          </button>
        )}
      {consent.revokedAt === null &&
        (withdrawal === 'confirm' ? (
          <WithdrawalImpact
            key={consent.id}
            receiptId={consent.id}
            client={client}
            onCancel={() => {
              restoreWithdrawFocus.current = true;
              setWithdrawal('idle');
            }}
            onConfirm={(preview) => withdraw(consent, preview)}
          />
        ) : (
          <button
            type="button"
            ref={(button) => {
              if (button && restoreWithdrawFocus.current) {
                button.focus();
                restoreWithdrawFocus.current = false;
              }
            }}
            onClick={() => setWithdrawal('confirm')}
          >
            {t('consent.withdraw')}
          </button>
        ))}
    </div>
  );
}
