import type {
  ExporterLicenseView,
  ExporterVerificationStatus,
  StationView,
  UserView,
} from '@khat/contracts';
import type { ExporterLicenseDocument, StationDocument, UserDocument } from './models.js';

export function effectiveVerificationStatus(
  user: Pick<UserDocument, 'role' | 'exporterVerificationStatus' | 'exporterLicenseExpiresAt'>,
  now = new Date(),
): ExporterVerificationStatus {
  if (user.role !== 'EXPORTER') return user.exporterVerificationStatus;
  if (user.exporterVerificationStatus === 'APPROVED') {
    if (
      !user.exporterLicenseExpiresAt ||
      user.exporterLicenseExpiresAt.getTime() <= now.getTime()
    ) {
      return 'EXPIRED';
    }
  }
  return user.exporterVerificationStatus;
}

export function stationView(station: StationDocument): StationView {
  return {
    id: station._id.toString(),
    name: station.name,
    kebele: station.kebele,
    woreda: station.woreda,
    region: station.region,
    isActive: station.isActive,
    createdAt: station.createdAt.toISOString(),
    updatedAt: station.updatedAt.toISOString(),
  };
}

export function userView(user: UserDocument, stations: StationDocument[] = []): UserView {
  return {
    id: user._id.toString(),
    email: user.email,
    fullName: user.fullName,
    phone: user.phone,
    role: user.role,
    status: user.status,
    stationIds: user.stationIds.map((id) => id.toString()),
    ...(stations.length > 0 ? { stations: stations.map(stationView) } : {}),
    exporterVerificationStatus: effectiveVerificationStatus(user),
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

export function licenseView(
  license: ExporterLicenseDocument,
  now = new Date(),
): ExporterLicenseView {
  const approvedAndExpired =
    license.status === 'APPROVED' && license.expiresAt.getTime() <= now.getTime();
  return {
    id: license._id.toString(),
    exporterId: license.exporterId.toString(),
    licenseNumber: license.licenseNumber,
    issuingAuthority: license.issuingAuthority,
    expiresAt: license.expiresAt.toISOString(),
    documentKeys: license.documentKeys,
    notes: license.notes,
    status: license.status,
    submittedAt: license.submittedAt.toISOString(),
    reviewedAt: license.reviewedAt?.toISOString() ?? null,
    reviewedBy: license.reviewedBy?.toString() ?? null,
    reviewReason: license.reviewReason,
    effectiveStatus: approvedAndExpired ? 'EXPIRED' : license.status,
  };
}
