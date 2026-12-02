
import { startHttpServer } from '@khat/platform';
import { buildTradingService } from './build.js';

async function main(): Promise<void> {
  const service = await buildTradingService();

  await startHttpServer({
    app: service.app,
    port: service.env.PORT,
    logger: service.logger,
    serviceName: 'trading',
    shutdown: service.close,
  });
}

main().catch((error: unknown) => {
  console.error('trading service failed to start', error);
  process.exit(1);
});
