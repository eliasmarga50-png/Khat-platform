import mongoose, { type ClientSession } from 'mongoose';
import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  InternalOrderViewSchema,
  InternalUserContextSchema,
  Routes,
  createOfferSchema,
  offerQuerySchema,
  objectIdSchema,
  paginationQuerySchema,
  updateOfferSchema,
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
  exporterOnly,
  uploadErrorMiddleware,
  type ListingsRuntime,
} from './http.js';
import type { OfferDocument, OfferAllocationDocument } from './models.js';
import { processPhoto } from './photo.js';
import { allocationView, effectiveOfferStatus, offerView } from './views.js';

const idParams = z.object({ id: objectIdSchema });
const withdrawSchema = z.object({ reason: z.string().trim().max(500).optional() });

async function verifiedExporter(runtime: ListingsRuntime, userId: string) {
  const context = await runtime.identity.request({
    baseUrl: runtime.env.IDENTITY_SERVICE_URL,
    method: 'GET',
    path: `/internal/users/${userId}/context`,
    schema: InternalUserContextSchema,
  });
  if (context.role !== 'EXPORTER' || context.status !== 'ACTIVE') {
    throw AppError.forbidden('Only active exporters can manage export offers');
  }
  if (context.exporterVerificationStatus !== 'APPROVED') {
    throw new AppError(
      403,
      ErrorCode.EXPORTER_NOT_VERIFIED,
      'Exporter license must be approved before offering supply',
    );
  }
  return context;
}

async function fetchPurchaseOrder(runtime: ListingsRuntime, orderId: string, exporterId: string) {
  const order = await runtime.trading.request({
    baseUrl: runtime.env.TRADING_SERVICE_URL,
    method: 'GET',
    path: `/internal/orders/${orderId}/offer-source`,
    schema: InternalOrderViewSchema,
  });
  if (order.type !== 'PURCHASE' || order.buyerId !== exporterId) {
    throw AppError.forbidden('Purchase order does not belong to this exporter');
  }
  if (order.status !== 'COMPLETED') {
    throw AppError.conflict('Only completed purchase orders can be offered for export');
  }
  if (!order.listingId) throw AppError.conflict('Purchase order has no source supply listing');
  return order;
}

async function ensureAllocation(
  runtime: ListingsRuntime,
  orderId: string,
  exporterId: string,
  totalGrams: number,
): Promise<OfferAllocationDocument> {
  let allocation = await runtime.db.models.OfferAllocation.findOne({
    sourcePurchaseOrderId: orderId,
  });
  if (!allocation) {
    try {
      allocation = await runtime.db.models.OfferAllocation.create({
        sourcePurchaseOrderId: orderId,
        exporterId,
        totalGrams,
        allocatedGrams: 0,
      });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      allocation = await runtime.db.models.OfferAllocation.findOne({
        sourcePurchaseOrderId: orderId,
      });
    }
  }
  if (!allocation) throw AppError.internal('Unable to create inventory allocation');
  if (allocation.exporterId.toString() !== exporterId) throw AppError.forbidden();
  if (allocation.totalGrams !== totalGrams) {
    throw AppError.conflict('Inventory allocation no longer matches the purchase order');
  }
  return allocation;
}

async function allocateGrams(
  runtime: ListingsRuntime,
  allocationId: mongoose.Types.ObjectId,
  grams: number,
): Promise<void> {
  const updated = await runtime.db.models.OfferAllocation.findOneAndUpdate(
    {
      _id: allocationId,
      $expr: { $lte: [{ $add: ['$allocatedGrams', grams] }, '$totalGrams'] },
    },
    { $inc: { allocatedGrams: grams } },
    { new: true },
  );
  if (!updated) throw AppError.conflict('Insufficient purchased inventory for this offer');
}

async function releaseGrams(
  runtime: ListingsRuntime,
  allocationId: mongoose.Types.ObjectId,
  grams: number,
  session?: ClientSession | null,
): Promise<void> {
  if (grams <= 0) return;
  await runtime.db.models.OfferAllocation.updateOne(
    { _id: allocationId },
    { $inc: { allocatedGrams: -grams } },
    session ? { session } : {},
  );
}

