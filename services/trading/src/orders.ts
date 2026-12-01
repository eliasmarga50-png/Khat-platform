import { Router } from 'express';
import { z } from 'zod';
import {
  InternalOrderViewSchema,
  Routes,
  initiateOrderPaymentSchema,
  objectIdSchema,
  orderActionSchema,
  orderQuerySchema,
  orderReadySchema,
} from '@khat/contracts';
import {
  AppError,
  ErrorCode,
  asyncHandler,
  enqueueOutboxEvent,
  pageMeta,
  requireInternal,
  skipFor,
  validate,
  validatedBody,
  withTransaction,
} from '@khat/platform';
import {
  appendOrderHistory,
  paymentPolicyFor,
  paymentSupports,
  stageFor,
} from './domain.js';
import { tradingEvent } from './events.js';
import {
  audit,
  authMiddleware,
  consumeReservation,
  createPaymentIntent,
  releaseReservation,
  type TradingRuntime,
} from './http.js';
import type { OrderDocument } from './models.js';
import { orderView } from './views.js';

const idParams = z.object({ id: objectIdSchema });

function participant(order: OrderDocument, userId: string): boolean {
  return order.sellerId.toString() === userId || order.buyerId.toString() === userId;
}

function paymentContext(order: OrderDocument) {
  return {
    id: order._id.toString(),
    type: order.type,
    sellerId: order.sellerId.toString(),
    buyerId: order.buyerId.toString(),
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentRequired: order.paymentRequired,
    amountMinor: order.amountMinor,
    currency: order.currency,
    paymentIntentId: order.paymentIntentId,
  };
}

