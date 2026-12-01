import pino from 'pino';
import type { Logger } from 'pino';

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'password',
  'currentPassword',
  'newPassword',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'privateKey',
  '*.password',
  '*.token',
  '*.authorization',
  '*.providerKey',
  '*.credentials',
];

export interface LoggerOptions {
  serviceName: string;
  level: string;
  nodeEnv: string;
  pretty?: boolean;
}

export function createLogger(options: LoggerOptions): Logger {
  const pretty =
    options.pretty ??
    (options.nodeEnv === 'development' && process.stdout.isTTY === true);
  return pino({
    name: options.serviceName,
    level: options.level,
    base: { service: options.serviceName, env: options.nodeEnv },
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    timestamp: pino.stdTimeFunctions.isoTime,
    ...(pretty
      ? {
          transport: {
            target: 'pino-pretty',
            options: { colorize: true, singleLine: true, translateTime: 'SYS:standard' },
          },
        }
      : {}),
    formatters: {
      level: (label) => ({ level: label }),
    },
  });
}
