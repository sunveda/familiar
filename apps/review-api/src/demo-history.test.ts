import fs from 'node:fs';
import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createAuditEvent } from '../../../packages/shared/src/index';
import { createDemoHistory } from './demo-history';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'familiar-history-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { home, dir: join(home, '.familiar-demo-history') };
}
const event = createAuditEvent({
  kind: 'review_approved',
  familyId: 'private-family',
  actorGuardianId: 'private-guardian',
  at: 'private-time',
  subjectRef: 'private-job',
  metadata: { label: 'private-text' },
});

test('default and explicit off keep accepted events in memory alone', (t) => {
  const { home } = fixture(t);
  for (const value of [undefined, '0']) {
    const run = createDemoHistory(value, home);
    assert.equal(run.auditLog.append(event).ok, true);
    assert.deepEqual(run.auditLog.listByJob('private-job'), [event]);
    run.close();
  }
  assert.deepEqual(readdirSync(home), []);
  assert.throws(() => createDemoHistory('yes', home), /must be 0 or 1/);
});

test('each run writes a private ordered history of accepted kinds only, without replay', (t) => {
  const { home, dir } = fixture(t);
  const first = createDemoHistory('1', home);
  t.after(first.close);
  const log = first.auditLog;
  assert.equal(log.append(event).ok, true);
  assert.equal(log.append({ ...event, metadata: { secret: 'private' } }).ok, false);
  assert.equal(log.append({ ...event, kind: 'private' as typeof event.kind }).ok, false);
  assert.equal(log.append({ ...event, kind: 'consent_revoked' }).ok, true);
  const file = join(dir, readdirSync(dir)[0]!);
  assert.equal(statSync(dir).mode & 0o077, 0);
  assert.equal(statSync(file).mode & 0o077, 0);
  const contents = readFileSync(file, 'utf8');
  assert.doesNotMatch(contents, /private/);
  const rows = contents
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    rows.map(({ recordedAt, ...rest }) => {
      assert.equal(new Date(recordedAt).toISOString(), recordedAt);
      return rest;
    }),
    [
      { sequence: 1, kind: 'review_approved' },
      { sequence: 2, kind: 'consent_revoked' },
    ],
  );
  first.close();
  const next = createDemoHistory('1', home);
  t.after(next.close);
  assert.deepEqual(next.auditLog.listByFamily(event.familyId), []);
  assert.equal(next.auditLog.append(event).ok, true);
  assert.equal(readdirSync(dir).length, 2);
  assert.equal(readFileSync(file, 'utf8'), contents);
});

test('rejects a shared directory or symlink before writing and omits its path', (t) => {
  const { home, dir } = fixture(t);
  mkdirSync(dir);
  chmodSync(dir, 0o750);
  const denied = {
    message:
      'Cannot open a private Familiar demo history. Check directory ownership and permissions.',
  };
  assert.throws(() => createDemoHistory('1', home), denied);
  assert.deepEqual(readdirSync(dir), []);
  rmSync(dir, { recursive: true });
  symlinkSync(home, dir);
  assert.throws(() => createDemoHistory('1', home), denied);
  assert.equal(readdirSync(home).length, 1);
});

test('a disk fault disables the diagnostic once and preserves the in-memory audit', (t) => {
  const { home } = fixture(t);
  const run = createDemoHistory('1', home);
  t.after(run.close);
  const sync = t.mock.method(fs, 'fsyncSync', () => {
    throw new Error('private details');
  });
  const warning = t.mock.method(console, 'warn', () => {});
  for (const kind of ['consent_revoked', 'enrollment_deleted'] as const)
    assert.equal(run.auditLog.append({ ...event, kind }).ok, true);
  assert.equal(sync.mock.callCount(), 1);
  assert.equal(warning.mock.callCount(), 1);
  assert.deepEqual(warning.mock.calls[0]?.arguments, [
    'Familiar demo history stopped after a write error. This run is incomplete.',
  ]);
  assert.equal(run.auditLog.listByFamily(event.familyId).length, 2);
});
