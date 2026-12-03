import mongoose from 'mongoose';
import { Router } from 'express';
import { z } from 'zod';
import {
  Routes,
  acceptTermsSchema,
  createNegotiationSchema,
  declineNegotiationSchema,
  negotiationQuerySchema,
  objectIdSchema,
  proposeTermsSchema,
  type Role,
  type TradeTerms,
} from '@khat/contracts';
import {
  AppError,
  ErrorCode,
  asyncHandler,
  enqueueOutboxEvent,
  idempotency,
  pageMeta,
  requireInternal,
  skipFor,
  validate,
  validatedBody,
  withTransaction,
} from '@khat/platform';
import {
  acceptanceEvidence,
  appendNegotiationHistory,
  appendOrderHistory,
  calculateAmountMinor,
  orderReference,
  paymentPolicyFor,
  proposerRoleFor,
} from './domain.js';
import { tradingEvent } from './events.js';
import {
  assertVerifiedExporter,
  audit,
  authMiddleware,
  offerContext,
  releaseReservation,
  reserve,
  supplyContext,
  type TradingRuntime,
} from './http.js';
import type { NegotiationDocument, OrderDocument } from './models.js';
import { negotiationView, orderView } from './views.js';

const idParams = z.object({ id: objectIdSchema });
const withdrawSchema = z.object({ reason: z.string().trim().min(3).max(1000) });

function participantId(negotiation: NegotiationDocument, userId: string): boolean {
  return negotiation.sellerId.toString() === userId || negotiation.buyerId.toString() === userId;
}

function assertOpen(negotiation: NegotiationDocument): void {
  if (negotiation.status !== 'OPEN') {
    throw AppError.invalidTransition(`Negotiation is ${negotiation.status.toLowerCase()}`);
  }
  if (negotiation.expiresAt.getTime() <= Date.now()) {
    throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Negotiation has expired');
  }
}

async function validateTermsForResource(
  runtime: TradingRuntime,
  input: {
    stage: 'FARMER_TO_EXPORTER' | 'EXPORTER_TO_BUYER';
    listingId?: string;
    offerId?: string;
    terms: TradeTerms;
    actorId: string;
  },
): Promise<{ sellerId: string; buyerId: string; resourceExpiresAt: Date }> {
  if (input.stage === 'FARMER_TO_EXPORTER') {
    if (!input.listingId) throw AppError.badRequest('Supply listing is required');
    const context = await supplyContext(runtime, input.listingId);
    if (!['ACTIVE', 'PARTIALLY_RESERVED'].includes(context.status)) {
      throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Supply is no longer available');
    }
    const resourceExpiresAt = new Date(context.expiresAt);
    if (resourceExpiresAt.getTime() <= Date.now()) {
      throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Supply has expired');
    }
    if (input.terms.quantityGrams > context.remainingGrams) {
      throw new AppError(
        409,
        ErrorCode.INSUFFICIENT_QUANTITY,
        `Only ${context.remainingGrams} grams remain available`,
      );
    }
    if (input.terms.currency !== runtime.env.LOCAL_TRADE_CURRENCY) {
      throw AppError.badRequest(
        `Farmer-to-exporter negotiations must use ${runtime.env.LOCAL_TRADE_CURRENCY}`,
      );
    }
    return { sellerId: context.representativeId, buyerId: input.actorId, resourceExpiresAt };
  }
  if (!input.offerId) throw AppError.badRequest('Export offer is required');
  const context = await offerContext(runtime, input.offerId);
  if (!['ACTIVE', 'PARTIALLY_RESERVED'].includes(context.status)) {
    throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Offer is no longer available');
  }
  const resourceExpiresAt = new Date(context.availableUntil);
  if (resourceExpiresAt.getTime() <= Date.now()) {
    throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Offer has expired');
  }
  if (input.terms.quantityGrams > context.remainingGrams) {
    throw new AppError(
      409,
      ErrorCode.INSUFFICIENT_QUANTITY,
      `Only ${context.remainingGrams} grams remain available`,
    );
  }
  if (input.terms.currency !== context.currency) {
    throw AppError.badRequest(`Offer is priced in ${context.currency}`);
  }
  await assertVerifiedExporter(runtime, context.exporterId);
  return { sellerId: context.exporterId, buyerId: input.actorId, resourceExpiresAt };
}

