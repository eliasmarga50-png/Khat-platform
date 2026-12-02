import { createHash, randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { AppError } from '@khat/platform';
import type { ListingsRuntime } from './http.js';

export interface ProcessedPhoto {
  key: string;
  contentType: string;
  sizeBytes: number;
  checksumSha256: string;
  uploadedAt: Date;
}

/**
 * Accepts only raster JPEG/PNG/WebP, decodes and re-encodes through libvips to
 * strip EXIF/GPS metadata, applies orientation, bounds dimensions and enforces
 * a pixel limit to reduce decompression-bomb risk.
 */
export async function processPhoto(
  runtime: ListingsRuntime,
  input: { buffer: Buffer; resourceId: string },
): Promise<ProcessedPhoto> {
  if (input.buffer.length === 0) throw AppError.badRequest('Empty upload');
  if (input.buffer.length > runtime.env.UPLOAD_MAX_BYTES) {
    throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Photo exceeds the upload size limit');
  }
  const detected = await fileTypeFromBuffer(input.buffer);
  if (!detected || !runtime.env.UPLOAD_ALLOWED_CONTENT_TYPES.includes(detected.mime)) {
    throw new AppError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Only JPEG, PNG, or WebP images are accepted',
    );
  }
  let output: Buffer;
  try {
    output = await sharp(input.buffer, {
      failOn: 'error',
      limitInputPixels: 40_000_000,
      sequentialRead: true,
    })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer();
  } catch {
    throw AppError.badRequest('Image could not be processed');
  }
  if (output.length > runtime.env.UPLOAD_MAX_BYTES) {
    throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Processed photo exceeds the upload size limit');
  }
  const key = `${input.resourceId}-${randomUUID()}.jpg`;
  const checksumSha256 = createHash('sha256').update(output).digest('hex');
  await runtime.storage.put({
    key,
    body: output,
    contentType: 'image/jpeg',
    checksumSha256,
  });
  return {
    key,
    contentType: 'image/jpeg',
    sizeBytes: output.length,
    checksumSha256,
    uploadedAt: new Date(),
  };
}
