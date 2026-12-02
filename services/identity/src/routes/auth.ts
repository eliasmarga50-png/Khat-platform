import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import {
  Routes,
  forgotPasswordSchema,
  registerSchema,
  resetPasswordSchema,
  signInSchema,
} from '@khat/contracts';
import {
  AppError,
  ErrorCode,
  asyncHandler,
  authenticate,
  enqueueOutboxEvent,
  generateOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  validate,
  validatedBody,
  verifyPassword,
  withTransaction,
} from '@khat/platform';
import { identityEvent } from '../events.js';
import type { UserDocument } from '../models.js';
import {
  clearRefreshCookie,
  createSession,
  issueAccessToken,
  recordFailedLogin,
  requireActiveUser,
  revokeAllSessions,
  revokeFamily,
  revokeSessionById,
  setRefreshCookie,
  tokenConfig,
} from '../security.js';
import {
  audit,
  authResponse,
  hydrateUser,
  idParams,
  sessionOptions,
  type Runtime,
} from './shared.js';

const dummyHashPromise = hashPassword(`dummy-${randomUUID()}-not-a-login`);

export function createAuthRouter(runtime: Runtime): Router {
  const router = Router();
  const auth = authenticate(tokenConfig(runtime.env));
  const activeUser = requireActiveUser(runtime);
  const refreshCookieName = runtime.env.REFRESH_COOKIE_NAME;

  router.post(
    `/api/v1${Routes.auth.register}`,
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
    `/api/v1${Routes.auth.signIn}`,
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
        const { attempts, locked } = await recordFailedLogin(runtime, user._id.toString());
        await audit(
          runtime,
          {
            actorId: user._id.toString(),
            actorType: 'SYSTEM',
            action: locked ? 'USER_LOGIN_LOCKED' : 'USER_LOGIN_FAILED',
            resourceType: 'User',
            resourceId: user._id.toString(),
            after: { failedLoginAttempts: attempts, locked },
          },
          null,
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
      await audit(
        runtime,
        {
          actorId: user._id.toString(),
          action: 'USER_SIGNED_IN',
          resourceType: 'User',
          resourceId: user._id.toString(),
          after: { sessionId },
        },
        null,
      );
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
        const revoked = await runtime.db.models.RefreshSession.findOneAndUpdate(
          { tokenHash: hashOpaqueToken(raw), revokedAt: null },
          { $set: { revokedAt: new Date() } },
        );
        if (revoked) {
          await audit(
            runtime,
            {
              actorId: revoked.userId.toString(),
              action: 'USER_SIGNED_OUT',
              resourceType: 'User',
              resourceId: revoked.userId.toString(),
              after: { sessionId: revoked._id.toString() },
            },
            null,
          );
        }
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
      if (!user || user.status !== 'ACTIVE') {
        throw AppError.badRequest('Reset token is invalid or expired');
      }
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
    `/api/v1${Routes.auth.sessions}`,
    auth,
    activeUser,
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
    activeUser,
    asyncHandler(async (req, res) => {
      await revokeAllSessions(runtime, req.auth!.sub, 'user signed out all sessions');
      await runtime.db.models.User.updateOne({ _id: req.auth!.sub }, { $inc: { tokenVersion: 1 } });
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'ALL_SESSIONS_REVOKED',
          resourceType: 'User',
          resourceId: req.auth!.sub,
        },
        null,
      );
      clearRefreshCookie(res, runtime);
      res.status(204).send();
    }),
  );

  router.delete(
    `/api/v1${Routes.auth.revokeSession(':id')}`,
    auth,
    activeUser,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      const revoked = await revokeSessionById(runtime, sessionId, req.auth!.sub);
      if (!revoked) throw AppError.notFound('Session not found');
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'SESSION_REVOKED',
          resourceType: 'User',
          resourceId: req.auth!.sub,
          after: { sessionId },
        },
        null,
      );
      if (req.auth!.sid && req.auth!.sid === sessionId) {
        clearRefreshCookie(res, runtime);
      }
      res.status(204).send();
    }),
  );

  return router;
}
