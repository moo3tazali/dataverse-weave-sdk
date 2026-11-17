import { createHash } from 'node:crypto';

export function sha256Hex(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

export const FINGERPRINT_PREFIX = 'sha256:';
export const fingerprintOf = (content: string): string => `${FINGERPRINT_PREFIX}${sha256Hex(content)}`;
