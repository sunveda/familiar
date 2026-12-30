import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { useSettings } from '../settings-context';
import { observePageVisibility } from './pageVisibility';

type Snapshot = {
  results: Map<string, 'receiptFound' | 'receiptMissing'>;
  state: 'running' | 'stopped' | 'done';
};

// This is a read-only snapshot. Only opening a single verified receipt
// through SourcesPage can consume the corresponding retry key.
export function useReceiptChecks() {
  const { ingest, pendingRegistrations } = useSettings();
  const visible = useRef(false);
  const run = useRef<object | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();

  function clear() {
    run.current = null;
    setSnapshot(undefined);
  }

  useLayoutEffect(() => {
    const stop = observePageVisibility((active) => {
      visible.current = active;
      if (!active) clear();
    });
    return () => {
      visible.current = false;
      run.current = null;
      stop();
    };
  }, []);

  async function check(references: string[]) {
    if (run.current || !visible.current || !references.length) return;
    const request = {};
    run.current = request;
    const results: Snapshot['results'] = new Map();
    setSnapshot({ state: 'running', results: new Map() });
    for (const ref of references) {
      if (run.current !== request) return;
      const key = pendingRegistrations.get(ref);
      if (!key) {
        clear();
        return;
      }
      let found = true;
      try {
        await ingest.findRegistration(ref, key);
      } catch (error) {
        if (run.current !== request) return;
        if (!(
          error instanceof ApiError &&
          error.status === 404 &&
          error.code === 'registration_not_found'
        )) {
          run.current = null;
          setSnapshot({ state: 'stopped', results });
          return;
        }
        found = false;
      }
      if (run.current !== request) return;
      if (pendingRegistrations.get(ref) !== key) {
        clear();
        return;
      }
      results.set(ref, found ? 'receiptFound' : 'receiptMissing');
      if (results.size < references.length)
        setSnapshot({ state: 'running', results: new Map(results) });
    }
    run.current = null;
    setSnapshot({ state: 'done', results });
  }
  return { snapshot, check, clear };
}
