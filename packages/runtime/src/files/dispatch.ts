/**
 * One ranged binary GET with the client's full request discipline: validated organization URL, bearer token (rejected 401 invalidates only
 * that token), the derived client's caller header, the shared timeout and cancellation, no redirect and a response that leaves the
 * organization is refused. The returned body is a guarded iterable: it re-checks cancellation and the timeout on every pull, validates that
 * each chunk is bytes, cancels the transport when the consumer stops early, and ends the request lifetime and diagnostics exactly once.
 */
import { DataverseError, isDataverseError } from '../base.js';
import {
  abortedError, finishRequestDiagnostic, finishRequestLifetime, getDataverseToken,
  requestHeaders, startRequestLifetime, validateResponseOrigin, waitForSignal, type ClientState, type RequestDiagnosticState, type RequestLifetime, type SendRequest,
} from '../internal/request.js';
import { httpError, invalidateRejectedToken, normalizeSendFailure } from '../internal/failures.js';
import type { RawRequest } from '../client-core.js';
import { deliverDiagnostic } from '../internal/diagnostics.js';
import { engineExports } from '../internal/lazy.js';
import { parseExactJson } from '../internal/exact-json.js';
import type { BinaryDownloadResponse, BinaryRequest, BinaryTransport } from './types.js';
import { validateExecutionOptions } from '../read/execution.js';
import { MAX_BINARY_BYTES } from './source.js';
import { fetchTransport, sessionFetchTransport, type HttpResponse } from '../transport.js';

const ERROR_BODY_BYTES = 64 * 1024;
/** Statuses the download engine interprets itself (204 is documented for an image whose full-size version is not stored); everything else is a stable HTTP error. */
const ACCEPTED = new Set([200, 204, 206, 416]);

async function binaryTransport(state: ClientState): Promise<BinaryTransport> {
  const supplied = state.transport.binary;
  if (supplied) {
    if (typeof supplied.send !== 'function') throw new DataverseError('The binary transport is invalid.', { kind: 'configuration', code: 'TRANSPORT_CAPABILITY_INVALID', outcome: 'not-submitted' });
    return supplied;
  }
  if (state.transport === fetchTransport || state.transport === sessionFetchTransport) {
    const { createFetchBinary } = engineExports(await import('./fetch-binary.js'));
    return createFetchBinary(state.transport === sessionFetchTransport ? 'same-origin' : 'omit');
  }
  throw new DataverseError('This transport has no binary capability; supply a binary transport to use File and Image transfers.', { kind: 'configuration', feature: 'file', code: 'BINARY_TRANSPORT_UNAVAILABLE', outcome: 'not-submitted' });
}

export async function sendBinary(state: ClientState, request: BinaryRequest): Promise<BinaryDownloadResponse> {
  const options = validateExecutionOptions(request.options, [], MAX_BINARY_BYTES);
  if (options.signal?.aborted) throw abortedError();
  const transport = await binaryTransport(state);
  const effective: ClientState = Object.freeze({ ...state, timeoutMs: options.timeoutMs ?? state.timeoutMs });
  const input: RawRequest = { method: 'GET', path: '', ...(options.signal ? { signal: options.signal } : {}) };
  const lifetime = startRequestLifetime(options.signal, effective.timeoutMs);
  (lifetime.timer as { unref?: () => void }).unref?.();
  const lifecycle: RequestDiagnosticState = { ended: false };
  let token: string | undefined;
  const context: SendRequest = { state: effective, input, url: request.url, customHeaders: request.headers, intent: 'read', profile: 'web-api', rememberToken: () => undefined, onDispatched: () => undefined, onResponse: () => undefined };
  let finished = false;
  const finish = (error?: unknown): void => {
    if (finished) return;
    finished = true;
    finishRequestLifetime(options.signal, lifetime);
    finishRequestDiagnostic(state, lifecycle, error, token);
  };
  try {
    token = (await getDataverseToken(context, lifetime.controller.signal)) ?? undefined;
    const headers = { ...requestHeaders(effective, request.headers, token ?? null, input, 'web-api'), Accept: '*/*' };
    lifetime.dispatchStarted = true;
    lifecycle.startedAt = performance.now();
    deliverDiagnostic(state.diagnostics, { type: 'request-start', method: 'GET', intent: 'read', callerContextApplied: Boolean(state.caller) });
    const response = await waitForSignal(transport.send({ method: 'GET', url: request.url.href, headers, signal: lifetime.controller.signal, intent: 'read', maxResponseBytes: options.maxResponseBytes ?? state.maxResponseBytes }), lifetime.controller.signal);
    const valid = response && Number.isSafeInteger(response.status) && response.status >= 100 && response.status <= 599 && typeof response.finalUrl === 'string' && response.headers && typeof response.headers === 'object' && !Array.isArray(response.headers) && response.body && typeof response.body[Symbol.asyncIterator] === 'function';
    if (!valid) throw new DataverseError('Transport returned an invalid response.', { kind: 'transport', feature: request.feature, code: 'TRANSPORT_RESPONSE_INVALID', outcome: 'unknown' });
    validateResponseOrigin(state.origin, response as unknown as HttpResponse);
    const normalized = lowerCaseHeaders(response.headers);
    lifecycle.status = response.status;
    lifecycle.headers = normalized;
    if (!ACCEPTED.has(response.status)) throw await rejection(response.status, normalized, response.finalUrl, response.body, request.feature, token);
    return Object.freeze({ status: response.status, headers: normalized, body: guard(response.body, context, lifetime, finish, token) });
  } catch (error) {
    const normalized = normalizeSendFailure(error, context, lifetime, token);
    if (isDataverseError(normalized) && normalized.details.status === 401 && state.auth.kind === 'bearer' && token) invalidateRejectedToken(state.auth, state.origin, token);
    finish(normalized);
    throw normalized;
  }
}

