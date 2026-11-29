/** Local, process-lifetime guardian review demo. All records are synthetic. */
import { createServer } from 'node:http';
import {
  activateEnrollment,
  createInMemoryArtifactStore,
  type ConsentRecord,
} from '../../../packages/shared/src/index';
import { createRouter } from './index';
import { createMemoryStore } from './store';

const startedAt = new Date().toISOString();
const consent: ConsentRecord = {
  id: 'demo-consent',
  familyId: 'demo-family',
  guardianId: 'demo-guardian',
  grantedAt: startedAt,
  revokedAt: null,
  policyVersion: 'demo-only',
  affirmationMethod: 'explicit_ui',
  scopes: [
    'voice_enrollment',
    'face_enrollment',
    'inference_on_family_content',
    'guardian_preview',
  ],
};
const activated = activateEnrollment(
  {
    id: 'demo-enrollment',
    familyId: consent.familyId,
    guardianId: consent.guardianId,
    consentRecordId: consent.id,
    modality: 'voice_and_face',
    status: 'pending',
    artifactRef: null,
    createdAt: startedAt,
    revokedAt: null,
    deletedAt: null,
  },
  consent,
  startedAt,
);
if (!activated.ok) throw new Error('Synthetic enrollment setup failed');
const artifacts = createInMemoryArtifactStore();
const sample = artifacts.put({
  familyId: consent.familyId,
  enrollmentId: activated.enrollment.id,
  actorGuardianId: consent.guardianId,
  contentType: 'application/octet-stream',
  bytes: Uint8Array.of(1, 2, 3),
  at: startedAt,
});
if (!sample.ok) throw new Error('Synthetic artifact setup failed');
const store = createMemoryStore(
  {
    consents: [consent],
    enrollments: [{ ...activated.enrollment, artifactRef: sample.artifactRef }],
    jobs: [
      {
        id: 'demo-job',
        familyId: 'demo-family',
        requestedByGuardianId: 'demo-guardian',
        kind: 'convert',
        status: 'needs_review',
        targetEnrollmentId: 'demo-enrollment',
        sourceRef: 'library:demo',
        errorCode: null,
        createdAt: startedAt,
        updatedAt: startedAt,
      },
    ],
  },
  artifacts,
);
const server = createServer(createRouter(store));
server.listen(Number(process.env.REVIEW_API_PORT ?? 3000), '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address === 'object') {
    console.log(`Familiar synthetic review demo: http://127.0.0.1:${address.port}`);
  }
});