export async function releaseOfferAllocation(
  runtime: ListingsRuntime,
  offer: OfferDocument,
  session?: ClientSession | null,
): Promise<void> {
  const free = Math.max(0, offer.quantityGrams - offer.soldGrams - offer.reservedGrams);
  if (free === 0) return;
  const allocation = await runtime.db.models.OfferAllocation.findOne({
    sourcePurchaseOrderId: offer.sourcePurchaseOrderId,
  });
  if (allocation) await releaseGrams(runtime, allocation._id, free, session);
}

function listFilter(_runtime: ListingsRuntime, req: Request) {
  const query = req.validated.query as z.infer<typeof offerQuerySchema>;
  const now = new Date();
  const filter: Record<string, unknown> = {};
  const exprClauses: Record<string, unknown>[] = [];
  const role = req.auth!.role;
  const isCurrentView =
    role === 'BUYER' || (role === 'EXPORTER' && query.view === 'current') || (role === 'ADMIN' && query.view === 'current');

  if (role === 'BUYER') {
    if (query.view === 'mine' || query.view === 'all') throw AppError.forbidden();
    filter.status = { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] };
    filter.availableUntil = { $gt: now };
  } else if (role === 'EXPORTER') {
    if (query.view === 'all') throw AppError.forbidden();
    filter.exporterId = new mongoose.Types.ObjectId(req.auth!.sub);
    if (query.view !== 'mine') {
      filter.status = { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] };
      filter.availableUntil = { $gt: now };
    }
  } else if (role === 'ADMIN') {
    if (query.view !== 'all') {
      filter.status = { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] };
      filter.availableUntil = { $gt: now };
    }
  } else {
    throw AppError.forbidden();
  }
  if (isCurrentView) {
    exprClauses.push({
      $gt: [{ $subtract: ['$quantityGrams', { $add: ['$reservedGrams', '$soldGrams'] }] }, 0],
    });
  }
  if (query.currency) filter.currency = query.currency;
  if (query.minQuantityGrams) {
    exprClauses.push({
      $gte: [
        { $subtract: ['$quantityGrams', { $add: ['$reservedGrams', '$soldGrams'] }] },
        query.minQuantityGrams,
      ],
    });
  }
  if (query.status && (role === 'ADMIN' || role === 'EXPORTER') && !isCurrentView) {
    filter.status = query.status;
  }
  if (query.q) {
    const regex = new RegExp(escapeRegex(query.q), 'i');
    filter.$or = [{ title: regex }, { description: regex }];
  }
  if (exprClauses.length === 1) {
    filter.$expr = exprClauses[0];
  } else if (exprClauses.length > 1) {
    filter.$expr = { $and: exprClauses };
  }
  const sort: Record<string, 1 | -1> = { [query.sort]: query.order === 'asc' ? 1 : -1 };
  return { query, filter, sort };
}