function lowerCaseHeaders(source: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const headers = Object.create(null) as Record<string, string>;
  for (const [name, value] of Object.entries(source)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || typeof value !== 'string' || /[\r\n\0]/.test(value)) throw new DataverseError('Transport returned invalid response headers.', { kind: 'transport', code: 'TRANSPORT_RESPONSE_INVALID', outcome: 'unknown' });
    const key = name.toLowerCase();
    if (Object.hasOwn(headers, key)) throw new DataverseError('Transport returned conflicting response headers.', { kind: 'transport', code: 'TRANSPORT_RESPONSE_INVALID', outcome: 'unknown' });
    headers[key] = value;
  }
  return Object.freeze(headers);
}

/** A rejected status: read at most 64 KiB of its body to recover the safe OData code, then stop the transport. A 3xx is never followed. */
async function rejection(status: number, headers: Readonly<Record<string, string>>, finalUrl: string, body: AsyncIterable<Uint8Array>, feature: 'file' | 'image', token?: string): Promise<DataverseError> {
  const iterator = body[Symbol.asyncIterator]();
  const parts: Uint8Array[] = [];
  let size = 0;
  let complete = false;
  try {
    while (size <= ERROR_BODY_BYTES) {
      const next = await iterator.next();
      if (next.done) { complete = true; break; }
      if (!(next.value instanceof Uint8Array)) break;
      parts.push(next.value);
      size += next.value.byteLength;
    }
  } catch { /* The status is the evidence; an unreadable body adds nothing. */ }
  finally { await Promise.resolve(iterator.return?.()).catch(() => undefined); }
  let parsed: unknown;
  if (size > 0 && size <= ERROR_BODY_BYTES) {
    try {
      const joined = new Uint8Array(size);
      let offset = 0;
      for (const part of parts) { joined.set(part, offset); offset += part.byteLength; }
      parsed = parseExactJson(new TextDecoder('utf-8', { fatal: true }).decode(joined), { maxSourceBytes: ERROR_BODY_BYTES });
    } catch { parsed = undefined; }
  }
  return httpError({ status, headers, bodyText: '', finalUrl }, parsed, feature, complete, token);
}

/** The caller-facing body: every pull re-checks cancellation and the timeout, chunks must be bytes, and `return()` always stops the transport and ends the request lifetime. */
function guard(body: AsyncIterable<Uint8Array>, context: SendRequest, lifetime: RequestLifetime, finish: (error?: unknown) => void, token?: string): AsyncIterableIterator<Uint8Array> {
  const iterator = body[Symbol.asyncIterator]();
  const signal = lifetime.controller.signal;
  let stopped = false;
  const stop = async (error?: unknown): Promise<void> => {
    if (stopped) return;
    stopped = true;
    try { await Promise.resolve(iterator.return?.()); } catch { /* Stopping the transport is best effort. */ }
    finish(error);
  };
  const guarded: AsyncIterableIterator<Uint8Array> = {
    [Symbol.asyncIterator]: () => guarded,
    async next() {
      if (stopped) return { done: true, value: undefined };
      try {
        const next = await waitForSignal(iterator.next(), signal);
        if (next.done) { await stop(); return { done: true, value: undefined }; }
        if (!(next.value instanceof Uint8Array)) throw new DataverseError('Transport returned a body chunk that is not bytes.', { kind: 'transport', code: 'TRANSPORT_RESPONSE_INVALID', outcome: 'unknown' });
        return { done: false, value: next.value };
      } catch (error) {
        const normalized = normalizeSendFailure(error, context, lifetime, token);
        await stop(normalized);
        throw normalized;
      }
    },
    async return() { await stop(); return { done: true, value: undefined }; },
  };
  return guarded;
}
