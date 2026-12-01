import { Router } from 'express';
import {
  asyncHandler,
  enqueueOutboxEvent,
  requireInternal,
} from '@khat/platform';
import { listingEvent } from './events.js';
import { audit, type ListingsRuntime } from './http.js';
import type { OfferDocument, SupplyDocument } from './models.js';
import { releaseOfferAllocation } from './offers.js';

export function createJobsRouter(runtime: ListingsRuntime): Router {
  const router = Router();

  router.post(
    '/internal/jobs/expire',
    requireInternal(),
    asyncHandler(async (req, res) => {
      const now = new Date();
      const correlationId = req.internal?.correlationId ?? 'expiry-job';
      let expiredSupplies = 0;
      let expiredOffers = 0;
      let alertsQueued = 0;

      for (let i = 0; i < 500; i += 1) {
        const supply = await runtime.db.models.Supply.findOneAndUpdate(
          {
            status: { $in: ['DRAFT', 'ACTIVE', 'PARTIALLY_RESERVED'] },
            expiresAt: { $lte: now },
          },
          { $set: { status: 'EXPIRED' } },
          { new: true, sort: { expiresAt: 1 } },
        );
        if (!supply) break;
        expiredSupplies += 1;
        await audit(
          runtime,
          {
            actorId: null,
            actorType: 'SYSTEM',
            action: 'SUPPLY_EXPIRED',
            resourceType: 'Supply',
            resourceId: supply._id.toString(),
            after: { status: 'EXPIRED', expiresAt: supply.expiresAt },
          },
          null,
        );
        await enqueueOutboxEvent(
          runtime.db.outbox,
          listingEvent(
            'listing.supply.expired',
            'Supply',
            supply._id.toString(),
            {
              supplyId: supply._id.toString(),
              representativeId: supply.representativeId.toString(),
              stationId: supply.stationId.toString(),
              expiresAt: supply.expiresAt.toISOString(),
            },
            correlationId,
          ),
        );
      }

      for (let i = 0; i < 500; i += 1) {
        const offer = await runtime.db.models.Offer.findOneAndUpdate(
          {
            status: { $in: ['DRAFT', 'ACTIVE', 'PARTIALLY_RESERVED'] },
            availableUntil: { $lte: now },
          },
          { $set: { status: 'EXPIRED' } },
          { new: true, sort: { availableUntil: 1 } },
        );
        if (!offer) break;
        expiredOffers += 1;
        await releaseOfferAllocation(runtime, offer as OfferDocument);
        await audit(
          runtime,
          {
            actorId: null,
            actorType: 'SYSTEM',
            action: 'OFFER_EXPIRED',
            resourceType: 'Offer',
            resourceId: offer._id.toString(),
            after: { status: 'EXPIRED', availableUntil: offer.availableUntil },
          },
          null,
        );
        await enqueueOutboxEvent(
          runtime.db.outbox,
          listingEvent(
            'listing.offer.expired',
            'Offer',
            offer._id.toString(),
            {
              offerId: offer._id.toString(),
              exporterId: offer.exporterId.toString(),
              status: 'EXPIRED',
              quantityGrams: offer.quantityGrams,
              availableUntil: offer.availableUntil.toISOString(),
            },
            correlationId,
          ),
        );
      }

      const thresholds = [...runtime.env.EXPIRY_ALERT_THRESHOLDS_HOURS].sort((a, b) => b - a);
      const maxThreshold = Math.max(...thresholds, 1);
      const candidates = await runtime.db.models.Supply.find({
        status: { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] },
        expiresAt: {
          $gt: now,
          $lte: new Date(now.getTime() + maxThreshold * 3600 * 1000),
        },
        $expr: {
          $gt: [
            { $subtract: ['$quantityGrams', { $add: ['$reservedGrams', '$soldGrams'] }] },
            0,
          ],
        },
      })
        .sort({ expiresAt: 1 })
        .limit(500);

      for (const supply of candidates) {
        const remainingSeconds = Math.floor((supply.expiresAt.getTime() - now.getTime()) / 1000);
        const remainingHours = remainingSeconds / 3600;
        const reached = thresholds.filter((threshold) => remainingHours <= threshold);
        if (reached.length === 0) continue;
        const thresholdHours = Math.min(...reached);
        if (supply.expiryAlertsSent.includes(thresholdHours)) continue;
        const claimed = await runtime.db.models.Supply.findOneAndUpdate(
          {
            _id: supply._id,
            status: { $in: ['ACTIVE', 'PARTIALLY_RESERVED'] },
            expiryAlertsSent: { $ne: thresholdHours },
          },
          { $addToSet: { expiryAlertsSent: { $each: reached } } },
          { new: true },
        );
        if (!claimed) continue;
        alertsQueued += 1;
        await enqueueOutboxEvent(
          runtime.db.outbox,
          listingEvent(
            'listing.supply.expiring',
            'Supply',
            supply._id.toString(),
            {
              supplyId: supply._id.toString(),
              representativeId: supply.representativeId.toString(),
              stationId: supply.stationId.toString(),
              expiresAt: supply.expiresAt.toISOString(),
              remainingSeconds,
              quantityGrams: Math.max(
                0,
                supply.quantityGrams - supply.reservedGrams - supply.soldGrams,
              ),
              thresholdHours,
            },
            correlationId,
          ),
        );
      }

      res.json({ expiredSupplies, expiredOffers, alertsQueued });
    }),
  );

  return router;
}

export type { SupplyDocument };
