import { Router } from 'express';
import cookieParser from 'cookie-parser';
import type { Logger } from 'pino';
import type { BaseEnv, ServiceClient } from '@khat/platform';
import type { IdentityEnv } from './config.js';
import type { IdentityDb } from './db.js';
import { createAuthRouter } from './routes/auth.js';
import { createInternalRouter } from './routes/internal.js';
import { createLicensesRouter } from './routes/licenses.js';
import type { Runtime } from './routes/shared.js';
import { createStationsRouter } from './routes/stations.js';
import { createUsersRouter } from './routes/users.js';

export interface IdentityRouterDeps {
  env: BaseEnv & IdentityEnv;
  logger: Logger;
  db: IdentityDb;
  notifications?: ServiceClient;
}

export function createIdentityRouter(deps: IdentityRouterDeps): Router {
  const runtime: Runtime = {
    env: deps.env,
    logger: deps.logger,
    db: deps.db,
    connection: deps.db.connection,
    models: deps.db.models,
    ...(deps.notifications ? { notifications: deps.notifications } : {}),
  };
  const router = Router();
  router.use(cookieParser());
  router.use('/api/v1', (_req, res, next) => {
    res.setHeader('cache-control', 'no-store');
    next();
  });

  router.use(createAuthRouter(runtime));
  router.use(createUsersRouter(runtime));
  router.use(createStationsRouter(runtime));
  router.use(createLicensesRouter(runtime));
  router.use(createInternalRouter(runtime));

  return router;
}
