import { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from './i18n';
import type { Locale } from './i18n/messages';
import { pages } from './pages/registry';
import type { ClientSettings } from './api/types';
import { ReviewNavigation, type ReviewQueue, type ReviewSelection } from './review-navigation';
import { useSettings } from './settings-context';

export function App() {
  const { t, locale, setLocale } = useI18n();
  const { settings } = useSettings();
  const [{ pageId, job, queue, pendingFor, repeatedFor }, navigate] = useState<{
    pageId: string;
    queue?: ReviewQueue;
    pendingFor?: ClientSettings;
    repeatedFor?: ClientSettings;
    job?: ReviewSelection & { settings: ClientSettings };
  }>({ pageId: pages[0]?.id ?? 'home' });
  const page = pages.find((p) => p.id === pageId) ?? pages[0];

  const main = useRef<HTMLElement>(null);
  const previousPage = useRef(pageId);
  useLayoutEffect(() => {
    if (previousPage.current !== pageId) {
      previousPage.current = pageId;
      main.current?.focus();
    }
  }, [pageId]);

  return (
    <>
      <a className="skip" href="#main">
        {t('app.skipToContent')}
      </a>
      <div className="banner" role="note">
        {t('app.stubBanner')}
      </div>
      <header className="bar">
        <h1>{t('app.title')}</h1>
        <nav aria-label={t('nav.label')}>
          <ul>
            {pages.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  aria-current={p.id === pageId ? 'page' : undefined}
                  onClick={() => navigate({ pageId: p.id })}
                >
                  {t(p.labelKey)}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <label className="lang">
          {t('lang.label')}
          <select value={locale} onChange={(e) => setLocale(e.target.value as Locale)}>
            <option value="en">English</option>
            <option value="ja">日本語</option>
          </select>
        </label>
      </header>
      <main id="main" ref={main} tabIndex={-1} aria-label={page && t(page.labelKey)}>
        <ReviewNavigation.Provider
          value={{
            initialJob: job?.settings === settings ? job : null,
            initialQueue: queue ?? 'pending',
            showPendingSources: pendingFor === settings,
            openPendingSources: () => navigate({ pageId: 'sources', pendingFor: settings }),
            repeatedApprovals: repeatedFor === settings,
            openList: (list) =>
              navigate(
                list === 'repeated'
                  ? { pageId: 'approved', repeatedFor: settings }
                  : list === 'approved'
                    ? { pageId: 'approved' }
                    : { pageId: 'review', queue: list },
              ),
            openJob: (selection) => navigate({ pageId: 'review', job: { ...selection, settings } }),
            backToSources: () => navigate({ pageId: 'sources', job }),
            backToApproved: () => navigate({ pageId: 'approved', job }),
          }}
        >
          {page?.render()}
        </ReviewNavigation.Provider>
      </main>
    </>
  );
}
