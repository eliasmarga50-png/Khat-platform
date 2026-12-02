import { Router } from 'express';
import mongoose from 'mongoose';
import type { z } from 'zod';
import {
  Routes,
  exporterVerificationStatusSchema,
  licenseReviewSchema,
  licenseSubmitSchema,
  paginationQuerySchema,
} from '@khat/contracts';
import {
  AppError,
  asyncHandler,
  authenticate,
  enqueueOutboxEvent,
  pageMeta,
  requireRoles,
  skipFor,
  validate,
  validatedBody,
  withTransaction,
} from '@khat/platform';
import { identityEvent } from '../events.js';
import type { ExporterLicenseDocument } from '../models.js';
import { requireActiveUser, tokenConfig } from '../security.js';
import { licenseView } from '../views.js';
import { audit, idParams, sessionOptions, type Runtime } from './shared.js';

export function createLicensesRouter(runtime: Runtime): Router {
  const router = Router();
  const auth = authenticate(tokenConfig(runtime.env));
  const activeUser = requireActiveUser(runtime);
  const adminOnly = requireRoles('ADMIN');

  router.post(
    `/api/v1${Routes.licenses.submit}`,
    auth,
    activeUser,
    requireRoles('EXPORTER'),
    validate({ body: licenseSubmitSchema }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, licenseSubmitSchema);
      const expiresAt = new Date(body.expiresAt);
      if (expiresAt.getTime() <= Date.now()) {
        throw AppError.badRequest('License is already expired');
      }
      const existing = await runtime.db.models.License.findOne({
        exporterId: req.auth!.sub,
        $or: [{ status: 'PENDING' }, { status: 'APPROVED', expiresAt: { $gt: new Date() } }],
      });
      if (existing) {
        if (existing.status === 'PENDING') {
          throw AppError.conflict('A pending license submission is already under review');
        }
        throw AppError.conflict('An active approved license already exists');
      }
      let license: ExporterLicenseDocument | null = null;
      try {
        await withTransaction(
          runtime.db.connection,
          runtime.db.transactionsEnabled,
          async (session) => {
            license = (
              await runtime.db.models.License.create(
                [
                  {
                    exporterId: req.auth!.sub,
                    licenseNumber: body.licenseNumber,
                    issuingAuthority: body.issuingAuthority,
                    expiresAt,
                    documentKeys: body.documentKeys,
                    notes: body.notes ?? null,
                    status: 'PENDING',
                    submittedAt: new Date(),
                  },
                ],
                sessionOptions(session),
              )
            )[0] as ExporterLicenseDocument;
            if (!license) throw AppError.internal();
            await runtime.db.models.User.updateOne(
              { _id: req.auth!.sub },
              { $set: { exporterVerificationStatus: 'PENDING', exporterLicenseExpiresAt: null } },
              session ? { session } : {},
            );
            await audit(
              runtime,
              {
                actorId: req.auth!.sub,
                action: 'EXPORTER_LICENSE_SUBMITTED',
                resourceType: 'ExporterLicense',
                resourceId: license._id.toString(),
                after: { licenseNumber: license.licenseNumber, expiresAt },
              },
              session,
            );
            await enqueueOutboxEvent(
              runtime.db.outbox,
              identityEvent(
                'identity.exporter_license.submitted',
                'ExporterLicense',
                license._id.toString(),
                {
                  licenseId: license._id.toString(),
                  exporterId: req.auth!.sub,
                  licenseNumber: license.licenseNumber,
                  expiresAt: expiresAt.toISOString(),
                },
                req.header('x-correlation-id') ?? 'license-submit',
              ),
              session,
            );
          },
        );
      } catch (error) {
        if ((error as { code?: number }).code === 11000) {
          throw AppError.conflict('This license number has already been submitted');
        }
        throw error;
      }
      res.status(201).json(licenseView(license as unknown as ExporterLicenseDocument));
    }),
  );

  router.get(
    `/api/v1${Routes.licenses.mine}`,
    auth,
    activeUser,
    requireRoles('EXPORTER'),
    asyncHandler(async (req, res) => {
      const licenses = await runtime.db.models.License.find({ exporterId: req.auth!.sub })
        .sort({ submittedAt: -1 })
        .limit(50)
        .lean();
      res.json({ items: licenses.map((license) => licenseView(license as never)) });
    }),
  );

  router.get(
    `/api/v1${Routes.licenses.adminList}`,
    auth,
    activeUser,
    adminOnly,
    validate({
      query: paginationQuerySchema.extend({
        status: exporterVerificationStatusSchema.optional(),
      }),
    }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as { page: number; limit: number; status?: string };
      const filter: Record<string, unknown> = {};
      if (query.status === 'EXPIRED') {
        filter.status = 'APPROVED';
        filter.expiresAt = { $lte: new Date() };
      } else if (query.status === 'APPROVED') {
        filter.status = 'APPROVED';
        filter.expiresAt = { $gt: new Date() };
      } else if (query.status === 'PENDING' || query.status === 'REJECTED') {
        filter.status = query.status;
      } else if (query.status === 'NOT_SUBMITTED') {
        res.json({ items: [], ...pageMeta(query, 0) });
        return;
      }
      const [licenses, total] = await Promise.all([
        runtime.db.models.License.find(filter)
          .sort({ submittedAt: 1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.models.License.countDocuments(filter),
      ]);
      res.json({
        items: licenses.map((license) => licenseView(license as never)),
        ...pageMeta(query, total),
      });
    }),
  );

  router.get(
    `/api/v1${Routes.licenses.adminAudit(':id')}`,
    auth,
    activeUser,
    adminOnly,
    validate({ params: idParams, query: paginationQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.validated.query as z.infer<typeof paginationQuerySchema>;
      const license = await runtime.db.models.License.findById(req.params.id).select('_id').lean();
      if (!license) throw AppError.notFound('License submission not found');
      const filter = { resourceType: 'ExporterLicense', resourceId: req.params.id! };
      const [entries, total] = await Promise.all([
        runtime.db.audit
          .find(filter)
          .sort({ sequence: 1 })
          .skip(skipFor(query))
          .limit(query.limit)
          .lean(),
        runtime.db.audit.countDocuments(filter),
      ]);
      res.json({
        items: entries.map((entry) => ({
          id: entry._id.toString(),
          sequence: entry.sequence,
          actorId: entry.actorId?.toString() ?? null,
          actorType: entry.actorType,
          action: entry.action,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId,
          before: entry.before ?? null,
          after: entry.after ?? null,
          reason: entry.reason ?? null,
          previousHash: entry.previousHash,
          hash: entry.hash,
          occurredAt: entry.occurredAt.toISOString(),
        })),
        ...pageMeta(query, total),
      });
    }),
  );

  router.post(
    `/api/v1${Routes.licenses.adminReview(':id')}`,
    auth,
    activeUser,
    adminOnly,
    validate({ body: licenseReviewSchema, params: idParams }),
    asyncHandler(async (req, res) => {
      const body = validatedBody(req, licenseReviewSchema);
      const license = await runtime.db.models.License.findById(req.params.id);
      if (!license) throw AppError.notFound('License submission not found');
      if (license.status !== 'PENDING') {
        throw AppError.conflict('License has already been reviewed');
      }
      if (body.decision === 'APPROVED' && license.expiresAt.getTime() <= Date.now()) {
        throw AppError.badRequest('Cannot approve an expired license');
      }
      const exporter = await runtime.db.models.User.findById(license.exporterId);
      if (!exporter) throw AppError.notFound('Exporter not found');
      if (body.decision === 'APPROVED' && exporter.status !== 'ACTIVE') {
        throw AppError.conflict('Cannot approve a license for an inactive exporter account');
      }
      let updatedLicense: ExporterLicenseDocument | null = null;
      await withTransaction(
        runtime.db.connection,
        runtime.db.transactionsEnabled,
        async (session) => {
          const reviewed = await runtime.db.models.License.findOneAndUpdate(
            { _id: license._id, status: 'PENDING' },
            {
              $set: {
                status: body.decision,
                reviewedAt: new Date(),
                reviewedBy: new mongoose.Types.ObjectId(req.auth!.sub),
                reviewReason: body.reason,
              },
            },
            { new: true, ...(session ? { session } : {}) },
          );
          if (!reviewed) throw AppError.conflict('License has already been reviewed');
          updatedLicense = reviewed;
          exporter.exporterVerificationStatus = body.decision;
          exporter.exporterLicenseExpiresAt =
            body.decision === 'APPROVED' ? reviewed.expiresAt : null;
          exporter.tokenVersion += 1;
          await exporter.save(sessionOptions(session));
          await audit(
            runtime,
            {
              actorId: req.auth!.sub,
              action: 'EXPORTER_LICENSE_REVIEWED',
              resourceType: 'ExporterLicense',
              resourceId: reviewed._id.toString(),
              before: { status: 'PENDING' },
              after: { status: body.decision },
              reason: body.reason,
            },
            session,
          );
          await enqueueOutboxEvent(
            runtime.db.outbox,
            identityEvent(
              'identity.exporter_license.reviewed',
              'ExporterLicense',
              reviewed._id.toString(),
              {
                licenseId: reviewed._id.toString(),
                exporterId: exporter._id.toString(),
                decision: body.decision,
                reviewedBy: req.auth!.sub,
              },
              req.header('x-correlation-id') ?? 'license-review',
            ),
            session,
          );
        },
      );
      if (!updatedLicense) throw AppError.internal();
      res.json(licenseView(updatedLicense));
    }),
  );

  return router;
}
