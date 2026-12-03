import { startHttpServer } from '@khat/platform';
import { buildPaymentsService } from './build.js';

async function main(): Promise<void> {
  const service = await buildPaymentsService();
  await startHttpServer({
    app: service.app,
    port: service.env.PORT,
    logger: service.logger,
    serviceName: 'payments',
    shutdown: service.close,
  });
}

main().catch((error: unknown) => {
  console.error('payments service failed to start', error);
  process.exit(1);
});
