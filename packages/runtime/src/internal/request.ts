/**
 * The shared dispatch primitives of one HTTP attempt: token, bounded send, response validation, bounded decode, outcome-preserving
 * error normalization and diagnostics. They live apart from the client facade so the lazily loaded engines (raw, batch outer, long
 * read, binary) can use them without importing `client.ts` itself, which keeps the facade out of every graph that does not create a client.
 */
import {
  DataverseError,
  type AuthProvider,
  type CallerIdentity,
  type ErrorFeature,
  type HttpTransport,
  type TransportFailure,
  isDataverseError,
} from '../base.js';
import type { RawRequest, RawResponse } from '../client-core.js';
import type { HttpRequest, HttpResponse } from '../transport.js';
import { validateFinalUrl } from '../protocol/url.js';
import { callerHeaders } from '../protocol/caller.js';
import type { CallerRouteProfile } from '../protocol/caller.js';
import { parseExactJson } from './exact-json.js';
import { getTokenWithDiagnostics } from './auth-diagnostics.js';
import { deliverDiagnostic, type SafeDiagnosticEvent } from './diagnostics.js';
import type { validateReadRetryPolicy } from '../retry/policy.js';
import { JsonText, MimeText } from './json-body.js';
import type { LongQueryCapability } from './long-query.js';
import type { Capability } from '../capability.js';
import { engineExports } from './lazy.js';

/**
 * The failure interpretation loads only after a failure (see failures.ts). Under the CommonJS build `import()` yields `{ default: module.exports }`
 * without named bindings, so the namespace goes through `engineExports` like every other lazily loaded module.
 */
export const failures = () => import('./failures.js').then(engineExports);

export interface ClientState {
  readonly capabilities: readonly Capability[];
  readonly schema: unknown;
  readonly origin: string;
  readonly auth: AuthProvider;
  readonly transport: HttpTransport;
  readonly defaultHeaders: Readonly<Record<string, string>>;
  readonly maxResponseBytes: number;
  readonly maxUrlChars: number;
  readonly timeoutMs: number;
  readonly formattedAnnotations: boolean;
  readonly retryPolicy: ReturnType<typeof validateReadRetryPolicy>;
  readonly diagnostics?: (event: SafeDiagnosticEvent) => void;
  readonly caller?: CallerIdentity;
  readonly longQuery?: LongQueryCapability;
  /**
   * The root module's transport-failure guard, supplied by the client facade. The request primitives are shared with lazily loaded engines, and
   * importing the guard from the root module would make every graph that shares the root chunk carry its validation code.
   */
  readonly isTransportFailure: (value: unknown) => value is TransportFailure;
}
export interface SendRequest {
  readonly state: ClientState;
  readonly input: RawRequest;
  readonly url: URL;
  readonly customHeaders: Readonly<Record<string, string>>;
  readonly intent: HttpRequest['intent'];
  readonly profile: CallerRouteProfile;
  readonly rememberToken: (token: string | undefined) => void;
  readonly onDispatched: (request: HttpRequest) => void;
  readonly onResponse: (response: HttpResponse) => void;
}
export interface RequestLifetime {
  readonly controller: AbortController;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly onAbort: () => void;
  dispatchStarted: boolean;
}
export interface RequestDiagnosticState {
  startedAt?: number;
  status?: number;
  headers?: Readonly<Record<string, string>>;
  ended: boolean;
}

export interface AttemptOptions {
  readonly intent: HttpRequest['intent'];
  readonly profile: CallerRouteProfile;
  readonly feature?: ErrorFeature;
  readonly passStatuses?: readonly number[];
  /** Replaces the default JSON decoding (outer batch envelopes, unwrapped long reads). It must throw for any response it does not accept. */
  readonly decode?: (response: HttpResponse, token: string | undefined) => RawResponse | Promise<RawResponse>;
}

