import type { ReactNode } from 'react';
import type { MessageKey } from '../i18n/messages';
import { ApprovedLessonsPage } from './ApprovedLessonsPage';
import { ConsentPage } from './ConsentPage';
import { HomePage } from './HomePage';
import { ReviewPage } from './ReviewPage';
import { SourcesPage } from './SourcesPage';
import { SettingsPage } from './SettingsPage';

export interface PageDef {
  id: string;
  labelKey: MessageKey;
  render: () => ReactNode;
}

/** Add pages here; the shell builds navigation from this list. */
export const pages: PageDef[] = [
  { id: 'home', labelKey: 'nav.home', render: () => <HomePage /> },
  { id: 'consent', labelKey: 'nav.consent', render: () => <ConsentPage /> },
  { id: 'sources', labelKey: 'nav.sources', render: () => <SourcesPage /> },
  { id: 'review', labelKey: 'nav.review', render: () => <ReviewPage /> },
  { id: 'approved', labelKey: 'nav.approved', render: () => <ApprovedLessonsPage /> },
  { id: 'settings', labelKey: 'nav.settings', render: () => <SettingsPage /> },
];
