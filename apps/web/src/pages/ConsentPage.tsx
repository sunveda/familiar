import { useEffect, useState } from 'react';
import type { ReviewApiClient } from '../api/client';
import type { ConsentPage as ReceiptList } from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';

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
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [id, select] = useState<string | null>(null);
  const [revision, refresh] = useState(0);
  const cursor = cursors[cursors.length - 1] ?? null;
  const { t } = useI18n();
  return (
    <>
      {id !== null && (
        <button type="button" onClick={() => select(null)}>
          {t('consent.back')}
        </button>
      )}
      <ReceiptResults
        key={JSON.stringify([cursor, id, revision])}
        client={client}
        id={id}
        cursor={cursor}
        select={select}
        next={(value) => setCursors([...cursors, value])}
      />
      <div className="row">
        {id === null && cursors.length > 1 && (
          <button type="button" onClick={() => setCursors(cursors.slice(0, -1))}>
            {t('consent.prev')}
          </button>
        )}
        <button type="button" onClick={() => refresh((n) => n + 1)}>
          {t('consent.refresh')}
        </button>
      </div>
    </>
  );
}

type Result =
  | { page: ReceiptList }
  | Awaited<ReturnType<ReviewApiClient['receiptDetails']>>
  | { error: unknown };

function ReceiptResults({
  client,
  id,
  cursor,
  select,
  next,
}: {
  client: ReviewApiClient;
  id: string | null;
  cursor: string | null;
  select: (value: string) => void;
  next: (value: string) => void;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    let current = true;
    const read =
      id === null
        ? client.listReceipts(cursor).then((page) => ({ page }))
        : client.receiptDetails(id);
    read.then(
      (data) => {
        if (current) setResult(data);
      },
      (error) => {
        if (current) setResult({ error });
      },
    );
    return () => {
      current = false;
    };
  }, [client, cursor, id]);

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
                <time dateTime={receipt.grantedAt}>{receipt.grantedAt}</time>
              </li>
            ))}
          </ul>
        ) : (
          <p>{t('consent.none')}</p>
        )}
        {nextCursor !== null && (
          <button type="button" onClick={() => next(nextCursor)}>
            {t('consent.next')}
          </button>
        )}
      </>
    );
  }
  const { consent, enrollments } = result;
  return (
    <div className="review-detail">
      <h3>{consent.id}</h3>
      <dl>
        <dt>{t('review.status')}</dt>
        <dd>{t(consent.revokedAt === null ? 'consent.active' : 'consent.withdrawn')}</dd>
        <dt>{t('consent.granted')}</dt>
        <dd>
          <time dateTime={consent.grantedAt}>{consent.grantedAt}</time>
        </dd>
        {consent.revokedAt && (
          <>
            <dt>{t('consent.withdrawnAt')}</dt>
            <dd>
              <time dateTime={consent.revokedAt}>{consent.revokedAt}</time>
            </dd>
          </>
        )}
        <dt>{t('consent.policy')}</dt>
        <dd>{consent.policyVersion}</dd>
        <dt>{t('consent.scopes')}</dt>
        <dd>{consent.scopes.map((scope) => t(`consent.${scope}`)).join(' · ')}</dd>
      </dl>
      <h3>{t('consent.linked')}</h3>
      {enrollments.length ? (
        <ul className="review-list">
          {enrollments.map((item) => (
            <li key={item.id}>
              <span>{item.id}</span>
              <span>{t(`consent.${item.status}`)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p>{t('consent.noLinked')}</p>
      )}
    </div>
  );
}
