import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface StoredObject {
  key: string;
  contentType: string;
  sizeBytes: number;
  checksumSha256: string;
}

export interface StorageAdapter {
  readonly driver: 'local' | 's3';
  put(input: {
    key: string;
    body: Buffer;
    contentType: string;
    checksumSha256: string;
  }): Promise<StoredObject>;
  publicUrl(key: string): Promise<string>;
  read?(key: string): Promise<{ body: Buffer; contentType: string }>;
  delete(key: string): Promise<void>;
}

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9/_.-]{1,300}$/;

function assertSafeKey(key: string): void {
  if (!SAFE_KEY.test(key) || key.includes('..') || key.includes('//')) {
    throw new Error('Unsafe storage key');
  }
}

export class LocalDiskStorage implements StorageAdapter {
  readonly driver = 'local' as const;
  private readonly baseDir: string;
  private readonly publicBaseUrl: string;

  constructor(options: { baseDir: string; publicBaseUrl: string }) {
    this.baseDir = resolve(options.baseDir);
    this.publicBaseUrl = options.publicBaseUrl.replace(/\/$/, '');
  }

  async put(input: {
    key: string;
    body: Buffer;
    contentType: string;
    checksumSha256: string;
  }): Promise<StoredObject> {
    assertSafeKey(input.key);
    const target = resolve(this.baseDir, input.key);
    if (!target.startsWith(`${this.baseDir}${sep}`)) throw new Error('Unsafe storage path');
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, input.body, { mode: 0o600 });
    return {
      key: input.key,
      contentType: input.contentType,
      sizeBytes: input.body.length,
      checksumSha256: input.checksumSha256,
    };
  }

  async publicUrl(key: string): Promise<string> {
    assertSafeKey(key);
    return `${this.publicBaseUrl}/api/v1/media/${key}`;
  }

  async read(key: string): Promise<{ body: Buffer; contentType: string }> {
    assertSafeKey(key);
    const target = resolve(this.baseDir, key);
    if (!target.startsWith(`${this.baseDir}${sep}`)) throw new Error('Unsafe storage path');
    const body = await readFile(target);
    const extension = key.split('.').pop()?.toLowerCase();
    const contentType =
      extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'image/jpeg';
    return { body, contentType };
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    const target = resolve(this.baseDir, key);
    if (!target.startsWith(`${this.baseDir}${sep}`)) throw new Error('Unsafe storage path');
    await unlink(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

export interface S3StorageOptions {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle?: boolean;
  publicBaseUrl?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

export class S3Storage implements StorageAdapter {
  readonly driver = 's3' as const;
  private readonly client: S3Client;

  constructor(private readonly options: S3StorageOptions) {
    this.client = new S3Client({
      region: options.region,
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
      forcePathStyle: options.forcePathStyle ?? false,
      ...(options.accessKeyId && options.secretAccessKey
        ? {
            credentials: {
              accessKeyId: options.accessKeyId,
              secretAccessKey: options.secretAccessKey,
            },
          }
        : {}),
    });
  }

  async put(input: {
    key: string;
    body: Buffer;
    contentType: string;
    checksumSha256: string;
  }): Promise<StoredObject> {
    assertSafeKey(input.key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
        ChecksumSHA256: Buffer.from(input.checksumSha256, 'hex').toString('base64'),
        ServerSideEncryption: 'AES256',
        Metadata: { checksumsha256: input.checksumSha256 },
      }),
    );
    return {
      key: input.key,
      contentType: input.contentType,
      sizeBytes: input.body.length,
      checksumSha256: input.checksumSha256,
    };
  }

  async publicUrl(key: string): Promise<string> {
    assertSafeKey(key);
    if (this.options.publicBaseUrl) {
      return `${this.options.publicBaseUrl.replace(/\/$/, '')}/${key}`;
    }
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
      { expiresIn: 900 },
    );
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }));
  }
}

export interface StorageConfig {
  driver: 'local' | 's3';
  baseDir: string;
  publicApiUrl: string;
  s3?: S3StorageOptions;
}

export function createStorageAdapter(config: StorageConfig): StorageAdapter {
  if (config.driver === 's3') {
    if (!config.s3) throw new Error('S3 storage configuration is incomplete');
    return new S3Storage(config.s3);
  }
  return new LocalDiskStorage({ baseDir: config.baseDir, publicBaseUrl: config.publicApiUrl });
}
