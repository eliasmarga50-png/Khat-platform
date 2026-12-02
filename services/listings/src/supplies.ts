import { Router, type Request } from 'express';
import multer from 'multer';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  InternalUserContextSchema,
  Routes,
  createSupplySchema,
  objectIdSchema,
  supplyQuerySchema,
  updateSupplySchema,
  type SupplyView,
} from '@khat/contracts';
import {
  AppError,
  ErrorCode,
  asyncHandler,
  enqueueOutboxEvent,
  escapeRegex,
  idempotency,
  pageMeta,
  requireInternal,
  skipFor,
  validate,
  validatedBody,
  withTransaction,
} from '@khat/platform';
import { listingEvent } from './events.js';
import {
  audit,
  authMiddleware,
  repOnly,
  uploadErrorMiddleware,
  type ListingsRuntime,
} from './http.js';
import type { SupplyDocument } from './models.js';
import { processPhoto } from './photo.js';
import { effectiveSupplyStatus, supplyView } from './views.js';

const idParams = z.object({ id: objectIdSchema });
const withdrawSchema = z.object({ reason: z.string().trim().max(500).optional() });

function calculateExpiry(harvestAt: Date, windowHours: number): Date {
  return new Date(harvestAt.getTime() + windowHours * 3600 * 1000);
}

function validateDates(input: {
  harvestAt: Date;
  availableAt: Date;
  expiresAt: Date;
  now: Date;
}): void {
  if (input.harvestAt.getTime() > input.now.getTime() + 90 * 24 * 3600 * 1000) {
    throw AppError.badRequest('Harvest time is too far in the future');
  }
  if (input.expiresAt.getTime() <= input.now.getTime()) {
    throw AppError.badRequest('Khat freshness window has already elapsed; create a fresh listing');
  }
  if (input.availableAt.getTime() < input.harvestAt.getTime() - 60_000) {
    throw AppError.badRequest('Availability cannot precede harvest');
  }
  if (input.availableAt.getTime() > input.expiresAt.getTime()) {
    throw AppError.badRequest('Availability must be before the freshness expiry');
  }
}

async function userContext(runtime: ListingsRuntime, userId: string) {
  return runtime.identity.request({
    baseUrl: runtime.env.IDENTITY_SERVICE_URL,
    method: 'GET',
    path: `/internal/users/${userId}/context`,
    schema: InternalUserContextSchema,
  });
}

async function assertSupplyFresh(supply: SupplyDocument): Promise<void> {
  if (effectiveSupplyStatus(supply) === 'EXPIRED') {
    throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'This supply listing has expired');
  }
}

function assertOwner(supply: SupplyDocument, userId: string): void {
  if (supply.representativeId.toString() !== userId) throw AppError.forbidden();
}

function filtersForList(_runtime: ListingsRuntime, req: Request) {
  const query = req.validated.query as z.infer<typeof supplyQuerySchema>;
  const now = new Date();
  const filter: Record<string, unknown> = {};
  const exprClauses: Record<string, unknown>[] = [];
  const role = req.auth!.role;
  const isCurrentView =
    role === 'EXPORTER' || (role === 'FARMER_REP' && query.view === 'current') || (role === 'ADMIN' && query.view === 'current');

  if (role === 'FARMER_REP') {
    if (query.view === 'all') throw AppError.forbidden();
    filter.representativeId = new mongoose.Types.ObjectId(req.auth!.sub);
    if (query.view !== 'mine') {
      filter.expiresAt = { $gt: now };
      filter.status = { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] };
    }
  } else if (role === 'EXPORTER') {
    if (query.view === 'mine' || query.view === 'all') throw AppError.forbidden();
    filter.expiresAt = { $gt: now };
    filter.status = { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] };
  } else if (role === 'ADMIN') {
    if (query.view !== 'all') {
      filter.expiresAt = { $gt: now };
      filter.status = { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] };
    }
  } else {
    throw AppError.forbidden();
  }
  if (isCurrentView) {
    exprClauses.push({
      $gt: [{ $subtract: ['$quantityGrams', { $add: ['$reservedGrams', '$soldGrams'] }] }, 0],
    });
  }
  if (query.stationId) filter.stationId = new mongoose.Types.ObjectId(query.stationId);
  if (query.minQuantityGrams) {
    exprClauses.push({
      $gte: [
        { $subtract: ['$quantityGrams', { $add: ['$reservedGrams', '$soldGrams'] }] },
        query.minQuantityGrams,
      ],
    });
  }
  if (query.availableBy) filter.availableAt = { $lte: new Date(query.availableBy) };
  if (query.status && (role === 'ADMIN' || role === 'FARMER_REP') && !isCurrentView) {
    filter.status = query.status;
  }
  if (query.q) {
    const regex = new RegExp(escapeRegex(query.q), 'i');
    filter.$or = [{ notes: regex }, { stationName: regex }];
  }
  if (exprClauses.length === 1) {
    filter.$expr = exprClauses[0];
  } else if (exprClauses.length > 1) {
    filter.$expr = { $and: exprClauses };
  }
  const sort: Record<string, 1 | -1> = {
    [query.sort]: query.order === 'asc' ? 1 : -1,
  };
  return { query, filter, sort };
}

