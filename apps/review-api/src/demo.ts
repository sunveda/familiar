/** Local, process-lifetime guardian review demo. All records are synthetic. */
import { createDemoHistory } from './demo-history';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import {
  createInMemoryArtifactStore,
  type ConsentRecord,
} from '../../../packages/shared/src/index';
import { activateSyntheticEnrollment } from './synthetic-activation';
import { localIngestLookup } from './queue-staged-source';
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
const { auditLog, close } = createDemoHistory(process.env.FAMILIAR_DEMO_HISTORY);
const artifacts = createInMemoryArtifactStore({ auditLog });
const store = createMemoryStore(
  {
    consents: [consent],
    enrollments: [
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
  },
  { syntheticSamples: artifacts, auditLog },
);
const activated = activateSyntheticEnrollment(
  store,
  'demo-enrollment',
  {
    familyId: consent.familyId,
    guardianId: consent.guardianId,
    mode: 'stub',
  },
  startedAt,
);
if (activated.status !== 200) throw new Error('Synthetic enrollment setup failed');
const server = createServer(
  createRouter(store, localIngestLookup(process.env.FAMILIAR_INGEST_PORT)),
);
// Local operator exercise only. Never accept this command through the stub HTTP identity.
if (process.argv.includes('--operator')) {
  const commands = createInterface({ input: process.stdin, terminal: false });
  commands.on('line', (line) => {
    if (line !== 'suspend demo-family') return;
    store.suspendFamily(consent.familyId);
    console.log('Demo family suspended until restart.');
  });
  server.once('close', () => commands.close());
}
server.once('close', close);
server.listen(Number(process.env.REVIEW_API_PORT ?? 3000), '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address === 'object') {
    console.log(`Familiar synthetic review demo: http://127.0.0.1:${address.port}`);
  }
});
