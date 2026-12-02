import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import cookieParser from 'cookie-parser';
import mongoose, { type ClientSession } from 'mongoose';
import { z } from 'zod';
import type { Logger } from 'pino';
import {
  Routes,
  createRepresentativeSchema,
  exporterVerificationStatusSchema,
  forgotPasswordSchema,
  licenseReviewSchema,
  licenseSubmitSchema,
  objectIdSchema,
  paginationQuerySchema,
  registerSchema,
  resetPasswordSchema,
  signInSchema,
  stationAssignmentSchema,
  stationInputSchema,
  stationUpdateSchema,
  updateProfileSchema,
  userListQuerySchema,
  userStatusUpdateSchema,
  changePasswordSchema,
} from '@khat/contracts';
import {
  AppError,
  ErrorCode,
  appendAudit,
  asyncHandler,
  authenticate,
  enqueueOutboxEvent,
  escapeRegex,
  generateOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  pageMeta,
  requireInternal,
  requireRoles,
  skipFor,
  validate,
  validatedBody,
  verifyPassword,
  withTransaction,
  type BaseEnv,
  type ServiceClient,
} from '@khat/platform';
import type { IdentityEnv } from './config.js';
import type { IdentityDb } from './db.js';
import { identityEvent } from './events.js';
import type { ExporterLicenseDocument, UserDocument } from './models.js';
import {
  clearRefreshCookie,
  createSession,
  issueAccessToken,
  revokeAllSessions,
  revokeFamily,
  setRefreshCookie,
  tokenConfig,
  type AuthRuntime,
} from './security.js';
import { licenseView, stationView, userView, effectiveVerificationStatus } from './views.js';

const idParams = z.object({ id: objectIdSchema });

export interface IdentityRouterDeps {
  env: BaseEnv & IdentityEnv;
  logger: Logger;
  db: IdentityDb;
  notifications?: ServiceClient;
}

type Runtime = AuthRuntime & { db: IdentityDb; notifications?: ServiceClient };

const dummyHashPromise = hashPassword(`dummy-${randomUUID()}-not-a-login`);

async function audit(
  runtime: Runtime,
  input: {
    actorId: string | null;
    actorType?: 'USER' | 'SYSTEM' | 'SERVICE';
    action: string;
    resourceType: string;
    resourceId: string;
    before?: unknown;
    after?: unknown;
    reason?: string | null;
  },
  session: ClientSession | null,
): Promise<void> {
  await appendAudit(
    runtime.db.audit,
    {
      actorId: input.actorId,
      actorType: input.actorType ?? 'USER',
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      before: input.before,
      after: input.after,
      reason: input.reason ?? null,
    },
    session,
  );
}

function sessionOptions(session: ClientSession | null): { session?: ClientSession } {
  return session ? { session } : {};
}

async function hydrateUser(runtime: Runtime, user: UserDocument) {
  const stations = await runtime.db.models.Station.find({
    _id: { $in: user.stationIds },
  }).lean();
  return userView(user, stations as never[]);
}

