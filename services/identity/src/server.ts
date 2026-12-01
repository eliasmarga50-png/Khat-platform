import { buildIdentityService } from './build.js';
import { startHttpServer } from '@khat/platform';

async function main(): Promise<void> {
  const service = await buildIdentityService();
  if (service.env.NODE_ENV === 'production' && !service.env.NOTIFICATIONS_SERVICE_URL) {
    service.logger.warn(
      'NOTIFICATIONS_SERVICE_URL is unset; password-reset delivery will not leave the identity service',
    );
  }
  await startHttpServer({
    app: service.app,
    port: service.env.PORT,
    logger: service.logger,
    serviceName: 'identity',
    shutdown: service.close,
  });
}

main().catch((error: unknown) => {
  console.error('identity service failed to start', error);
  process.exit(1);
});
