import { Router } from 'express';
import { Routes, stationInputSchema, stationUpdateSchema } from '@khat/contracts';
import {
  AppError,
  asyncHandler,
  authenticate,
  requireRoles,
  validate,
  validatedBody,
} from '@khat/platform';
import { requireActiveUser, tokenConfig } from '../security.js';
import { stationView } from '../views.js';
import { audit, idParams, type Runtime } from './shared.js';

export function createStationsRouter(runtime: Runtime): Router {
  const router = Router();
  const auth = authenticate(tokenConfig(runtime.env));
  const activeUser = requireActiveUser(runtime);
  const adminOnly = requireRoles('ADMIN');

  router.get(
    `/api/v1${Routes.stations.list}`,
    auth,
    activeUser,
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
    activeUser,
    adminOnly,
    validate({ body: stationInputSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, stationInputSchema);
      try {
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
      } catch (error) {
        if ((error as { code?: number }).code === 11000) {
          throw AppError.conflict('A station with this name, kebele, and woreda already exists');
        }
        throw error;
      }
    }),
  );

  router.patch(
    `/api/v1${Routes.stations.adminUpdate(':id')}`,
    auth,
    activeUser,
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

  return router;
}
