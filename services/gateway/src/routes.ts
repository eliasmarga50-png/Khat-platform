import { Router, type NextFunction, type Request, type Response } from 'express';
import { createProxyMiddleware, fixRequestBody } from 'http-proxy-middleware';
import type { IncomingMessage } from 'node:http';
import type { Logger } from 'pino';
import { z, type ZodTypeAny } from 'zod';
import {
  Routes,
  changePasswordSchema,
  createNegotiationSchema,
  createOfferSchema,
  createRepresentativeSchema,
  createSupplySchema,
  declineNegotiationSchema,
  forgotPasswordSchema,
  initiateOrderPaymentSchema,
  licenseReviewSchema,
  licenseSubmitSchema,
  offerQuerySchema,
  orderActionSchema,
  orderQuerySchema,
  orderReadySchema,
  paginationQuerySchema,
  paymentQuerySchema,
  proposeTermsSchema,
  refundRequestSchema,
  registerSchema,
  resetPasswordSchema,
  signInSchema,
  stationAssignmentSchema,
  stationInputSchema,
  stationUpdateSchema,
  supplyQuerySchema,
  updateNotificationPreferencesSchema,
  updateOfferSchema,
  updateProfileSchema,
  updateSupplySchema,
  userListQuerySchema,
  userStatusUpdateSchema,
  acceptTermsSchema,
  exporterVerificationStatusSchema,
  negotiationQuerySchema,
  notificationQuerySchema,
  type Role,
} from '@khat/contracts';
import {
  AppError,
  ErrorCode,
  authenticate,
  getCorrelationId,
  requireRoles,
  signInternalHeaders,
  validate,
} from '@khat/platform';
import type { BaseEnv } from '@khat/platform';
import type { GatewayEnv } from './config.js';

export type ServiceName = 'identity' | 'listings' | 'trading' | 'payments' | 'notifications';

interface GatewayRequest extends Request {
  gatewayService?: ServiceName;
}

interface RateLimiterLike {
  (req: Request, res: Response, next: NextFunction): void;
}

export interface GatewayRouteDeps {
  env: BaseEnv & GatewayEnv;
  logger: Logger;
  limiters: {
    auth: RateLimiterLike;
    write: RateLimiterLike;
    webhook: RateLimiterLike;
  };
}

interface RouteDefinition {
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;
  service: ServiceName;
  roles?: Role[];
  public?: boolean;
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
  limiter?: 'auth' | 'write' | 'webhook';
  skipSigning?: boolean;
}

const idParams = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) });
const photoIdParams = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i),
  photoId: z.string().regex(/^[a-f\d]{24}$/i),
});

function route(definition: RouteDefinition): RouteDefinition {
  return definition;
}

