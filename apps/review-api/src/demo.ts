/** Local, process-lifetime guardian review demo. All records are synthetic. */
import { createServer } from 'node:http';
import { createRouter } from './index';
import { createMemoryStore } from './store';

const startedAt = new Date().toISOString();
const store = createMemoryStore({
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
