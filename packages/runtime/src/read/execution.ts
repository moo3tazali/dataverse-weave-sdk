import { DataverseError } from '../base.js';
import type { ExecutionOptions } from './types.js';

const ALLOWED = new Set(['signal', 'timeoutMs', 'maxResponseBytes', 'formatted', 'retry']);
export const MAX_TIMEOUT_MS = 600_000;
export const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

function invalid(): DataverseError {
  return new DataverseError('An execution option is invalid.', { kind: 'configuration', code: 'EXECUTION_OPTION_INVALID', outcome: 'not-submitted' });
}

/** Validates the shared semantic options (doc 36 §4). Unknown keys are rejected so a typo cannot silently drop a limit. */
export function validateExecutionOptions(options: unknown, extra: readonly string[] = [], maxBytesCeiling = MAX_RESPONSE_BYTES): ExecutionOptions {
  if (options === undefined) return {};
  if (typeof options !== 'object' || options === null || Array.isArray(options)) throw invalid();
  for (const key of Reflect.ownKeys(options)) if (typeof key !== 'string' || (!ALLOWED.has(key) && !extra.includes(key))) throw invalid();
  const record = options as Record<string, unknown>;
  const signal = record.signal;
  if (signal !== undefined && (typeof signal !== 'object' || signal === null || typeof (signal as AbortSignal).aborted !== 'boolean' || typeof (signal as AbortSignal).addEventListener !== 'function')) throw invalid();
  const timeout = record.timeoutMs;
  if (timeout !== undefined && (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS)) throw invalid();
  const limit = record.maxResponseBytes;
  if (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > maxBytesCeiling)) throw invalid();
  if (record.formatted !== undefined && typeof record.formatted !== 'boolean') throw invalid();
  if (record.retry !== undefined && record.retry !== 'safe-read' && record.retry !== 'never') throw invalid();
  return options as ExecutionOptions;
}

/** Options with the entity-level keys removed, as the executor accepts only the shared set. */
export function sharedOptions(options: ExecutionOptions & { readonly ifNoneMatch?: unknown }): ExecutionOptions {
  const { ifNoneMatch: _ignored, ...rest } = options as ExecutionOptions & { ifNoneMatch?: unknown };
  void _ignored;
  return rest;
}

/** The transport options of an `iterate` call (`signal`, `timeoutMs`, `maxResponseBytes`, `retry`), forwarded to each page request; the bounds stay with the iteration. */
export function transportOf(options: unknown): ExecutionOptions | undefined {
  if (typeof options !== 'object' || options === null) return undefined;
  const picked: Record<string, unknown> = {};
  for (const key of ['signal', 'timeoutMs', 'maxResponseBytes', 'retry'] as const) {
    const value = (options as Record<string, unknown>)[key];
    if (value !== undefined) picked[key] = value;
  }
  return picked as ExecutionOptions;
}
