import { createContext } from 'react';

export interface ReviewSelection {
  id: string;
  from: 'sources' | 'approved';
}

/** Selection stays in the current guardian session. Its origin determines the review controls. */
export const ReviewNavigation = createContext<{
  initialJob: ReviewSelection | null;
  openJob: (id: string, from: ReviewSelection['from']) => void;
  backToApproved: () => void;
} | null>(null);
