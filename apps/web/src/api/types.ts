/**
 * Wire types for the review-api contract (docs/api-contracts.md).
 * Kept local so the web bundle never pulls in Node-only code from packages/shared.
 * The server stays authoritative: the consent gate is never evaluated here.
 */
export const jobKinds = ['ingest', 'convert', 'review'] as const;
export type JobKind = (typeof jobKinds)[number];
export const jobStatuses = [
  'queued',
  'staged',
  'running',
  'needs_review',
  'approved',
  'rejected',
  'failed',
  'cancelled',
] as const;
export type JobStatus = (typeof jobStatuses)[number];

export interface GuardianJobView {
  id: string;
  familyId: string;
  requestedByGuardianId: string;
  kind: JobKind;
  status: JobStatus;
  targetEnrollmentId: string | null;
  sourceRef: string | null;
  createdAt: string;
  updatedAt: string;
  errorCode: string | null;
  previewReady: boolean;
  media: 'not_served';
  decisionAuditId?: string;
  catalogStatus?: 'listed' | 'not_listed';
  canPrepareDemoReview?: true;
  requesterCancelOnly?: true;
  approvalSuspended?: true;
}

export interface ApprovedLesson {
  jobId: string;
  sourceRef: string;
  approvedAt: string;
}

export interface ApprovedLessonPage {
  lessons: ApprovedLesson[];
  nextCursor: string | null;
}

export const jobActivityKinds = [
  'convert_queued',
  'convert_refused',
  'convert_cancelled',
  'review_approved',
  'review_rejected',
  'lesson_hidden',
] as const;

export interface JobActivityEvent {
  id: string;
  kind: (typeof jobActivityKinds)[number];
  at: string;
}

export interface AuditEventLike {
  id: string;
  familyId: string;
  actorGuardianId: string | null;
  kind: string;
  at: string;
  subjectRef: string | null;
  metadata: Record<string, string | number | boolean | null>;
}

export type EnrollmentStatus = 'pending' | 'active' | 'revoked' | 'deleted';
export type EnrollmentModality = 'voice' | 'face' | 'voice_and_face';

export interface EnrollmentView {
  id: string;
  modality: EnrollmentModality;
  status: EnrollmentStatus;
  createdAt: string;
  revokedAt: string | null;
  deletedAt: string | null;
}

export interface KidProfileView {
  id: string;
  familyId: string;
  displayName: string;
  managedByGuardianId: string;
}

export const consentScopes = [
  'voice_enrollment',
  'face_enrollment',
  'inference_on_family_content',
  'guardian_preview',
] as const;
export type ConsentScope = (typeof consentScopes)[number];

export interface ConsentPolicy {
  synthetic: true;
  version: string;
  scopes: Record<ConsentScope, string>;
}

export interface ConsentRecordView {
  id: string;
  familyId: string;
  guardianId: string;
  policyVersion: string;
  grantedAt: string;
  revokedAt: string | null;
  affirmationMethod: 'explicit_ui';
  scopes: ConsentScope[];
}

export type ReceiptStatus = 'active' | 'withdrawn';

export interface ConsentPage {
  consents: ConsentRecordView[];
  nextCursor: string | null;
}

export interface AuthSettings {
  familyId: string;
  guardianId: string;
}

export interface ClientSettings extends AuthSettings {
  baseUrl: string;
}
