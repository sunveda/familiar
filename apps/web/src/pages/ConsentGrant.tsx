import { useEffect, useRef, useState } from 'react';
import { ApiError, type ReviewApiClient } from '../api/client';
import {
  consentScopes,
  type ConsentPolicy,
  type ConsentRecordView,
  type ConsentScope,
} from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';

function focusHeading(heading: HTMLHeadingElement | null) {
  heading?.focus();
}

export function ConsentGrant({
  client,
  back,
  open,
}: {
  client: ReviewApiClient;
  back: (grantAttempted: boolean) => void;
  open: (id: string) => void;
}) {
  const { t } = useI18n();
  const [policy, setPolicy] = useState<ConsentPolicy>();
  const [scopes, setScopes] = useState<ConsentScope[]>([]);
  const [affirmed, setAffirmed] = useState(false);
  const [phase, setPhase] = useState<'edit' | 'sending' | 'unknown' | 'refused'>('edit');
  const [error, setError] = useState<{ cause: unknown }>();
  const [receipt, setReceipt] = useState<ConsentRecordView>();
  const key = useRef<string | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    let current = true;
    client.consentPolicy().then(
      (value) => {
        if (current) setPolicy(value);
      },
      (cause) => {
        if (current) setError({ cause });
      },
    );
    return () => {
      current = false;
    };
  }, [client]);

  async function submit() {
    if (
      !policy ||
      !affirmed ||
      !scopes.length ||
      busy.current ||
      (phase !== 'edit' && phase !== 'unknown')
    )
      return;
    busy.current = true;
    setPhase('sending');
    try {
      key.current ??= crypto.randomUUID();
      const record = await client.grantConsent(policy.version, scopes, key.current);
      setReceipt(record);
    } catch (cause) {
      if (
        key.current === null ||
        (cause instanceof ApiError && [400, 401, 403, 404, 409, 413, 415].includes(cause.status))
      ) {
        setError({ cause });
        setPhase('refused');
      } else {
        setPhase('unknown');
      }
    } finally {
      busy.current = false;
    }
  }

  return (
    <section aria-labelledby="grant-title">
      <h3 id="grant-title" tabIndex={-1} ref={focusHeading}>
        {t('consent.newGrant')}
      </h3>
      {receipt ? (
        <>
          <p role="status">
            {t('consent.receiptReturned', { id: receipt.id })} ·{' '}
            {t(receipt.revokedAt === null ? 'consent.active' : 'consent.withdrawn')}
          </p>
          <button type="button" onClick={() => open(receipt.id)}>
            {t('consent.openReceipt')}
          </button>
        </>
      ) : error ? (
        <p role="alert">{errorMessage(error.cause, t)}</p>
      ) : !policy ? (
        <p role="status">{t('consent.loadingPolicy')}</p>
      ) : (
        <>
          <p>
            {t('consent.demoPolicy')} · {t('consent.policy')} <strong>{policy.version}</strong>
          </p>
          <fieldset className="grant-options" disabled={phase !== 'edit'}>
            <legend>{t('consent.chooseScopes')}</legend>
            {consentScopes.map((scope) => (
              <label key={scope}>
                <input
                  type="checkbox"
                  checked={scopes.includes(scope)}
                  onChange={(event) => {
                    setAffirmed(false);
                    setScopes(
                      event.target.checked ? [...scopes, scope] : scopes.filter((s) => s !== scope),
                    );
                  }}
                />
                <span>
                  {t(`consent.${scope}`)}
                  <small lang="en">{policy.scopes[scope]}</small>
                </span>
              </label>
            ))}
            <label>
              <input
                type="checkbox"
                disabled={!scopes.length}
                checked={affirmed}
                onChange={(event) => setAffirmed(event.target.checked)}
              />
              {t('consent.affirm')}
            </label>
          </fieldset>
          {phase === 'unknown' && <p role="alert">{t('consent.grantUnknown')}</p>}
          {phase === 'sending' && <p role="status">{t('consent.grantSending')}</p>}
          <button
            type="button"
            disabled={!scopes.length || !affirmed || phase === 'sending'}
            onClick={submit}
          >
            {t(phase === 'unknown' ? 'consent.retryGrant' : 'consent.sendGrant')}
          </button>
        </>
      )}{' '}
      <button
        type="button"
        disabled={!receipt && phase === 'sending'}
        onClick={() => back(phase !== 'edit')}
      >
        {t('consent.back')}
      </button>
    </section>
  );
}
