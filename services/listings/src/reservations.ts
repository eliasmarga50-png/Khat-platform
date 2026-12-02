import type mongoose from 'mongoose';
import type { ClientSession } from 'mongoose';
import { Router } from 'express';
import { z } from 'zod';
import { reservationRequestSchema, reservationResultSchema } from '@khat/contracts';
import {
  AppError,
  asyncHandler,
  enqueueOutboxEvent,
  requireInternal,
  validate,
  validatedBody,
  withTransaction,
} from '@khat/platform';
import { listingEvent } from './events.js';
import { audit, type ListingsRuntime } from './http.js';
import type { ReservationDocument, SupplyDocument, OfferDocument } from './models.js';

const idParams = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) });
const releaseSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

function statusPipeline(
  mode: 'reserve' | 'release' | 'consume',
  quantity: number,
): mongoose.UpdateQuery<unknown> | mongoose.PipelineStage[] {
  if (mode === 'reserve') {
    return [
      { $set: { reservedGrams: { $add: ['$reservedGrams', quantity] } } },
      {
        $set: {
          status: {
            $cond: [
              {
                $lte: [
                  { $subtract: ['$quantityGrams', { $add: ['$reservedGrams', '$soldGrams'] }] },
                  0,
                ],
              },
              'SOLD_OUT',
              'PARTIALLY_RESERVED',
            ],
          },
        },
      },
    ];
  }
  if (mode === 'release') {
    return [
      {
        $set: {
          reservedGrams: { $max: [0, { $subtract: ['$reservedGrams', quantity] }] },
        },
      },
      {
        $set: {
          status: {
            $cond: [
              { $in: ['$status', ['EXPIRED', 'WITHDRAWN', 'SUSPENDED', 'CLOSED']] },
              '$status',
              {
                $cond: [
                  {
                    $lte: [
                      {
                        $subtract: ['$quantityGrams', { $add: ['$reservedGrams', '$soldGrams'] }],
                      },
                      0,
                    ],
                  },
                  'SOLD_OUT',
                  { $cond: [{ $eq: ['$reservedGrams', 0] }, 'ACTIVE', 'PARTIALLY_RESERVED'] },
                ],
              },
            ],
          },
        },
      },
    ];
  }
  return [
    {
      $set: {
        reservedGrams: { $max: [0, { $subtract: ['$reservedGrams', quantity] }] },
        soldGrams: { $add: ['$soldGrams', quantity] },
      },
    },
    {
      $set: {
        status: {
          $cond: [
            { $in: ['$status', ['EXPIRED', 'WITHDRAWN', 'SUSPENDED', 'CLOSED']] },
            '$status',
            {
              $cond: [
                {
                  $lte: [
                    { $subtract: ['$quantityGrams', { $add: ['$reservedGrams', '$soldGrams'] }] },
                    0,
                  ],
                },
                'SOLD_OUT',
                'PARTIALLY_RESERVED',
              ],
            },
          ],
        },
      },
    },
  ];
}

async function reserveResource(
  runtime: ListingsRuntime,
  input: z.infer<typeof reservationRequestSchema>,
  session: ClientSession | null,
): Promise<ReservationDocument> {
  if (input.resourceType === 'SUPPLY') {
    const supply = await runtime.db.models.Supply.findOneAndUpdate(
      {
        _id: input.resourceId,
        status: { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] },
        expiresAt: { $gt: new Date() },
        $expr: {
          $gte: [
            { $subtract: ['$quantityGrams', { $add: ['$reservedGrams', '$soldGrams'] }] },
            input.quantityGrams,
          ],
        },
      },
      statusPipeline('reserve', input.quantityGrams) as mongoose.UpdateQuery<SupplyDocument>,
      { new: true, ...(session ? { session } : {}) },
    );
    if (!supply) {
      throw AppError.conflict('Supply is no longer available in the requested quantity');
    }
    return runtime.db.models.Reservation.create(
      [
        {
          orderId: input.orderId,
          resourceType: 'SUPPLY',
          resourceId: input.resourceId,
          quantityGrams: input.quantityGrams,
          status: 'ACTIVE',
          expiresAt: supply.expiresAt,
        },
      ],
      session ? { session } : {},
    ).then(([reservation]) => {
      if (!reservation) throw AppError.internal('Reservation creation failed');
      return reservation as ReservationDocument;
    });
  }
  const offer = await runtime.db.models.Offer.findOneAndUpdate(
    {
      _id: input.resourceId,
      status: { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] },
      availableUntil: { $gt: new Date() },
      $expr: {
        $gte: [
          { $subtract: ['$quantityGrams', { $add: ['$reservedGrams', '$soldGrams'] }] },
          input.quantityGrams,
        ],
      },
    },
    statusPipeline('reserve', input.quantityGrams) as mongoose.UpdateQuery<OfferDocument>,
    { new: true, ...(session ? { session } : {}) },
  );
  if (!offer) throw AppError.conflict('Offer is no longer available in the requested quantity');
  return runtime.db.models.Reservation.create(
    [
      {
        orderId: input.orderId,
        resourceType: 'OFFER',
        resourceId: input.resourceId,
        quantityGrams: input.quantityGrams,
        status: 'ACTIVE',
        expiresAt: offer.availableUntil,
      },
    ],
    session ? { session } : {},
  ).then(([reservation]) => {
    if (!reservation) throw AppError.internal('Reservation creation failed');
    return reservation as ReservationDocument;
  });
}