const routes: RouteDefinition[] = [
  // Public authentication and session lifecycle
  route({
    method: 'post',
    path: `/api/v1${Routes.auth.register}`,
    service: 'identity',
    public: true,
    body: registerSchema,
    limiter: 'auth',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.auth.signIn}`,
    service: 'identity',
    public: true,
    body: signInSchema,
    limiter: 'auth',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.auth.refresh}`,
    service: 'identity',
    public: true,
    limiter: 'auth',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.auth.signOut}`,
    service: 'identity',
    public: true,
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.auth.forgotPassword}`,
    service: 'identity',
    public: true,
    body: forgotPasswordSchema,
    limiter: 'auth',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.auth.resetPassword}`,
    service: 'identity',
    public: true,
    body: resetPasswordSchema,
    limiter: 'auth',
  }),
  route({ method: 'get', path: `/api/v1${Routes.auth.sessions}`, service: 'identity' }),
  route({
    method: 'delete',
    path: `/api/v1${Routes.auth.sessions}`,
    service: 'identity',
    limiter: 'write',
  }),
  route({
    method: 'delete',
    path: `/api/v1${Routes.auth.revokeSession(':id')}`,
    service: 'identity',
    params: idParams,
    limiter: 'write',
  }),

  // Profile and users
  route({ method: 'get', path: `/api/v1${Routes.users.me}`, service: 'identity' }),
  route({
    method: 'patch',
    path: `/api/v1${Routes.users.me}`,
    service: 'identity',
    body: updateProfileSchema,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.users.changePassword}`,
    service: 'identity',
    body: changePasswordSchema,
    limiter: 'auth',
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.users.adminList}`,
    service: 'identity',
    roles: ['ADMIN'],
    query: userListQuerySchema,
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.users.adminDetail(':id')}`,
    service: 'identity',
    roles: ['ADMIN'],
    params: idParams,
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.users.adminAudit(':id')}`,
    service: 'identity',
    roles: ['ADMIN'],
    params: idParams,
    query: paginationQuerySchema,
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.users.adminCreateRepresentative}`,
    service: 'identity',
    roles: ['ADMIN'],
    body: createRepresentativeSchema,
    limiter: 'write',
  }),
  route({
    method: 'patch',
    path: `/api/v1${Routes.users.adminStatus(':id')}`,
    service: 'identity',
    roles: ['ADMIN'],
    body: userStatusUpdateSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'patch',
    path: `/api/v1${Routes.users.adminStations(':id')}`,
    service: 'identity',
    roles: ['ADMIN'],
    body: stationAssignmentSchema,
    params: idParams,
    limiter: 'write',
  }),

  // Stations and licenses
  route({ method: 'get', path: `/api/v1${Routes.stations.list}`, service: 'identity' }),
  route({
    method: 'post',
    path: `/api/v1${Routes.stations.adminCreate}`,
    service: 'identity',
    roles: ['ADMIN'],
    body: stationInputSchema,
    limiter: 'write',
  }),
  route({
    method: 'patch',
    path: `/api/v1${Routes.stations.adminUpdate(':id')}`,
    service: 'identity',
    roles: ['ADMIN'],
    body: stationUpdateSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.licenses.submit}`,
    service: 'identity',
    roles: ['EXPORTER'],
    body: licenseSubmitSchema,
    limiter: 'write',
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.licenses.mine}`,
    service: 'identity',
    roles: ['EXPORTER'],
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.licenses.adminList}`,
    service: 'identity',
    roles: ['ADMIN'],
    query: paginationQuerySchema.extend({ status: exporterVerificationStatusSchema.optional() }),
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.licenses.adminAudit(':id')}`,
    service: 'identity',
    roles: ['ADMIN'],
    params: idParams,
    query: paginationQuerySchema,
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.licenses.adminReview(':id')}`,
    service: 'identity',
    roles: ['ADMIN'],
    body: licenseReviewSchema,
    params: idParams,
    limiter: 'write',
  }),

  // Farmer supply listings
  route({
    method: 'get',
    path: `/api/v1${Routes.supplies.list}`,
    service: 'listings',
    roles: ['FARMER_REP', 'EXPORTER', 'ADMIN'],
    query: supplyQuerySchema,
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.supplies.create}`,
    service: 'listings',
    roles: ['FARMER_REP'],
    body: createSupplySchema,
    limiter: 'write',
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.supplies.expiring}`,
    service: 'listings',
    roles: ['FARMER_REP', 'ADMIN'],
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.supplies.detail(':id')}`,
    service: 'listings',
    roles: ['FARMER_REP', 'EXPORTER', 'ADMIN'],
    params: idParams,
  }),
  route({
    method: 'patch',
    path: `/api/v1${Routes.supplies.update(':id')}`,
    service: 'listings',
    roles: ['FARMER_REP'],
    body: updateSupplySchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.supplies.publish(':id')}`,
    service: 'listings',
    roles: ['FARMER_REP'],
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.supplies.suspend(':id')}`,
    service: 'listings',
    roles: ['FARMER_REP', 'ADMIN'],
    body: orderActionSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.supplies.close(':id')}`,
    service: 'listings',
    roles: ['FARMER_REP'],
    body: orderActionSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.supplies.withdraw(':id')}`,
    service: 'listings',
    roles: ['FARMER_REP'],
    body: orderActionSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.supplies.photos(':id')}`,
    service: 'listings',
    roles: ['FARMER_REP'],
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'delete',
    path: `/api/v1${Routes.supplies.deletePhoto(':id', ':photoId')}`,
    service: 'listings',
    roles: ['FARMER_REP'],
    params: photoIdParams,
    limiter: 'write',
  }),

  // Exporter offers & purchased inventory
  route({
    method: 'get',
    path: `/api/v1${Routes.offers.list}`,
    service: 'listings',
    roles: ['EXPORTER', 'BUYER', 'ADMIN'],
    query: offerQuerySchema,
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.offers.inventory}`,
    service: 'listings',
    roles: ['EXPORTER'],
    query: paginationQuerySchema,
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.offers.create}`,
    service: 'listings',
    roles: ['EXPORTER'],
    body: createOfferSchema,
    limiter: 'write',
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.offers.detail(':id')}`,
    service: 'listings',
    roles: ['EXPORTER', 'BUYER', 'ADMIN'],
    params: idParams,
  }),
  route({
    method: 'patch',
    path: `/api/v1${Routes.offers.update(':id')}`,
    service: 'listings',
    roles: ['EXPORTER'],
    body: updateOfferSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.offers.publish(':id')}`,
    service: 'listings',
    roles: ['EXPORTER'],
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.offers.suspend(':id')}`,
    service: 'listings',
    roles: ['EXPORTER', 'ADMIN'],
    body: orderActionSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.offers.close(':id')}`,
    service: 'listings',
    roles: ['EXPORTER'],
    body: orderActionSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.offers.withdraw(':id')}`,
    service: 'listings',
    roles: ['EXPORTER'],
    body: orderActionSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.offers.photos(':id')}`,
    service: 'listings',
    roles: ['EXPORTER'],
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'delete',
    path: `/api/v1${Routes.offers.deletePhoto(':id', ':photoId')}`,
    service: 'listings',
    roles: ['EXPORTER'],
    params: photoIdParams,
    limiter: 'write',
  }),

  // Negotiations and orders
  route({
    method: 'get',
    path: `/api/v1${Routes.negotiations.list}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN'],
    query: negotiationQuerySchema,
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.negotiations.create}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER'],
    body: createNegotiationSchema,
    limiter: 'write',
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.negotiations.detail(':id')}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN'],
    params: idParams,
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.negotiations.propose(':id')}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER'],
    body: proposeTermsSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.negotiations.accept(':id')}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER'],
    body: acceptTermsSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.negotiations.decline(':id')}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER'],
    body: declineNegotiationSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.negotiations.withdraw(':id')}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER'],
    body: orderActionSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.orders.list}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN'],
    query: orderQuerySchema,
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.orders.detail(':id')}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN'],
    params: idParams,
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.orders.ready(':id')}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER'],
    body: orderReadySchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.orders.complete(':id')}`,
    service: 'trading',
    roles: ['EXPORTER', 'BUYER'],
    body: orderActionSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.orders.cancel(':id')}`,
    service: 'trading',
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER'],
    body: orderActionSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.orders.paymentIntent(':id')}`,
    service: 'trading',
    roles: ['EXPORTER', 'BUYER'],
    body: initiateOrderPaymentSchema,
    params: idParams,
    limiter: 'write',
  }),

  // Payments
  route({ method: 'get', path: `/api/v1${Routes.payments.config}`, service: 'payments' }),
  route({
    method: 'get',
    path: `/api/v1${Routes.payments.list}`,
    service: 'payments',
    query: paymentQuerySchema,
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.payments.detail(':id')}`,
    service: 'payments',
    params: idParams,
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.payments.refresh(':id')}`,
    service: 'payments',
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.payments.refund(':id')}`,
    service: 'payments',
    roles: ['ADMIN'],
    body: refundRequestSchema,
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.payments.webhook(':provider')}`,
    service: 'payments',
    public: true,
    limiter: 'webhook',
    skipSigning: true,
  }),

  // Notifications
  route({
    method: 'get',
    path: `/api/v1${Routes.notifications.list}`,
    service: 'notifications',
    query: notificationQuerySchema,
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.notifications.read(':id')}`,
    service: 'notifications',
    params: idParams,
    limiter: 'write',
  }),
  route({
    method: 'post',
    path: `/api/v1${Routes.notifications.readAll}`,
    service: 'notifications',
    limiter: 'write',
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.notifications.preferences}`,
    service: 'notifications',
  }),
  route({
    method: 'patch',
    path: `/api/v1${Routes.notifications.preferences}`,
    service: 'notifications',
    body: updateNotificationPreferencesSchema,
    limiter: 'write',
  }),
  route({
    method: 'get',
    path: `/api/v1${Routes.notifications.deliveries(':id')}`,
    service: 'notifications',
    params: idParams,
  }),

  // Public, immutable media read
  route({ method: 'get', path: '/api/v1/media/:key', service: 'listings', public: true }),
];

export function createGatewayRouter(deps: GatewayRouteDeps): Router {
  const router = Router();
  const auth = authenticate({
    publicKey: deps.env.JWT_PUBLIC_KEY,
    issuer: deps.env.JWT_ISSUER,
    audience: deps.env.JWT_AUDIENCE,
    accessTtlSeconds: deps.env.JWT_ACCESS_TTL_SECONDS,
  });
  const serviceTargets: Record<ServiceName, string> = {
    identity: deps.env.IDENTITY_SERVICE_URL,
    listings: deps.env.LISTINGS_SERVICE_URL,
    trading: deps.env.TRADING_SERVICE_URL,
    payments: deps.env.PAYMENTS_SERVICE_URL,
    notifications: deps.env.NOTIFICATIONS_SERVICE_URL,
  };

  router.use('/api/v1', (req, _res, next) => {
    for (const header of Object.keys(req.headers)) {
      if (
        header.toLowerCase().startsWith('x-internal-') ||
        header.toLowerCase() === 'x-user-id' ||
        header.toLowerCase() === 'x-user-role' ||
        header.toLowerCase() === 'x-user-stations'
      ) {
        delete req.headers[header];
      }
    }
    next();
  });

  for (const definition of routes) {
    const chain: Array<(req: Request, res: Response, next: NextFunction) => void> = [];
    if (!definition.public) {
      chain.push(auth);
      if (definition.roles && definition.roles.length > 0) {
        chain.push(requireRoles(...definition.roles));
      }
    }
    if (definition.limiter) {
      chain.push(deps.limiters[definition.limiter]);
    }
    if (definition.body || definition.query || definition.params) {
      chain.push(
        validate({
          ...(definition.body ? { body: definition.body } : {}),
          ...(definition.query ? { query: definition.query } : {}),
          ...(definition.params ? { params: definition.params } : {}),
        }),
      );
    }
    chain.push((req: GatewayRequest, res, next) => {
      req.gatewayService = definition.service;
      res.locals.gatewayService = definition.service;
      if (!definition.skipSigning) {
        const headers = signInternalHeaders({
          method: req.method,
          path: req.originalUrl.split('?')[0] ?? req.path,
          service: 'gateway',
          secret: deps.env.INTERNAL_HMAC_SECRET,
          ...(req.auth ? { userId: req.auth.sub } : {}),
          ...(req.auth ? { role: req.auth.role } : {}),
          ...(req.auth ? { stationIds: req.auth.stationIds } : {}),
          correlationId: getCorrelationId(),
        });
        Object.assign(req.headers, headers);
      }
      next();
    });
    router[definition.method](definition.path, ...chain);
  }

  router.use('/api/v1', (req: GatewayRequest, res: Response, next: NextFunction) => {
    if (!req.gatewayService) return next(AppError.notFound('Unknown API route'));
    next();
  });

  const proxy = createProxyMiddleware({
    target: deps.env.IDENTITY_SERVICE_URL,
    changeOrigin: false,
    xfwd: true,
    timeout: deps.env.PROXY_TIMEOUT_MS,
    proxyTimeout: deps.env.PROXY_TIMEOUT_MS,
    pathFilter: (pathname) => pathname.startsWith('/api/v1/'),
    router: (req: IncomingMessage) => {
      const service = (req as GatewayRequest).gatewayService;
      return service ? serviceTargets[service] : deps.env.IDENTITY_SERVICE_URL;
    },
    on: {
      proxyReq: (proxyReq, req) => {
        const incoming = req as Request;
        if (Buffer.isBuffer(incoming.body)) {
          proxyReq.setHeader('content-length', String(incoming.body.length));
          proxyReq.write(incoming.body);
          proxyReq.end();
        } else if (incoming.body !== undefined) {
          fixRequestBody(proxyReq, req);
        }
      },
      error: (error, _req, res) => {
        deps.logger.error({ err: error, code: 'PROXY_ERROR' }, 'upstream proxy failed');
        if ('headersSent' in res && !res.headersSent && 'statusCode' in res) {
          res.statusCode = 503;
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              error: {
                code: ErrorCode.DEPENDENCY_UNAVAILABLE,
                message: 'Service temporarily unavailable',
                correlationId: getCorrelationId(),
                retryable: true,
              },
            }),
          );
        }
      },
    },
  });
  router.use(proxy);
  return router;
}
