import { createContext } from 'react';
import type { ApprovedLesson } from './api/types';
import type { IngestJob } from './api/ingest';
import type { RecordedPosition } from '../../../packages/shared/src/recorded-position';

export interface CatalogAnchor {
  cursor: string;
  after: RecordedPosition;
  jobIds: ReadonlySet<string>;
}

export type CatalogSearch = {
  query: string;
  from: string;
  through: string;
  repeatedOnly: boolean;
  requireTwoMatches?: boolean;
  mostMatchesFirst?: boolean;
  multipleUtcDates?: boolean;
  minimumUtcDates?: number;
  groupBySource?: 'all' | 'newest' | 'oldest';
  expandedFrom?: {
    groupBySource: 'newest' | 'oldest';
    exactSource: string;
    from?: string;
    through?: string;
    requireTwoMatches?: boolean;
  } | null;
  exactSource?: string;
  compareApproval?: ApprovedLesson | null;
  compareWith?: ApprovedLesson | null;
};

export interface SourceAnchor {
  cursor: string;
  jobIds: ReadonlySet<string>;
}

export type SourceRegistrant = 'all' | 'mine' | 'others';

export interface SourceSearch {
  query: string;
  exactReference: boolean;
  repeatedOnly: boolean;
  registrant: SourceRegistrant;
  status: IngestJob['status'] | '';
  anchors: SourceAnchor[];
  sourceKey?: string;
}

export type ReviewSelection =
  | {
      id: string;
      from: 'sources';
      sourceRef: string;
      targetEnrollmentId: string;
      requestedByGuardianId: string;
      sourceKey: string;
      sourceAnchors: SourceAnchor[];
      sourceQuery?: string;
      previousSearch?: SourceSearch;
      resumeCheckedReference?: boolean;
      exactReference?: boolean;
      repeatedOnly?: boolean;
      registrant?: SourceRegistrant;
      sourceStatus?: IngestJob['status'] | '';
    }
  | {
      id: string;
      from: 'approved';
      sourceRef: string;
      approvedAt: string;
      catalogAnchors: CatalogAnchor[];
      catalogSearch?: CatalogSearch;
    };

export type ReviewQueue =
  | 'pending'
  | 'queued'
  | 'cancelOnly'
  | 'stopped'
  | 'failed'
  | 'cancelled'
  | 'decided'
  | 'absent'
  | 'rejected';

/** Selection stays in the current guardian session. Its origin determines the review controls. */
export const ReviewNavigation = createContext<{
  initialJob: ReviewSelection | null;
  initialQueue: ReviewQueue;
  showPendingSources: boolean;
  openPendingSources: () => void;
  repeatedApprovals?: boolean;
  openList: (list: ReviewQueue | 'approved' | 'repeated') => void;
  openJob: (selection: ReviewSelection) => void;
  backToApproved: () => void;
  backToSources: () => void;
} | null>(null);
