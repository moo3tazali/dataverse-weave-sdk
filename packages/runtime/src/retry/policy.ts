import type { ReadRetryPolicy } from '../index.js';

export interface InternalRetryPolicy extends ReadRetryPolicy {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}
export interface RetryObservation {
  readonly intent: 'read' | 'write' | 'unknown';
  readonly classification: 'ordinary-read' | 'asserted-write' | 'other';
  readonly attempt: number;
  readonly elapsedMs: number;
  readonly status?: number;
  readonly transportFailure?: boolean;
  readonly retryAfterMs?: number;
}
export const DEFAULT_RETRY_POLICY: InternalRetryPolicy = Object.freeze({
  maxAttempts: 3,
  totalDeadlineMs: 120_000,
  baseDelayMs: 500,
  maxDelayMs: 30_000,
});

export function validateReadRetryPolicy(policy: Partial<ReadRetryPolicy> = {}): InternalRetryPolicy {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new RangeError('Read retry policy must be an object');
  const allowed = new Set(['maxAttempts', 'totalDeadlineMs']);
  if (Reflect.ownKeys(policy).some((key) => typeof key !== 'string' || !allowed.has(key))) throw new RangeError('Read retry policy contains an unknown option');
  const resolved = { ...DEFAULT_RETRY_POLICY, ...policy };
  if (!Number.isSafeInteger(resolved.maxAttempts) || resolved.maxAttempts < 1 || resolved.maxAttempts > 3) throw new RangeError('Read retry attempts must be between one and the default maximum');
  if (!Number.isSafeInteger(resolved.totalDeadlineMs) || resolved.totalDeadlineMs < 1 || resolved.totalDeadlineMs > 120_000) throw new RangeError('Read retry deadline cannot exceed the default');
  return Object.freeze(resolved);
}
