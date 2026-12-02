import { z } from 'zod';
import {
  isoDateSchema,
  objectIdSchema,
  paginationQuerySchema,
  roleSchema,
  userStatusSchema,
} from './common.js';

export const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128)
  .refine((v) => /[a-zA-Z]/.test(v) && /\d/.test(v), 'Use letters and at least one number');

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[1-9]\d{7,14}$/, 'Use an international phone number, e.g. +2519...');
export const personNameSchema = z.string().trim().min(2).max(120);

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  fullName: personNameSchema,
  phone: phoneSchema.optional(),
  role: z.enum(['EXPORTER', 'BUYER']),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
export type SignInInput = z.infer<typeof signInSchema>;

export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({
  token: z.string().min(32).max(256),
  password: passwordSchema,
});
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});

export const updateProfileSchema = z
  .object({
    fullName: personNameSchema.optional(),
    phone: phoneSchema.nullable().optional(),
  })
  .refine(
    (v) => v.fullName !== undefined || v.phone !== undefined,
    'At least one field is required',
  );

export const createRepresentativeSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  fullName: personNameSchema,
  phone: phoneSchema.optional(),
  stationIds: z
    .array(objectIdSchema)
    .min(1)
    .max(20)
    .transform((ids) => [...new Set(ids)]),
});

export const userStatusUpdateSchema = z.object({
  status: userStatusSchema,
  reason: z.string().trim().min(5).max(500),
});

export const stationInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  kebele: z.string().trim().min(1).max(120),
  woreda: z.string().trim().min(1).max(120),
  region: z.string().trim().min(1).max(120),
  isActive: z.boolean().default(true),
});
export const stationUpdateSchema = stationInputSchema.partial();

export const stationAssignmentSchema = z.object({
  stationIds: z
    .array(objectIdSchema)
    .max(20)
    .transform((ids) => [...new Set(ids)]),
});

export const licenseSubmitSchema = z.object({
  licenseNumber: z.string().trim().min(2).max(100),
  issuingAuthority: z.string().trim().min(2).max(200),
  expiresAt: isoDateSchema,
  documentKeys: z.array(z.string().min(1).max(500)).max(10).default([]),
  notes: z.string().trim().max(2000).optional(),
});

export const licenseReviewSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reason: z.string().trim().min(5).max(1000),
});

export const userListQuerySchema = paginationQuerySchema.extend({
  role: roleSchema.optional(),
  status: userStatusSchema.optional(),
  q: z.string().trim().max(120).optional(),
});

export const StationViewSchema = z.object({
  id: objectIdSchema,
  name: z.string(),
  kebele: z.string(),
  woreda: z.string(),
  region: z.string(),
  isActive: z.boolean(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type StationView = z.infer<typeof StationViewSchema>;

export const ExporterVerificationStatus = {
  NOT_SUBMITTED: 'NOT_SUBMITTED',
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  EXPIRED: 'EXPIRED',
} as const;
export type ExporterVerificationStatus =
  (typeof ExporterVerificationStatus)[keyof typeof ExporterVerificationStatus];
export const exporterVerificationStatusSchema = z.enum([
  'NOT_SUBMITTED',
  'PENDING',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
]);

export const UserViewSchema = z.object({
  id: objectIdSchema,
  email: z.string(),
  fullName: z.string(),
  phone: z.string().nullable(),
  role: roleSchema,
  status: userStatusSchema,
  stationIds: z.array(objectIdSchema),
  stations: z.array(StationViewSchema).optional(),
  exporterVerificationStatus: exporterVerificationStatusSchema,
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type UserView = z.infer<typeof UserViewSchema>;

export const ExporterLicenseViewSchema = z.object({
  id: objectIdSchema,
  exporterId: objectIdSchema,
  licenseNumber: z.string(),
  issuingAuthority: z.string(),
  expiresAt: isoDateSchema,
  documentKeys: z.array(z.string()),
  notes: z.string().nullable(),
  status: exporterVerificationStatusSchema,
  submittedAt: isoDateSchema,
  reviewedAt: isoDateSchema.nullable(),
  reviewedBy: objectIdSchema.nullable(),
  reviewReason: z.string().nullable(),
  effectiveStatus: exporterVerificationStatusSchema,
});
export type ExporterLicenseView = z.infer<typeof ExporterLicenseViewSchema>;

export const AuthTokensSchema = z.object({
  accessToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresInSeconds: z.number().int().positive(),
  user: UserViewSchema,
});
export type AuthTokens = z.infer<typeof AuthTokensSchema>;

export const SessionViewSchema = z.object({
  id: objectIdSchema,
  userAgent: z.string().nullable(),
  ipHash: z.string().nullable(),
  createdAt: isoDateSchema,
  lastUsedAt: isoDateSchema,
  expiresAt: isoDateSchema,
  current: z.boolean(),
});
export type SessionView = z.infer<typeof SessionViewSchema>;

export const InternalUserContextSchema = z.object({
  userId: objectIdSchema,
  role: roleSchema,
  status: userStatusSchema,
  fullName: z.string(),
  email: z.string(),
  stationIds: z.array(objectIdSchema),
  stations: z.array(StationViewSchema),
  exporterVerificationStatus: exporterVerificationStatusSchema,
  activeLicenseExpiresAt: isoDateSchema.nullable(),
});
export type InternalUserContext = z.infer<typeof InternalUserContextSchema>;

export const AuditEntryViewSchema = z.object({
  id: objectIdSchema,
  sequence: z.number().int().positive(),
  actorId: objectIdSchema.nullable(),
  actorType: z.enum(['USER', 'SYSTEM', 'SERVICE']),
  action: z.string(),
  resourceType: z.string(),
  resourceId: z.string(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  reason: z.string().nullable(),
  previousHash: z.string(),
  hash: z.string(),
  occurredAt: isoDateSchema,
});
export type AuditEntryView = z.infer<typeof AuditEntryViewSchema>;
