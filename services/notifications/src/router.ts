import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  Routes,
  domainEventSchema,
  notificationQuerySchema,
  objectIdSchema,
  updateNotificationPreferencesSchema,
} from '@khat/contracts';
import {
  AppError,
  asyncHandler,
  authenticate,
  pageMeta,
  requireInternal,
  skipFor,
  validate,
  validatedBody,
} from '@khat/platform';
import type { NotificationDocument } from './models.js';
import {
  deliverNotificationJob,
  handleDomainEvent,
  runScheduledExpiryScan,
  type NotificationRuntime,
} from './processor.js';
import { deliveryView, notificationView, preferencesView } from './views.js';

const idParams = z.object({ id: objectIdSchema });
const passwordResetEmailSchema = z.object({
  to: z.string().email(),
  name: z.string().min(1),
  resetUrl: z.string().url(),
});

export function createNotificationsRouter(runtime: NotificationRuntime): Router {
  const router = Router();
  const auth = authenticate({
    publicKey: runtime.env.JWT_PUBLIC_KEY,
    issuer: runtime.env.JWT_ISSUER,
    audience: runtime.env.JWT_AUDIENCE,
    accessTtlSeconds: runtime.env.JWT_ACCESS_TTL_SECONDS,
  });

  router.get(
    `/api/v1${Routes.notifications.list}`,
    auth,
    validate({ query: notificationQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as z.infer<typeof notificationQuerySchema>;
      const filter: Record<string, unknown> = {
        userId: new mongoose.Types.ObjectId(req.auth!.sub),
      };
      if (query.unreadOnly) {
        filter.readAt = null;
      }
      const [items, total, unreadCount] = await Promise.all([
        runtime.db.models.Notification.find(filter)
          .sort({ createdAt: -1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.models.Notification.countDocuments(filter),
        runtime.db.models.Notification.countDocuments({
          userId: new mongoose.Types.ObjectId(req.auth!.sub),
          readAt: null,
        }),
      ]);
      res.json({
        items: items.map((doc) => notificationView(doc as unknown as NotificationDocument)),
        unreadCount,
        ...pageMeta(query, total),
      });
    }),
  );

  router.post(
    `/api/v1${Routes.notifications.read(':id')}`,
    auth,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const notification = await runtime.db.models.Notification.findById(req.params.id);
      if (!notification) throw AppError.notFound('Notification not found');
      if (notification.userId.toString() !== req.auth!.sub) {
        throw AppError.forbidden();
      }
      if (!notification.readAt) {
        notification.readAt = new Date();
        await notification.save();
      }
      res.json(notificationView(notification));
    }),
  );

  router.post(
    `/api/v1${Routes.notifications.readAll}`,
    auth,
    asyncHandler(async (req, res) => {
      const result = await runtime.db.models.Notification.updateMany(
        { userId: req.auth!.sub, readAt: null },
        { $set: { readAt: new Date() } },
      );
      res.json({ markedRead: result.modifiedCount });
    }),
  );

  router.get(
    `/api/v1${Routes.notifications.preferences}`,
    auth,
    asyncHandler(async (req, res) => {
      const pref = await runtime.db.models.Preference.findOne({ userId: req.auth!.sub }).lean();
      res.json(preferencesView(pref));
    }),
  );

  router.patch(
    `/api/v1${Routes.notifications.preferences}`,
    auth,
    validate({ body: updateNotificationPreferencesSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, updateNotificationPreferencesSchema);
      const updated = await runtime.db.models.Preference.findOneAndUpdate(
        { userId: req.auth!.sub },
        { $set: body },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      );
      res.json(preferencesView(updated));
    }),
  );

  router.get(
    `/api/v1${Routes.notifications.deliveries(':id')}`,
    auth,
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      const notification = await runtime.db.models.Notification.findById(req.params.id).lean();
      if (!notification) throw AppError.notFound('Notification not found');
      if (req.auth!.role !== 'ADMIN' && notification.userId.toString() !== req.auth!.sub) {
        throw AppError.forbidden();
      }
      const deliveries = await runtime.db.models.Delivery.find({
        notificationId: notification._id,
      })
        .sort({ createdAt: 1 })
        .lean();
      res.json({ items: deliveries.map((doc) => deliveryView(doc as never)) });
    }),
  );

  router.post(
    '/internal/security/password-reset',
    requireInternal(),
    validate({ body: passwordResetEmailSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, passwordResetEmailSchema);
      await runtime.email.send({
        to: body.to,
        subject: 'Reset your Khat Trade Platform password',
        text: `Hello ${body.name},\n\nUse the link below to reset your password:\n${body.resetUrl}\n`,
      });
      res.status(202).json({ sent: true });
    }),
  );

  router.post(
    '/internal/events/process',
    requireInternal(),
    validate({ body: domainEventSchema }),
    asyncHandler(async (req, res) => {
      const event = req.validated.body as z.infer<typeof domainEventSchema>;
      const result = await handleDomainEvent(runtime, event);
      res.status(200).json(result);
    }),
  );

  router.post(
    '/internal/deliveries/:id/retry',
    requireInternal(),
    validate({ params: idParams }),
    asyncHandler(async (req, res) => {
      await deliverNotificationJob(runtime, String(req.params.id));
      const updated = await runtime.db.models.Delivery.findById(req.params.id).lean();
      if (!updated) throw AppError.notFound('Delivery not found');
      res.json(deliveryView(updated as never));
    }),
  );

  router.post(
    '/internal/jobs/expiry-scan',
    requireInternal(),
    asyncHandler(async (_req, res) => {
      const result = await runScheduledExpiryScan(runtime);
      res.json(result);
    }),
  );

  return router;
}
