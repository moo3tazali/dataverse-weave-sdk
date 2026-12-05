import { copyServerError, hasServerCode } from '../internal/server-evidence.js';
/**
 * Executes one semantic mutation. There is no retry unless the caller asserted `replay: "caller-asserted-idempotent"`; then the
 * same bounded attempt/deadline budget as reads applies. A replay never hides that an earlier attempt may have committed, and
 * recognized duplicate rejections and gateway statuses are classified here, once, for every mutation.
 */
import { DataverseError, isDataverseError } from '../index.js';
import type { ReadResponse, WriteContext, WriteRequest } from '../internal/read-context.js';
import { isAcquisitionFailure } from '../internal/request.js';
import { nextSafeReadDelay } from '../retry/delay.js';

export async function executeWrite(context: WriteContext, request: WriteRequest): Promise<ReadResponse> {
  const startedAt = performance.now();
  let mayHaveCommitted = false;
  for (let attempt = 1; ; attempt += 1) {
    try { return await context.dispatchWrite(request); }
    catch (caught) {
      const error = classify(caught);
      // `succeeded` means the server committed the write: it is never replayed, so no delay is computed for it.
      const delay = isDataverseError(error) && request.replay && error.details.outcome !== 'succeeded' && !isAcquisitionFailure(caught) ? nextSafeReadDelay({
        intent: 'write', classification: 'asserted-write', attempt, elapsedMs: performance.now() - startedAt,
        ...(error.details.status === undefined ? {} : { status: error.details.status }),
        ...(error.details.kind === 'transport' && error.details.code === 'TRANSPORT_FAILURE' ? { transportFailure: true } : {}),
        ...(error.details.retryAfterMs === undefined ? {} : { retryAfterMs: error.details.retryAfterMs }),
      }, context.retryPolicy, Math.random, context.diagnostics) : undefined;
      if (delay === undefined) throw mayHaveCommitted ? unknownAfterReplay(error) : error;
      if (isDataverseError(error) && error.details.outcome !== 'failed' && error.details.outcome !== 'not-submitted') mayHaveCommitted = true;
      await pause(delay, request.options?.signal, mayHaveCommitted ? 'unknown' : 'failed');
    }
  }
}

/** Pre-dispatch validation failures are observable as safe `validation` diagnostics, like every other preflight. */
export async function guarded<Value>(context: WriteContext, work: () => Value | Promise<Value>): Promise<Value> {
  try { return await work(); }
  catch (error) {
    if (isDataverseError(error) && error.details.outcome === 'not-submitted') context.reportValidation(error);
    throw error;
  }
}

/** Statuses that cannot prove a mutation did not run: gateway faults (502, 504) and a request timeout (408), after which the server may have committed. */
export const uncertainStatus = (status: number | undefined): boolean => status === 408 || status === 502 || status === 504;

/** Recognized duplicate rejection (HTTP 500 + 0x80040333 only) and uncertain statuses that cannot prove the server did not commit. */
export function classify(error: unknown): unknown {
  if (!isDataverseError(error) || error.details.kind !== 'http') return error;
  const details = error.details;
  if (details.status === 500 && hasServerCode(error, '0x80040333')) return copyServerError(new DataverseError('Dataverse rejected the request because duplicate detection matched an existing record.', { ...details, code: 'DUPLICATE_DETECTED' }), error);
  if (uncertainStatus(details.status) && details.outcome === 'failed') return copyServerError(new DataverseError(error.message, { ...details, outcome: 'unknown' }), error);
  return error;
}

/** After a replay, a later authoritative answer cannot erase that an earlier attempt may have committed. */
function unknownAfterReplay(error: unknown): unknown {
  if (!isDataverseError(error) || error.details.outcome === 'succeeded' || error.details.outcome === 'unknown') return error;
  return copyServerError(new DataverseError(error.message, { ...error.details, outcome: 'unknown' }), error);
}

function pause(delayMs: number, signal: AbortSignal | undefined, outcome: 'failed' | 'unknown'): Promise<void> {
  const aborted = () => new DataverseError('Request was aborted.', { kind: 'cancelled', code: 'REQUEST_ABORTED', outcome });
  if (signal?.aborted) return Promise.reject(aborted());
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(aborted()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