/** One dispatched attempt: token, send, bounded decode, normalized outcome and diagnostics. Shared by raw and typed reads. */
export async function runRequest<Decoded = unknown>(state: ClientState, input: RawRequest<Decoded>, url: URL, customHeaders: Readonly<Record<string, string>>, options: AttemptOptions): Promise<RawResponse<Decoded>> {
  const lifecycle: RequestDiagnosticState = { ended: false };
  let accessTokenUsed: string | undefined;
  try {
    const response = await sendOne({
      state,
      input,
      url,
      customHeaders,
      intent: options.intent,
      profile: options.profile,
      rememberToken: (token) => { accessTokenUsed = token; },
      onDispatched: (request) => {
        lifecycle.startedAt = performance.now();
        deliverDiagnostic(state.diagnostics, { type: 'request-start', method: request.method, intent: request.intent, callerContextApplied: Boolean(state.caller) });
      },
      onResponse: (response) => { lifecycle.status = response.status; lifecycle.headers = response.headers; },
    });
    const decode = options.decode;
    const raw = await (decode ? decode(response, accessTokenUsed) : decodeOrThrow(state, response, options, accessTokenUsed));
    const body = input.decode ? input.decode(raw) : raw.body;
    finishRequestDiagnostic(state, lifecycle, undefined, accessTokenUsed);
    return Object.freeze({ ...raw, body: body as Decoded });
  }
  catch (error) {
    if (isDataverseError(error) && error.details.status === 401 && state.auth.kind === 'bearer' && accessTokenUsed) (await failures()).invalidateRejectedToken(state.auth, state.origin, accessTokenUsed);
    finishRequestDiagnostic(state, lifecycle, error, accessTokenUsed);
    throw error;
  }
}

export function finishRequestDiagnostic(state: ClientState, lifecycle: RequestDiagnosticState, error?: unknown, token?: string): void {
  if (lifecycle.startedAt === undefined || lifecycle.ended) return;
  lifecycle.ended = true;
  const details = isDataverseError(error) ? error.details : undefined;
  const headers = lifecycle.headers;
  const status = lifecycle.status ?? details?.status;
  deliverDiagnostic(state.diagnostics, {
    type: 'request-end',
    durationMs: elapsedMilliseconds(lifecycle.startedAt),
    ...(status === undefined ? {} : { status }),
    ...diagnosticCorrelation(headers?.req_id ?? details?.requestIds?.req_id, 'requestId', token),
    ...diagnosticCorrelation(headers?.['x-ms-service-request-id'] ?? details?.requestIds?.['x-ms-service-request-id'], 'serviceRequestId', token),
    ...(details ? { errorKind: details.kind, errorCode: details.code } : {}),
  });
}

export function elapsedMilliseconds(startedAt: number): number {
  const elapsed = performance.now() - startedAt;
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
}

export function diagnosticCorrelation(value: string | undefined, field: 'requestId' | 'serviceRequestId', token?: string): Partial<Pick<Extract<SafeDiagnosticEvent, { type: 'request-end' }>, 'requestId' | 'serviceRequestId'>> {
  if (!value || (token && value.includes(token)) || !/^[0-9a-f-]{16,64}$/i.test(value)) return {};
  return field === 'requestId' ? { requestId: value } : { serviceRequestId: value };
}

async function sendOne(requestContext: SendRequest): Promise<HttpResponse> {
  const lifetime = startRequestLifetime(requestContext.input.signal, requestContext.state.timeoutMs);
  let token: string | null = null;
  try {
    token = await getDataverseToken(requestContext, lifetime.controller.signal);
    requestContext.rememberToken(token ?? undefined);
    return await dispatchRawRequest(requestContext, token, lifetime);
  } catch (error) {
    throw (await failures()).normalizeSendFailure(error, requestContext, lifetime, token ?? undefined);
  } finally {
    finishRequestLifetime(requestContext.input.signal, lifetime);
  }
}

export function startRequestLifetime(signal: AbortSignal | undefined, timeoutMs: number): RequestLifetime {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  signal?.addEventListener('abort', onAbort, { once: true });
  return { controller, timer, onAbort, dispatchStarted: false };
}

export function finishRequestLifetime(signal: AbortSignal | undefined, lifetime: RequestLifetime): void {
  clearTimeout(lifetime.timer);
  signal?.removeEventListener('abort', lifetime.onAbort);
}

/** Failures of token acquisition. They sent nothing, the provider owns any retry of its own, and they are never replayed by the HTTP retry loops. */
const acquisitionFailures = new WeakSet<object>();
export const isAcquisitionFailure = (error: unknown): boolean => acquisitionFailures.has(error as object);

