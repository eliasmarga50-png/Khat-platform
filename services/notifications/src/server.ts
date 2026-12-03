import { startHttpServer } from '@khat/platform';
import { buildNotificationsService } from './build.js';

async function main(): Promise<void> {
  const service = await buildNotificationsService();
  await startHttpServer({
    app: service.app,
    port: service.env.PORT,
    logger: service.logger,
    serviceName: 'notifications',
    shutdown: service.close,
  });
}

main().catch((error: unknown) => {
  console.error('notifications service failed to start', error);
  process.exit(1);
});
