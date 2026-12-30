import { useContext, useRef, useState, type FormEvent } from 'react';
import { ReviewNavigation } from '../review-navigation';
import { useI18n } from '../i18n';
import { useSettings } from '../settings-context';
import { errorMessage } from '../errors';

export function SettingsPage() {
  const { t } = useI18n();
  const { settings, update, client, pendingRegistrations } = useSettings();
  const navigation = useContext(ReviewNavigation);
  const [saveFailed, setSaveFailed] = useState(false);
  const checks = useRef(0);
  const [form, setForm] = useState(settings);
  const [status, setStatus] = useState<string>('');

  const next = {
    baseUrl: form.baseUrl.trim(),
    familyId: form.familyId.trim(),
    guardianId: form.guardianId.trim(),
  };
  const changesSession =
    next.baseUrl !== settings.baseUrl ||
    next.familyId !== settings.familyId ||
    next.guardianId !== settings.guardianId;
  const losesKeys = changesSession && pendingRegistrations.size > 0;

  function onSave(e: FormEvent) {
    e.preventDefault();
    checks.current++;
    setStatus('');
    try {
      update(next);
    } catch {
      // A failed write must not switch guardians or discard unresolved keys.
      setSaveFailed(true);
      return;
    }
    setForm(next);
    setSaveFailed(false);
    setStatus(t('settings.saved'));
  }

  async function onCheck() {
    const request = ++checks.current;
    try {
      // Health is public on the server; the client still needs ids set, so save first.
      await client.health();
      if (checks.current === request) setStatus(t('settings.healthOk'));
    } catch (e) {
      if (checks.current === request)
        setStatus(`${t('settings.healthFail')} ${errorMessage(e, t)}`);
    }
  }

  return (
    <section aria-labelledby="settings-h">
      <h2 id="settings-h">{t('settings.heading')}</h2>
      <p className="warn">{t('settings.warning')}</p>
      <form
        onSubmit={onSave}
        onChange={() => {
          checks.current++;
          setStatus('');
        }}
      >
        <label>
          {t('settings.baseUrl')}
          <input
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            autoComplete="off"
          />
        </label>
        <label>
          {t('settings.familyId')}
          <input
            value={form.familyId}
            onChange={(e) => setForm({ ...form, familyId: e.target.value })}
            autoComplete="off"
          />
        </label>
        <label>
          {t('settings.guardianId')}
          <input
            value={form.guardianId}
            onChange={(e) => setForm({ ...form, guardianId: e.target.value })}
            autoComplete="off"
          />
        </label>
        {losesKeys && (
          <>
            <p id="settings-key-warning" role="alert" className="warn">
              {t('settings.pendingLoss', { count: pendingRegistrations.size })}
            </p>
            {navigation && (
              <button type="button" onClick={navigation.openPendingSources}>
                {t('home.pendingSources', { count: pendingRegistrations.size })}
              </button>
            )}
          </>
        )}
        {saveFailed && (
          <p role="alert" className="warn">
            {t('settings.notSaved')}
          </p>
        )}
        <div className="row">
          <button type="submit" aria-describedby={losesKeys ? 'settings-key-warning' : undefined}>
            {t('settings.save')}
          </button>
          <button type="button" onClick={onCheck}>
            {t('settings.check')}
          </button>
        </div>
      </form>
      <p role="status" aria-live="polite">
        {status}
      </p>
    </section>
  );
}
