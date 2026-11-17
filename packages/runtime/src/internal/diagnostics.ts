import type { ErrorKind } from '../index.js';
import type { HttpRequest } from '../transport.js';

/**
 * The closed union of diagnostic events delivered to the client's `diagnostics` callback. Every field is a count, duration, status, correlation id or stable code: no event can carry a token, URL, body or record value, so logging one whole is safe.
 * Branch on `type`. Events are observational: the callback runs synchronously and cannot change a request's result.
 */
export type SafeDiagnosticEvent =
  | {
      /** Emitted when an HTTP attempt is handed to the transport (after the token was obtained). */
      readonly type: 'request-start';
      /** HTTP method of the attempt. */
      readonly method: HttpRequest['method'];
      /** Whether the request reads, writes, or is unclassified (raw requests). */
      readonly intent: HttpRequest['intent'];
      /** `true` when a caller is bound with `withCaller`; the caller's identifier is never reported. */
      readonly callerContextApplied: boolean }
  | {
      /** Emitted once when an attempt that started has finished, whether it succeeded or failed. */
      readonly type: 'request-end';
      /** Elapsed time of the attempt in milliseconds. */
      readonly durationMs: number;
      /** HTTP status, present when a response was seen. */
      readonly status?: number;
      /** The `req_id` correlation id, when the response carried a valid one. */
      readonly requestId?: string;
      /** The `x-ms-service-request-id` correlation id, when the response carried a valid one. */
      readonly serviceRequestId?: string;
      /** Error family when the attempt failed. */
      readonly errorKind?: ErrorKind;
      /** Stable error code when the attempt failed. */
      readonly errorCode?: string }
  | {
      /** Emitted before the SDK waits to repeat a request that is safe to repeat. */
      readonly type: 'retry';
      /** Number of the upcoming attempt: 2 for the first repeat, 3 for the second. */
      readonly attempt: number;
      /** How long the SDK waits before the next attempt, in milliseconds. */
      readonly delayMs: number;
      /** HTTP status that triggered the retry; absent when the cause was a lost connection. */
      readonly status?: number }
  | {
      /** Emitted when a call failed local validation and nothing was sent. */
      readonly type: 'validation';
      /** Error family of the validation failure. */
      readonly errorKind: ErrorKind;
      /** Stable code of the validation failure. */
      readonly errorCode: string }
  | {
      /** Emitted by the built-in `clientCredentialsAuth` provider while it serves or acquires a token; custom providers emit no auth events. */
      readonly type: 'auth';
      /** `cache-hit`: a cached token was reused. `cache-miss`: none was usable. `acquisition-start`: a token request to the authority began. */
      readonly phase: 'cache-hit' | 'cache-miss' | 'acquisition-start' }
  | {
      /** Emitted when a token request to the authority has finished, whether it succeeded or failed. */
      readonly type: 'auth';
      /** Marks the end of a token acquisition. */
      readonly phase: 'acquisition-end';
      /** Elapsed time of the token request in milliseconds. */
      readonly durationMs?: number;
      /** HTTP status of the authority's answer, when one was received. */
      readonly status?: number;
      /** Stable error code when the acquisition failed. */
      readonly errorCode?: string };

/**
 * Delivers an event to an observer without letting the observer affect the caller: it does nothing when there is no callback, and a thrown error or rejected promise from the callback is swallowed.
 *
 * @param callback - The client's `diagnostics` option, if any.
 * @param event - The event to deliver.
 */
export function deliverDiagnostic(callback: ((event: SafeDiagnosticEvent) => void) | undefined, event: SafeDiagnosticEvent): void {
  if (!callback) return;
  try {
    const returned: unknown = Reflect.apply(callback, undefined, [event]);
    if (returned && (typeof returned === 'object' || typeof returned === 'function') && typeof (returned as { readonly then?: unknown }).then === 'function') {
      void Promise.resolve(returned).catch(() => undefined);
    }
  } catch { /* Observational callbacks must not change request results. */ }
}
