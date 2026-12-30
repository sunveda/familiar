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
  // Hold the exact ordered requests in memory only while checking or interrupted.
  const batch = useRef<{ ref: string; key: string }[]>([]);
  const [snapshot, setSnapshot] = useState<Snapshot>();

  function clear() {
    run.current = null;
    batch.current = [];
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
      batch.current = [];
      stop();
    };
  }, []);

  async function check(references: string[], mode: 'start' | 'resume' = 'start') {
    if (run.current || !visible.current || !references.length) return;
    if (mode === 'resume') {
      if (snapshot?.state !== 'stopped') return;
      if (
        batch.current.length !== references.length ||
        batch.current.some(
          ({ ref, key }, i) => references[i] !== ref || pendingRegistrations.get(ref) !== key,
        )
      ) {
        clear();
        return;
      }
    } else {
      batch.current = references.map((ref) => ({ ref, key: pendingRegistrations.get(ref) ?? '' }));
    }
    const request = {};
    run.current = request;
    const results: Snapshot['results'] = new Map(mode === 'resume' ? snapshot?.results : undefined);
    setSnapshot({ state: 'running', results: new Map(results) });
    for (const { ref, key } of batch.current.slice(results.size)) {
      if (run.current !== request) return;
      if (!key || pendingRegistrations.get(ref) !== key) {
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
    batch.current = [];
    setSnapshot({ state: 'done', results });
  }
  return { snapshot, check, clear };
}
