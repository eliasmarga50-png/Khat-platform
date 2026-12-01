import { createStorageAdapter, type StorageAdapter } from '@khat/platform';
import type { BaseEnv } from '@khat/platform';
import type { ListingsEnv } from './config.js';

export function buildStorage(env: BaseEnv & ListingsEnv): StorageAdapter {
  if (env.STORAGE_DRIVER === 's3') {
    if (!env.S3_BUCKET || !env.S3_REGION) {
      throw new Error('S3_BUCKET and S3_REGION are required when STORAGE_DRIVER=s3');
    }
    return createStorageAdapter({
      driver: 's3',
      baseDir: env.LOCAL_STORAGE_DIR,
      publicApiUrl: env.PUBLIC_API_URL,
      s3: {
        bucket: env.S3_BUCKET,
        region: env.S3_REGION,
        ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
        ...(env.S3_PUBLIC_BASE_URL ? { publicBaseUrl: env.S3_PUBLIC_BASE_URL } : {}),
        ...(process.env.S3_ACCESS_KEY_ID ? { accessKeyId: process.env.S3_ACCESS_KEY_ID } : {}),
        ...(process.env.S3_SECRET_ACCESS_KEY
          ? { secretAccessKey: process.env.S3_SECRET_ACCESS_KEY }
          : {}),
      },
    });
  }
  return createStorageAdapter({
    driver: 'local',
    baseDir: env.LOCAL_STORAGE_DIR,
    publicApiUrl: env.PUBLIC_API_URL,
  });
}
