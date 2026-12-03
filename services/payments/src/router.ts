import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import type { Logger } from 'pino';
import { z } from 'zod';
import {
  Routes,
  createPaymentIntentSchema,
  objectIdSchema,
  paymentProviderSchema,
  paymentQuerySchema,
  refundRequestSchema,
  webhookResultSchema,
  type PaymentProvider,
} from '@khat/contracts';
import {
  AppError,
  ErrorCode,
  appendAudit,
  asyncHandler,
  authenticate,
  enqueueOutboxEvent,
  pageMeta,
  requireInternal,
  requireRoles,
  skipFor,
  validate,
  validatedBody,
  withTransaction,
  type BaseEnv,
  type ServiceClient,
} from '@khat/platform';
import type { PaymentsEnv } from './config.js';
import type { PaymentsDb } from './db.js';
import { paymentEvent } from './events.js';
import type { PaymentIntentDocument } from './models.js';
import type { ProviderRegistry } from './providers/index.js';
import { paymentIntentView } from './views.js';

const idParams = z.object({ id: objectIdSchema });
const webhookParams = z.object({
  provider: z
    .string()
    .trim()
    .toUpperCase()
    .pipe(paymentProviderSchema),
});

export interface PaymentsRuntime {
  env: BaseEnv & PaymentsEnv;
  logger: Logger;
  db: PaymentsDb;
  providers: ProviderRegistry;
  trading: ServiceClient;
}

function generatePaymentReference(provider: PaymentProvider): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = provider === 'CHAPA' ? 'CHP' : 'TLB';
  return `PAY-${prefix}-${date}-${randomBytes(4).toString('hex').toUpperCase()}`;
}

function canAccessIntent(intent: PaymentIntentDocument, req: Request): boolean {
  if (req.auth!.role === 'ADMIN') return true;
  const userId = req.auth!.sub;
  return intent.payerId.toString() === userId || intent.payeeId.toString() === userId;
}

