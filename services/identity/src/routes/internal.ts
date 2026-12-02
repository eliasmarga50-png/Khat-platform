import { Router } from 'express';
import { z } from 'zod';
import { paginationQuerySchema } from '@khat/contracts';
import {
  AppError,
  asyncHandler,
  pageMeta,
  requireInternal,
  skipFor,
  validate,
} from '@khat/platform';
import { effectiveVerificationStatus, stationView } from '../views.js';
import { idParams, type Runtime } from './shared.js';

export function createInternalRouter(runtime: Runtime): Router {
  const router = Router();

  router.get(
    '/internal/users/:id/context',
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
    validate({
      params: idParams,
      query: paginationQuerySchema.extend({ resourceType: z.string().trim().min(1).optional() }),
    }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as { page: number; limit: number; resourceType?: string };
      const filter: Record<string, unknown> = { resourceId: req.params.id! };
      if (query.resourceType) filter.resourceType = query.resourceType;
      const [entries, total] = await Promise.all([
        runtime.db.audit
          .find(filter)
          .sort({ sequence: 1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.audit.countDocuments(filter),
      ]);
      res.json({ items: entries, ...pageMeta(query, total) });
    }),
  );

  return router;
}
