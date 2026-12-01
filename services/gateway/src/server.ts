import { startHttpServer } from '@khat/platform';
import { buildGatewayService } from './build.js';

async function main(): Promise<void> {
  const gateway = await buildGatewayService();
  await startHttpServer({
    app: gateway.app,
    port: gateway.env.PORT,
    logger: gateway.logger,
    serviceName: 'gateway',
    shutdown: gateway.close,
    requestTimeoutMs: gateway.env.PROXY_TIMEOUT_MS + 5000,
  });
}

main().catch((error: unknown) => {
  console.error('gateway failed to start', error);
  process.exit(1);
});
