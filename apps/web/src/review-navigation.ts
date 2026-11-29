import { createContext } from 'react';

/** A receipt can open its job in the Review page in the current app session. */
export const ReviewNavigation = createContext<{
  initialJobId: string | null;
  openJob: (id: string) => void;
} | null>(null);
