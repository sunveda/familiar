import { sameJobIdentity } from '../../../packages/shared/src/review-selection';
import {
  createAuditLog,
  type AuditAppendResult,
  type AuditEvent,
  type AuditLog,
  type ConsentRecord,
  type ConsentRecordId,
  type Enrollment,
  type EnrollmentArtifactStore,
  type EnrollmentId,
  type FamilyId,
  type GuardianId,
  type Job,
  type JobId,
} from '../../../packages/shared/src/index';

import type { GuardianJobView } from './flow';

interface ReviewReceipt {
  reviewedSha256?: string;
  decision: 'approve' | 'reject';
  job: GuardianJobView;
  intendedAudit: AuditEvent;
}

export interface ConversionReceipt {
  sourceSha256?: string;
  jobId: string;
  ingestJobId: string;
  targetEnrollmentId: string;
  status: 'queued';
}

type CleanupAdapter = Pick<EnrollmentArtifactStore, 'delete'>;
type SyntheticStorage = { syntheticSamples: EnrollmentArtifactStore; auditLog: AuditLog };

/**
 * In-memory stub store. Not production persistence.
 * Audit events go through the shared process-lifetime AuditLog.
 */
interface LessonBinding {
  readonly guardianId: GuardianId;
  readonly consentId: ConsentRecordId;
}

export interface ReviewStore {
  readonly artifacts: CleanupAdapter | undefined;
  readonly syntheticSamples: Pick<EnrollmentArtifactStore, 'put'> | undefined;
  suspendFamily(familyId: FamilyId): void;
  isFamilySuspended(familyId: FamilyId): boolean;
  listJobs(familyId: FamilyId): Job[];
  getJob(jobId: JobId): Job | undefined;
  watchPreparation(
    jobId: JobId,
    enrollmentId: EnrollmentId,
    consentId: ConsentRecordId,
  ): {
    signal: AbortSignal;
    release(): void;
  };
  putJob(job: Job): void;
  getEnrollment(id: EnrollmentId): Enrollment | undefined;
  putEnrollment(enrollment: Enrollment): void;
  listGuardianEnrollments(familyId: FamilyId, guardianId: GuardianId): Enrollment[];
  listEnrollmentsByConsent(consentId: ConsentRecordId): Enrollment[];
  getConsent(id: ConsentRecordId): ConsentRecord | undefined;
  listGuardianConsents(familyId: FamilyId, guardianId: GuardianId): ConsentRecord[];
  putConsent(consent: ConsentRecord): void;
  recordIntendedAudit(event: AuditEvent): AuditAppendResult;
  intendedAudits(): readonly AuditEvent[];
  listAuditsByFamily(familyId: FamilyId): AuditEvent[];
  listAuditsByJob(jobId: JobId): AuditEvent[];
  auditLog: AuditLog;
  readonly conversionReceipts: ReadonlyMap<string, ConversionReceipt>;
  queueRetrySeconds(familyId: FamilyId): number;
  recordQueuedLesson(key: string, receipt: ConversionReceipt, job: Job): void;
  queuedBinding(jobId: JobId): LessonBinding | undefined;
  isQueuedLesson(job: Job): boolean;
  reviewReceipts: Map<string, ReviewReceipt>;
}

export interface MemorySeed {
  jobs?: Job[];
  enrollments?: Enrollment[];
  consents?: ConsentRecord[];
}