export async function getDataverseToken(context: SendRequest, signal: AbortSignal): Promise<string | null> {
  const { state, intent } = context;
  if (state.auth.kind !== 'bearer') return null;
  const tokenContext = { origin: state.origin, intent, signal };
  const token = await waitForSignal(getTokenWithDiagnostics(state.auth, tokenContext, (event) => deliverDiagnostic(state.diagnostics, event)), signal).catch((error: unknown) => {
    // A provider rejection other than a DataverseError carries no safe message: it becomes the stable "no token" failure. Cancellation and timeout stay for the send normalization.
    const failure = signal.aborted ? error : isDataverseError(error) ? error : new DataverseError('The token provider failed.', { kind: 'auth', code: 'AUTH_TOKEN_UNAVAILABLE', outcome: 'not-submitted' });
    if (typeof failure === 'object' && failure !== null) acquisitionFailures.add(failure);
    throw failure;
  });
  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,65536}$/.test(token)) {
    throw new DataverseError('The configured token provider did not return a usable bearer token.', { kind: 'auth', code: 'AUTH_TOKEN_UNAVAILABLE', outcome: 'not-submitted' });
  }
  return token;
}

async function dispatchRawRequest(context: SendRequest, token: string | null, lifetime: RequestLifetime): Promise<HttpResponse> {
  const { state, input, url, customHeaders, intent } = context;
  const headers = requestHeaders(state, customHeaders, token, input, context.profile);
  const bodyText = serializeRawBody(input.body);
  const request: HttpRequest = { method: input.method, url: url.href, headers, ...(bodyText === undefined ? {} : { body: bodyText }), signal: lifetime.controller.signal, intent, maxResponseBytes: state.maxResponseBytes };
  lifetime.dispatchStarted = true;
  context.onDispatched(request);
  const response = normalizeTransportResponse(await waitForSignal(state.transport.send(request), lifetime.controller.signal), context.profile !== 'raw' && token);
  validateResponseOrigin(state.origin, response);
  context.onResponse(response);
  enforceResponseLimit(state.maxResponseBytes, response);
  return response;
}

function enforceResponseLimit(maxBytes: number, response: HttpResponse): void {
  // A UTF-16 unit is at most three UTF-8 bytes, so a body that is safely below the limit is not encoded a second time.
  if (response.bodyText.length * 3 > maxBytes && new TextEncoder().encode(response.bodyText).byteLength > maxBytes) {
    const completed = response.status >= 200 && response.status < 300;
    throw new DataverseError('Response exceeded the configured size limit.', { kind: 'transport', code: 'RESPONSE_LIMIT_EXCEEDED', outcome: completed ? 'succeeded' : 'failed', status: response.status });
  }
}

export function validateResponseOrigin(origin: string, response: HttpResponse): void {
  try { validateFinalUrl(origin, response.finalUrl); }
  catch { throw new DataverseError('Transport response left the configured organization.', { kind: 'transport', code: 'TRANSPORT_REDIRECT_REJECTED', outcome: 'unknown', status: response.status }); }
}

/**
 * Resolves with `pending`, or rejects with a plain abort marker once `signal` has aborted (a value that arrives after the abort is dropped). The transport is given one timer turn after an abort to
 * report its own failure: a transport that rejects right away (for example with the response head of a body that was cut off) keeps its evidence, and its rejection is never left unhandled.
 */
export function waitForSignal<Value>(pending: Promise<Value>, signal: AbortSignal): Promise<Value> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const aborted = () => new Error('Request signal aborted.');
    const onAbort = () => { timer = setTimeout(() => reject(aborted()), 0); };
    const settle = (finish: () => void) => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); finish(); };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    void pending.then((resolved) => settle(() => signal.aborted ? reject(aborted()) : resolve(resolved)), (error: unknown) => settle(() => reject(error)));
  });
}

