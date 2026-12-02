import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createStorageAdapter } from '../../packages/platform/src/index.js';
import { processPhoto } from '../../services/listings/src/photo.js';
import {
  allocationView,
  effectiveOfferStatus,
  effectiveSupplyStatus,
  offerView,
  supplyView,
} from '../../services/listings/src/views.js';

describe('Listings Perishability, Views, Photo Processing & Object Storage', () => {
  it('computes effective status for supplies and offers across terminal and expired states', () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 3600_000);

    expect(effectiveSupplyStatus({ status: 'ACTIVE', expiresAt: future })).toBe('ACTIVE');
    expect(effectiveSupplyStatus({ status: 'ACTIVE', expiresAt: past })).toBe('EXPIRED');
    expect(effectiveSupplyStatus({ status: 'SUSPENDED', expiresAt: future })).toBe('SUSPENDED');
    expect(effectiveSupplyStatus({ status: 'SUSPENDED', expiresAt: past })).toBe('EXPIRED');
    expect(effectiveSupplyStatus({ status: 'CLOSED', expiresAt: past })).toBe('CLOSED');
    expect(effectiveSupplyStatus({ status: 'WITHDRAWN', expiresAt: past })).toBe('WITHDRAWN');
    expect(effectiveSupplyStatus({ status: 'SOLD_OUT', expiresAt: past })).toBe('SOLD_OUT');

    expect(effectiveOfferStatus({ status: 'ACTIVE', availableUntil: future })).toBe('ACTIVE');
    expect(effectiveOfferStatus({ status: 'ACTIVE', availableUntil: past })).toBe('EXPIRED');
    expect(effectiveOfferStatus({ status: 'CLOSED', availableUntil: past })).toBe('CLOSED');
  });

  it('computes remainingGrams, remainingSeconds, and unallocatedGrams in views', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'khat-views-'));
    try {
      const storage = createStorageAdapter({
        driver: 'local',
        baseDir: dir,
        publicApiUrl: 'http://localhost:4000',
      });
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 48 * 3600 * 1000);
      const supply = await supplyView(
        {
          _id: new mongoose.Types.ObjectId(),
          representativeId: new mongoose.Types.ObjectId(),
          stationId: new mongoose.Types.ObjectId(),
          stationName: 'Aweday 01',
          quantityGrams: 100_000,
          reservedGrams: 25_000,
          soldGrams: 15_000,
          harvestAt: now,
          availableAt: now,
          expiresAt,
          quality: { grade: 'A', moisture: 'fresh' },
          notes: 'Morning harvest',
          photos: [],
          status: 'PARTIALLY_RESERVED',
          expiryAlertsSent: [],
          createdAt: now,
          updatedAt: now,
        },
        storage,
        48,
        now,
      );
      expect(supply.remainingGrams).toBe(60_000);
      expect(supply.isExpired).toBe(false);
      expect(supply.remainingSeconds).toBe(48 * 3600);
      expect(supply.freshnessWindowHours).toBe(48);

      const offer = await offerView(
        {
          _id: new mongoose.Types.ObjectId(),
          exporterId: new mongoose.Types.ObjectId(),
          sourcePurchaseOrderId: new mongoose.Types.ObjectId(),
          title: 'Grade A Export Lot',
          description: 'Air-freighted',
          quantityGrams: 50_000,
          reservedGrams: 10_000,
          soldGrams: 5_000,
          pricePerKgMinor: 4500,
          currency: 'USD',
          quality: { grade: 'A' },
          availableUntil: expiresAt,
          collectionTerms: null,
          deliveryTerms: null,
          photos: [],
          status: 'PARTIALLY_RESERVED',
          createdAt: now,
          updatedAt: now,
        },
        storage,
        now,
      );
      expect(offer.remainingGrams).toBe(35_000);
      expect(offer.isExpired).toBe(false);

      const alloc = allocationView({
        _id: new mongoose.Types.ObjectId(),
        sourcePurchaseOrderId: new mongoose.Types.ObjectId(),
        exporterId: new mongoose.Types.ObjectId(),
        totalGrams: 80_000,
        allocatedGrams: 30_000,
        createdAt: now,
        updatedAt: now,
      });
      expect(alloc.unallocatedGrams).toBe(50_000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('processes raster images, strips metadata, stores in replaceable storage, and rejects invalid uploads', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'khat-storage-'));
    try {
      const storage = createStorageAdapter({
        driver: 'local',
        baseDir: dir,
        publicApiUrl: 'http://localhost:4000',
      });
      const runtime = {
        env: {
          UPLOAD_MAX_BYTES: 5_000_000,
          UPLOAD_ALLOWED_CONTENT_TYPES: ['image/jpeg', 'image/png', 'image/webp'],
        },
        storage,
      } as never;

      const pngBuffer = await sharp({
        create: { width: 32, height: 32, channels: 3, background: { r: 20, g: 140, b: 60 } },
      })
        .png()
        .toBuffer();

      const processed = await processPhoto(runtime, {
        buffer: pngBuffer,
        resourceId: '507f1f77bcf86cd799439011',
      });
      expect(processed.contentType).toBe('image/jpeg');
      expect(processed.key.endsWith('.jpg')).toBe(true);
      expect(processed.sizeBytes).toBeGreaterThan(0);

      const stored = await storage.read!(processed.key);
      expect(stored.contentType).toBe('image/jpeg');
      expect(stored.body.length).toBe(processed.sizeBytes);

      await storage.delete(processed.key);
      await expect(storage.read!(processed.key)).rejects.toThrow();

      await expect(
        processPhoto(runtime, { buffer: Buffer.from('not-an-image'), resourceId: '123' }),
      ).rejects.toThrow();
      await expect(
        processPhoto(runtime, { buffer: Buffer.alloc(0), resourceId: '123' }),
      ).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
