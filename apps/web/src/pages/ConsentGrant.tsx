import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError, type ReviewApiClient } from '../api/client';
import {
  consentScopes,
  type ConsentPolicy,
  type ConsentRecordView,
  type ConsentScope,
} from '../api/types';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { observePageVisibility } from './pageVisibility';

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
  const [policyAttempt, setPolicyAttempt] = useState(0);
  const [policy, setPolicy] = useState<ConsentPolicy>();
  const [scopes, setScopes] = useState<ConsentScope[]>([]);
  const [affirmed, setAffirmed] = useState(false);
  const [phase, setPhase] = useState<'edit' | 'sending' | 'unknown' | 'refused'>('edit');
  const [error, setError] = useState<{ cause: unknown }>();
  const [receipt, setReceipt] = useState<ConsentRecordView>();
  const key = useRef<string | null>(null);
  const busy = useRef(false);
  const attempted = useRef(false);
  const canSubmit = useRef(false);
  const [returned, setReturned] = useState(false);

  useLayoutEffect(() => {
    let visit = 0;
    const stop = observePageVisibility((active) => {
      canSubmit.current = active && attempted.current;
      const current = ++visit;
      // A sent grant owns its original wording, purposes and retry key.
      if (attempted.current) return;
      if (!active) {
        setPolicy(undefined);
        setError(undefined);
        setScopes([]);
        setAffirmed(false);
        setReturned(true);
        return;
      }
      client.consentPolicy().then(
        (value) => {
          if (visit !== current) return;
          canSubmit.current = true;
          setPolicy(value);
        },
        (cause) => {
          if (visit === current) setError({ cause });
        },
      );
    });
    return () => {
      visit++;
      canSubmit.current = false;
      stop();
    };
  }, [client, policyAttempt]);

  async function submit() {
    if (
      !canSubmit.current ||
      !policy ||
      !affirmed ||
      !scopes.length ||
      busy.current ||
      (phase !== 'edit' && phase !== 'unknown')
    )
      return;
    attempted.current = true;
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
    <section className="consent-grant" aria-labelledby="grant-title">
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
        <>
          <p role="alert">{errorMessage(error.cause, t)}</p>
          {phase === 'edit' && (
            <button
              type="button"
              onClick={() => {
                setError(undefined);
                setPolicyAttempt((n) => n + 1);
              }}
            >
              {t('consent.retryPolicy')}
            </button>
          )}
        </>
      ) : !policy ? (
        <p role="status">{t('consent.loadingPolicy')}</p>
      ) : (
        <>
          <p>
            {t('consent.demoPolicy')} · {t('consent.policy')} <strong>{policy.version}</strong>
          </p>
          {returned && phase === 'edit' && <p role="status">{t('consent.reviewAgain')}</p>}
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
