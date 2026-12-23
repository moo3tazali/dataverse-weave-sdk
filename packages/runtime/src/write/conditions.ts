/**
 * Mutation options and the semantic headers they own. This is the single place that decides which options each
 * operation accepts and which conditions it sends: the existence guard (`If-Match: *`), an explicit version ETag, the
 * update-only guard and the duplicate-detection header. Callers never supply these headers. A keyed create-only upsert
 * sends no condition at all: it is a POST whose key uniqueness the server enforces.
 */
import { DataverseError, type ErrorFeature } from '../index.js';
import type { ExecutionOptions } from '../read/types.js';
import { validateExecutionOptions } from '../read/execution.js';
import { queryError } from '../read/errors.js';
import type { UpsertMode } from './types.js';

export type Operation = 'create' | 'update' | 'delete' | 'upsert' | 'relationship';
export interface Parsed {
  /** Shared execution options only (signal, timeoutMs, maxResponseBytes). */
  readonly execution: ExecutionOptions;
  readonly formatted: boolean | undefined;
  readonly replay: boolean;
  readonly ifMatch?: string;
  /** SDK-owned headers; `Prefer` is added by the caller that requests a representation. */
  readonly headers: Readonly<Record<string, string>>;
  readonly projection?: unknown;
  readonly mode: UpsertMode;
  /** Caller-assigned record identifier of a create, as supplied; the create engine validates it against the descriptor before sending. Absent unless given. */
  readonly id?: unknown;
}

const feature: ErrorFeature = 'odata';
function configuration(code: string, message: string, name?: string): DataverseError {
  return new DataverseError(message, { kind: 'configuration', feature, code, outcome: 'not-submitted', ...(name === undefined ? {} : { fieldPath: [name] }) });
}

/** A real server ETag: never `*`, never the `null` read convention. */
export function etagValue(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 || value === '*' || value === 'null' || /[\u0000-\u001f\u007f]/.test(value)) throw queryError('ETAG_INVALID', 'ifMatch requires a server-provided ETag.', [name]);
  return value;
}

/**
 * `keyed` marks an alternate-key address (update only). Accepted keys per operation:
 *   create: duplicateDetection, return, id    update (Guid): ifMatch, duplicateDetection, return    update (key): ifMatch, return
 *   delete: ifMatch                           upsert: mode                relationship: (none)
 * plus replay and the shared execution options everywhere. `id` is refused by every other operation through the same key check.
 */
export function parseOptions(operation: Operation, raw: unknown, keyed = false): Parsed {
  const extra = ['replay', ...(operation === 'create' ? ['duplicateDetection', 'return', 'id'] : operation === 'update' ? ['ifMatch', 'return', ...(keyed ? [] : ['duplicateDetection'])] : operation === 'delete' ? ['ifMatch'] : operation === 'upsert' ? ['mode'] : [])];
  // `duplicateDetection` is a named, specific rejection wherever it is unsupported, instead of a generic unknown-option failure.
  const supplied = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (supplied.duplicateDetection !== undefined && !extra.includes('duplicateDetection')) throw configuration('DUPLICATE_DETECTION_UNSUPPORTED', 'duplicateDetection is supported only on create and on update by identifier.', 'duplicateDetection');
  if (operation === 'upsert' && supplied.ifMatch !== undefined) throw configuration('MUTATION_CONDITION_CONFLICT', 'An upsert owns its conditions through mode; use update(address, patch, { ifMatch }) for version checks.', 'ifMatch');
  let execution: ExecutionOptions;
  try { execution = validateExecutionOptions(raw, extra); }
  catch { throw configuration('MUTATION_OPTION_INVALID', 'A mutation option is invalid or not supported by this operation.'); }
  const options = (raw ?? {}) as Record<string, unknown>;
  if (options.retry !== undefined && options.retry !== 'never') throw configuration('MUTATION_OPTION_INVALID', 'Writes never use the safe-read retry profile.', 'retry');
  if (options.replay !== undefined && options.replay !== 'caller-asserted-idempotent') throw configuration('MUTATION_OPTION_INVALID', 'replay accepts only "caller-asserted-idempotent".', 'replay');
  const headers: Record<string, string> = {};
  if (options.duplicateDetection !== undefined) {
    if (options.duplicateDetection !== 'prevent') throw configuration('DUPLICATE_DETECTION_INVALID', 'duplicateDetection accepts only "prevent".', 'duplicateDetection');
    headers['MSCRM.SuppressDuplicateDetection'] = 'false';
  }
  if (options.return !== undefined && typeof options.return !== 'function') throw configuration('MUTATION_OPTION_INVALID', 'return must be a projection callback.', 'return');
  let mode: UpsertMode = 'upsert';
  if (operation === 'upsert' && options.mode !== undefined) {
    if (options.mode !== 'upsert' && options.mode !== 'create-only' && options.mode !== 'update-only') throw configuration('MUTATION_OPTION_INVALID', 'mode must be "upsert", "create-only" or "update-only".', 'mode');
    mode = options.mode;
  }
  const explicit = options.ifMatch === undefined ? undefined : etagValue(options.ifMatch, 'ifMatch');
  // Update is guarded against creating a missing record (`If-Match: *`) unless a specific version is required.
  const ifMatch = operation === 'update' ? (explicit ?? '*') : operation === 'upsert' && mode === 'update-only' ? '*' : explicit;
  const { signal, timeoutMs, maxResponseBytes } = execution;
  return Object.freeze({
    execution: Object.freeze({ ...(signal ? { signal } : {}), ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }) }),
    formatted: execution.formatted,
    replay: options.replay === 'caller-asserted-idempotent',
    ...(ifMatch === undefined ? {} : { ifMatch }),
    headers: Object.freeze(headers),
    ...(options.return === undefined ? {} : { projection: options.return }),
    ...(operation === 'create' && options.id !== undefined ? { id: options.id } : {}),
    mode,
  });
}