export function createOrderRouter(runtime: TradingRuntime): Router {
  const router = Router();
  const auth = authMiddleware(runtime);

  router.get(
    `/api/v1${Routes.orders.list}`,
    auth,
    validate({ query: orderQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as z.infer<typeof orderQuerySchema>;
      const filter: Record<string, unknown> = {};
      if (req.auth!.role !== 'ADMIN') {
        if (query.role === 'buyer') filter.buyerId = req.auth!.sub;
        else if (query.role === 'seller') filter.sellerId = req.auth!.sub;
        else filter.$or = [{ buyerId: req.auth!.sub }, { sellerId: req.auth!.sub }];
      }
      if (query.type) filter.type = query.type;
      if (query.status) filter.status = query.status;
      const [documents, total] = await Promise.all([
        runtime.db.models.Order.find(filter)
          .sort({ createdAt: -1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.models.Order.countDocuments(filter),
      ]);
      res.json({
        items: documents.map((document) => orderView(document as unknown as OrderDocument)),
        ...pageMeta(query, total),
      });
    }),
  );

  router.get(
    `/api/v1${Routes.orders.detail(':id')}`,
    auth,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const order = await runtime.db.models.Order.findById(req.params.id);
      if (!order) throw AppError.notFound('Order not found');
      if (req.auth!.role !== 'ADMIN' && !participant(order, req.auth!.sub)) {
        throw AppError.forbidden();
      }
      res.json(orderView(order));
    }),
  );

  router.post(
    `/api/v1${Routes.orders.ready(':id')}`,
    auth,
    validate({ params: idParams, body: orderReadySchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, orderReadySchema);
      const order = await runtime.db.models.Order.findById(req.params.id);
      if (!order) throw AppError.notFound('Order not found');
      if (order.sellerId.toString() !== req.auth!.sub) {
        throw AppError.forbidden('Only the seller can mark an order ready for handover');
      }
      if (order.status === 'READY_FOR_HANDOVER') return res.json(orderView(order));
      if (order.status !== 'CONFIRMED') {
        throw AppError.invalidTransition(
          order.status === 'PENDING_PAYMENT'
            ? 'Payment must be confirmed before handover'
            : `Order is ${order.status.toLowerCase()}`,
        );
      }
      if (order.paymentRequired && order.paymentStatus !== 'PAID') {
        throw AppError.conflict('Payment has not been confirmed');
      }
      const entry = appendOrderHistory(order, {
        from: order.status,
        to: 'READY_FOR_HANDOVER',
        actorId: req.auth!.sub,
        reason: [body.handoverLocation, body.note].filter(Boolean).join(' | ') || null,
      });
      const updated = await runtime.db.models.Order.findOneAndUpdate(
        { _id: order._id, status: 'CONFIRMED' },
        {
          $set: { status: 'READY_FOR_HANDOVER', lastHash: entry.hash },
          $push: { statusHistory: entry },
        },
        { new: true },
      );
      if (!updated) throw AppError.conflict('Order changed; reload and retry');
      await enqueueOutboxEvent(
        runtime.db.outbox,
        tradingEvent(
          'trading.order.status_changed',
          'Order',
          updated._id.toString(),
          {
            orderId: updated._id.toString(),
            reference: updated.reference,
            type: updated.type,
            sellerId: updated.sellerId.toString(),
            buyerId: updated.buyerId.toString(),
            from: 'CONFIRMED',
            to: 'READY_FOR_HANDOVER',
            actorId: req.auth!.sub,
            paymentStatus: updated.paymentStatus,
          },
          req.header('x-correlation-id') ?? 'order-ready',
        ),
      );
      res.json(orderView(updated));
    }),
  );

  router.post(
    `/api/v1${Routes.orders.complete(':id')}`,
    auth,
    validate({ params: idParams, body: orderActionSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, orderActionSchema);
      const order = await runtime.db.models.Order.findById(req.params.id);
      if (!order) throw AppError.notFound('Order not found');
      if (order.buyerId.toString() !== req.auth!.sub) {
        throw AppError.forbidden('Only the buyer can confirm completion');
      }
      if (order.status === 'COMPLETED') return res.json(orderView(order));
      if (order.status !== 'READY_FOR_HANDOVER') {
        throw AppError.invalidTransition('Seller must mark the order ready before completion');
      }
      if (order.reservationId) {
        await consumeReservation(runtime, order.reservationId);
      }
      const entry = appendOrderHistory(order, {
        from: order.status,
        to: 'COMPLETED',
        actorId: req.auth!.sub,
        reason: body.reason ?? null,
      });
      const updated = await runtime.db.models.Order.findOneAndUpdate(
        { _id: order._id, status: 'READY_FOR_HANDOVER' },
        {
          $set: { status: 'COMPLETED', lastHash: entry.hash },
          $push: { statusHistory: entry },
        },
        { new: true },
      );
      if (!updated) throw AppError.conflict('Order changed; reload and retry');
      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'ORDER_COMPLETED',
          resourceType: 'Order',
          resourceId: updated._id.toString(),
          after: { status: 'COMPLETED' },
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        tradingEvent(
          'trading.order.completed',
          'Order',
          updated._id.toString(),
          {
            orderId: updated._id.toString(),
            reference: updated.reference,
            type: updated.type,
            sellerId: updated.sellerId.toString(),
            buyerId: updated.buyerId.toString(),
            completedBy: req.auth!.sub,
          },
          req.header('x-correlation-id') ?? 'order-complete',
        ),
      );
      res.json(orderView(updated));
    }),
  );

  router.post(
    `/api/v1${Routes.orders.cancel(':id')}`,
    auth,
    validate({ params: idParams, body: orderActionSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, orderActionSchema);
      const order = await runtime.db.models.Order.findById(req.params.id);
      if (!order) throw AppError.notFound('Order not found');
      if (!participant(order, req.auth!.sub)) throw AppError.forbidden();
      if (order.status === 'CANCELLED') return res.json(orderView(order));
      if (!runtime.env.ALLOW_PARTY_CANCEL_BEFORE_READY) {
        throw AppError.forbidden('Cancellation is disabled by platform policy');
      }
      if (!['PENDING_PAYMENT', 'CONFIRMED'].includes(order.status)) {
        throw AppError.invalidTransition('Order can no longer be cancelled by a party');
      }
      if (order.paymentStatus === 'PAID' || order.paymentStatus === 'REFUNDED') {
        throw AppError.conflict('Paid orders cannot be cancelled; use the payment refund process');
      }
      if (order.reservationId) {
        await releaseReservation(runtime, order.reservationId, body.reason ?? 'order cancelled');
      }
      const entry = appendOrderHistory(order, {
        from: order.status,
        to: 'CANCELLED',
        actorId: req.auth!.sub,
        reason: body.reason ?? null,
      });
      const updated = await runtime.db.models.Order.findOneAndUpdate(
        { _id: order._id, status: order.status, lastHash: order.lastHash },
        {
          $set: { status: 'CANCELLED', lastHash: entry.hash },
          $push: { statusHistory: entry },
        },
        { new: true },
      );
      if (!updated) throw AppError.conflict('Order changed; reload and retry');
      await enqueueOutboxEvent(
        runtime.db.outbox,
        tradingEvent(
          'trading.order.cancelled',
          'Order',
          updated._id.toString(),
          {
            orderId: updated._id.toString(),
            reference: updated.reference,
            type: updated.type,
            sellerId: updated.sellerId.toString(),
            buyerId: updated.buyerId.toString(),
            actorId: req.auth!.sub,
            reason: body.reason ?? 'Cancelled by party',
          },
          req.header('x-correlation-id') ?? 'order-cancel',
        ),
      );
      res.json(orderView(updated));
    }),
  );

  router.post(
    `/api/v1${Routes.orders.paymentIntent(':id')}`,
    auth,
    validate({ params: idParams, body: initiateOrderPaymentSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, initiateOrderPaymentSchema);
      const order = await runtime.db.models.Order.findById(req.params.id);
      if (!order) throw AppError.notFound('Order not found');
      if (order.buyerId.toString() !== req.auth!.sub) {
        throw AppError.forbidden('Only the buyer can initiate payment');
      }
      if (!order.paymentRequired) {
        throw AppError.badRequest('This order does not require platform payment');
      }
      if (order.status !== 'PENDING_PAYMENT') {
        throw AppError.invalidTransition('Payment can only be initiated while payment is pending');
      }
      if (order.paymentStatus === 'PAID') throw AppError.conflict('Order is already paid');
      const policy = paymentPolicyFor(runtime.env, order.type);
      if (!policy.allowedProviders.includes(body.provider)) {
        throw new AppError(
          422,
          ErrorCode.PAYMENT_NOT_SUPPORTED,
          `Provider ${body.provider} is not enabled for this transaction stage`,
        );
      }
      if (!paymentSupports(policy, order.currency)) {
        throw new AppError(
          422,
          ErrorCode.PAYMENT_NOT_SUPPORTED,
          `No configured payment provider supports ${order.currency} for this stage`,
          {
            details: {
              currency: order.currency,
              supportedCurrencies: policy.currencies,
              message:
                'Foreign-currency settlement requires an additional verified provider integration.',
            },
          },
        );
      }
      const intent = await createPaymentIntent(runtime, {
        orderId: order._id.toString(),
        orderType: order.type,
        stage: stageFor(order.type),
        payerId: order.buyerId.toString(),
        payeeId: order.sellerId.toString(),
        amountMinor: order.amountMinor,
        currency: order.currency,
        provider: body.provider,
        description: `${order.type === 'PURCHASE' ? 'Khat purchase' : 'Khat export'} ${order.reference}`,
      });
      if (!order.paymentIntentId) {
        await runtime.db.models.Order.updateOne(
          { _id: order._id, paymentIntentId: null },
          { $set: { paymentIntentId: intent.id, paymentStatus: 'PENDING' } },
        );
      }
      res.status(201).json({ payment: intent });
    }),
  );

  router.get(
    '/internal/orders/:id',
    requireInternal(),
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const order = await runtime.db.models.Order.findById(req.params.id);
      if (!order) throw AppError.notFound('Order not found');
      res.json(paymentContext(order));
    }),
  );

  router.get(
    '/internal/orders/:id/offer-source',
    requireInternal(),
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const order = await runtime.db.models.Order.findById(req.params.id);
      if (!order) throw AppError.notFound('Order not found');
      res.json(
        InternalOrderViewSchema.parse({
          id: order._id.toString(),
          reference: order.reference,
          type: order.type,
          sellerId: order.sellerId.toString(),
          buyerId: order.buyerId.toString(),
          listingId: order.listingId?.toString() ?? null,
          offerId: order.offerId?.toString() ?? null,
          terms: order.terms,
          amountMinor: order.amountMinor,
          currency: order.currency,
          status: order.status,
          paymentStatus: order.paymentStatus,
          createdAt: order.createdAt.toISOString(),
        }),
      );
    }),
  );

  void withTransaction;

  return router;
}
