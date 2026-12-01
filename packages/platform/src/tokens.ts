import { createHash, randomBytes } from 'node:crypto';
import { sha256 } from './audit.js';

export function generateOpaqueToken(bytes = 48): string {
  return randomBytes(bytes).toString('base64url');
}

export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function safeEqualHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return left.equals(right);
}

export function hashIp(ip: string | undefined): string | null {
  if (!ip) return null;
  return sha256(`ip:${ip}`);
}
