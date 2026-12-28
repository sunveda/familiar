import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createAuditLog, type AuditLog } from '../../../packages/shared/src/index';

// Optional local diagnostics for synthetic runs. Never reconstruct state from disk.
export function createDemoHistory(setting: string | undefined, home = homedir()) {
  const memory = createAuditLog();
  let descriptor: number | undefined;
  let sequence = 0;

  if (setting !== undefined && setting !== '0') {
    if (setting !== '1') throw new Error('FAMILIAR_DEMO_HISTORY must be 0 or 1');
    try {
      const dir = join(home, '.familiar-demo-history');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const info = lstatSync(dir);
      if (
        !info.isDirectory() ||
        !process.getuid ||
        info.uid !== process.getuid() ||
        (info.mode & 0o077) !== 0
      )
        throw new Error();
      descriptor = openSync(join(dir, randomUUID() + '.jsonl'), 'ax', 0o600);
    } catch {
      throw new Error(
        'Cannot open a private Familiar demo history. Check directory ownership and permissions.',
      );
    }
  }

  function close() {
    if (descriptor === undefined) return;
    const fd = descriptor;
    descriptor = undefined;
    try {
      closeSync(fd);
    } catch {
      console.warn('Familiar demo history may be incomplete.');
    }
  }

  const auditLog: AuditLog = {
    ...memory,
    append(event) {
      const result = memory.append(event);
      if (result.ok && descriptor !== undefined) {
        // The kind has passed the shared allowlist. No request fields, even event.at.
        const row = {
          sequence: ++sequence,
          recordedAt: new Date().toISOString(),
          kind: result.event.kind,
        };
        try {
          writeFileSync(descriptor, JSON.stringify(row) + '\n');
          fsyncSync(descriptor);
        } catch {
          // A failed diagnostic must never interrupt withdrawal or sample cleanup.
          close();
          console.warn(
            'Familiar demo history stopped after a write error. This run is incomplete.',
          );
        }
      }
      return result;
    },
  };
  return { auditLog, close };
}