async function audit(
  runtime: PaymentsRuntime,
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

async function syncOrderPaymentStatus(
  runtime: PaymentsRuntime,
  input: {
    orderId: string;
    paymentStatus: 'PROCESSING' | 'PAID' | 'FAILED' | 'REFUNDED';
    paymentIntentId: string;
    reason?: string;
  },
): Promise<void> {
  try {
    await runtime.trading.request({
      baseUrl: runtime.env.TRADING_SERVICE_URL,
      method: 'POST',
      path: `/internal/orders/${input.orderId}/payment-status`,
      body: {
        paymentStatus: input.paymentStatus,
        paymentIntentId: input.paymentIntentId,
        ...(input.reason ? { reason: input.reason } : {}),
      },
      idempotencyKey: `pay-sync:${input.paymentIntentId}:${input.paymentStatus}`,
    });
  } catch (error) {
    runtime.logger.error(
      { err: error, orderId: input.orderId, paymentStatus: input.paymentStatus },
      'failed to synchronize order payment status with trading service',
    );
  }
}

export function createPaymentsRouter(runtime: PaymentsRuntime): Router {
  const router = Router();
  const auth = authenticate({
    publicKey: runtime.env.JWT_PUBLIC_KEY,
    issuer: runtime.env.JWT_ISSUER,
    audience: runtime.env.JWT_AUDIENCE,
    accessTtlSeconds: runtime.env.JWT_ACCESS_TTL_SECONDS,
  });

  router.get(
    `/api/v1${Routes.payments.config}`,
    auth,
    asyncHandler(async (_req, res) => {
      res.json(runtime.providers.configView());
    }),
  );

  router.get(
    `/api/v1${Routes.payments.list}`,
    auth,
    validate({ query: paymentQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as z.infer<typeof paymentQuerySchema>;
      const filter: Record<string, unknown> = {};
      if (req.auth!.role !== 'ADMIN') {
        filter.$or = [{ payerId: req.auth!.sub }, { payeeId: req.auth!.sub }];
      }
      if (query.orderId) filter.orderId = query.orderId;
      if (query.status) filter.status = query.status;
      if (query.provider) filter.provider = query.provider;
      const [intents, total] = await Promise.all([
        runtime.db.models.PaymentIntent.find(filter)
          .sort({ createdAt: -1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.models.PaymentIntent.countDocuments(filter),
      ]);
      res.json({
        items: intents.map((intent) => paymentIntentView(intent as unknown as PaymentIntentDocument)),
        ...pageMeta(query, total),
      });
    }),
  );

  router.get(
    `/api/v1${Routes.payments.detail(':id')}`,
    auth,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const intent = await runtime.db.models.PaymentIntent.findById(req.params.id);
      if (!intent) throw AppError.notFound('Payment intent not found');
      if (!canAccessIntent(intent, req)) throw AppError.forbidden();
      res.json(paymentIntentView(intent));
    }),
  );

  router.post(
    `/api/v1${Routes.payments.refresh(':id')}`,
    auth,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const intent = await runtime.db.models.PaymentIntent.findById(req.params.id);
      if (!intent) throw AppError.notFound('Payment intent not found');
      if (!canAccessIntent(intent, req)) throw AppError.forbidden();
      if (['SUCCEEDED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'CANCELLED'].includes(intent.status)) {
        return res.json(paymentIntentView(intent));
      }

      const adapter = runtime.providers.get(intent.provider);
      // Allow payer to retry initiation if previous attempt failed
      if (intent.status === 'FAILED') {
        if (intent.payerId.toString() !== req.auth!.sub) {
          throw AppError.forbidden('Only the payer can retry a failed payment');
        }
        if (intent.expiresAt.getTime() <= Date.now()) {
          throw new AppError(410, ErrorCode.RESOURCE_EXPIRED, 'Payment intent has expired');
        }
        if (intent.attempts.length >= runtime.env.PAYMENT_MAX_RETRY_ATTEMPTS) {
          throw AppError.conflict('Maximum payment retry attempts exceeded');
        }
        const callbackUrl = `${runtime.env.PUBLIC_API_URL.replace(/\/$/, '')}/api/v1/payments/webhooks/${intent.provider.toLowerCase()}`;
        const init = await adapter.initiate({
          reference: intent.reference,
          amountMinor: intent.amountMinor,
          currency: intent.currency,
          description: intent.description,
          payerId: intent.payerId.toString(),
          payeeId: intent.payeeId.toString(),
          callbackUrl,
        });
        intent.attempts.push({
          _id: new mongoose.Types.ObjectId(),
          provider: intent.provider,
          status: init.status === 'FAILED' ? 'FAILED' : 'PENDING',
          providerReference: init.providerReference,
          errorCode: init.errorCode ?? null,
          errorMessage: init.errorMessage ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        intent.providerReference = init.providerReference;
        intent.checkoutUrl = init.checkoutUrl;
        intent.status = init.status === 'FAILED' ? 'FAILED' : 'PENDING';
        intent.failure =
          init.status === 'FAILED'
            ? {
                code: init.errorCode ?? 'INITIATION_FAILED',
                message: init.errorMessage ?? 'Payment initiation failed',
                occurredAt: new Date(),
              }
            : null;
        await intent.save();
        await audit(
          runtime,
          {
            actorId: req.auth!.sub,
            action: 'PAYMENT_RETRIED',
            resourceType: 'PaymentIntent',
            resourceId: intent._id.toString(),
            after: { status: intent.status, attemptCount: intent.attempts.length },
          },
          null,
        );
        return res.json(paymentIntentView(intent));
      }

      const verification = await adapter.verify({
        reference: intent.reference,
        providerReference: intent.providerReference,
      });
      if (verification.status === 'SUCCEEDED') {
        intent.status = 'SUCCEEDED';
        intent.paidAt = verification.paidAt ?? new Date();
        intent.providerReference = verification.providerReference;
        intent.failure = null;
        const lastAttempt = intent.attempts.at(-1);
        if (lastAttempt) lastAttempt.status = 'SUCCEEDED';
        await intent.save();
        await audit(
          runtime,
          {
            actorId: req.auth!.sub,
            action: 'PAYMENT_VERIFIED_SUCCEEDED',
            resourceType: 'PaymentIntent',
            resourceId: intent._id.toString(),
            after: { status: 'SUCCEEDED', providerReference: intent.providerReference },
          },
          null,
        );
        await enqueueOutboxEvent(
          runtime.db.outbox,
          paymentEvent(
            'payment.succeeded',
            'PaymentIntent',
            intent._id.toString(),
            {
              paymentId: intent._id.toString(),
              reference: intent.reference,
              orderId: intent.orderId.toString(),
              stage: intent.stage,
              payerId: intent.payerId.toString(),
              payeeId: intent.payeeId.toString(),
              amountMinor: intent.amountMinor,
              currency: intent.currency,
              provider: intent.provider,
              providerReference: intent.providerReference ?? intent.reference,
              paidAt: intent.paidAt?.toISOString() ?? null,
            },
            req.header('x-correlation-id') ?? 'payment-refresh',
          ),
        );
        await syncOrderPaymentStatus(runtime, {
          orderId: intent.orderId.toString(),
          paymentStatus: 'PAID',
          paymentIntentId: intent._id.toString(),
        });
      } else if (verification.status === 'FAILED') {
        intent.status = 'FAILED';
        intent.failure = {
          code: verification.errorCode ?? 'PROVIDER_FAILED',
          message: verification.errorMessage ?? 'Payment failed at provider',
          occurredAt: new Date(),
        };
        const lastAttempt = intent.attempts.at(-1);
        if (lastAttempt) {
          lastAttempt.status = 'FAILED';
          lastAttempt.errorCode = intent.failure.code;
          lastAttempt.errorMessage = intent.failure.message;
        }
        await intent.save();
        await syncOrderPaymentStatus(runtime, {
          orderId: intent.orderId.toString(),
          paymentStatus: 'FAILED',
          paymentIntentId: intent._id.toString(),
        });
      }
      res.json(paymentIntentView(intent));
    }),
  );

  router.post(
    `/api/v1${Routes.payments.refund(':id')}`,
    auth,
    requireRoles('ADMIN'),
    validate({ params: idParams, body: refundRequestSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, refundRequestSchema);
      const intent = await runtime.db.models.PaymentIntent.findById(req.params.id);
      if (!intent) throw AppError.notFound('Payment intent not found');
      if (!['SUCCEEDED', 'PARTIALLY_REFUNDED'].includes(intent.status)) {
        throw AppError.invalidTransition('Only succeeded payments can be refunded');
      }
      const adapter = runtime.providers.get(intent.provider);
      if (!adapter.configView().refundsSupported) {
        throw new AppError(
          422,
          ErrorCode.PAYMENT_NOT_SUPPORTED,
          `Refunds are not enabled for ${intent.provider}`,
        );
      }
      const alreadyRefunded = intent.refunds
        .filter((r) => r.status === 'SUCCEEDED' || r.status === 'PENDING')
        .reduce((sum, r) => sum + r.amountMinor, 0);
      if (body.amountMinor > intent.amountMinor - alreadyRefunded) {
        throw AppError.badRequest('Refund amount exceeds remaining refundable balance');
      }

      const result = await adapter.refund({
        reference: intent.reference,
        providerReference: intent.providerReference ?? intent.reference,
        amountMinor: body.amountMinor,
        currency: intent.currency,
        reason: body.reason,
      });
      if (result.status === 'FAILED') {
        throw new AppError(
          502,
          ErrorCode.DEPENDENCY_UNAVAILABLE,
          result.errorMessage ?? 'Provider refund failed',
        );
      }

      intent.refunds.push({
        _id: new mongoose.Types.ObjectId(),
        amountMinor: body.amountMinor,
        status: result.status,
        reason: body.reason,
        providerReference: result.providerReference,
        requestedBy: new mongoose.Types.ObjectId(req.auth!.sub),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const totalRefunded = alreadyRefunded + body.amountMinor;
      intent.status = totalRefunded >= intent.amountMinor ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
      await intent.save();

      await audit(
        runtime,
        {
          actorId: req.auth!.sub,
          action: 'PAYMENT_REFUNDED',
          resourceType: 'PaymentIntent',
          resourceId: intent._id.toString(),
          after: { status: intent.status, amountMinor: body.amountMinor },
          reason: body.reason,
        },
        null,
      );
      await enqueueOutboxEvent(
        runtime.db.outbox,
        paymentEvent(
          'payment.refunded',
          'PaymentIntent',
          intent._id.toString(),
          {
            paymentId: intent._id.toString(),
            reference: intent.reference,
            orderId: intent.orderId.toString(),
            stage: intent.stage,
            payerId: intent.payerId.toString(),
            amountMinor: body.amountMinor,
            currency: intent.currency,
            provider: intent.provider,
            status: intent.status,
          },
          req.header('x-correlation-id') ?? 'payment-refund',
        ),
      );
      if (intent.status === 'REFUNDED') {
        await syncOrderPaymentStatus(runtime, {
          orderId: intent.orderId.toString(),
          paymentStatus: 'REFUNDED',
          paymentIntentId: intent._id.toString(),
          reason: body.reason,
        });
      }
      res.json(paymentIntentView(intent));
    }),
  );

  router.post(
    `/api/v1${Routes.payments.webhook(':provider')}`,
    validate({ params: webhookParams }),
    asyncHandler(async (req, res) => {
      const { provider } = req.validated.params as { provider: PaymentProvider };
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
      const adapter = runtime.providers.get(provider);
      const verification = await adapter.parseAndVerifyWebhook({
        rawBody,
        headers: req.headers,
      });
      if (!verification.verified) {
        throw AppError.unauthenticated('Invalid webhook signature');
      }
      const evidence = verification.evidence;
      if (!evidence) {
        return res.status(200).json(
          webhookResultSchema.parse({ received: true, duplicate: false, verified: true }),
        );
      }

      // Duplicate callback protection
      try {
        await runtime.db.models.WebhookEvent.create({
          provider,
          eventHash: evidence.rawEventHash,
          reference: evidence.reference,
          providerReference: evidence.providerReference,
          verified: true,
          processedAt: new Date(),
        });
      } catch (error) {
        if ((error as { code?: number }).code === 11000) {
          return res.status(200).json(
            webhookResultSchema.parse({ received: true, duplicate: true, verified: true }),
          );
        }
        throw error;
      }

      const intent = await runtime.db.models.PaymentIntent.findOne({
        reference: evidence.reference,
        provider,
      });
      if (!intent) {
        runtime.logger.warn(
          { provider, reference: evidence.reference },
          'webhook received for unknown payment reference',
        );
        return res.status(200).json(
          webhookResultSchema.parse({ received: true, duplicate: false, verified: true }),
        );
      }

      if (intent.status === 'SUCCEEDED' && evidence.status === 'SUCCEEDED') {
        return res.status(200).json(
          webhookResultSchema.parse({ received: true, duplicate: true, verified: true }),
        );
      }

      if (evidence.status === 'SUCCEEDED') {
        if (
          evidence.amountMinor !== intent.amountMinor ||
          evidence.currency.toUpperCase() !== intent.currency.toUpperCase()
        ) {
          intent.status = 'FAILED';
          intent.failure = {
            code: 'AMOUNT_MISMATCH',
            message: `Callback amount/currency (${evidence.amountMinor} ${evidence.currency}) did not match intent`,
            occurredAt: new Date(),
          };
          await intent.save();
          await syncOrderPaymentStatus(runtime, {
            orderId: intent.orderId.toString(),
            paymentStatus: 'FAILED',
            paymentIntentId: intent._id.toString(),
          });
        } else {
          intent.status = 'SUCCEEDED';
          intent.providerReference = evidence.providerReference;
          intent.paidAt = evidence.paidAt ? new Date(evidence.paidAt) : new Date();
          intent.failure = null;
          const lastAttempt = intent.attempts.at(-1);
          if (lastAttempt) {
            lastAttempt.status = 'SUCCEEDED';
            lastAttempt.providerReference = evidence.providerReference;
          }
          await intent.save();
          await audit(
            runtime,
            {
              actorId: null,
              actorType: 'SERVICE',
              action: 'PAYMENT_WEBHOOK_SUCCEEDED',
              resourceType: 'PaymentIntent',
              resourceId: intent._id.toString(),
              after: { providerReference: evidence.providerReference, rawEventHash: evidence.rawEventHash },
            },
            null,
          );
          await enqueueOutboxEvent(
            runtime.db.outbox,
            paymentEvent(
              'payment.succeeded',
              'PaymentIntent',
              intent._id.toString(),
              {
                paymentId: intent._id.toString(),
                reference: intent.reference,
                orderId: intent.orderId.toString(),
                stage: intent.stage,
                payerId: intent.payerId.toString(),
                payeeId: intent.payeeId.toString(),
                amountMinor: intent.amountMinor,
                currency: intent.currency,
                provider: intent.provider,
                providerReference: evidence.providerReference,
                paidAt: intent.paidAt.toISOString(),
              },
              req.header('x-correlation-id') ?? 'payment-webhook',
            ),
          );
          await syncOrderPaymentStatus(runtime, {
            orderId: intent.orderId.toString(),
            paymentStatus: 'PAID',
            paymentIntentId: intent._id.toString(),
          });
        }
      } else if (evidence.status === 'FAILED' && intent.status !== 'SUCCEEDED') {
        intent.status = 'FAILED';
        intent.failure = {
          code: 'PROVIDER_FAILED',
          message: 'Payment failed via provider webhook',
          occurredAt: new Date(),
        };
        const lastAttempt = intent.attempts.at(-1);
        if (lastAttempt) lastAttempt.status = 'FAILED';
        await intent.save();
        await audit(
          runtime,
          {
            actorId: null,
            actorType: 'SERVICE',
            action: 'PAYMENT_WEBHOOK_FAILED',
            resourceType: 'PaymentIntent',
            resourceId: intent._id.toString(),
            after: { rawEventHash: evidence.rawEventHash },
          },
          null,
        );
        await enqueueOutboxEvent(
          runtime.db.outbox,
          paymentEvent(
            'payment.failed',
            'PaymentIntent',
            intent._id.toString(),
            {
              paymentId: intent._id.toString(),
              reference: intent.reference,
              orderId: intent.orderId.toString(),
              stage: intent.stage,
              payerId: intent.payerId.toString(),
              provider: intent.provider,
              failureCode: 'PROVIDER_FAILED',
            },
            req.header('x-correlation-id') ?? 'payment-webhook-failed',
          ),
        );
        await syncOrderPaymentStatus(runtime, {
          orderId: intent.orderId.toString(),
          paymentStatus: 'FAILED',
          paymentIntentId: intent._id.toString(),
        });
      }

      res.status(200).json(
        webhookResultSchema.parse({ received: true, duplicate: false, verified: true }),
      );
    }),
  );

  router.post(
    '/internal/payments/intents',
    requireInternal(),
    validate({ body: createPaymentIntentSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, createPaymentIntentSchema);
      const policy = runtime.providers.policyForStage(body.stage);
      if (!policy.allowedProviders.includes(body.provider)) {
        throw new AppError(
          422,
          ErrorCode.PAYMENT_NOT_SUPPORTED,
          `Provider ${body.provider} is not enabled for ${body.stage}`,
        );
      }
      if (!policy.currencies.includes(body.currency.toUpperCase())) {
        throw new AppError(
          422,
          ErrorCode.PAYMENT_NOT_SUPPORTED,
          `Currency ${body.currency} is not supported for ${body.stage}`,
        );
      }

      const existing = await runtime.db.models.PaymentIntent.findOne({
        orderId: body.orderId,
        status: { $in: ['CREATED', 'PENDING', 'PROCESSING', 'SUCCEEDED'] },
      });
      if (existing) {
        return res.status(200).json(paymentIntentView(existing));
      }

      const adapter = runtime.providers.get(body.provider);
      const reference = generatePaymentReference(body.provider);
      const expiresAt = new Date(
        Date.now() + runtime.env.PAYMENT_INTENT_TTL_MINUTES * 60_000,
      );
      const callbackUrl = `${runtime.env.PUBLIC_API_URL.replace(/\/$/, '')}/api/v1/payments/webhooks/${body.provider.toLowerCase()}`;
      const init = await adapter.initiate({
        reference,
        amountMinor: body.amountMinor,
        currency: body.currency,
        description: body.description,
        payerId: body.payerId,
        payeeId: body.payeeId,
        callbackUrl,
      });

      const now = new Date();
      let created: PaymentIntentDocument | null = null;
      await withTransaction(
        runtime.db.connection,
        runtime.db.transactionsEnabled,
        async (session) => {
          const [intent] = await runtime.db.models.PaymentIntent.create(
            [
              {
                reference,
                stage: body.stage,
                orderId: body.orderId,
                orderType: body.orderType,
                payerId: body.payerId,
                payeeId: body.payeeId,
                amountMinor: body.amountMinor,
                currency: body.currency,
                provider: body.provider,
                description: body.description,
                status: init.status === 'FAILED' ? 'FAILED' : 'PENDING',
                providerReference: init.providerReference,
                checkoutUrl: init.checkoutUrl,
                failure:
                  init.status === 'FAILED'
                    ? {
                        code: init.errorCode ?? 'INITIATION_FAILED',
                        message: init.errorMessage ?? 'Payment initiation failed',
                        occurredAt: now,
                      }
                    : null,
                attempts: [
                  {
                    _id: new mongoose.Types.ObjectId(),
                    provider: body.provider,
                    status: init.status === 'FAILED' ? 'FAILED' : 'PENDING',
                    providerReference: init.providerReference,
                    errorCode: init.errorCode ?? null,
                    errorMessage: init.errorMessage ?? null,
                    createdAt: now,
                    updatedAt: now,
                  },
                ],
                expiresAt,
              },
            ],
            session ? { session } : {},
          );
          created = intent as PaymentIntentDocument;
          if (!created) throw AppError.internal('Payment intent creation failed');
          await audit(
            runtime,
            {
              actorId: null,
              actorType: 'SERVICE',
              action: 'PAYMENT_INTENT_CREATED',
              resourceType: 'PaymentIntent',
              resourceId: created._id.toString(),
              after: {
                orderId: body.orderId,
                provider: body.provider,
                amountMinor: body.amountMinor,
                currency: body.currency,
                status: created.status,
              },
            },
            session,
          );
          await enqueueOutboxEvent(
            runtime.db.outbox,
            paymentEvent(
              'payment.intent.created',
              'PaymentIntent',
              created._id.toString(),
              {
                paymentId: created._id.toString(),
                reference: created.reference,
                orderId: body.orderId,
                stage: body.stage,
                payerId: body.payerId,
                payeeId: body.payeeId,
                provider: body.provider,
              },
              req.internal?.correlationId ?? 'payment-intent-create',
            ),
            session,
          );
        },
      );
      if (!created) throw AppError.internal();
      res.status(201).json(paymentIntentView(created));
    }),
  );

  return router;
}
