/** Local, process-lifetime guardian review demo. All records are synthetic. */
import { createServer } from 'node:http';
import { createRouter } from './index';
import { createMemoryStore } from './store';

const startedAt = new Date().toISOString();
const store = createMemoryStore({
  consents: [
    {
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
    },
  ],
  enrollments: [
    {
      id: 'demo-enrollment',
      familyId: 'demo-family',
      guardianId: 'demo-guardian',
      consentRecordId: 'demo-consent',
      modality: 'voice_and_face',
      status: 'active',
      artifactRef: {
        storageKey: 'opaque:demo',
        contentType: 'application/octet-stream',
        createdAt: startedAt,
      },
      createdAt: startedAt,
      revokedAt: null,
      deletedAt: null,
    },
  ],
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
});
const server = createServer(createRouter(store));
server.listen(Number(process.env.REVIEW_API_PORT ?? 3000), '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address === 'object') {
    console.log(`Familiar synthetic review demo: http://127.0.0.1:${address.port}`);
  }
});