export function createSupplyRouter(runtime: ListingsRuntime): Router {
  const router = Router();
  const auth = authMiddleware(runtime);
  const idempotentCreate = idempotency({ model: runtime.db.idempotency, required: true });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: runtime.env.UPLOAD_MAX_BYTES, files: 1 },
  });

  router.get(
    `/api/v1${Routes.supplies.list}`,
    auth,
    validate({ query: supplyQuerySchema }),
    asyncHandler(async (req, res) => {
      const { query, filter, sort } = filtersForList(runtime, req);
      const [documents, total] = await Promise.all([
        runtime.db.models.Supply.find(filter)
          .sort(sort)
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.models.Supply.countDocuments(filter),
      ]);
      const items = await Promise.all(
        documents.map((document) =>
          supplyView(
            document as unknown as SupplyDocument,
            runtime.storage,
            runtime.env.KHAT_FRESHNESS_WINDOW_HOURS,
          ),
        ),
      );
      res.json({ items, ...pageMeta(query, total) });
    }),
  );

  router.post(
    `/api/v1${Routes.supplies.create}`,
    auth,
    repOnly,
    validate({ body: createSupplySchema }),
    idempotentCreate,
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, createSupplySchema);
      const context = await userContext(runtime, req.auth!.sub);
      if (context.role !== 'FARMER_REP' || context.status !== 'ACTIVE') {
        throw AppError.forbidden('Only active farmer representatives can publish supply');
      }
      const station = context.stations.find((entry) => entry.id === body.stationId);
      if (!station || !station.isActive) {
        throw AppError.forbidden('You are not assigned to this active kebele station');
      }
      const harvestAt = new Date(body.harvestAt);
      const availableAt = new Date(body.availableAt);
      const expiresAt = calculateExpiry(harvestAt, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS);
      validateDates({ harvestAt, availableAt, expiresAt, now: new Date() });
      let created: SupplyDocument | null = null;
      await withTransaction(
        runtime.db.connection,
        runtime.db.transactionsEnabled,
        async (session) => {
          const [supply] = await runtime.db.models.Supply.create(
            [
              {
                representativeId: req.auth!.sub,
                stationId: body.stationId,
                stationName: station.name,
                quantityGrams: body.quantityGrams,
                harvestAt,
                availableAt,
                expiresAt,
                quality: body.quality,
                notes: body.notes ?? null,
                status: 'DRAFT',
              },
            ],
            session ? { session } : {},
          );
          created = supply as SupplyDocument;
          if (!created) throw AppError.internal('Supply creation failed');
          await audit(
            runtime,
            {
              actorId: req.auth!.sub,
              action: 'SUPPLY_CREATED',
              resourceType: 'Supply',
              resourceId: created._id.toString(),
              after: { stationId: body.stationId, quantityGrams: body.quantityGrams, expiresAt },
            },
            session,
          );
          await enqueueOutboxEvent(
            runtime.db.outbox,
            listingEvent(
              'listing.supply.created',
              'Supply',
              created._id.toString(),
              {
                supplyId: created._id.toString(),
                representativeId: req.auth!.sub,
                stationId: body.stationId,
                status: 'DRAFT',
                quantityGrams: body.quantityGrams,
                expiresAt: expiresAt.toISOString(),
              },
              req.header('x-correlation-id') ?? 'supply-create',
            ),
            session,
          );
        },
      );
      if (!created) throw AppError.internal();
      res
        .status(201)
        .json(
          await supplyView(
            created as SupplyDocument,
            runtime.storage,
            runtime.env.KHAT_FRESHNESS_WINDOW_HOURS,
          ),
        );
    }),
  );

  router.get(
    `/api/v1${Routes.supplies.expiring}`,
    auth,
    asyncHandler(async (req, res) => {
      if (!['FARMER_REP', 'ADMIN'].includes(req.auth!.role)) throw AppError.forbidden();
      const maxThreshold = Math.max(...runtime.env.EXPIRY_ALERT_THRESHOLDS_HOURS, 1);
      const filter: Record<string, unknown> = {
        expiresAt: {
          $gt: new Date(),
          $lte: new Date(Date.now() + maxThreshold * 3600 * 1000),
        },
        status: { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] },
      };
      if (req.auth!.role === 'FARMER_REP') {
        filter.representativeId = new mongoose.Types.ObjectId(req.auth!.sub);
      }
      const documents = await runtime.db.models.Supply.find(filter)
        .sort({ expiresAt: 1 })
        .limit(100)
        .lean();
      const items = await Promise.all(
        documents.map((document) =>
          supplyView(
            document as unknown as SupplyDocument,
            runtime.storage,
            runtime.env.KHAT_FRESHNESS_WINDOW_HOURS,
          ),
        ),
      );
      res.json({
        items: items.filter((item: SupplyView) => item.remainingGrams > 0),
        thresholdsHours: runtime.env.EXPIRY_ALERT_THRESHOLDS_HOURS,
      });
    }),
  );

  router.get(
    `/api/v1${Routes.supplies.detail(':id')}`,
    auth,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const supply = await runtime.db.models.Supply.findById(req.params.id);
      if (!supply) throw AppError.notFound('Supply listing not found');
      const role = req.auth!.role;
      if (role === 'FARMER_REP' && supply.representativeId.toString() !== req.auth!.sub) {
        throw AppError.forbidden();
      }
      if (role === 'EXPORTER') {
        const eff = effectiveSupplyStatus(supply);
        if (eff === 'EXPIRED') {
          throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'This supply listing has expired');
        }
        if (!['ACTIVE', 'PARTIALLY_RESERVED'].includes(eff)) {
          throw AppError.forbidden('Supply listing is not available');
        }
      }
      if (!['FARMER_REP', 'EXPORTER', 'ADMIN'].includes(role)) throw AppError.forbidden();
      res.json(await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS));
    }),
  );

  router.patch(
    `/api/v1${Routes.supplies.update(':id')}`,
    auth,
    repOnly,
    validate({ params: idParams, body: updateSupplySchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, updateSupplySchema);
      const supply = await runtime.db.models.Supply.findById(req.params.id);
      if (!supply) throw AppError.notFound('Supply listing not found');
      assertOwner(supply, req.auth!.sub);
      await assertSupplyFresh(supply);
      if (!['DRAFT', 'ACTIVE'].includes(supply.status)) {
        throw AppError.invalidTransition('Only draft or unreserved active listings can be edited');
      }
      if (supply.reservedGrams > 0 || supply.soldGrams > 0) {
        throw AppError.conflict('Listing has active reservations or sales and cannot be edited');
      }
      const before = await supplyView(
        supply,
        runtime.storage,
        runtime.env.KHAT_FRESHNESS_WINDOW_HOURS,
      );
      const harvestAt = body.harvestAt ? new Date(body.harvestAt) : supply.harvestAt;
      const availableAt = body.availableAt ? new Date(body.availableAt) : supply.availableAt;
      const expiresAt = calculateExpiry(harvestAt, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS);
      validateDates({ harvestAt, availableAt, expiresAt, now: new Date() });
      if (body.quantityGrams !== undefined) supply.quantityGrams = body.quantityGrams;
      supply.harvestAt = harvestAt;
      supply.availableAt = availableAt;
      supply.expiresAt = expiresAt;
      if (body.quality !== undefined) supply.quality = body.quality;
      if (body.notes !== undefined) supply.notes = body.notes;
      supply.expiryAlertsSent = [];
      await supply.save();
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'SUPPLY_UPDATED',
          resourceType: 'Supply',
          resourceId: supply._id.toString(),
          before,
          after: await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS),
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        listingEvent(
          'listing.supply.updated',
          'Supply',
          supply._id.toString(),
          {
            supplyId: supply._id.toString(),
            representativeId: supply.representativeId.toString(),
            stationId: supply.stationId.toString(),
            status: supply.status,
            quantityGrams: supply.quantityGrams,
            expiresAt: supply.expiresAt.toISOString(),
          },
          req.header('x-correlation-id') ?? 'supply-update',
        ),
      );
      res.json(await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS));
    }),
  );

  router.post(
    `/api/v1${Routes.supplies.publish(':id')}`,
    auth,
    repOnly,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const supply = await runtime.db.models.Supply.findById(req.params.id);
      if (!supply) throw AppError.notFound('Supply listing not found');
      assertOwner(supply, req.auth!.sub);
      await assertSupplyFresh(supply);
      if (supply.status === 'ACTIVE' || supply.status === 'PARTIALLY_RESERVED') {
        return res.json(
          await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS),
        );
      }
      if (!['DRAFT', 'SUSPENDED'].includes(supply.status)) {
        throw AppError.invalidTransition('Only draft or suspended listings can be published');
      }
      if (supply.quantityGrams - supply.reservedGrams - supply.soldGrams <= 0) {
        throw AppError.conflict('Listing has no available quantity');
      }
      supply.status = 'ACTIVE';
      await supply.save();
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'SUPPLY_PUBLISHED',
          resourceType: 'Supply',
          resourceId: supply._id.toString(),
          before: { status: 'DRAFT' },
          after: { status: 'ACTIVE' },
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        listingEvent(
          'listing.supply.published',
          'Supply',
          supply._id.toString(),
          {
            supplyId: supply._id.toString(),
            representativeId: supply.representativeId.toString(),
            stationId: supply.stationId.toString(),
            status: 'ACTIVE',
            quantityGrams: supply.quantityGrams,
            expiresAt: supply.expiresAt.toISOString(),
          },
          req.header('x-correlation-id') ?? 'supply-publish',
        ),
      );
      res.json(await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS));
    }),
  );

  router.post(
    `/api/v1${Routes.supplies.suspend(':id')}`,
    auth,
    validate({ params: idParams, body: withdrawSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, withdrawSchema);
      if (!['FARMER_REP', 'ADMIN'].includes(req.auth!.role)) throw AppError.forbidden();
      const supply = await runtime.db.models.Supply.findById(req.params.id);
      if (!supply) throw AppError.notFound('Supply listing not found');
      if (req.auth!.role === 'FARMER_REP') {
        assertOwner(supply, req.auth!.sub);
      }
      if (supply.status === 'SUSPENDED') {
        return res.json(
          await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS),
        );
      }
      if (['WITHDRAWN', 'SOLD_OUT', 'CLOSED', 'EXPIRED'].includes(effectiveSupplyStatus(supply))) {
        throw AppError.invalidTransition('Listing cannot be suspended in its current state');
      }
      if (supply.reservedGrams > 0) {
        throw AppError.conflict('Cannot suspend a listing with active reservations');
      }
      const before = { status: supply.status };
      supply.status = 'SUSPENDED';
      await supply.save();
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'SUPPLY_SUSPENDED',
          resourceType: 'Supply',
          resourceId: supply._id.toString(),
          before,
          after: { status: 'SUSPENDED' },
          reason: body.reason ?? null,
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        listingEvent(
          'listing.supply.updated',
          'Supply',
          supply._id.toString(),
          {
            supplyId: supply._id.toString(),
            representativeId: supply.representativeId.toString(),
            stationId: supply.stationId.toString(),
            status: 'SUSPENDED',
            quantityGrams: supply.quantityGrams,
            expiresAt: supply.expiresAt.toISOString(),
          },
          req.header('x-correlation-id') ?? 'supply-suspend',
        ),
      );
      res.json(await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS));
    }),
  );

  router.post(
    `/api/v1${Routes.supplies.close(':id')}`,
    auth,
    repOnly,
    validate({ params: idParams, body: withdrawSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, withdrawSchema);
      const supply = await runtime.db.models.Supply.findById(req.params.id);
      if (!supply) throw AppError.notFound('Supply listing not found');
      assertOwner(supply, req.auth!.sub);
      if (supply.status === 'CLOSED') {
        return res.json(
          await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS),
        );
      }
      if (['WITHDRAWN', 'SOLD_OUT', 'EXPIRED'].includes(effectiveSupplyStatus(supply))) {
        throw AppError.invalidTransition('Listing cannot be closed in its current state');
      }
      if (supply.reservedGrams > 0) {
        throw AppError.conflict('Cannot close a listing with active reservations');
      }
      const before = { status: supply.status };
      supply.status = 'CLOSED';
      await supply.save();
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'SUPPLY_CLOSED',
          resourceType: 'Supply',
          resourceId: supply._id.toString(),
          before,
          after: { status: 'CLOSED' },
          reason: body.reason ?? null,
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        listingEvent(
          'listing.supply.updated',
          'Supply',
          supply._id.toString(),
          {
            supplyId: supply._id.toString(),
            representativeId: supply.representativeId.toString(),
            stationId: supply.stationId.toString(),
            status: 'CLOSED',
            quantityGrams: supply.quantityGrams,
            expiresAt: supply.expiresAt.toISOString(),
          },
          req.header('x-correlation-id') ?? 'supply-close',
        ),
      );
      res.json(await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS));
    }),
  );

  router.post(
    `/api/v1${Routes.supplies.withdraw(':id')}`,
    auth,
    repOnly,
    validate({ params: idParams, body: withdrawSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, withdrawSchema);
      const supply = await runtime.db.models.Supply.findById(req.params.id);
      if (!supply) throw AppError.notFound('Supply listing not found');
      assertOwner(supply, req.auth!.sub);
      if (supply.status === 'WITHDRAWN') {
        return res.json(
          await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS),
        );
      }
      if (supply.reservedGrams > 0) {
        throw AppError.conflict('Cannot withdraw a listing with active reservations');
      }
      if (supply.soldGrams > 0) {
        throw AppError.invalidTransition('Sold supply cannot be withdrawn');
      }
      const before = { status: supply.status };
      supply.status = 'WITHDRAWN';
      await supply.save();
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'SUPPLY_WITHDRAWN',
          resourceType: 'Supply',
          resourceId: supply._id.toString(),
          before,
          after: { status: 'WITHDRAWN' },
          reason: body.reason ?? null,
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        listingEvent(
          'listing.supply.withdrawn',
          'Supply',
          supply._id.toString(),
          {
            supplyId: supply._id.toString(),
            representativeId: supply.representativeId.toString(),
            stationId: supply.stationId.toString(),
            status: 'WITHDRAWN',
            quantityGrams: supply.quantityGrams,
            expiresAt: supply.expiresAt.toISOString(),
          },
          req.header('x-correlation-id') ?? 'supply-withdraw',
        ),
      );
      res.json(await supplyView(supply, runtime.storage, runtime.env.KHAT_FRESHNESS_WINDOW_HOURS));
    }),
  );

  router.post(
    `/api/v1${Routes.supplies.photos(':id')}`,
    auth,
    repOnly,
    validate({ params: idParams }),
    upload.single('photo'),
    uploadErrorMiddleware,
    asyncHandler(async (req, res) => {
      if (!req.file) throw AppError.badRequest('A "photo" file is required');
      const supply = await runtime.db.models.Supply.findById(req.params.id);
      if (!supply) throw AppError.notFound('Supply listing not found');
      assertOwner(supply, req.auth!.sub);
      await assertSupplyFresh(supply);
      if (supply.photos.length >= 5) throw AppError.conflict('At most five photos are allowed');
      if (!['DRAFT', 'ACTIVE', 'PARTIALLY_RESERVED'].includes(supply.status)) {
        throw AppError.invalidTransition('Photos cannot be added in the current listing state');
      }
      const photo = await processPhoto(runtime, {
        buffer: req.file.buffer,
        resourceId: supply._id.toString(),
      });
      const photoId = new mongoose.Types.ObjectId();
      const updated = await runtime.db.models.Supply.findOneAndUpdate(
        {
          _id: supply._id,
          representativeId: req.auth!.sub,
          photos: { $size: supply.photos.length },
        },
        { $push: { photos: { _id: photoId, ...photo } } },
        { new: true },
      );
      if (!updated) {
        await runtime.storage.delete(photo.key);
        throw AppError.conflict('Listing changed while uploading; retry');
      }
      await enqueueOutboxEvent(
        runtime.db.outbox,
        listingEvent(
          'listing.supply.updated',
          'Supply',
          supply._id.toString(),
          {
            supplyId: supply._id.toString(),
            representativeId: supply.representativeId.toString(),
            stationId: supply.stationId.toString(),
            status: supply.status,
            quantityGrams: supply.quantityGrams,
            expiresAt: supply.expiresAt.toISOString(),
          },
          req.header('x-correlation-id') ?? 'supply-photo',
        ),
      );
      res.status(201).json({
        id: photoId.toString(),
        key: photo.key,
        url: await runtime.storage.publicUrl(photo.key),
        contentType: photo.contentType,
        sizeBytes: photo.sizeBytes,
        uploadedAt: photo.uploadedAt.toISOString(),
      });
    }),
  );

  router.delete(
    `/api/v1${Routes.supplies.photos(':id')}/:photoId`,
    auth,
    repOnly,
    validate({ params: z.object({ id: objectIdSchema, photoId: objectIdSchema }) }),
    asyncHandler(async (req, res) => {
      const supply = await runtime.db.models.Supply.findById(req.params.id);
      if (!supply) throw AppError.notFound('Supply listing not found');
      assertOwner(supply, req.auth!.sub);
      const photo = supply.photos.find((entry) => entry._id.toString() === req.params.photoId);
      if (!photo) throw AppError.notFound('Photo not found');
      supply.photos = supply.photos.filter((entry) => entry._id.toString() !== req.params.photoId);
      await supply.save();
      await runtime.storage.delete(photo.key).catch((error: unknown) => {
        runtime.logger.warn({ err: error, key: photo.key }, 'failed to delete stored photo');
      });
      res.status(204).send();
    }),
  );

  // Internal read contract used by the negotiations service.
  router.get(
    '/internal/supplies/:id',
    requireInternal(),
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const supply = await runtime.db.models.Supply.findById(req.params.id);
      if (!supply) throw AppError.notFound('Supply listing not found');
      res.json({
        id: supply._id.toString(),
        representativeId: supply.representativeId.toString(),
        stationId: supply.stationId.toString(),
        stationName: supply.stationName,
        quantityGrams: supply.quantityGrams,
        reservedGrams: supply.reservedGrams,
        soldGrams: supply.soldGrams,
        remainingGrams: Math.max(0, supply.quantityGrams - supply.reservedGrams - supply.soldGrams),
        status: effectiveSupplyStatus(supply),
        expiresAt: supply.expiresAt.toISOString(),
        availableAt: supply.availableAt.toISOString(),
      });
    }),
  );

  return router;
}
