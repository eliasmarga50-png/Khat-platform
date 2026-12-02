import type { Server } from 'node:http';
import type { Express } from 'express';
import type { Logger } from 'pino';

export interface StartServerOptions {
  app: Express;
  port: number;
  logger: Logger;
  serviceName: string;
  shutdown: () => Promise<void>;
  requestTimeoutMs?: number;
}

export async function startHttpServer(options: StartServerOptions): Promise<Server> {
  const server = options.app.listen(options.port, () => {
    options.logger.info(
      { port: options.port, service: options.serviceName },
      'HTTP server listening',
    );
  });
  server.requestTimeout = options.requestTimeoutMs ?? 30_000;
  server.headersTimeout = 35_000;
  server.keepAliveTimeout = 5_000;

  let shuttingDown = false;
  const close = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    options.logger.info({ signal }, 'graceful shutdown started');
    const force = setTimeout(() => {
      options.logger.error('graceful shutdown timed out');
      process.exit(1);
    }, 20_000);
    force.unref();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      setTimeout(() => resolve(), 10_000).unref();
    });
    try {
      await options.shutdown();
      options.logger.info('graceful shutdown complete');
      clearTimeout(force);
      process.exit(0);
    } catch (error) {
      options.logger.error({ err: error }, 'graceful shutdown failed');
      clearTimeout(force);
      process.exit(1);
    }
  };

  process.once('SIGTERM', () => void close('SIGTERM'));
  process.once('SIGINT', () => void close('SIGINT'));
  process.once('unhandledRejection', (reason) => {
    options.logger.error({ err: reason }, 'unhandled rejection');
  });
  process.once('uncaughtException', (error) => {
    options.logger.fatal({ err: error }, 'uncaught exception');
    void close('uncaughtException');
  });
  return server;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