export function createNegotiationRouter(runtime: TradingRuntime): Router {
  const router = Router();
  const auth = authMiddleware(runtime);
  const idempotencyRequired = idempotency({
    model: runtime.db.idempotency,
    required: true,
  });
  const idempotencyOptional = idempotency({ model: runtime.db.idempotency });

  router.get(
    `/api/v1${Routes.negotiations.list}`,
    auth,
    validate({ query: negotiationQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as z.infer<typeof negotiationQuerySchema>;
      const filter: Record<string, unknown> = {};
      if (req.auth!.role !== 'ADMIN') {
        if (query.role === 'buyer') filter.buyerId = req.auth!.sub;
        else if (query.role === 'seller') filter.sellerId = req.auth!.sub;
        else filter.$or = [{ buyerId: req.auth!.sub }, { sellerId: req.auth!.sub }];
      }
      if (query.stage) filter.stage = query.stage;
      if (query.status) filter.status = query.status;
      const [documents, total] = await Promise.all([
        runtime.db.models.Negotiation.find(filter)
          .sort({ updatedAt: -1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.models.Negotiation.countDocuments(filter),
      ]);
      res.json({
        items: documents.map((document) =>
          negotiationView(document as unknown as NegotiationDocument, req.auth!.sub),
        ),
        ...pageMeta(query, total),
      });
    }),
  );

  router.post(
    `/api/v1${Routes.negotiations.create}`,
    auth,
    validate({ body: createNegotiationSchema }),
    idempotencyRequired,
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, createNegotiationSchema);
      const actorId = req.auth!.sub;
      if (body.stage === 'FARMER_TO_EXPORTER' && req.auth!.role !== 'EXPORTER') {
        throw AppError.forbidden('Only licensed exporters can open a farmer-supply negotiation');
      }
      if (body.stage === 'EXPORTER_TO_BUYER' && req.auth!.role !== 'BUYER') {
        throw AppError.forbidden('Only foreign buyers can open an export-offer negotiation');
      }
      const resolution = await validateTermsForResource(runtime, {
        stage: body.stage,
        ...(body.stage === 'FARMER_TO_EXPORTER'
          ? { listingId: body.resourceId }
          : { offerId: body.resourceId }),
        terms: body.terms,
        actorId,
      });
      if (body.stage === 'FARMER_TO_EXPORTER') {
        await assertVerifiedExporter(runtime, resolution.buyerId);
      }
      const counterparty =
        resolution.sellerId === actorId ? resolution.buyerId : resolution.sellerId;
      const now = new Date();
      const expiresAt = new Date(
        Math.min(
          now.getTime() + runtime.env.NEGOTIATION_TTL_HOURS * 3600 * 1000,
          resolution.resourceExpiresAt.getTime(),
        ),
      );
      const seed = { history: [], lastHash: '0'.repeat(64) };
      const createdEntry = appendNegotiationHistory(seed, {
        action: 'NEGOTIATION_CREATED',
        actorId,
        actorRole: req.auth!.role,
        termsVersion: 1,
        terms: body.terms,
        message: body.message ?? null,
        occurredAt: now,
      });
      const [created] = await runtime.db.models.Negotiation.create([
        {
          stage: body.stage,
          status: 'OPEN',
          sellerId: resolution.sellerId,
          buyerId: resolution.buyerId,
          createdBy: actorId,
          listingId: body.stage === 'FARMER_TO_EXPORTER' ? body.resourceId : null,
          offerId: body.stage === 'EXPORTER_TO_BUYER' ? body.resourceId : null,
          currentTerms: body.terms,
          termsVersion: 1,
          currentTurnUserId: counterparty,
          currentTermsProposedBy: actorId,
          currentTermsProposedAt: now,
          expiresAt,
          history: [createdEntry],
          lastHash: createdEntry.hash,
        },
      ]);
      if (!created) throw AppError.internal();
      await audit(
        runtime,
        {
          actorId,
          action: 'NEGOTIATION_CREATED',
          resourceType: 'Negotiation',
          resourceId: created._id.toString(),
          after: {
            stage: body.stage,
            terms: body.terms,
            sellerId: resolution.sellerId,
            buyerId: resolution.buyerId,
          },
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        tradingEvent(
          'trading.negotiation.created',
          'Negotiation',
          created._id.toString(),
          {
            negotiationId: created._id.toString(),
            stage: body.stage,
            sellerId: resolution.sellerId,
            buyerId: resolution.buyerId,
            actorId,
            resourceId: body.resourceId,
            termsVersion: 1,
          },
          req.header('x-correlation-id') ?? 'negotiation-create',
        ),
      );
      res.status(201).json(negotiationView(created, actorId));
    }),
  );

  router.get(
    `/api/v1${Routes.negotiations.detail(':id')}`,
    auth,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const negotiation = await runtime.db.models.Negotiation.findById(req.params.id);
      if (!negotiation) throw AppError.notFound('Negotiation not found');
      if (req.auth!.role !== 'ADMIN' && !participantId(negotiation, req.auth!.sub)) {
        throw AppError.forbidden();
      }
      res.json(negotiationView(negotiation, req.auth!.sub));
    }),
  );

  router.post(
    `/api/v1${Routes.negotiations.propose(':id')}`,
    auth,
    validate({ params: idParams, body: proposeTermsSchema }),
    idempotencyOptional,
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, proposeTermsSchema);
      const negotiation = await runtime.db.models.Negotiation.findById(req.params.id);
      if (!negotiation) throw AppError.notFound('Negotiation not found');
      if (!participantId(negotiation, req.auth!.sub)) throw AppError.forbidden();
      assertOpen(negotiation);
      if (negotiation.currentTurnUserId?.toString() !== req.auth!.sub) {
        throw AppError.forbidden('It is not your turn to propose terms');
      }
      if (negotiation.termsVersion !== body.termsVersion) {
        throw AppError.conflict('Terms have changed; reload the negotiation');
      }
      const resolution = await validateTermsForResource(runtime, {
        stage: negotiation.stage,
        ...(negotiation.listingId ? { listingId: negotiation.listingId.toString() } : {}),
        ...(negotiation.offerId ? { offerId: negotiation.offerId.toString() } : {}),
        terms: body.terms,
        actorId: negotiation.buyerId.toString(),
      });
      if (negotiation.stage === 'FARMER_TO_EXPORTER') {
        await assertVerifiedExporter(runtime, resolution.buyerId);
      }
      const now = new Date();
      const entry = appendNegotiationHistory(negotiation, {
        action: 'COUNTER_OFFER_PROPOSED',
        actorId: req.auth!.sub,
        actorRole: req.auth!.role,
        termsVersion: negotiation.termsVersion + 1,
        terms: body.terms,
        message: body.message ?? null,
        occurredAt: now,
      });
      const counterparty =
        negotiation.sellerId.toString() === req.auth!.sub
          ? negotiation.buyerId.toString()
          : negotiation.sellerId.toString();
      const updated = await runtime.db.models.Negotiation.findOneAndUpdate(
        {
          _id: negotiation._id,
          status: 'OPEN',
          termsVersion: body.termsVersion,
          currentTurnUserId: new mongoose.Types.ObjectId(req.auth!.sub),
        },
        {
          $set: {
            currentTerms: body.terms,
            currentTurnUserId: counterparty,
            currentTermsProposedBy: req.auth!.sub,
            currentTermsProposedAt: now,
            lastHash: entry.hash,
          },
          $inc: { termsVersion: 1 },
          $push: { history: entry },
        },
        { new: true },
      );
      if (!updated) throw AppError.conflict('Negotiation changed; reload and retry');
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'COUNTER_OFFER_PROPOSED',
          resourceType: 'Negotiation',
          resourceId: updated._id.toString(),
          after: { termsVersion: updated.termsVersion, terms: body.terms },
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        tradingEvent(
          'trading.negotiation.offer_proposed',
          'Negotiation',
          updated._id.toString(),
          {
            negotiationId: updated._id.toString(),
            stage: updated.stage,
            sellerId: updated.sellerId.toString(),
            buyerId: updated.buyerId.toString(),
            actorId: req.auth!.sub,
            recipientId: counterparty,
            termsVersion: updated.termsVersion,
            isCounterOffer: true,
            quantityGrams: body.terms.quantityGrams,
            pricePerKgMinor: body.terms.pricePerKgMinor,
            currency: body.terms.currency,
          },
          req.header('x-correlation-id') ?? 'negotiation-proposal',
        ),
      );
      res.json(negotiationView(updated, req.auth!.sub));
    }),
  );

  router.post(
    `/api/v1${Routes.negotiations.accept(':id')}`,
    auth,
    validate({ params: idParams, body: acceptTermsSchema }),
    idempotencyRequired,
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, acceptTermsSchema);
      const negotiation = await runtime.db.models.Negotiation.findById(req.params.id);
      if (!negotiation) throw AppError.notFound('Negotiation not found');
      if (!participantId(negotiation, req.auth!.sub)) throw AppError.forbidden();
      assertOpen(negotiation);
      if (negotiation.currentTurnUserId?.toString() !== req.auth!.sub) {
        throw AppError.forbidden('Only the recipient of the current terms can accept');
      }
      if (negotiation.termsVersion !== body.termsVersion) {
        throw AppError.conflict('Terms have changed; reload the negotiation');
      }
      const resolution = await validateTermsForResource(runtime, {
        stage: negotiation.stage,
        ...(negotiation.listingId ? { listingId: negotiation.listingId.toString() } : {}),
        ...(negotiation.offerId ? { offerId: negotiation.offerId.toString() } : {}),
        terms: negotiation.currentTerms,
        actorId: negotiation.buyerId.toString(),
      });
      if (negotiation.stage === 'FARMER_TO_EXPORTER') {
        await assertVerifiedExporter(runtime, resolution.buyerId);
      }
      const amountMinor = calculateAmountMinor(
        negotiation.currentTerms.pricePerKgMinor,
        negotiation.currentTerms.quantityGrams,
      );
      const paymentPolicy = paymentPolicyFor(
        runtime.env,
        negotiation.stage === 'FARMER_TO_EXPORTER' ? 'PURCHASE' : 'SALE',
      );
      const orderId = new mongoose.Types.ObjectId();
      let reservation;
      try {
        reservation = await reserve(runtime, {
          resourceType: negotiation.stage === 'FARMER_TO_EXPORTER' ? 'SUPPLY' : 'OFFER',
          resourceId:
            negotiation.stage === 'FARMER_TO_EXPORTER'
              ? negotiation.listingId!.toString()
              : negotiation.offerId!.toString(),
          orderId: orderId.toString(),
          quantityGrams: negotiation.currentTerms.quantityGrams,
        });
      } catch (error) {
        if (error instanceof AppError && error.status < 500) {
          throw AppError.conflict(
            `Cannot accept: ${error.message}`,
            ErrorCode.INSUFFICIENT_QUANTITY,
          );
        }
        throw error;
      }

      const proposerId = negotiation.currentTermsProposedBy.toString();
      const proposerRole: Role = proposerRoleFor(negotiation, proposerId);
      const acceptorRole: Role = req.auth!.role;
      const acceptances = [
        {
          userId: proposerId,
          role: proposerRole,
          acceptedAt: negotiation.currentTermsProposedAt,
          termsVersion: negotiation.termsVersion,
          evidenceHash: acceptanceEvidence({
            negotiationId: negotiation._id.toString(),
            termsVersion: negotiation.termsVersion,
            terms: negotiation.currentTerms,
            userId: proposerId,
            role: proposerRole,
          }),
        },
        {
          userId: req.auth!.sub,
          role: acceptorRole,
          acceptedAt: new Date(),
          termsVersion: negotiation.termsVersion,
          evidenceHash: acceptanceEvidence({
            negotiationId: negotiation._id.toString(),
            termsVersion: negotiation.termsVersion,
            terms: negotiation.currentTerms,
            userId: req.auth!.sub,
            role: acceptorRole,
          }),
        },
      ];
      const status = paymentPolicy.required ? 'PENDING_PAYMENT' : 'CONFIRMED';
      const paymentStatus = paymentPolicy.required ? 'PENDING' : 'NOT_REQUIRED';
      const createdEntry = appendOrderHistory(
        { statusHistory: [], lastHash: '0'.repeat(64) },
        {
          from: null,
          to: status,
          actorId: null,
          reason: 'Order created from accepted negotiation',
        },
      );
      const acceptedHistory = appendNegotiationHistory(negotiation, {
        action: 'TERMS_ACCEPTED',
        actorId: req.auth!.sub,
        actorRole: req.auth!.role,
        termsVersion: negotiation.termsVersion,
        terms: negotiation.currentTerms,
        message: body.note ?? null,
      });
      const orderHistoryEntry = appendNegotiationHistory(
        { history: [...negotiation.history, acceptedHistory], lastHash: acceptedHistory.hash },
        {
          action: 'ORDER_CREATED',
          actorId: null,
          actorRole: null,
          termsVersion: negotiation.termsVersion,
          terms: negotiation.currentTerms,
          message: null,
        },
      );
      let order: OrderDocument | null = null;
      let updatedNegotiation: NegotiationDocument | null = null;
      try {
        await withTransaction(
          runtime.db.connection,
          runtime.db.transactionsEnabled,
          async (session) => {
            const accepted = await runtime.db.models.Negotiation.findOneAndUpdate(
              {
                _id: negotiation._id,
                status: 'OPEN',
                termsVersion: body.termsVersion,
                currentTurnUserId: new mongoose.Types.ObjectId(req.auth!.sub),
              },
              {
                $set: {
                  status: 'ACCEPTED',
                  currentTurnUserId: null,
                  orderId,
                  lastHash: orderHistoryEntry.hash,
                },
                $push: { history: { $each: [acceptedHistory, orderHistoryEntry] } },
              },
              { new: true, ...(session ? { session } : {}) },
            );
            if (!accepted) throw AppError.conflict('Negotiation changed; reload and retry');
            updatedNegotiation = accepted;
            const [createdOrder] = await runtime.db.models.Order.create(
              [
                {
                  _id: orderId,
                  reference: orderReference(
                    negotiation.stage === 'FARMER_TO_EXPORTER' ? 'PURCHASE' : 'SALE',
                  ),
                  type: negotiation.stage === 'FARMER_TO_EXPORTER' ? 'PURCHASE' : 'SALE',
                  negotiationId: negotiation._id,
                  sellerId: resolution.sellerId,
                  buyerId: resolution.buyerId,
                  listingId: negotiation.listingId,
                  offerId: negotiation.offerId,
                  terms: negotiation.currentTerms,
                  amountMinor,
                  currency: negotiation.currentTerms.currency,
                  status,
                  paymentStatus,
                  paymentRequired: paymentPolicy.required,
                  reservationId: reservation.reservationId,
                  acceptances,
                  statusHistory: [createdEntry],
                  lastHash: createdEntry.hash,
                },
              ],
              session ? { session } : {},
            );
            order = createdOrder as OrderDocument;
            if (!order) throw AppError.internal('Order creation failed');
            await audit(
              runtime,
              {
                actorId: req.auth!.sub,
                action: 'ORDER_CREATED',
                resourceType: 'Order',
                resourceId: order._id.toString(),
                after: {
                  type: order.type,
                  sellerId: resolution.sellerId,
                  buyerId: resolution.buyerId,
                  amountMinor,
                  currency: order.currency,
                },
              },
              session,
            );
            await enqueueOutboxEvent(
              runtime.db.outbox,
              tradingEvent(
                'trading.negotiation.terms_accepted',
                'Negotiation',
                negotiation._id.toString(),
                {
                  negotiationId: negotiation._id.toString(),
                  stage: negotiation.stage,
                  sellerId: resolution.sellerId,
                  buyerId: resolution.buyerId,
                  acceptedBy: req.auth!.sub,
                  termsVersion: negotiation.termsVersion,
                  orderId: orderId.toString(),
                },
                req.header('x-correlation-id') ?? 'terms-accepted',
              ),
              session,
            );
            await enqueueOutboxEvent(
              runtime.db.outbox,
              tradingEvent(
                'trading.order.created',
                'Order',
                order._id.toString(),
                {
                  orderId: order._id.toString(),
                  reference: order.reference,
                  type: order.type,
                  sellerId: resolution.sellerId,
                  buyerId: resolution.buyerId,
                  amountMinor,
                  currency: order.currency,
                  status,
                  paymentRequired: paymentPolicy.required,
                  paymentPolicy,
                },
                req.header('x-correlation-id') ?? 'order-created',
              ),
              session,
            );
          },
        );
      } catch (error) {
        try {
          await releaseReservation(runtime, reservation.reservationId, 'order creation failed');
        } catch (releaseError) {
          runtime.logger.fatal(
            {
              err: releaseError,
              reservationId: reservation.reservationId,
              orderId: orderId.toString(),
            },
            'failed to release reservation after order creation failure',
          );
        }
        throw error;
      }
      if (!order || !updatedNegotiation) throw AppError.internal();
      res.status(201).json({
        order: orderView(order as OrderDocument),
        negotiation: negotiationView(updatedNegotiation as NegotiationDocument, req.auth!.sub),
        reservationRemainingGrams: reservation.remainingGrams,
      });
    }),
  );

  router.post(
    `/api/v1${Routes.negotiations.decline(':id')}`,
    auth,
    validate({ params: idParams, body: declineNegotiationSchema }),
    idempotencyOptional,
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, declineNegotiationSchema);
      const negotiation = await runtime.db.models.Negotiation.findById(req.params.id);
      if (!negotiation) throw AppError.notFound('Negotiation not found');
      if (!participantId(negotiation, req.auth!.sub)) throw AppError.forbidden();
      assertOpen(negotiation);
      const entry = appendNegotiationHistory(negotiation, {
        action: 'DECLINED',
        actorId: req.auth!.sub,
        actorRole: req.auth!.role,
        termsVersion: negotiation.termsVersion,
        terms: negotiation.currentTerms,
        message: body.reason,
      });
      const updated = await runtime.db.models.Negotiation.findOneAndUpdate(
        { _id: negotiation._id, status: 'OPEN', termsVersion: negotiation.termsVersion },
        {
          $set: { status: 'DECLINED', currentTurnUserId: null, lastHash: entry.hash },
          $push: { history: entry },
        },
        { new: true },
      );
      if (!updated) throw AppError.conflict('Negotiation changed; reload and retry');
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'NEGOTIATION_DECLINED',
          resourceType: 'Negotiation',
          resourceId: updated._id.toString(),
          reason: body.reason,
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        tradingEvent(
          'trading.negotiation.declined',
          'Negotiation',
          updated._id.toString(),
          {
            negotiationId: updated._id.toString(),
            stage: updated.stage,
            sellerId: updated.sellerId.toString(),
            buyerId: updated.buyerId.toString(),
            actorId: req.auth!.sub,
            reason: body.reason,
          },
          req.header('x-correlation-id') ?? 'negotiation-declined',
        ),
      );
      res.json(negotiationView(updated, req.auth!.sub));
    }),
  );

  router.post(
    `/api/v1${Routes.negotiations.withdraw(':id')}`,
    auth,
    validate({ params: idParams, body: withdrawSchema }),
    idempotencyOptional,
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, withdrawSchema);
      const negotiation = await runtime.db.models.Negotiation.findById(req.params.id);
      if (!negotiation) throw AppError.notFound('Negotiation not found');
      if (!participantId(negotiation, req.auth!.sub)) throw AppError.forbidden();
      assertOpen(negotiation);
      const entry = appendNegotiationHistory(negotiation, {
        action: 'WITHDRAWN',
        actorId: req.auth!.sub,
        actorRole: req.auth!.role,
        termsVersion: negotiation.termsVersion,
        terms: negotiation.currentTerms,
        message: body.reason,
      });
      const updated = await runtime.db.models.Negotiation.findOneAndUpdate(
        { _id: negotiation._id, status: 'OPEN', termsVersion: negotiation.termsVersion },
        {
          $set: { status: 'WITHDRAWN', currentTurnUserId: null, lastHash: entry.hash },
          $push: { history: entry },
        },
        { new: true },
      );
      if (!updated) throw AppError.conflict('Negotiation changed; reload and retry');
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'NEGOTIATION_WITHDRAWN',
          resourceType: 'Negotiation',
          resourceId: updated._id.toString(),
          reason: body.reason,
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        tradingEvent(
          'trading.negotiation.withdrawn',
          'Negotiation',
          updated._id.toString(),
          {
            negotiationId: updated._id.toString(),
            stage: updated.stage,
            sellerId: updated.sellerId.toString(),
            buyerId: updated.buyerId.toString(),
            actorId: req.auth!.sub,
            reason: body.reason,
          },
          req.header('x-correlation-id') ?? 'negotiation-withdrawn',
        ),
      );
      res.json(negotiationView(updated, req.auth!.sub));
    }),
  );

  router.post(
    '/internal/jobs/expire-negotiations',
    requireInternal(),
    asyncHandler(async (req, res) => {
      const candidates = await runtime.db.models.Negotiation.find({
        status: 'OPEN',
        expiresAt: { $lte: new Date() },
      })
        .sort({ expiresAt: 1 })
        .limit(500);
      let expired = 0;
      for (const negotiation of candidates) {
        const entry = appendNegotiationHistory(negotiation, {
          action: 'EXPIRED',
          actorId: null,
          actorRole: null,
          termsVersion: negotiation.termsVersion,
          terms: negotiation.currentTerms,
          message: 'Negotiation time limit elapsed',
        });
        const updated = await runtime.db.models.Negotiation.findOneAndUpdate(
          { _id: negotiation._id, status: 'OPEN' },
          {
            $set: { status: 'EXPIRED', currentTurnUserId: null, lastHash: entry.hash },
            $push: { history: entry },
          },
          { new: true },
        );
        if (!updated) continue;
        expired += 1;
        await enqueueOutboxEvent(
          runtime.db.outbox,
          tradingEvent(
            'trading.negotiation.expired',
            'Negotiation',
            updated._id.toString(),
            {
              negotiationId: updated._id.toString(),
              stage: updated.stage,
              sellerId: updated.sellerId.toString(),
              buyerId: updated.buyerId.toString(),
              expiresAt: updated.expiresAt.toISOString(),
            },
            req.internal?.correlationId ?? 'negotiation-expiry',
          ),
        );
      }
      res.json({ expired });
    }),
  );

  return router;
}
