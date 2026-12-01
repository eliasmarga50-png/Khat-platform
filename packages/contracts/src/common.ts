import { z } from 'zod';

export const ID_PATTERN = /^[a-f\d]{24}$/i;

export const objectIdSchema = z.string().regex(ID_PATTERN, 'Invalid identifier');
export const isoDateSchema = z.string().datetime({ offset: true });
export const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Currency must be a three-letter ISO 4217 code');

/** All monetary values are integer minor units (for ETB, santim). Never floats. */
export const moneyMinorSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/** Quantities are integer grams to avoid floating-point ambiguity. */
export const quantityGramsSchema = z.number().int().min(1).max(100_000_000);

export const Role = {
  ADMIN: 'ADMIN',
  FARMER_REP: 'FARMER_REP',
  EXPORTER: 'EXPORTER',
  BUYER: 'BUYER',
} as const;
export type Role = (typeof Role)[keyof typeof Role];
export const roleSchema = z.enum(['ADMIN', 'FARMER_REP', 'EXPORTER', 'BUYER']);

export const UserStatus = {
  ACTIVE: 'ACTIVE',
  PENDING: 'PENDING',
  SUSPENDED: 'SUSPENDED',
} as const;
export type UserStatus = (typeof UserStatus)[keyof typeof UserStatus];
export const userStatusSchema = z.enum(['ACTIVE', 'PENDING', 'SUSPENDED']);

export const TransactionStage = {
  FARMER_TO_EXPORTER: 'FARMER_TO_EXPORTER',
  EXPORTER_TO_BUYER: 'EXPORTER_TO_BUYER',
} as const;
export type TransactionStage = (typeof TransactionStage)[keyof typeof TransactionStage];
export const transactionStageSchema = z.enum(['FARMER_TO_EXPORTER', 'EXPORTER_TO_BUYER']);

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface Paginated<T> {
  items: T[];
  page: number;
  limit: number;
  total: number;
  hasNext: boolean;
}

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
    correlationId: z.string(),
    retryable: z.boolean().optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const PERMISSIONS = {
  ADMIN_USERS: 'admin:users',
  ADMIN_STATIONS: 'admin:stations',
  ADMIN_LICENSES: 'admin:licenses',
  ADMIN_PAYMENTS: 'admin:payments',
  SUPPLY_CREATE: 'supply:create',
  SUPPLY_BROWSE: 'supply:browse',
  NEGOTIATE_PURCHASE: 'negotiate:purchase',
  OFFER_CREATE: 'offer:create',
  OFFER_BROWSE: 'offer:browse',
  NEGOTIATE_SALE: 'negotiate:sale',
  ORDER_READ: 'order:read',
} as const;
export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  ADMIN: [
    PERMISSIONS.ADMIN_USERS,
    PERMISSIONS.ADMIN_STATIONS,
    PERMISSIONS.ADMIN_LICENSES,
    PERMISSIONS.ADMIN_PAYMENTS,
    PERMISSIONS.SUPPLY_BROWSE,
    PERMISSIONS.OFFER_BROWSE,
    PERMISSIONS.ORDER_READ,
  ],
  FARMER_REP: [
    PERMISSIONS.SUPPLY_CREATE,
    PERMISSIONS.SUPPLY_BROWSE,
    PERMISSIONS.NEGOTIATE_PURCHASE,
    PERMISSIONS.ORDER_READ,
  ],
  EXPORTER: [
    PERMISSIONS.SUPPLY_BROWSE,
    PERMISSIONS.NEGOTIATE_PURCHASE,
    PERMISSIONS.OFFER_CREATE,
    PERMISSIONS.OFFER_BROWSE,
    PERMISSIONS.NEGOTIATE_SALE,
    PERMISSIONS.ORDER_READ,
  ],
  BUYER: [PERMISSIONS.OFFER_BROWSE, PERMISSIONS.NEGOTIATE_SALE, PERMISSIONS.ORDER_READ],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export const AuditActorType = {
  USER: 'USER',
  SYSTEM: 'SYSTEM',
  SERVICE: 'SERVICE',
} as const;
export type AuditActorType = (typeof AuditActorType)[keyof typeof AuditActorType];
