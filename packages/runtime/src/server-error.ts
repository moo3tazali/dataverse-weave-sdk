/** Server-supplied evidence is untrusted and can contain sensitive information. */
export interface ServerErrorDetails {
  /** Safely shaped OData error code, when supplied. */
  readonly code?: string;
  /** Complete, bounded and untrusted server message, when supplied. */
  readonly message?: string;
  /** Signed plugin sub-error from the documented annotation, when supplied. */
  readonly subErrorCode?: number;
}

/**
 * Explicitly retrieves selected server evidence; do not log or display it without an application disclosure policy.
 * @param error - A caught SDK error or correlated batch operation error.
 * @returns Immutable evidence, or undefined if no valid evidence is available.
 */
export function getServerErrorDetails(error: unknown): ServerErrorDetails | undefined {
  try {
    if ((typeof error !== 'object' && typeof error !== 'function') || error === null) return undefined;
    const isError = Object.getOwnPropertyDescriptor(error, Symbol.for('dataverse-weave.error'))?.value === true;
    const isBatchError = Object.getOwnPropertyDescriptor(error, Symbol.for('dataverse-weave.batch-operation-error'))?.value === true;
    if (!isError && !isBatchError) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(error, Symbol.for('dataverse-weave.server-error-details'));
    const evidence: unknown = descriptor?.value;
    if (descriptor?.enumerable !== false || typeof evidence !== 'object' || evidence === null || !Object.isFrozen(evidence)) return undefined;
    const prototype = Object.getPrototypeOf(evidence);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const keys = Reflect.ownKeys(evidence);
    if (keys.some((key) => key !== 'code' && key !== 'message' && key !== 'subErrorCode')) return undefined;
    const fields = Object.getOwnPropertyDescriptors(evidence);
    if (keys.some((key) => !('value' in fields[key as keyof typeof fields]!))) return undefined;
    const code: unknown = fields.code?.value;
    const message: unknown = fields.message?.value;
    const subErrorCode: unknown = fields.subErrorCode?.value;
    if ((code !== undefined && (typeof code !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(code))) ||
        (message !== undefined && (typeof message !== 'string' || message.length > 4096 || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(message))) ||
        (subErrorCode !== undefined && (typeof subErrorCode !== 'number' || !Number.isInteger(subErrorCode) || subErrorCode < -2147483648 || subErrorCode > 2147483647))) return undefined;
    if (code === undefined && message === undefined && subErrorCode === undefined) return undefined;
    return evidence as ServerErrorDetails;
  } catch { return undefined; }
}

/**
 * What a create collided with. `record`: the record itself already exists, so its primary id is taken (Dataverse code `0x80040237`).
 * `alternate-key`: another record already holds the values of an alternate key (Dataverse code `0x80060892`).
 */
export type DuplicateKind = 'record' | 'alternate-key';

/**
 * Tells a duplicate record from a stale ETag. Dataverse answers HTTP 412 to both, so both have kind `concurrency` and code `PRECONDITION_FAILED`; only the server's own code separates them.
 * It says why the last answer was a refusal, not who created the record: when `details.outcome` is `unknown`, an earlier attempt of the same call may have created it, so read the record before deciding.
 * Matches of duplicate detection rules are a different refusal, with code `DUPLICATE_DETECTED`.
 *
 * @param error - A caught SDK error, or the `error` or `cause` of one operation of a batch report.
 * @returns What the write collided with, or `undefined` for every other value, including a stale ETag.
 *
 * @example
 * ```ts
 * try {
 *   await client.entity(Account).create(input, { id });
 * } catch (error) {
 *   if (getDuplicateKind(error) !== 'record') throw error;
 *   // A record with this id exists already.
 * }
 * ```
 */
export function getDuplicateKind(error: unknown): DuplicateKind | undefined {
  try {
    const value = error as { readonly details?: { readonly odataCode?: unknown }; readonly odataCode?: unknown };
    const code = value.details?.odataCode ?? value.odataCode;
    return code === '0x80040237' ? 'record' : code === '0x80060892' ? 'alternate-key' : undefined;
  } catch { return undefined; }
}

/**
 * Explicitly retrieves the original transport exception caught by the SDK, when one was recorded.
 * Treat the returned value as untrusted and potentially sensitive; do not log or display it without an application disclosure policy.
 * Returns `undefined` when no transport cause is available, or when the original thrown value itself was `undefined`.
 *
 * @param error - A caught SDK error.
 * @returns The original thrown transport value, or `undefined` if none is available.
 */
export function getTransportErrorCause(error: unknown): unknown {
  try {
    if ((typeof error !== 'object' && typeof error !== 'function') || error === null) return undefined;
    if (Object.getOwnPropertyDescriptor(error, Symbol.for('dataverse-weave.error'))?.value !== true) return undefined;
    const store = Object.getOwnPropertyDescriptor(globalThis, Symbol.for('dataverse-weave.transport-error-cause'))?.value;
    return store instanceof WeakMap ? store.get(error) : undefined;
  } catch { return undefined; }
}
