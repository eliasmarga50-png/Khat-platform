import { startHttpServer } from '@khat/platform';
import { buildListingsService } from './build.js';

async function main(): Promise<void> {
  const service = await buildListingsService();
  await startHttpServer({
    app: service.app,
    port: service.env.PORT,
    logger: service.logger,
    serviceName: 'listings',
    shutdown: service.close,
  });
}

main().catch((error: unknown) => {
  console.error('listings service failed to start', error);
  process.exit(1);
});