export function createOfferRouter(runtime: ListingsRuntime): Router {
  const router = Router();
  const auth = authMiddleware(runtime);
  const idempotentCreate = idempotency({ model: runtime.db.idempotency, required: true });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: runtime.env.UPLOAD_MAX_BYTES, files: 1 },
  });

  router.get(
    `/api/v1${Routes.offers.list}`,
    auth,
    validate({ query: offerQuerySchema }),
    asyncHandler(async (req, res) => {
      const { query, filter, sort } = listFilter(runtime, req);
      const [documents, total] = await Promise.all([
        runtime.db.models.Offer.find(filter)
          .sort(sort)
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.models.Offer.countDocuments(filter),
      ]);
      const items = await Promise.all(
        documents.map((document) =>
          offerView(document as unknown as OfferDocument, runtime.storage),
        ),
      );
      res.json({ items, ...pageMeta(query, total) });
    }),
  );

  router.get(
    `/api/v1${Routes.offers.inventory}`,
    auth,
    exporterOnly,
    validate({ query: paginationQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as z.infer<typeof paginationQuerySchema>;
      const filter = { exporterId: new mongoose.Types.ObjectId(req.auth!.sub) };
      const [allocations, total] = await Promise.all([
        runtime.db.models.OfferAllocation.find(filter)
          .sort({ createdAt: -1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.models.OfferAllocation.countDocuments(filter),
      ]);
      res.json({
        items: allocations.map((allocation) =>
          allocationView(allocation as unknown as OfferAllocationDocument),
        ),
        ...pageMeta(query, total),
      });
    }),
  );

  router.post(
    `/api/v1${Routes.offers.create}`,
    auth,
    exporterOnly,
    validate({ body: createOfferSchema }),
    idempotentCreate,
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, createOfferSchema);
      await verifiedExporter(runtime, req.auth!.sub);
      const order = await fetchPurchaseOrder(runtime, body.sourcePurchaseOrderId, req.auth!.sub);
      if (!order.listingId) throw AppError.conflict('Purchase order lacks a source listing');
      if (body.quantityGrams > order.terms.quantityGrams) {
        throw AppError.badRequest('Offer quantity exceeds the purchased quantity');
      }
      const supply = await runtime.db.models.Supply.findById(order.listingId);
      if (!supply || supply.expiresAt.getTime() <= Date.now()) {
        throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Source supply has expired');
      }
      const availableUntil = new Date(body.availableUntil);
      if (availableUntil.getTime() > supply.expiresAt.getTime()) {
        throw AppError.badRequest('Export offer cannot outlive the source khat freshness window');
      }
      const allocation = await ensureAllocation(
        runtime,
        body.sourcePurchaseOrderId,
        req.auth!.sub,
        order.terms.quantityGrams,
      );
      await allocateGrams(runtime, allocation._id, body.quantityGrams);
      let offer: OfferDocument | null = null;
      try {
        await withTransaction(
          runtime.db.connection,
          runtime.db.transactionsEnabled,
          async (session) => {
            const [created] = await runtime.db.models.Offer.create(
              [
                {
                  exporterId: req.auth!.sub,
                  sourcePurchaseOrderId: body.sourcePurchaseOrderId,
                  title: body.title,
                  description: body.description ?? null,
                  quantityGrams: body.quantityGrams,
                  pricePerKgMinor: body.pricePerKgMinor,
                  currency: body.currency,
                  quality: body.quality,
                  availableUntil,
                  collectionTerms: body.collectionTerms ?? null,
                  deliveryTerms: body.deliveryTerms ?? null,
                  status: 'DRAFT',
                },
              ],
              session ? { session } : {},
            );
            offer = created as OfferDocument;
            if (!offer) throw AppError.internal('Offer creation failed');
            await audit(
              runtime,
              {
                actorId: req.auth!.sub,
                action: 'OFFER_CREATED',
                resourceType: 'Offer',
                resourceId: offer._id.toString(),
                after: {
                  sourcePurchaseOrderId: body.sourcePurchaseOrderId,
                  quantityGrams: body.quantityGrams,
                  pricePerKgMinor: body.pricePerKgMinor,
                  currency: body.currency,
                },
              },
              session,
            );
            await enqueueOutboxEvent(
              runtime.db.outbox,
              listingEvent(
                'listing.offer.created',
                'Offer',
                offer._id.toString(),
                {
                  offerId: offer._id.toString(),
                  exporterId: req.auth!.sub,
                  status: 'DRAFT',
                  quantityGrams: body.quantityGrams,
                  availableUntil: availableUntil.toISOString(),
                },
                req.header('x-correlation-id') ?? 'offer-create',
              ),
              session,
            );
          },
        );
      } catch (error) {
        await releaseGrams(runtime, allocation._id, body.quantityGrams);
        throw error;
      }
      if (!offer) throw AppError.internal();
      res.status(201).json(await offerView(offer as OfferDocument, runtime.storage));
    }),
  );

  router.get(
    `/api/v1${Routes.offers.detail(':id')}`,
    auth,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const offer = await runtime.db.models.Offer.findById(req.params.id);
      if (!offer) throw AppError.notFound('Offer not found');
      const role = req.auth!.role;
      if (role === 'EXPORTER' && offer.exporterId.toString() !== req.auth!.sub) {
        throw AppError.forbidden();
      }
      if (role === 'BUYER') {
        const eff = effectiveOfferStatus(offer);
        if (eff === 'EXPIRED') {
          throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'This offer has expired');
        }
        if (!['ACTIVE', 'PARTIALLY_RESERVED'].includes(eff)) {
          throw AppError.forbidden('Offer is not currently available');
        }
      }
      if (!['EXPORTER', 'BUYER', 'ADMIN'].includes(role)) throw AppError.forbidden();
      res.json(await offerView(offer, runtime.storage));
    }),
  );

  router.patch(
    `/api/v1${Routes.offers.update(':id')}`,
    auth,
    exporterOnly,
    validate({ params: idParams, body: updateOfferSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, updateOfferSchema);
      const offer = await runtime.db.models.Offer.findById(req.params.id);
      if (!offer) throw AppError.notFound('Offer not found');
      if (offer.exporterId.toString() !== req.auth!.sub) throw AppError.forbidden();
      if (effectiveOfferStatus(offer) === 'EXPIRED') {
        throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Offer has expired');
      }
      if (offer.reservedGrams > 0 || offer.soldGrams > 0) {
        throw AppError.conflict('Offer has reservations or sales and cannot be edited');
      }
      if (!['DRAFT', 'ACTIVE'].includes(offer.status)) {
        throw AppError.invalidTransition('Offer cannot be edited in its current state');
      }
      if (body.availableUntil) {
        const sourceOrder = await runtime.trading.request({
          baseUrl: runtime.env.TRADING_SERVICE_URL,
          method: 'GET',
          path: `/internal/orders/${offer.sourcePurchaseOrderId.toString()}/offer-source`,
          schema: InternalOrderViewSchema,
        });
        if (sourceOrder.listingId) {
          const sourceSupply = await runtime.db.models.Supply.findById(sourceOrder.listingId);
          if (
            !sourceSupply ||
            new Date(body.availableUntil).getTime() > sourceSupply.expiresAt.getTime()
          ) {
            throw AppError.badRequest('Offer cannot outlive the source freshness window');
          }
        }
        offer.availableUntil = new Date(body.availableUntil);
      }
      if (body.title !== undefined) offer.title = body.title;
      if (body.description !== undefined) offer.description = body.description;
      if (body.pricePerKgMinor !== undefined) offer.pricePerKgMinor = body.pricePerKgMinor;
      if (body.collectionTerms !== undefined) offer.collectionTerms = body.collectionTerms;
      if (body.deliveryTerms !== undefined) offer.deliveryTerms = body.deliveryTerms;
      await offer.save();
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'OFFER_UPDATED',
          resourceType: 'Offer',
          resourceId: offer._id.toString(),
          after: body,
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        listingEvent(
          'listing.offer.created',
          'Offer',
          offer._id.toString(),
          {
            offerId: offer._id.toString(),
            exporterId: offer.exporterId.toString(),
            status: offer.status,
            quantityGrams: offer.quantityGrams,
            availableUntil: offer.availableUntil.toISOString(),
          },
          req.header('x-correlation-id') ?? 'offer-update',
        ),
      );
      res.json(await offerView(offer, runtime.storage));
    }),
  );

  router.post(
    `/api/v1${Routes.offers.publish(':id')}`,
    auth,
    exporterOnly,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const offer = await runtime.db.models.Offer.findById(req.params.id);
      if (!offer) throw AppError.notFound('Offer not found');
      if (offer.exporterId.toString() !== req.auth!.sub) throw AppError.forbidden();
      await verifiedExporter(runtime, req.auth!.sub);
      if (offer.status === 'ACTIVE' || offer.status === 'PARTIALLY_RESERVED') {
        return res.json(await offerView(offer, runtime.storage));
      }
      if (!['DRAFT', 'SUSPENDED'].includes(offer.status)) {
        throw AppError.invalidTransition('Only draft or suspended offers can be published');
      }
      if (offer.availableUntil.getTime() <= Date.now()) {
        throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Offer has expired');
      }
      const sourceOrder = await fetchPurchaseOrder(
        runtime,
        offer.sourcePurchaseOrderId.toString(),
        req.auth!.sub,
      );
      if (!sourceOrder.listingId) throw AppError.conflict('Source listing missing');
      const supply = await runtime.db.models.Supply.findById(sourceOrder.listingId);
      if (!supply || supply.expiresAt.getTime() <= Date.now()) {
        throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Source supply has expired');
      }
      offer.status = 'ACTIVE';
      await offer.save();
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'OFFER_PUBLISHED',
          resourceType: 'Offer',
          resourceId: offer._id.toString(),
          after: { status: 'ACTIVE' },
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        listingEvent(
          'listing.offer.published',
          'Offer',
          offer._id.toString(),
          {
            offerId: offer._id.toString(),
            exporterId: offer.exporterId.toString(),
            status: 'ACTIVE',
            quantityGrams: offer.quantityGrams,
            availableUntil: offer.availableUntil.toISOString(),
          },
          req.header('x-correlation-id') ?? 'offer-publish',
        ),
      );
      res.json(await offerView(offer, runtime.storage));
    }),
  );

  router.post(
    `/api/v1${Routes.offers.suspend(':id')}`,
    auth,
    validate({ params: idParams, body: withdrawSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, withdrawSchema);
      if (!['EXPORTER', 'ADMIN'].includes(req.auth!.role)) throw AppError.forbidden();
      const offer = await runtime.db.models.Offer.findById(req.params.id);
      if (!offer) throw AppError.notFound('Offer not found');
      if (req.auth!.role === 'EXPORTER' && offer.exporterId.toString() !== req.auth!.sub) {
        throw AppError.forbidden();
      }
      if (offer.status === 'SUSPENDED') return res.json(await offerView(offer, runtime.storage));
      if (['WITHDRAWN', 'SOLD_OUT', 'CLOSED', 'EXPIRED'].includes(effectiveOfferStatus(offer))) {
        throw AppError.invalidTransition('Offer cannot be suspended in its current state');
      }
      if (offer.reservedGrams > 0) {
        throw AppError.conflict('Cannot suspend an offer with active reservations');
      }
      const before = { status: offer.status };
      offer.status = 'SUSPENDED';
      await offer.save();
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'OFFER_SUSPENDED',
          resourceType: 'Offer',
          resourceId: offer._id.toString(),
          before,
          after: { status: 'SUSPENDED' },
          reason: body.reason ?? null,
        },
        null,
      );
      res.json(await offerView(offer, runtime.storage));
    }),
  );

  router.post(
    `/api/v1${Routes.offers.close(':id')}`,
    auth,
    exporterOnly,
    validate({ params: idParams, body: withdrawSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, withdrawSchema);
      const offer = await runtime.db.models.Offer.findById(req.params.id);
      if (!offer) throw AppError.notFound('Offer not found');
      if (offer.exporterId.toString() !== req.auth!.sub) throw AppError.forbidden();
      if (offer.status === 'CLOSED') return res.json(await offerView(offer, runtime.storage));
      if (['WITHDRAWN', 'SOLD_OUT', 'EXPIRED'].includes(effectiveOfferStatus(offer))) {
        throw AppError.invalidTransition('Offer cannot be closed in its current state');
      }
      if (offer.reservedGrams > 0) {
        throw AppError.conflict('Cannot close an offer with active reservations');
      }
      const before = { status: offer.status };
      offer.status = 'CLOSED';
      await offer.save();
      await releaseOfferAllocation(runtime, offer);
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'OFFER_CLOSED',
          resourceType: 'Offer',
          resourceId: offer._id.toString(),
          before,
          after: { status: 'CLOSED' },
          reason: body.reason ?? null,
        },
        null,
      );
      res.json(await offerView(offer, runtime.storage));
    }),
  );

  router.post(
    `/api/v1${Routes.offers.withdraw(':id')}`,
    auth,
    exporterOnly,
    validate({ params: idParams, body: withdrawSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, withdrawSchema);
      const offer = await runtime.db.models.Offer.findById(req.params.id);
      if (!offer) throw AppError.notFound('Offer not found');
      if (offer.exporterId.toString() !== req.auth!.sub) throw AppError.forbidden();
      if (offer.status === 'WITHDRAWN') return res.json(await offerView(offer, runtime.storage));
      if (['CLOSED', 'EXPIRED', 'SOLD_OUT'].includes(effectiveOfferStatus(offer))) {
        throw AppError.invalidTransition('Offer cannot be withdrawn in its current state');
      }
      if (offer.reservedGrams > 0) {
        throw AppError.conflict('Cannot withdraw an offer with active reservations');
      }
      if (offer.soldGrams > 0) {
        throw AppError.invalidTransition('Sold offer cannot be withdrawn; close it instead');
      }
      offer.status = 'WITHDRAWN';
      await offer.save();
      await releaseOfferAllocation(runtime, offer);
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'OFFER_WITHDRAWN',
          resourceType: 'Offer',
          resourceId: offer._id.toString(),
          after: { status: 'WITHDRAWN' },
          reason: body.reason ?? null,
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        listingEvent(
          'listing.offer.withdrawn',
          'Offer',
          offer._id.toString(),
          {
            offerId: offer._id.toString(),
            exporterId: offer.exporterId.toString(),
            status: 'WITHDRAWN',
            quantityGrams: offer.quantityGrams,
            availableUntil: offer.availableUntil.toISOString(),
          },
          req.header('x-correlation-id') ?? 'offer-withdraw',
        ),
      );
      res.json(await offerView(offer, runtime.storage));
    }),
  );

  router.post(
    `/api/v1${Routes.offers.photos(':id')}`,
    auth,
    exporterOnly,
    validate({ params: idParams }),
    upload.single('photo'),
    uploadErrorMiddleware,
    asyncHandler(async (req, res) => {
      if (!req.file) throw AppError.badRequest('A "photo" file is required');
      const offer = await runtime.db.models.Offer.findById(req.params.id);
      if (!offer) throw AppError.notFound('Offer not found');
      if (offer.exporterId.toString() !== req.auth!.sub) throw AppError.forbidden();
      if (offer.photos.length >= 5) throw AppError.conflict('At most five photos are allowed');
      if (!['DRAFT', 'ACTIVE', 'PARTIALLY_RESERVED'].includes(offer.status)) {
        throw AppError.invalidTransition('Photos cannot be added in the current offer state');
      }
      const photo = await processPhoto(runtime, {
        buffer: req.file.buffer,
        resourceId: offer._id.toString(),
      });
      const photoId = new mongoose.Types.ObjectId();
      const updated = await runtime.db.models.Offer.findOneAndUpdate(
        { _id: offer._id, exporterId: req.auth!.sub, photos: { $size: offer.photos.length } },
        { $push: { photos: { _id: photoId, ...photo } } },
        { new: true },
      );
      if (!updated) {
        await runtime.storage.delete(photo.key);
        throw AppError.conflict('Offer changed while uploading; retry');
      }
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
    `/api/v1${Routes.offers.photos(':id')}/:photoId`,
    auth,
    exporterOnly,
    validate({ params: z.object({ id: objectIdSchema, photoId: objectIdSchema }) }),
    asyncHandler(async (req, res) => {
      const offer = await runtime.db.models.Offer.findById(req.params.id);
      if (!offer) throw AppError.notFound('Offer not found');
      if (offer.exporterId.toString() !== req.auth!.sub) throw AppError.forbidden();
      const photo = offer.photos.find((entry) => entry._id.toString() === req.params.photoId);
      if (!photo) throw AppError.notFound('Photo not found');
      offer.photos = offer.photos.filter((entry) => entry._id.toString() !== req.params.photoId);
      await offer.save();
      await runtime.storage.delete(photo.key).catch((error: unknown) => {
        runtime.logger.warn({ err: error, key: photo.key }, 'failed to delete stored photo');
      });
      res.status(204).send();
    }),
  );

  router.get(
    '/internal/offers/:id/purchase-validation',
    requireInternal(),
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const offer = await runtime.db.models.Offer.findById(req.params.id);
      if (!offer) throw AppError.notFound('Offer not found');
      if (
        effectiveOfferStatus(offer) !== 'ACTIVE' &&
        effectiveOfferStatus(offer) !== 'PARTIALLY_RESERVED'
      ) {
        throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Offer is not currently available');
      }
      res.json({
        offerId: offer._id.toString(),
        exporterId: offer.exporterId.toString(),
        remainingGrams: Math.max(0, offer.quantityGrams - offer.reservedGrams - offer.soldGrams),
        pricePerKgMinor: offer.pricePerKgMinor,
        currency: offer.currency,
        availableUntil: offer.availableUntil.toISOString(),
        status: effectiveOfferStatus(offer),
      });
    }),
  );

  return router;
}
