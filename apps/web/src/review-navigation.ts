import { createContext } from 'react';
import type { IngestJob } from './api/ingest';
import type { RecordedPosition } from '../../../packages/shared/src/recorded-position';

export interface CatalogAnchor {
  cursor: string;
  after: RecordedPosition;
  jobIds: ReadonlySet<string>;
}

export type ReviewSelection =
  | {
      id: string;
      from: 'sources';
      sourceKey: string;
      sourceAnchors: string[];
      sourceStatus?: IngestJob['status'] | '';
    }
  | { id: string; from: 'approved'; catalogAnchors: CatalogAnchor[]; catalogSearch?: string };

/** Selection stays in the current guardian session. Its origin determines the review controls. */
export const ReviewNavigation = createContext<{
  initialJob: ReviewSelection | null;
  initialQueue: 'queued' | 'pending';
  openList: (list: 'queued' | 'pending' | 'approved') => void;
  openJob: (selection: ReviewSelection) => void;
  backToApproved: () => void;
  backToSources: () => void;
} | null>(null);
