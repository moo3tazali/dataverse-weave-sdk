import { DataverseError, type ErrorOutcome } from '../index.js';
import { deliverDiagnostic, type SafeDiagnosticEvent } from '../internal/diagnostics.js';
import { DEFAULT_RETRY_POLICY, type InternalRetryPolicy, type RetryObservation } from './policy.js';

/** The delay computation loads only when an attempt has failed (the retry path is already asynchronous); validation stays in policy.ts. */
export function nextSafeReadDelay(
  observation: RetryObservation,
  policy: InternalRetryPolicy = DEFAULT_RETRY_POLICY,
  random: () => number = Math.random,
  diagnostics?: (event: SafeDiagnosticEvent) => void,
): number | undefined {
  if (!Number.isSafeInteger(observation.attempt) || observation.attempt < 1 || !Number.isFinite(observation.elapsedMs) || observation.elapsedMs < 0) return undefined;
  if (!isRetryableRead(observation) || observation.attempt >= policy.maxAttempts) return undefined;
  const remaining = policy.totalDeadlineMs - observation.elapsedMs;
  if (remaining <= 0) return undefined;
  if (observation.retryAfterMs !== undefined) {
    if (!Number.isSafeInteger(observation.retryAfterMs) || observation.retryAfterMs < 0) return undefined;
    if (observation.retryAfterMs > remaining) return undefined;
    reportRetry(observation, observation.retryAfterMs, diagnostics);
    return observation.retryAfterMs;
  }
  const ceiling = Math.min(policy.baseDelayMs * 2 ** (observation.attempt - 1), policy.maxDelayMs);
  const sample = random();
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1) return undefined;
  const delay = Math.floor(sample * ceiling);
  if (delay > remaining) return undefined;
  reportRetry(observation, delay, diagnostics);
  return delay;
}

/** The delay before the next attempt after `error`, or `undefined` when the request must not be repeated. The caller has already decided that a write may be. */
export function delayAfterFailure({ details }: DataverseError, intent: 'read' | 'write', attempt: number, startedAt: number, policy: InternalRetryPolicy, diagnostics: ((event: SafeDiagnosticEvent) => void) | undefined): number | undefined {
  return nextSafeReadDelay({
    intent, classification: intent === 'read' ? 'ordinary-read' : 'asserted-write', attempt, elapsedMs: performance.now() - startedAt,
    ...(details.status === undefined ? {} : { status: details.status }),
    ...(details.kind === 'transport' && details.code === 'TRANSPORT_FAILURE' ? { transportFailure: true } : {}),
    ...(details.retryAfterMs === undefined ? {} : { retryAfterMs: details.retryAfterMs }),
  }, policy, Math.random, diagnostics);
}

/** Waits between two attempts. An abort during the wait rejects with `outcome`, what the attempts so far prove. */
export function pause(delayMs: number, signal: AbortSignal | undefined, outcome: ErrorOutcome): Promise<void> {
  const aborted = () => new DataverseError('Request was aborted.', { kind: 'cancelled', code: 'REQUEST_ABORTED', outcome });
  if (signal?.aborted) return Promise.reject(aborted());
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(aborted()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function reportRetry(observation: RetryObservation, delayMs: number, diagnostics?: (event: SafeDiagnosticEvent) => void): void {
  deliverDiagnostic(diagnostics, { type: 'retry', attempt: observation.attempt + 1, delayMs, ...(observation.status === undefined ? {} : { status: observation.status }) });
}

/** Ordinary reads, or a write whose caller explicitly asserted `replay: "caller-asserted-idempotent"`; nothing else is ever replayed. */
function isRetryableRead(observation: RetryObservation): boolean {
  const eligible = (observation.intent === 'read' && observation.classification === 'ordinary-read') || (observation.intent === 'write' && observation.classification === 'asserted-write');
  if (!eligible) return false;
  if (observation.transportFailure) return true;
  return observation.status === 429 || observation.status === 502 || observation.status === 503 || observation.status === 504;
}
