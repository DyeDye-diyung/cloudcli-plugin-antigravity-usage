import { AntigravityActivityReader } from './activity.js';
import { AntigravityQuotaClient } from './agy-client.js';
import { createUsageServer } from './server-app.js';

const quotaService = new AntigravityQuotaClient();
const activityService = new AntigravityActivityReader();
const server = createUsageServer({ quotaService, activityService });

server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') {
    console.log(JSON.stringify({ ready: true, port: address.port }));
  }
});

function shutdown(): void {
  server.close();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