export function createMemoryStore(
  seed: MemorySeed = {},
  storage?: CleanupAdapter | SyntheticStorage,
  nowMs: () => number = () => performance.now(),
): ReviewStore {
  const demo = storage && 'syntheticSamples' in storage ? storage : undefined;
  const artifacts = storage && 'syntheticSamples' in storage ? storage.syntheticSamples : storage;
  const auditLog = demo?.auditLog ?? createAuditLog();
  const suspended = new Set<FamilyId>();
  const jobs = new Map<JobId, Job>();
  const enrollments = new Map<EnrollmentId, Enrollment>();
  const consents = new Map<ConsentRecordId, ConsentRecord>();
  const recorded: AuditEvent[] = [];
  const conversionReceipts = new Map<string, ConversionReceipt>();
  // Process-local admission history. Keep only successful queue writes,
  // including lessons that have since been cancelled or reviewed.
  const admissions = new Map<FamilyId, number[]>();
  function recent(familyId: FamilyId, now: number) {
    return (admissions.get(familyId) ?? []).filter((at) => at > now - 60_000);
  }
  // Only active attempts are watched. Replacing a record and restoring it
  // cannot make an old attempt eligible again.
  const watches = new Set<{
    jobId: JobId;
    enrollmentId: EnrollmentId;
    consentId: ConsentRecordId;
    controller: AbortController;
  }>();
  function interrupt(field: 'jobId' | 'enrollmentId' | 'consentId', id: string) {
    for (const watch of [...watches]) {
      if (watch[field] === id) watch.controller.abort();
    }
  }
  const originalLessons = new Map<JobId, { job: Job; binding: LessonBinding }>();

  for (const job of seed.jobs ?? []) {
    jobs.set(job.id, job);
  }
  for (const enrollment of seed.enrollments ?? []) {
    enrollments.set(enrollment.id, enrollment);
  }
  for (const consent of seed.consents ?? []) {
    consents.set(consent.id, consent);
  }

  return {
    artifacts,
    syntheticSamples: demo?.syntheticSamples,
    auditLog,
    conversionReceipts,
    suspendFamily(familyId) {
      suspended.add(familyId);
      for (const watch of [...watches]) {
        if (jobs.get(watch.jobId)?.familyId === familyId) watch.controller.abort();
      }
    },
    isFamilySuspended: (familyId) => suspended.has(familyId),
    queueRetrySeconds(familyId) {
      const now = nowMs();
      const times = recent(familyId, now);
      return times.length < 10 ? 0 : Math.ceil((times[0]! + 60_000 - now) / 1000);
    },
    watchPreparation(jobId, enrollmentId, consentId) {
      const watch = { jobId, enrollmentId, consentId, controller: new AbortController() };
      watches.add(watch);
      return { signal: watch.controller.signal, release: () => watches.delete(watch) };
    },
    recordQueuedLesson(key, receipt, job) {
      const profile = enrollments.get(receipt.targetEnrollmentId);
      if (!profile) throw new Error('Missing enrollment for queued lesson');
      jobs.set(job.id, job);
      interrupt('jobId', job.id);
      originalLessons.set(job.id, {
        job: { ...job },
        binding: Object.freeze({
          guardianId: profile.guardianId,
          consentId: profile.consentRecordId,
        }),
      });
      conversionReceipts.set(key, receipt);
      const now = nowMs();
      admissions.set(job.familyId, [...recent(job.familyId, now), now]);
    },
    queuedBinding(jobId) {
      return originalLessons.get(jobId)?.binding;
    },
    isQueuedLesson(job) {
      const original = originalLessons.get(job.id)?.job;
      return job.kind === 'convert' && original !== undefined && sameJobIdentity(original, job);
    },
    reviewReceipts: new Map(),
    listJobs(familyId: FamilyId): Job[] {
      return [...jobs.values()].filter((job) => job.familyId === familyId);
    },
    getJob(jobId: JobId): Job | undefined {
      return jobs.get(jobId);
    },
    putJob(job: Job): void {
      jobs.set(job.id, job);
      interrupt('jobId', job.id);
    },
    getEnrollment(id: EnrollmentId): Enrollment | undefined {
      return enrollments.get(id);
    },
    putEnrollment(enrollment: Enrollment): void {
      enrollments.set(enrollment.id, enrollment);
      interrupt('enrollmentId', enrollment.id);
    },
    listGuardianEnrollments(familyId, guardianId) {
      return [...enrollments.values()].filter(
        (enrollment) => enrollment.familyId === familyId && enrollment.guardianId === guardianId,
      );
    },
    listEnrollmentsByConsent(consentId: ConsentRecordId): Enrollment[] {
      return [...enrollments.values()].filter((e) => e.consentRecordId === consentId);
    },
    getConsent(id: ConsentRecordId): ConsentRecord | undefined {
      return consents.get(id);
    },
    listGuardianConsents(familyId, guardianId) {
      return [...consents.values()].filter(
        (receipt) => receipt.familyId === familyId && receipt.guardianId === guardianId,
      );
    },
    putConsent(consent: ConsentRecord): void {
      consents.set(consent.id, consent);
      interrupt('consentId', consent.id);
    },
    recordIntendedAudit(event: AuditEvent): AuditAppendResult {
      const result = auditLog.append(event);
      if (result.ok) {
        recorded.push(result.event);
      }
      return result;
    },
    intendedAudits(): readonly AuditEvent[] {
      return recorded;
    },
    listAuditsByFamily(familyId: FamilyId): AuditEvent[] {
      return auditLog.listByFamily(familyId);
    },
    listAuditsByJob(jobId: JobId): AuditEvent[] {
      return auditLog.listByJob(jobId);
    },
  };
}