function result(reservation: ReservationDocument, remainingGrams = 0) {
  return {
    reservationId: reservation._id.toString(),
    resourceType: reservation.resourceType,
    resourceId: reservation.resourceId.toString(),
    orderId: reservation.orderId.toString(),
    quantityGrams: reservation.quantityGrams,
    remainingGrams,
    expiresAt: reservation.expiresAt.toISOString(),
  };
}

async function remainingFor(
  runtime: ListingsRuntime,
  type: 'SUPPLY' | 'OFFER',
  id: string,
): Promise<number> {
  const resource =
    type === 'SUPPLY'
      ? await runtime.db.models.Supply.findById(id).lean()
      : await runtime.db.models.Offer.findById(id).lean();
  if (!resource) return 0;
  return Math.max(0, resource.quantityGrams - resource.reservedGrams - resource.soldGrams);
}

export function createReservationRouter(runtime: ListingsRuntime): Router {
  const router = Router();
  const internal = requireInternal();

  router.post(
    '/internal/reservations',
    internal,
    validate({ body: reservationRequestSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, reservationRequestSchema);
      const existing = await runtime.db.models.Reservation.findOne({ orderId: body.orderId });
      if (existing) {
        if (
          existing.resourceType !== body.resourceType ||
          existing.resourceId.toString() !== body.resourceId ||
          existing.quantityGrams !== body.quantityGrams
        ) {
          throw AppError.conflict('Order already has a different reservation');
        }
        if (existing.status === 'RELEASED') {
          throw AppError.conflict('Reservation was already released');
        }
        return res
          .status(200)
          .json(
            result(
              existing,
              await remainingFor(runtime, existing.resourceType, existing.resourceId.toString()),
            ),
          );
      }
      let reservation: ReservationDocument | null = null;
      try {
        await withTransaction(
          runtime.db.connection,
          runtime.db.transactionsEnabled,
          async (session) => {
            reservation = await reserveResource(runtime, body, session);
            if (!reservation) throw AppError.internal();
            const createdReservation = reservation as ReservationDocument;
            await audit(
              runtime,
              {
                actorId: null,
                actorType: 'SERVICE',
                action: 'RESERVATION_CREATED',
                resourceType: body.resourceType,
                resourceId: body.resourceId,
                after: {
                  orderId: body.orderId,
                  quantityGrams: body.quantityGrams,
                  reservationId: createdReservation._id.toString(),
                },
              },
              session,
            );
            if (body.resourceType === 'SUPPLY') {
              const supply = await runtime.db.models.Supply.findById(body.resourceId).session(
                session ?? null,
              );
              if (supply) {
                await enqueueOutboxEvent(
                  runtime.db.outbox,
                  listingEvent(
                    'listing.supply.updated',
                    'Supply',
                    body.resourceId,
                    {
                      supplyId: body.resourceId,
                      representativeId: supply.representativeId.toString(),
                      stationId: supply.stationId.toString(),
                      status: supply.status,
                      quantityGrams: supply.quantityGrams,
                      expiresAt: supply.expiresAt.toISOString(),
                    },
                    req.internal?.correlationId ?? 'reservation',
                  ),
                  session,
                );
              }
            }
          },
        );
      } catch (error) {
        if ((error as { code?: number }).code === 11000) {
          const duplicate = await runtime.db.models.Reservation.findOne({ orderId: body.orderId });
          if (duplicate) {
            return res
              .status(200)
              .json(
                result(
                  duplicate,
                  await remainingFor(
                    runtime,
                    duplicate.resourceType,
                    duplicate.resourceId.toString(),
                  ),
                ),
              );
          }
        }
        throw error;
      }
      if (!reservation) throw AppError.internal();
      const finalReservation = reservation as ReservationDocument;
      res
        .status(201)
        .json(
          reservationResultSchema.parse(
            result(
              finalReservation,
              await remainingFor(
                runtime,
                finalReservation.resourceType,
                finalReservation.resourceId.toString(),
              ),
            ),
          ),
        );
    }),
  );

  router.post(
    '/internal/reservations/:id/release',
    internal,
    validate({ params: idParams, body: releaseSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, releaseSchema);
      const reservation = await runtime.db.models.Reservation.findById(req.params.id);
      if (!reservation) throw AppError.notFound('Reservation not found');
      if (reservation.status === 'RELEASED') {
        return res.status(200).json(result(reservation));
      }
      if (reservation.status === 'CONSUMED') {
        throw AppError.conflict('Consumed reservation cannot be released');
      }
      await withTransaction(
        runtime.db.connection,
        runtime.db.transactionsEnabled,
        async (session) => {
          const released = await runtime.db.models.Reservation.findOneAndUpdate(
            { _id: reservation._id, status: 'ACTIVE' },
            { $set: { status: 'RELEASED', releasedAt: new Date(), reason: body.reason } },
            { new: true, ...(session ? { session } : {}) },
          );
          if (!released) return;
          if (reservation.resourceType === 'SUPPLY') {
            await runtime.db.models.Supply.updateOne(
              { _id: reservation.resourceId },
              statusPipeline(
                'release',
                reservation.quantityGrams,
              ) as mongoose.UpdateQuery<SupplyDocument>,
              session ? { session } : {},
            );
          } else {
            await runtime.db.models.Offer.updateOne(
              { _id: reservation.resourceId },
              statusPipeline(
                'release',
                reservation.quantityGrams,
              ) as mongoose.UpdateQuery<OfferDocument>,
              session ? { session } : {},
            );
          }
          await audit(
            runtime,
            {
              actorId: null,
              actorType: 'SERVICE',
              action: 'RESERVATION_RELEASED',
              resourceType: reservation.resourceType,
              resourceId: reservation.resourceId.toString(),
              after: { orderId: reservation.orderId.toString(), reason: body.reason },
            },
            session,
          );
        },
      );
      res
        .status(200)
        .json(
          result(
            reservation,
            await remainingFor(runtime, reservation.resourceType, reservation.resourceId.toString()),
          ),
        );
    }),
  );

  router.post(
    '/internal/reservations/:id/consume',
    internal,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const reservation = await runtime.db.models.Reservation.findById(req.params.id);
      if (!reservation) throw AppError.notFound('Reservation not found');
      if (reservation.status === 'CONSUMED') {
        return res
          .status(200)
          .json(
            result(
              reservation,
              await remainingFor(
                runtime,
                reservation.resourceType,
                reservation.resourceId.toString(),
              ),
            ),
          );
      }
      if (reservation.status !== 'ACTIVE') {
        throw AppError.conflict('Only active reservations can be consumed');
      }
      await withTransaction(
        runtime.db.connection,
        runtime.db.transactionsEnabled,
        async (session) => {
          const consumed = await runtime.db.models.Reservation.findOneAndUpdate(
            { _id: reservation._id, status: 'ACTIVE' },
            { $set: { status: 'CONSUMED', consumedAt: new Date() } },
            { new: true, ...(session ? { session } : {}) },
          );
          if (!consumed) return;
          if (reservation.resourceType === 'SUPPLY') {
            await runtime.db.models.Supply.updateOne(
              { _id: reservation.resourceId },
              statusPipeline(
                'consume',
                reservation.quantityGrams,
              ) as mongoose.UpdateQuery<SupplyDocument>,
              session ? { session } : {},
            );
          } else {
            await runtime.db.models.Offer.updateOne(
              { _id: reservation.resourceId },
              statusPipeline(
                'consume',
                reservation.quantityGrams,
              ) as mongoose.UpdateQuery<OfferDocument>,
              session ? { session } : {},
            );
          }
          await audit(
            runtime,
            {
              actorId: null,
              actorType: 'SERVICE',
              action: 'RESERVATION_CONSUMED',
              resourceType: reservation.resourceType,
              resourceId: reservation.resourceId.toString(),
              after: { orderId: reservation.orderId.toString() },
            },
            session,
          );
        },
      );
      res
        .status(200)
        .json(
          result(
            reservation,
            await remainingFor(runtime, reservation.resourceType, reservation.resourceId.toString()),
          ),
        );
    }),
  );

  return router;
}
