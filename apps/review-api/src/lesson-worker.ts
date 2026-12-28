import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { ConsentRecord, Enrollment, Job } from '../../../packages/shared/src/index';

type Stage = 'voice' | 'face';
export type LessonWorker = (
  job: Job,
  enrollment: Enrollment,
  consent: ConsentRecord,
  allow: (stage: Stage) => boolean,
) => Promise<boolean>;

// Compiled in apps/review-api/{dist,dist-test}/apps/review-api/src.
// One job per process. The child never receives lesson URLs or artifact references.
const script = resolve(__dirname, '../../../../../convert/src/review_worker.py');

export const runLessonWorker: LessonWorker = async (job, enrollment, consent, allow) => {
  const input =
    JSON.stringify({
      jobId: job.id,
      familyId: job.familyId,
      requesterId: job.requestedByGuardianId,
      targetId: job.targetEnrollmentId,
      enrollment: {
        id: enrollment.id,
        familyId: enrollment.familyId,
        guardianId: enrollment.guardianId,
        consentRecordId: enrollment.consentRecordId,
        status: enrollment.status,
        revokedAt: enrollment.revokedAt,
        deletedAt: enrollment.deletedAt,
      },
      consent: {
        id: consent.id,
        familyId: consent.familyId,
        guardianId: consent.guardianId,
        scopes: consent.scopes,
        affirmationMethod: consent.affirmationMethod,
        revokedAt: consent.revokedAt,
      },
    }) + '\n';
  if (Buffer.byteLength(input) > 65536) return false;
  return new Promise<boolean>((finish) => {
    const child = spawn('python3', ['-I', '-B', script], {
      env: { PATH: process.env.PATH },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const stages: Stage[] = ['voice', 'face'];
    let pending = '';
    let failed = false;
    const stop = () => {
      failed = true;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(stop, 5000);
    child.once('error', stop);
    child.stdin.on('error', stop);
    child.stdout.on('error', stop);
    child.once('close', (code) => {
      clearTimeout(timer);
      finish(!failed && code === 0 && stages.length === 0 && pending === '');
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (failed) return;
      const expected = stages[0];
      pending += chunk;
      if (!expected || !(expected + '\n').startsWith(pending)) return stop();
      if (!pending.endsWith('\n')) return;
      try {
        if (!allow(expected)) return stop();
        pending = '';
        stages.shift();
        child.stdin.write('allow\n');
      } catch {
        stop();
      }
    });
    child.stdin.write(input);
  });
};
