import { Router } from 'express';
import type { ListingsRuntime } from './http.js';
import { createJobsRouter } from './jobs.js';
import { createMediaRouter } from './media.js';
import { createOfferRouter } from './offers.js';
import { createReservationRouter } from './reservations.js';
import { createSupplyRouter } from './supplies.js';

export function createListingsRouter(runtime: ListingsRuntime): Router {
  const router = Router();
  router.use(createMediaRouter(runtime));
  router.use(createSupplyRouter(runtime));
  router.use(createOfferRouter(runtime));
  router.use(createReservationRouter(runtime));
  router.use(createJobsRouter(runtime));
  return router;
}
