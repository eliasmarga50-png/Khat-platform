import { Router } from 'express';
import type mongoose from 'mongoose';
import type { z } from 'zod';
import {
  Routes,
  changePasswordSchema,
  createRepresentativeSchema,
  paginationQuerySchema,
  stationAssignmentSchema,
  updateProfileSchema,
  userListQuerySchema,
  userStatusUpdateSchema,
} from '@khat/contracts';
import {
  AppError,
  asyncHandler,
  authenticate,
  enqueueOutboxEvent,
  escapeRegex,
  hashPassword,
  pageMeta,
  requireRoles,
  skipFor,
  validate,
  validatedBody,
  verifyPassword,
  withTransaction,
} from '@khat/platform';
import { identityEvent } from '../events.js';
import type { UserDocument } from '../models.js';
import {
  clearRefreshCookie,
  requireActiveUser,
  revokeAllSessions,
  tokenConfig,
} from '../security.js';
import { audit, hydrateUser, idParams, sessionOptions, type Runtime } from './shared.js';
import { userView } from '../views.js';

export function createUsersRouter(runtime: Runtime): Router {
  const router = Router();
  const auth = authenticate(tokenConfig(runtime.env));
  const activeUser = requireActiveUser(runtime);
  const adminOnly = requireRoles('ADMIN');

  router.get(
    `/api/v1${Routes.users.me}`,
    auth,
    activeUser,
    asyncHandler(async (req, res) => {
      const user = await runtime.db.models.User.findById(req.auth!.sub);
      if (!user) throw AppError.notFound('User not found');
      res.json(await hydrateUser(runtime, user));
    }),
  );

  router.patch(
    `/api/v1${Routes.users.me}`,
    auth,
    activeUser,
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
    activeUser,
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
    `/api/v1${Routes.users.adminList}`,
    auth,
    activeUser,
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

  router.get(
    `/api/v1${Routes.users.adminDetail(':id')}`,
    auth,
    activeUser,
    adminOnly,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const user = await runtime.db.models.User.findById(req.params.id);
      if (!user) throw AppError.notFound('User not found');
      res.json(await hydrateUser(runtime, user));
    }),
  );

  router.get(
    `/api/v1${Routes.users.adminAudit(':id')}`,
    auth,
    activeUser,
    adminOnly,
    validate({ params: idParams, query: paginationQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as z.infer<typeof paginationQuerySchema>;
      const user = await runtime.db.models.User.findById(req.params.id).select('_id').lean();
      if (!user) throw AppError.notFound('User not found');
      const filter = { resourceType: 'User', resourceId: req.params.id! };
      const [entries, total] = await Promise.all([
        runtime.db.audit
          .find(filter)
          .sort({ sequence: 1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.audit.countDocuments(filter),
      ]);
      res.json({
        items: entries.map((entry) => ({
          id: entry._id.toString(),
          sequence: entry.sequence,
          actorId: entry.actorId?.toString() ?? null,
          actorType: entry.actorType,
          action: entry.action,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId,
          before: entry.before ?? null,
          after: entry.after ?? null,
          reason: entry.reason ?? null,
          previousHash: entry.previousHash,
          hash: entry.hash,
          occurredAt: entry.occurredAt.toISOString(),
        })),
        ...pageMeta(query, total),
      });
    }),
  );

  router.post(
    `/api/v1${Routes.users.adminCreateRepresentative}`,
    auth,
    activeUser,
    adminOnly,
    validate({ body: createRepresentativeSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, createRepresentativeSchema);
      const uniqueStationIds = [...new Set(body.stationIds)];
      const stations = await runtime.db.models.Station.find({
        _id: { $in: uniqueStationIds },
        isActive: true,
      });
      if (stations.length !== uniqueStationIds.length) {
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
                  stationIds: uniqueStationIds,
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
                after: { email: created.email, stationIds: uniqueStationIds },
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
    activeUser,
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
        if (activeAdmins <= 1) {
          throw AppError.conflict('Cannot suspend the last active administrator');
        }
      }
      const before = { status: target.status };
      await withTransaction(
        runtime.db.connection,
        runtime.db.transactionsEnabled,
        async (session) => {
          target.status = body.status;
          target.tokenVersion += 1;
          await target.save(sessionOptions(session));
          if (body.status !== 'ACTIVE') {
            await runtime.db.models.RefreshSession.updateMany(
              { userId: target._id, revokedAt: null },
              { $set: { revokedAt: new Date() } },
              session ? { session } : {},
            );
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
            session,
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
            session,
          );
        },
      );
      res.json(await hydrateUser(runtime, target));
    }),
  );

  router.patch(
    `/api/v1${Routes.users.adminStations(':id')}`,
    auth,
    activeUser,
    adminOnly,
    validate({ body: stationAssignmentSchema, params: idParams }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, stationAssignmentSchema);
      const uniqueStationIds = [...new Set(body.stationIds)];
      const target = await runtime.db.models.User.findById(req.params.id);
      if (!target) throw AppError.notFound('User not found');
      if (target.role !== 'FARMER_REP') {
        throw AppError.badRequest('Only farmer representatives have station assignments');
      }
      const stations = await runtime.db.models.Station.find({
        _id: { $in: uniqueStationIds },
        isActive: true,
      });
      if (stations.length !== uniqueStationIds.length) {
        throw AppError.badRequest('One or more stations are invalid or inactive');
      }
      const before = target.stationIds.map((id) => id.toString());
      await withTransaction(
        runtime.db.connection,
        runtime.db.transactionsEnabled,
        async (session) => {
          target.stationIds = uniqueStationIds as unknown as mongoose.Types.ObjectId[];
          target.tokenVersion += 1;
          await target.save(sessionOptions(session));
          await runtime.db.models.RefreshSession.updateMany(
            { userId: target._id, revokedAt: null },
            { $set: { revokedAt: new Date() } },
            session ? { session } : {},
          );
          await audit(
            runtime,
            {
              actorId: req.auth!.sub,
              action: 'STATION_ASSIGNMENT_CHANGED',
              resourceType: 'User',
              resourceId: target._id.toString(),
              before: { stationIds: before },
              after: { stationIds: uniqueStationIds },
            },
            session,
          );
        },
      );
      res.json(await hydrateUser(runtime, target));
    }),
  );

  return router;
}