function normalizeTransportResponse(response: HttpResponse, token: string | null | false): HttpResponse {
  if (!response || !Number.isSafeInteger(response.status) || response.status < 100 || response.status > 599 || typeof response.bodyText !== 'string' || typeof response.finalUrl !== 'string' || !response.headers || typeof response.headers !== 'object' || Array.isArray(response.headers)) {
    throw new DataverseError('Transport returned an invalid response.', { kind: 'transport', code: 'TRANSPORT_RESPONSE_INVALID', outcome: 'unknown' });
  }
  const headers: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [name, value] of Object.entries(response.headers)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || typeof value !== 'string' || /[\r\n\0]/.test(value)) throw new DataverseError('Transport returned invalid response headers.', { kind: 'transport', code: 'TRANSPORT_RESPONSE_INVALID', outcome: 'unknown' });
    const key = name.toLowerCase();
    if (Object.hasOwn(headers, key)) throw new DataverseError('Transport returned conflicting response headers.', { kind: 'transport', code: 'TRANSPORT_RESPONSE_INVALID', outcome: 'unknown' });
    headers[key] = value;
  }
  if (token) for (const name of ['req_id', 'x-ms-service-request-id']) if (headers[name]?.includes(token)) delete headers[name];
  return Object.freeze({ status: response.status, bodyText: response.bodyText, finalUrl: response.finalUrl, headers: Object.freeze(headers) });
}

export function requestHeaders(state: ClientState, custom: Readonly<Record<string, string>>, token: string | null, input: RawRequest, profile: CallerRouteProfile): Readonly<Record<string, string>> {
  const headers: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, state.defaultHeaders, custom);
  headers.Accept = 'application/json';
  headers['OData-Version'] = '4.0';
  headers['OData-MaxVersion'] = '4.0';
  if (input.body instanceof MimeText) { headers.Accept = 'multipart/mixed'; headers['Content-Type'] = `multipart/mixed;boundary=${input.body.boundary}`; }
  else if (input.body !== undefined) headers['Content-Type'] = 'application/json';
  if (input.ifMatch) headers['If-Match'] = input.ifMatch;
  if (input.ifNoneMatch) headers['If-None-Match'] = input.ifNoneMatch;
  Object.assign(headers, callerHeaders(state.caller, profile));
  if (token) headers.Authorization = `Bearer ${token}`;
  return Object.freeze(headers);
}

function serializeRawBody(body: unknown): string | undefined {
  if (body === undefined) return undefined;
  if (body instanceof JsonText || body instanceof MimeText) return body.text;
  try {
    const text = JSON.stringify(body);
    if (text === undefined) throw new Error();
    return text;
  } catch { throw new DataverseError('Request body is not JSON serializable.', { kind: 'configuration', code: 'RAW_BODY_INVALID', outcome: 'not-submitted' }); }
}

/** The ordinary decode: bounded exact JSON for a success or an accepted status, otherwise the stable HTTP error. */
export async function decodeOrThrow(state: ClientState, response: HttpResponse, options: Pick<AttemptOptions, 'passStatuses' | 'feature'>, token?: string): Promise<RawResponse> {
  const passed = options.passStatuses?.includes(response.status) === true;
  const raw = decodeResponse(response, state.maxResponseBytes, passed);
  if ((response.status < 200 || response.status >= 300) && !passed) throw (await failures()).httpError(response, raw.body, options.feature, true, token);
  return raw;
}

function decodeResponse(response: HttpResponse, maxSourceBytes: number, tolerateInvalid = false): RawResponse {
  let body: unknown = undefined;
  if (response.bodyText.length) {
    try { body = parseExactJson(response.bodyText, { maxSourceBytes }); }
    catch {
      if (response.status >= 200 && response.status < 300 && !tolerateInvalid) throw new DataverseError('Response body was not valid bounded JSON.', { kind: 'mapping', code: 'RESPONSE_JSON_INVALID', outcome: 'succeeded', status: response.status });
    }
  }
  return Object.freeze({ status: response.status, headers: Object.freeze({ ...response.headers }), text: response.bodyText, body });
}

export function abortedError(outcome: 'not-submitted' | 'unknown' = 'not-submitted'): DataverseError { return new DataverseError('Request was aborted.', { kind: 'cancelled', code: 'REQUEST_ABORTED', outcome }); }
export function configurationError(code: string): DataverseError { return new DataverseError('Client configuration or transport is invalid.', { kind: 'configuration', code, outcome: 'not-submitted' }); }
