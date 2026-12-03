import { createContext } from 'react';

export type ReviewSelection =
  { id: string; from: 'sources' } | { id: string; from: 'approved'; catalogAnchors: string[] };

/** Selection stays in the current guardian session. Its origin determines the review controls. */
export const ReviewNavigation = createContext<{
  initialJob: ReviewSelection | null;
  openJob: (selection: ReviewSelection) => void;
  backToApproved: () => void;
} | null>(null);