async function authResponse(runtime: Runtime, user: UserDocument, sessionId: string) {
  const access = issueAccessToken(runtime, user, sessionId);
  return {
    accessToken: access.token,
    tokenType: 'Bearer' as const,
    expiresInSeconds: access.expiresInSeconds,
    user: await hydrateUser(runtime, user),
  };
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
  const auth = authenticate(tokenConfig(runtime.env));
  const adminOnly = requireRoles('ADMIN');
  const refreshCookieName = runtime.env.REFRESH_COOKIE_NAME;

  router.use(cookieParser());
  router.use('/api/v1', (_req, _res, next) => {
    _res.setHeader('cache-control', 'no-store');
    next();
  });

  router.post(
    `${'/api/v1'}${Routes.auth.register}`,
    validate({ body: registerSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, registerSchema);
      const passwordHash = await hashPassword(body.password);
      let created: UserDocument | null = null;
      try {
        await withTransaction(
          runtime.db.connection,
          runtime.db.transactionsEnabled,
          async (session) => {
            const [user] = await runtime.db.models.User.create(
              [
                {
                  email: body.email,
                  passwordHash,
                  fullName: body.fullName,
                  phone: body.phone ?? null,
                  role: body.role,
                  status: 'ACTIVE',
                  stationIds: [],
                  exporterVerificationStatus: 'NOT_SUBMITTED',
                  passwordChangedAt: new Date(),
                },
              ],
              sessionOptions(session),
            );
            created = user as UserDocument;
            if (!created) throw AppError.internal('User creation failed');
            const event = identityEvent(
              'identity.user.registered',
              'User',
              created._id.toString(),
              { userId: created._id.toString(), role: created.role },
              req.header('x-correlation-id') ?? 'registration',
            );
            await enqueueOutboxEvent(runtime.db.outbox, event, session);
            await audit(
              runtime,
              {
                actorId: created._id.toString(),
                action: 'USER_REGISTERED',
                resourceType: 'User',
                resourceId: created._id.toString(),
                after: { role: created.role, email: created.email },
              },
              session,
            );
          },
        );
      } catch (error) {
        if ((error as { code?: number }).code === 11000) {
          throw AppError.conflict('An account with this email already exists');
        }
        throw error;
      }
      const user = created as UserDocument | null;
      if (!user) throw AppError.internal();
      const { refreshToken, sessionId } = await createSession(runtime, user, req);
      setRefreshCookie(res, runtime, refreshToken);
      res.status(201).json(await authResponse(runtime, user, sessionId));
    }),
  );

  router.post(
    `${'/api/v1'}${Routes.auth.signIn}`,
    validate({ body: signInSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, signInSchema);
      const user = await runtime.db.models.User.findOne({ email: body.email }).select(
        '+passwordHash',
      );
      if (!user) {
        await verifyPassword(body.password, await dummyHashPromise);
        throw AppError.unauthenticated('Invalid email or password');
      }
      if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
        throw AppError.unauthenticated('Invalid email or password');
      }
      const valid = await verifyPassword(body.password, user.passwordHash);
      if (!valid) {
        const attempts = user.failedLoginAttempts + 1;
        await runtime.db.models.User.updateOne(
          { _id: user._id },
          {
            $set: {
              failedLoginAttempts: attempts,
              lockedUntil:
                attempts >= runtime.env.MAX_LOGIN_ATTEMPTS
                  ? new Date(Date.now() + runtime.env.LOGIN_LOCK_MINUTES * 60_000)
                  : null,
            },
          },
        );
        throw AppError.unauthenticated('Invalid email or password');
      }
      if (user.status !== 'ACTIVE') {
        throw new AppError(403, ErrorCode.FORBIDDEN, 'Account is not active');
      }
      await runtime.db.models.User.updateOne(
        { _id: user._id },
        { $set: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date() } },
      );
      const { refreshToken, sessionId } = await createSession(runtime, user, req);
      setRefreshCookie(res, runtime, refreshToken);
      res.status(200).json(await authResponse(runtime, user, sessionId));
    }),
  );

  router.post(
    `/api/v1${Routes.auth.refresh}`,
    asyncHandler(async (req, res) => {
      const raw = req.cookies?.[refreshCookieName] as string | undefined;
      if (!raw) throw AppError.unauthenticated('Refresh session required');
      const tokenHash = hashOpaqueToken(raw);
      const session = await runtime.db.models.RefreshSession.findOne({ tokenHash });
      if (!session) {
        clearRefreshCookie(res, runtime);
        throw AppError.unauthenticated('Refresh session is invalid');
      }
      if (session.revokedAt) {
        await revokeFamily(runtime, session.familyId);
        clearRefreshCookie(res, runtime);
        runtime.logger.warn({ userId: session.userId.toString() }, 'refresh token reuse detected');
        throw AppError.unauthenticated('Refresh session is invalid');
      }
      if (
        session.expiresAt.getTime() <= Date.now() ||
        session.familyExpiresAt.getTime() <= Date.now()
      ) {
        clearRefreshCookie(res, runtime);
        throw AppError.unauthenticated('Refresh session has expired');
      }
      const user = await runtime.db.models.User.findById(session.userId);
      if (!user || user.status !== 'ACTIVE') {
        clearRefreshCookie(res, runtime);
        throw AppError.unauthenticated('Account is not active');
      }
      const newRaw = generateOpaqueToken();
      const newHash = hashOpaqueToken(newRaw);
      const newExpiresAt = new Date(
        Math.min(
          Date.now() + runtime.env.REFRESH_TOKEN_TTL_DAYS * 24 * 3600 * 1000,
          session.familyExpiresAt.getTime(),
        ),
      );
      let newSessionId: string | null = null;
      await withTransaction(runtime.db.connection, runtime.db.transactionsEnabled, async (tx) => {
        const rotated = await runtime.db.models.RefreshSession.findOneAndUpdate(
          { _id: session._id, revokedAt: null },
          { $set: { revokedAt: new Date(), replacedByHash: newHash, lastUsedAt: new Date() } },
          { new: true, ...(tx ? { session: tx } : {}) },
        );
        if (!rotated) {
          await revokeFamily(runtime, session.familyId);
          throw AppError.unauthenticated('Refresh session is invalid');
        }
        const [created] = await runtime.db.models.RefreshSession.create(
          [
            {
              userId: user._id,
              tokenHash: newHash,
              familyId: session.familyId,
              familyExpiresAt: session.familyExpiresAt,
              expiresAt: newExpiresAt,
              lastUsedAt: new Date(),
              ipHash: session.ipHash,
              userAgent: req.header('user-agent')?.slice(0, 300) ?? null,
            },
          ],
          sessionOptions(tx),
        );
        newSessionId = created?._id.toString() ?? null;
      });
      if (!newSessionId) throw AppError.internal('Refresh rotation failed');
      setRefreshCookie(res, runtime, newRaw);
      const access = issueAccessToken(runtime, user, newSessionId);
      res.status(200).json({
        accessToken: access.token,
        tokenType: 'Bearer',
        expiresInSeconds: access.expiresInSeconds,
        user: await hydrateUser(runtime, user),
      });
    }),
  );

  router.post(
    `/api/v1${Routes.auth.signOut}`,
    asyncHandler(async (req, res) => {
      const raw = req.cookies?.[refreshCookieName] as string | undefined;
      if (raw) {
        await runtime.db.models.RefreshSession.updateOne(
          { tokenHash: hashOpaqueToken(raw), revokedAt: null },
          { $set: { revokedAt: new Date() } },
        );
      }
      clearRefreshCookie(res, runtime);
      res.status(204).send();
    }),
  );

  router.post(
    `/api/v1${Routes.auth.forgotPassword}`,
    validate({ body: forgotPasswordSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, forgotPasswordSchema);
      const user = await runtime.db.models.User.findOne({ email: body.email, status: 'ACTIVE' });
      let devToken: string | undefined;
      if (user) {
        const token = generateOpaqueToken();
        devToken =
          runtime.env.NODE_ENV !== 'production' && runtime.env.DEV_RETURN_RESET_TOKEN
            ? token
            : undefined;
        await runtime.db.models.PasswordReset.deleteMany({ userId: user._id, usedAt: null });
        await runtime.db.models.PasswordReset.create({
          userId: user._id,
          tokenHash: hashOpaqueToken(token),
          expiresAt: new Date(Date.now() + runtime.env.PASSWORD_RESET_TTL_MINUTES * 60_000),
        });
        await audit(
          runtime,
          {
            actorId: null,
            actorType: 'SYSTEM',
            action: 'PASSWORD_RESET_REQUESTED',
            resourceType: 'User',
            resourceId: user._id.toString(),
          },
          null,
        );
        if (runtime.notifications && runtime.env.NOTIFICATIONS_SERVICE_URL) {
          const resetUrl = `${runtime.env.WEB_APP_URL.replace(/\/$/, '')}/reset-password#token=${encodeURIComponent(token)}`;
          try {
            await runtime.notifications.request({
              baseUrl: runtime.env.NOTIFICATIONS_SERVICE_URL,
              method: 'POST',
              path: '/internal/security/password-reset',
              body: { to: user.email, name: user.fullName, resetUrl },
            });
          } catch (error) {
            runtime.logger.error(
              { err: error, userId: user._id.toString() },
              'password reset delivery failed',
            );
          }
        } else {
          runtime.logger.warn(
            { userId: user._id.toString() },
            'password reset token created but notification delivery is not configured',
          );
        }
      }
      res.status(202).json({ accepted: true, ...(devToken ? { devToken } : {}) });
    }),
  );

  router.post(
    `/api/v1${Routes.auth.resetPassword}`,
    validate({ body: resetPasswordSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, resetPasswordSchema);
      const record = await runtime.db.models.PasswordReset.findOne({
        tokenHash: hashOpaqueToken(body.token),
        usedAt: null,
        expiresAt: { $gt: new Date() },
      });
      if (!record) throw AppError.badRequest('Reset token is invalid or expired');
      const user = await runtime.db.models.User.findById(record.userId);
      if (!user) throw AppError.badRequest('Reset token is invalid or expired');
      const passwordHash = await hashPassword(body.password);
      await withTransaction(
        runtime.db.connection,
        runtime.db.transactionsEnabled,
        async (session) => {
          const consumed = await runtime.db.models.PasswordReset.findOneAndUpdate(
            { _id: record._id, usedAt: null },
            { $set: { usedAt: new Date() } },
            { new: true, ...(session ? { session } : {}) },
          );
          if (!consumed) throw AppError.badRequest('Reset token is invalid or expired');
          await runtime.db.models.User.updateOne(
            { _id: user._id },
            {
              $set: {
                passwordHash,
                passwordChangedAt: new Date(),
                failedLoginAttempts: 0,
                lockedUntil: null,
              },
              $inc: { tokenVersion: 1 },
            },
            session ? { session } : {},
          );
          await runtime.db.models.RefreshSession.updateMany(
            { userId: user._id, revokedAt: null },
            { $set: { revokedAt: new Date() } },
            session ? { session } : {},
          );
          await audit(
            runtime,
            {
              actorId: user._id.toString(),
              action: 'PASSWORD_RESET_COMPLETED',
              resourceType: 'User',
              resourceId: user._id.toString(),
            },
            session,
          );
        },
      );
      clearRefreshCookie(res, runtime);
      res.status(200).json({ reset: true });
    }),
  );

  router.get(
    `/api/v1${Routes.users.me}`,
    auth,
    asyncHandler(async (req, res) => {
      const user = await runtime.db.models.User.findById(req.auth!.sub);
      if (!user) throw AppError.notFound('User not found');
      res.json(await hydrateUser(runtime, user));
    }),
  );

  router.patch(
    `/api/v1${Routes.users.me}`,
    auth,
    validate({ body: updateProfileSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, updateProfileSchema);
      const user = await runtime.db.models.User.findById(req.auth!.sub);
      if (!user) throw AppError.notFound('User not found');
      const before = { fullName: user.fullName, phone: user.phone };
      if (body.fullName !== undefined) user.fullName = body.fullName;
      if (body.phone !== undefined) user.phone = body.phone;
      await user.save();
      await audit(
        runtime,
        {
          actorId: user._id.toString(),
          action: 'PROFILE_UPDATED',
          resourceType: 'User',
          resourceId: user._id.toString(),
          before,
          after: { fullName: user.fullName, phone: user.phone },
        },
        null,
      );
      res.json(await hydrateUser(runtime, user));
    }),
  );

  router.post(
    `/api/v1${Routes.users.changePassword}`,
    auth,
    validate({ body: changePasswordSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, changePasswordSchema);
      const user = await runtime.db.models.User.findById(req.auth!.sub).select('+passwordHash');
      if (!user) throw AppError.notFound('User not found');
      if (!(await verifyPassword(body.currentPassword, user.passwordHash))) {
        throw AppError.unauthenticated('Current password is incorrect');
      }
      if (await verifyPassword(body.newPassword, user.passwordHash)) {
        throw AppError.badRequest('New password must differ from the current password');
      }
      user.passwordHash = await hashPassword(body.newPassword);
      user.passwordChangedAt = new Date();
      user.tokenVersion += 1;
      await user.save();
      await revokeAllSessions(runtime, user._id.toString(), 'password changed');
      await audit(
        runtime,
        {
          actorId: user._id.toString(),
          action: 'PASSWORD_CHANGED',
          resourceType: 'User',
          resourceId: user._id.toString(),
        },
        null,
      );
      clearRefreshCookie(res, runtime);
      res.status(204).send();
    }),
  );

  router.get(
    `/api/v1${Routes.auth.sessions}`,
    auth,
    asyncHandler(async (req, res) => {
      const sessions = await runtime.db.models.RefreshSession.find({
        userId: req.auth!.sub,
        revokedAt: null,
        expiresAt: { $gt: new Date() },
      })
        .sort({ lastUsedAt: -1 })
        .limit(50)
        .lean();
      res.json({
        items: sessions.map((session) => ({
          id: session._id.toString(),
          userAgent: session.userAgent,
          ipHash: session.ipHash,
          createdAt: session.createdAt.toISOString(),
          lastUsedAt: session.lastUsedAt.toISOString(),
          expiresAt: session.expiresAt.toISOString(),
          current: Boolean(req.auth!.sid && session._id.toString() === req.auth!.sid),
        })),
      });
    }),
  );

  router.delete(
    `/api/v1${Routes.auth.sessions}`,
    auth,
    asyncHandler(async (req, res) => {
      await revokeAllSessions(runtime, req.auth!.sub, 'user signed out all sessions');
      await runtime.db.models.User.updateOne({ _id: req.auth!.sub }, { $inc: { tokenVersion: 1 } });
      clearRefreshCookie(res, runtime);
      res.status(204).send();
    }),
  );

  router.get(
    `/api/v1${Routes.stations.list}`,
    auth,
    asyncHandler(async (_req, res) => {
      const stations = await runtime.db.models.Station.find({ isActive: true })
        .sort({ name: 1 })
        .lean();
      res.json({ items: stations.map((station) => stationView(station as never)) });
    }),
  );

  router.post(
    `/api/v1${Routes.stations.adminCreate}`,
    auth,
    adminOnly,
    validate({ body: stationInputSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, stationInputSchema);
      const station = await runtime.db.models.Station.create(body);
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'STATION_CREATED',
          resourceType: 'Station',
          resourceId: station._id.toString(),
          after: body,
        },
        null,
      );
      res.status(201).json(stationView(station));
    }),
  );

  router.patch(
    `/api/v1${Routes.stations.adminUpdate(':id')}`,
    auth,
    adminOnly,
    validate({ body: stationUpdateSchema, params: idParams }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, stationUpdateSchema);
      const station = await runtime.db.models.Station.findById(req.params.id);
      if (!station) throw AppError.notFound('Station not found');
      const before = stationView(station);
      Object.assign(station, body);
      await station.save();
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'STATION_UPDATED',
          resourceType: 'Station',
          resourceId: station._id.toString(),
          before,
          after: stationView(station),
        },
        null,
      );
      res.json(stationView(station));
    }),
  );

  router.get(
    `/api/v1${Routes.users.adminList}`,
    auth,
    adminOnly,
    validate({ query: userListQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as z.infer<typeof userListQuerySchema>;
      const filter: Record<string, unknown> = {};
      if (query.role) filter.role = query.role;
      if (query.status) filter.status = query.status;
      if (query.q) {
        const regex = new RegExp(escapeRegex(query.q), 'i');
        filter.$or = [{ email: regex }, { fullName: regex }];
      }
      const [users, total] = await Promise.all([
        runtime.db.models.User.find(filter)
          .sort({ createdAt: -1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.models.User.countDocuments(filter),
      ]);
      const stationIds = [
        ...new Set(users.flatMap((user) => user.stationIds.map((id) => id.toString()))),
      ];
      const stations = await runtime.db.models.Station.find({ _id: { $in: stationIds } }).lean();
      const byId = new Map(stations.map((station) => [station._id.toString(), station]));
      res.json({
        items: users.map((user) =>
          userView(
            { ...user, _id: user._id } as unknown as UserDocument,
            user.stationIds
              .map((id) => byId.get(id.toString()))
              .filter((station): station is NonNullable<typeof station> =>
                Boolean(station),
              ) as never[],
          ),
        ),
        ...pageMeta(query, total),
      });
    }),
  );

  router.post(
    `/api/v1${Routes.users.adminCreateRepresentative}`,
    auth,
    adminOnly,
    validate({ body: createRepresentativeSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, createRepresentativeSchema);
      const stations = await runtime.db.models.Station.find({
        _id: { $in: body.stationIds },
        isActive: true,
      });
      if (stations.length !== body.stationIds.length) {
        throw AppError.badRequest('One or more stations are invalid or inactive');
      }
      const passwordHash = await hashPassword(body.password);
      let created: UserDocument | null = null;
      try {
        await withTransaction(
          runtime.db.connection,
          runtime.db.transactionsEnabled,
          async (session) => {
            const [user] = await runtime.db.models.User.create(
              [
                {
                  email: body.email,
                  passwordHash,
                  fullName: body.fullName,
                  phone: body.phone ?? null,
                  role: 'FARMER_REP',
                  status: 'ACTIVE',
                  stationIds: body.stationIds,
                  passwordChangedAt: new Date(),
                },
              ],
              sessionOptions(session),
            );
            created = user as UserDocument;
            if (!created) throw AppError.internal();
            await audit(
              runtime,
              {
                actorId: req.auth!.sub,
                action: 'REPRESENTATIVE_CREATED',
                resourceType: 'User',
                resourceId: created._id.toString(),
                after: { email: created.email, stationIds: body.stationIds },
              },
              session,
            );
            await enqueueOutboxEvent(
              runtime.db.outbox,
              identityEvent(
                'identity.user.registered',
                'User',
                created._id.toString(),
                { userId: created._id.toString(), role: 'FARMER_REP' },
                req.header('x-correlation-id') ?? 'admin-create-rep',
              ),
              session,
            );
          },
        );
      } catch (error) {
        if ((error as { code?: number }).code === 11000) {
          throw AppError.conflict('An account with this email already exists');
        }
        throw error;
      }
      const user = created as UserDocument | null;
      if (!user) throw AppError.internal();
      res.status(201).json(await hydrateUser(runtime, user));
    }),
  );

  router.patch(
    `/api/v1${Routes.users.adminStatus(':id')}`,
    auth,
    adminOnly,
    validate({ body: userStatusUpdateSchema, params: idParams }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, userStatusUpdateSchema);
      const target = await runtime.db.models.User.findById(req.params.id);
      if (!target) throw AppError.notFound('User not found');
      if (target._id.toString() === req.auth!.sub) {
        throw AppError.conflict('Administrators cannot change their own account status');
      }
      if (target.role === 'ADMIN' && target.status === 'ACTIVE' && body.status !== 'ACTIVE') {
        const activeAdmins = await runtime.db.models.User.countDocuments({
          role: 'ADMIN',
          status: 'ACTIVE',
        });
        if (activeAdmins <= 1)
          throw AppError.conflict('Cannot suspend the last active administrator');
      }
      const before = { status: target.status };
      target.status = body.status;
      target.tokenVersion += 1;
      await target.save();
      if (body.status !== 'ACTIVE') {
        await revokeAllSessions(runtime, target._id.toString(), 'account status changed');
      }
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'USER_STATUS_CHANGED',
          resourceType: 'User',
          resourceId: target._id.toString(),
          before,
          after: { status: target.status },
          reason: body.reason,
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        identityEvent(
          'identity.user.status_changed',
          'User',
          target._id.toString(),
          {
            userId: target._id.toString(),
            status: target.status,
            changedBy: req.auth!.sub,
            reason: body.reason,
          },
          req.header('x-correlation-id') ?? 'status-change',
        ),
      );
      res.json(await hydrateUser(runtime, target));
    }),
  );

  router.patch(
    `/api/v1${Routes.users.adminStations(':id')}`,
    auth,
    adminOnly,
    validate({ body: stationAssignmentSchema, params: idParams }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, stationAssignmentSchema);
      const target = await runtime.db.models.User.findById(req.params.id);
      if (!target) throw AppError.notFound('User not found');
      if (target.role !== 'FARMER_REP')
        throw AppError.badRequest('Only farmer representatives have station assignments');
      const stations = await runtime.db.models.Station.find({
        _id: { $in: body.stationIds },
        isActive: true,
      });
      if (stations.length !== body.stationIds.length) {
        throw AppError.badRequest('One or more stations are invalid or inactive');
      }
      const before = target.stationIds.map((id) => id.toString());
      target.stationIds = body.stationIds as unknown as mongoose.Types.ObjectId[];
      target.tokenVersion += 1;
      await target.save();
      await revokeAllSessions(runtime, target._id.toString(), 'station assignment changed');
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'STATION_ASSIGNMENT_CHANGED',
          resourceType: 'User',
          resourceId: target._id.toString(),
          before: { stationIds: before },
          after: { stationIds: body.stationIds },
        },
        null,
      );
      res.json(await hydrateUser(runtime, target));
    }),
  );

  router.post(
    `/api/v1${Routes.licenses.submit}`,
    auth,
    requireRoles('EXPORTER'),
    validate({ body: licenseSubmitSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, licenseSubmitSchema);
      const expiresAt = new Date(body.expiresAt);
      if (expiresAt.getTime() <= Date.now())
        throw AppError.badRequest('License is already expired');
      const active = await runtime.db.models.License.findOne({
        exporterId: req.auth!.sub,
        status: 'APPROVED',
        expiresAt: { $gt: new Date() },
      });
      if (active) throw AppError.conflict('An active approved license already exists');
      let license: ExporterLicenseDocument | null = null;
      try {
        await withTransaction(
          runtime.db.connection,
          runtime.db.transactionsEnabled,
          async (session) => {
            license = (
              await runtime.db.models.License.create(
                [
                  {
                    exporterId: req.auth!.sub,
                    licenseNumber: body.licenseNumber,
                    issuingAuthority: body.issuingAuthority,
                    expiresAt,
                    documentKeys: body.documentKeys,
                    notes: body.notes ?? null,
                    status: 'PENDING',
                    submittedAt: new Date(),
                  },
                ],
                sessionOptions(session),
              )
            )[0] as ExporterLicenseDocument;
            if (!license) throw AppError.internal();
            await runtime.db.models.User.updateOne(
              { _id: req.auth!.sub },
              { $set: { exporterVerificationStatus: 'PENDING', exporterLicenseExpiresAt: null } },
              session ? { session } : {},
            );
            await audit(
              runtime,
              {
                actorId: req.auth!.sub,
                action: 'EXPORTER_LICENSE_SUBMITTED',
                resourceType: 'ExporterLicense',
                resourceId: license._id.toString(),
                after: { licenseNumber: license.licenseNumber, expiresAt },
              },
              session,
            );
            await enqueueOutboxEvent(
              runtime.db.outbox,
              identityEvent(
                'identity.exporter_license.submitted',
                'ExporterLicense',
                license._id.toString(),
                {
                  licenseId: license._id.toString(),
                  exporterId: req.auth!.sub,
                  licenseNumber: license.licenseNumber,
                  expiresAt: expiresAt.toISOString(),
                },
                req.header('x-correlation-id') ?? 'license-submit',
              ),
              session,
            );
          },
        );
      } catch (error) {
        if ((error as { code?: number }).code === 11000) {
          throw AppError.conflict('This license number has already been submitted');
        }
        throw error;
      }
      res.status(201).json(licenseView(license as unknown as ExporterLicenseDocument));
    }),
  );

  router.get(
    `/api/v1${Routes.licenses.mine}`,
    auth,
    requireRoles('EXPORTER'),
    asyncHandler(async (req, res) => {
      const licenses = await runtime.db.models.License.find({ exporterId: req.auth!.sub })
        .sort({ submittedAt: -1 })
        .limit(50)
        .lean();
      res.json({ items: licenses.map((license) => licenseView(license as never)) });
    }),
  );

  router.get(
    `/api/v1${Routes.licenses.adminList}`,
    auth,
    adminOnly,
    validate({
      query: paginationQuerySchema.extend({
        status: exporterVerificationStatusSchema.optional(),
      }),
    }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as { page: number; limit: number; status?: string };
      const filter: Record<string, unknown> = {};
      if (query.status && ['PENDING', 'APPROVED', 'REJECTED'].includes(query.status)) {
        filter.status = query.status;
      }
      const [licenses, total] = await Promise.all([
        runtime.db.models.License.find(filter)
          .sort({ submittedAt: 1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.models.License.countDocuments(filter),
      ]);
      res.json({
        items: licenses.map((license) => licenseView(license as never)),
        ...pageMeta(query, total),
      });
    }),
  );

  router.post(
    `/api/v1${Routes.licenses.adminReview(':id')}`,
    auth,
    adminOnly,
    validate({ body: licenseReviewSchema, params: idParams }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, licenseReviewSchema);
      const license = await runtime.db.models.License.findById(req.params.id);
      if (!license) throw AppError.notFound('License submission not found');
      if (license.status !== 'PENDING')
        throw AppError.conflict('License has already been reviewed');
      if (body.decision === 'APPROVED' && license.expiresAt.getTime() <= Date.now()) {
        throw AppError.badRequest('Cannot approve an expired license');
      }
      const exporter = await runtime.db.models.User.findById(license.exporterId);
      if (!exporter) throw AppError.notFound('Exporter not found');
      license.status = body.decision;
      license.reviewedAt = new Date();
      license.reviewedBy = new mongoose.Types.ObjectId(req.auth!.sub);
      license.reviewReason = body.reason;
      await license.save();
      exporter.exporterVerificationStatus = body.decision;
      exporter.exporterLicenseExpiresAt = body.decision === 'APPROVED' ? license.expiresAt : null;
      exporter.tokenVersion += 1;
      await exporter.save();
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'EXPORTER_LICENSE_REVIEWED',
          resourceType: 'ExporterLicense',
          resourceId: license._id.toString(),
          before: { status: 'PENDING' },
          after: { status: body.decision },
          reason: body.reason,
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        identityEvent(
          'identity.exporter_license.reviewed',
          'ExporterLicense',
          license._id.toString(),
          {
            licenseId: license._id.toString(),
            exporterId: exporter._id.toString(),
            decision: body.decision,
            reviewedBy: req.auth!.sub,
          },
          req.header('x-correlation-id') ?? 'license-review',
        ),
      );
      res.json(licenseView(license));
    }),
  );

  router.get(
    `/internal/users/:id/context`,
    requireInternal(),
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const user = await runtime.db.models.User.findById(req.params.id).lean();
      if (!user) throw AppError.notFound('User not found');
      const activeLicense =
        user.role === 'EXPORTER'
          ? await runtime.db.models.License.findOne({
              exporterId: user._id,
              status: 'APPROVED',
              expiresAt: { $gt: new Date() },
            })
              .sort({ expiresAt: -1 })
              .lean()
          : null;
      const verification = effectiveVerificationStatus({
        role: user.role,
        exporterVerificationStatus: user.exporterVerificationStatus,
        exporterLicenseExpiresAt: user.exporterLicenseExpiresAt,
      });
      const stations = await runtime.db.models.Station.find({
        _id: { $in: user.stationIds },
      }).lean();
      res.json({
        userId: user._id.toString(),
        role: user.role,
        status: user.status,
        fullName: user.fullName,
        email: user.email,
        stationIds: user.stationIds.map((id) => id.toString()),
        stations: stations.map((station) => stationView(station as never)),
        exporterVerificationStatus: activeLicense ? 'APPROVED' : verification,
        activeLicenseExpiresAt: activeLicense?.expiresAt.toISOString() ?? null,
      });
    }),
  );

  router.get(
    '/internal/users/admins',
    requireInternal(),
    asyncHandler(async (_req, res) => {
      const admins = await runtime.db.models.User.find({ role: 'ADMIN', status: 'ACTIVE' })
        .select('_id')
        .lean();
      res.json({ ids: admins.map((admin) => admin._id.toString()) });
    }),
  );

  router.get(
    '/internal/audit/:id',
    requireInternal(),
    validate({ params: idParams, query: paginationQuerySchema }),
    asyncHandler(async (req, res) => {
      const entries = await runtime.db.audit
        .find({ resourceId: req.params.id })
        .sort({ sequence: 1 })
        .limit(500)
        .lean();
      res.json({ items: entries });
    }),
  );

  return router;
}
