import mongoose, { type Connection, type Model, type Types } from 'mongoose';
import type { ExporterVerificationStatus, Role, UserStatus } from '@khat/contracts';

export interface UserDocument {
  _id: Types.ObjectId;
  email: string;
  passwordHash: string;
  fullName: string;
  phone: string | null;
  role: Role;
  status: UserStatus;
  stationIds: Types.ObjectId[];
  tokenVersion: number;
  exporterVerificationStatus: ExporterVerificationStatus;
  exporterLicenseExpiresAt: Date | null;
  failedLoginAttempts: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  passwordChangedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new mongoose.Schema<UserDocument>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    passwordHash: { type: String, required: true, select: false },
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, default: null, trim: true, maxlength: 20 },
    role: { type: String, enum: ['ADMIN', 'FARMER_REP', 'EXPORTER', 'BUYER'], required: true },
    status: { type: String, enum: ['ACTIVE', 'PENDING', 'SUSPENDED'], default: 'ACTIVE' },
    stationIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Station' }],
    tokenVersion: { type: Number, default: 0, min: 0 },
    exporterVerificationStatus: {
      type: String,
      enum: ['NOT_SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED', 'EXPIRED'],
      default: 'NOT_SUBMITTED',
    },
    exporterLicenseExpiresAt: { type: Date, default: null },
    failedLoginAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    passwordChangedAt: { type: Date, required: true },
  },
  { collection: 'users', timestamps: true },
);
userSchema.index({ role: 1, status: 1 });
userSchema.index({ createdAt: -1 });

export type UserModel = Model<UserDocument>;

export interface StationDocument {
  _id: Types.ObjectId;
  name: string;
  kebele: string;
  woreda: string;
  region: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}
const stationSchema = new mongoose.Schema<StationDocument>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    kebele: { type: String, required: true, trim: true, maxlength: 120 },
    woreda: { type: String, required: true, trim: true, maxlength: 120 },
    region: { type: String, required: true, trim: true, maxlength: 120 },
    isActive: { type: Boolean, default: true },
  },
  { collection: 'stations', timestamps: true },
);
stationSchema.index({ name: 1, kebele: 1, woreda: 1 }, { unique: true });
stationSchema.index({ region: 1, woreda: 1, isActive: 1 });

export type StationModel = Model<StationDocument>;

export interface ExporterLicenseDocument {
  _id: Types.ObjectId;
  exporterId: Types.ObjectId;
  licenseNumber: string;
  issuingAuthority: string;
  expiresAt: Date;
  documentKeys: string[];
  notes: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  submittedAt: Date;
  reviewedAt: Date | null;
  reviewedBy: Types.ObjectId | null;
  reviewReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const licenseSchema = new mongoose.Schema<ExporterLicenseDocument>(
  {
    exporterId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    licenseNumber: { type: String, required: true, trim: true, maxlength: 100 },
    issuingAuthority: { type: String, required: true, trim: true, maxlength: 200 },
    expiresAt: { type: Date, required: true },
    documentKeys: [{ type: String, maxlength: 500 }],
    notes: { type: String, default: null, maxlength: 2000 },
    status: { type: String, enum: ['PENDING', 'APPROVED', 'REJECTED'], required: true },
    submittedAt: { type: Date, required: true },
    reviewedAt: { type: Date, default: null },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    reviewReason: { type: String, default: null, maxlength: 1000 },
  },
  { collection: 'exporter_licenses', timestamps: true },
);
licenseSchema.index({ exporterId: 1, submittedAt: -1 });
licenseSchema.index({ exporterId: 1, status: 1 });
licenseSchema.index({ status: 1, submittedAt: 1 });
licenseSchema.index({ licenseNumber: 1 }, { unique: true });

export type ExporterLicenseModel = Model<ExporterLicenseDocument>;

export interface RefreshSessionDocument {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  tokenHash: string;
  familyId: string;
  familyExpiresAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedByHash: string | null;
  ipHash: string | null;
  userAgent: string | null;
  createdAt: Date;
  updatedAt: Date;
  lastUsedAt: Date;
}
const refreshSessionSchema = new mongoose.Schema<RefreshSessionDocument>(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    familyId: { type: String, required: true, index: true },
    familyExpiresAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    replacedByHash: { type: String, default: null },
    ipHash: { type: String, default: null },
    userAgent: { type: String, default: null, maxlength: 300 },
    lastUsedAt: { type: Date, required: true },
  },
  { collection: 'refresh_sessions', timestamps: true },
);
refreshSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });
refreshSessionSchema.index({ userId: 1, revokedAt: 1 });

export type RefreshSessionModel = Model<RefreshSessionDocument>;

export interface PasswordResetDocument {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const passwordResetSchema = new mongoose.Schema<PasswordResetDocument>(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { collection: 'password_reset_tokens', timestamps: true },
);
passwordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type PasswordResetModel = Model<PasswordResetDocument>;

export interface IdentityModels {
  User: UserModel;
  Station: StationModel;
  License: ExporterLicenseModel;
  RefreshSession: RefreshSessionModel;
  PasswordReset: PasswordResetModel;
}

export function createIdentityModels(connection: Connection): IdentityModels {
  return {
    User:
      (connection.models.User as UserModel) ?? connection.model<UserDocument>('User', userSchema),
    Station:
      (connection.models.Station as StationModel) ??
      connection.model<StationDocument>('Station', stationSchema),
    License:
      (connection.models.ExporterLicense as ExporterLicenseModel) ??
      connection.model<ExporterLicenseDocument>('ExporterLicense', licenseSchema),
    RefreshSession:
      (connection.models.RefreshSession as RefreshSessionModel) ??
      connection.model<RefreshSessionDocument>('RefreshSession', refreshSessionSchema),
    PasswordReset:
      (connection.models.PasswordReset as PasswordResetModel) ??
      connection.model<PasswordResetDocument>('PasswordReset', passwordResetSchema),
  };
}
