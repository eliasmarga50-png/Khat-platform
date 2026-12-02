import type { ListingPhoto, OfferAllocationView, OfferView, SupplyView } from '@khat/contracts';
import type { StorageAdapter } from '@khat/platform';
import type {
  OfferAllocationDocument,
  OfferDocument,
  PhotoDocument,
  SupplyDocument,
} from './models.js';

export function effectiveSupplyStatus(
  supply: Pick<SupplyDocument, 'status' | 'expiresAt'>,
  now = new Date(),
): SupplyDocument['status'] {
  if (['WITHDRAWN', 'SOLD_OUT', 'CLOSED'].includes(supply.status)) return supply.status;
  if (supply.expiresAt.getTime() <= now.getTime()) return 'EXPIRED';
  return supply.status;
}

export function effectiveOfferStatus(
  offer: Pick<OfferDocument, 'status' | 'availableUntil'>,
  now = new Date(),
): OfferDocument['status'] {
  if (['WITHDRAWN', 'SOLD_OUT', 'CLOSED'].includes(offer.status)) return offer.status;
  if (offer.availableUntil.getTime() <= now.getTime()) return 'EXPIRED';
  return offer.status;
}

async function serialisePhotos(
  photos: PhotoDocument[],
  storage: StorageAdapter,
): Promise<ListingPhoto[]> {
  return Promise.all(
    photos.map(async (photo) => ({
      id: photo._id.toString(),
      key: photo.key,
      url: await storage.publicUrl(photo.key),
      contentType: photo.contentType,
      sizeBytes: photo.sizeBytes,
      uploadedAt: photo.uploadedAt.toISOString(),
    })),
  );
}

export async function supplyView(
  supply: SupplyDocument,
  storage: StorageAdapter,
  freshnessWindowHours: number,
  now = new Date(),
): Promise<SupplyView> {
  const remainingGrams = Math.max(
    0,
    supply.quantityGrams - supply.reservedGrams - supply.soldGrams,
  );
  return {
    id: supply._id.toString(),
    representativeId: supply.representativeId.toString(),
    stationId: supply.stationId.toString(),
    stationName: supply.stationName,
    quantityGrams: supply.quantityGrams,
    reservedGrams: supply.reservedGrams,
    soldGrams: supply.soldGrams,
    remainingGrams,
    harvestAt: supply.harvestAt.toISOString(),
    availableAt: supply.availableAt.toISOString(),
    expiresAt: supply.expiresAt.toISOString(),
    freshnessWindowHours,
    remainingSeconds: Math.max(0, Math.floor((supply.expiresAt.getTime() - now.getTime()) / 1000)),
    isExpired: supply.expiresAt.getTime() <= now.getTime(),
    quality: supply.quality,
    notes: supply.notes,
    photos: await serialisePhotos(supply.photos, storage),
    status: supply.status,
    effectiveStatus: effectiveSupplyStatus(supply, now),
    createdAt: supply.createdAt.toISOString(),
    updatedAt: supply.updatedAt.toISOString(),
  };
}

export async function offerView(
  offer: OfferDocument,
  storage: StorageAdapter,
  now = new Date(),
): Promise<OfferView> {
  const remainingGrams = Math.max(0, offer.quantityGrams - offer.reservedGrams - offer.soldGrams);
  return {
    id: offer._id.toString(),
    exporterId: offer.exporterId.toString(),
    sourcePurchaseOrderId: offer.sourcePurchaseOrderId.toString(),
    title: offer.title,
    description: offer.description,
    quantityGrams: offer.quantityGrams,
    reservedGrams: offer.reservedGrams,
    soldGrams: offer.soldGrams,
    remainingGrams,
    pricePerKgMinor: offer.pricePerKgMinor,
    currency: offer.currency,
    quality: offer.quality,
    availableUntil: offer.availableUntil.toISOString(),
    remainingSeconds: Math.max(
      0,
      Math.floor((offer.availableUntil.getTime() - now.getTime()) / 1000),
    ),
    isExpired: offer.availableUntil.getTime() <= now.getTime(),
    collectionTerms: offer.collectionTerms,
    deliveryTerms: offer.deliveryTerms,
    status: offer.status,
    effectiveStatus: effectiveOfferStatus(offer, now),
    photos: await serialisePhotos(offer.photos, storage),
    createdAt: offer.createdAt.toISOString(),
    updatedAt: offer.updatedAt.toISOString(),
  } as OfferView & { photos: ListingPhoto[] };
}

export function allocationView(allocation: OfferAllocationDocument): OfferAllocationView {
  return {
    id: allocation._id.toString(),
    sourcePurchaseOrderId: allocation.sourcePurchaseOrderId.toString(),
    exporterId: allocation.exporterId.toString(),
    totalGrams: allocation.totalGrams,
    allocatedGrams: allocation.allocatedGrams,
    unallocatedGrams: Math.max(0, allocation.totalGrams - allocation.allocatedGrams),
    createdAt: allocation.createdAt.toISOString(),
    updatedAt: allocation.updatedAt.toISOString(),
  };
}
