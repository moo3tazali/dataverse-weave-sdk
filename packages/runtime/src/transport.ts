import { readBoundedText } from './internal/bounded-response.js';
import type { BinaryTransport } from './files/types.js';

/** One HTTP request the SDK hands to a transport. The URL, headers and size limit are already validated. The headers include the `Authorization` token, so do not log a request whole. */
export interface HttpRequest {
  /** HTTP method of the request. */
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT' | 'HEAD';
  /** Absolute request URL on the organization origin, already encoded. */
  readonly url: string;
  /** The complete header set, including `Authorization` for bearer auth. Names keep the case the SDK uses, for example `OData-Version`. */
  readonly headers: Readonly<Record<string, string>>;
  /** Request body. The SDK sends UTF-8 text here (JSON or a multipart batch payload); absent when the request has no body. */
  readonly body?: string | Uint8Array;
  /** Fires when the caller aborts or the per-attempt `timeoutMs` elapses. A transport must stop work and reject promptly when it fires. */
  readonly signal?: AbortSignal;
  /** What the request is for; raw requests are `unknown`. Informational: the SDK owns every retry decision, so a transport must not retry on its own. */
  readonly intent: 'read' | 'write' | 'unknown';
  /** Largest response body, in bytes, the SDK accepts. A transport should stop reading and reject once it is exceeded; the SDK also checks the UTF-8 length of `bodyText` and fails with `RESPONSE_LIMIT_EXCEEDED`. */
  readonly maxResponseBytes: number;
}
/** A response a transport hands back. It is returned for every HTTP status, 4xx and 5xx included; the SDK classifies the status. */
export interface HttpResponse {
  /** HTTP status code, an integer from 100 to 599; anything else fails with `TRANSPORT_RESPONSE_INVALID`. */
  readonly status: number;
  /** Response headers. Names are lower-cased by the SDK, so two names that differ only in case are rejected, as are values containing CR, LF or NUL (`TRANSPORT_RESPONSE_INVALID`). */
  readonly headers: Readonly<Record<string, string>>;
  /** The decoded response body text. JSON is parsed by the SDK from this text, so numbers keep their exact digits. */
  readonly bodyText: string;
  /** The URL the response came from after any redirect. It must stay on the organization origin, otherwise the call fails with `TRANSPORT_REDIRECT_REJECTED` and outcome `unknown`. */
  readonly finalUrl: string }
/**
 * The HTTP seam of the client: one method that sends a request and returns the response. The built-in Fetch transports cover browsers and Node.js; write your own for tests or special hosts.
 * It is a text-only contract; binary File and Image transfers use the optional `binary` capability.
 */
export interface HttpTransport {
  /** Must be exactly `{ rawText: true, abort: true, headers: true, redirects: 'reject' }`: the transport returns raw body text, honors `signal`, exposes response headers and rejects redirects instead of following them. Anything else fails client creation with `TRANSPORT_CAPABILITY_INVALID`. */
  readonly capabilities: { readonly rawText: true; readonly abort: true; readonly headers: true; readonly redirects: 'reject' };
  /**
   * Sends one request and resolves with the response for any HTTP status. Reject only when no usable response was obtained: reject with a {@link TransportFailure} to say how far the request got, or with any other error, which the SDK reports as a `transport` error with outcome `unknown`.
   *
   * @param request - The request to send.
   * @returns The response head and body text.
   */
  send(request: HttpRequest): Promise<HttpResponse>;
  /** Optional byte-preserving capability for File/Image transfers. A text-only transport still serves every ordinary API. */
  readonly binary?: BinaryTransport;
}
interface SafeFetchHead { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly finalUrl: string }
interface FetchTransportFailure extends Error { readonly kind: 'transport-failure'; readonly outcome: 'unknown'; readonly phase: 'after-send' | 'body'; readonly responseHead?: SafeFetchHead; readonly code: string }
/** Fetch credentials mode of the built-in transport: `omit` sends no cookies (bearer auth), `same-origin` sends the browser session to the Dataverse origin (session auth). */
export type FetchCredentials = 'omit' | 'same-origin';

/** The built-in Fetch transport for bearer auth: no cookies or ambient credentials, no redirects followed, no caching. */
export const fetchTransport = /* @__PURE__ */ createFetchTransport('omit');
/** The built-in Fetch transport for session auth: it sends same-origin credentials, so it only works for code running on the Dataverse origin. No redirects are followed and nothing is cached. */
export const sessionFetchTransport = /* @__PURE__ */ createFetchTransport('same-origin');

/**
 * Creates the built-in Fetch transport. Redirects are not followed (`redirect: 'error'`), nothing is cached (`no-store`), the body is read with a size bound, and a lost connection is reported as a transport failure with outcome `unknown`.
 *
 * @param credentials - `omit` for bearer auth, `same-origin` for session auth.
 * @param fetchImpl - The Fetch of a host that supplies its own (the XRM entry); defaults to the global `fetch`.
 * @returns A frozen transport.
 */
export function createFetchTransport(credentials: FetchCredentials, fetchImpl?: typeof fetch): HttpTransport {
  return Object.freeze({
    capabilities: Object.freeze({ rawText: true as const, abort: true as const, headers: true as const, redirects: 'reject' as const }),
    send: (request: HttpRequest) => sendFetchRequest(request, credentials, fetchImpl),
  });
}

async function sendFetchRequest(request: HttpRequest, credentials: FetchCredentials, fetchImpl: typeof fetch | undefined): Promise<HttpResponse> {
  let response: Response;
  try {
    response = await (fetchImpl ?? globalThis.fetch)(request.url, {
      method: request.method,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body as NonNullable<RequestInit['body']> }),
      ...(request.signal ? { signal: request.signal } : {}),
      redirect: 'error',
      credentials,
      cache: 'no-store',
    });
  } catch {
    throw transportFailure('unknown');
  }
  const headers = Object.create(null) as Record<string, string>;
  response.headers.forEach((value, name) => { headers[name.toLowerCase()] = value; });
  const head = { status: response.status, headers: Object.freeze(headers), finalUrl: response.url || request.url };
  try { return Object.freeze({ ...head, bodyText: await readBoundedText(response, request.maxResponseBytes) }); }
  catch (cause) {
    throw transportFailure('unknown', safeResponseHead(head), cause instanceof RangeError ? 'RESPONSE_LIMIT_EXCEEDED' : 'TRANSPORT_FAILURE', 'body');
  }
}

function safeResponseHead(head: SafeFetchHead): SafeFetchHead {
  const allowed = new Set(['content-type', 'retry-after', 'req_id', 'x-ms-service-request-id']);
  const headers = Object.fromEntries(Object.entries(head.headers).filter(([name]) => allowed.has(name)).map(([name, value]) => [name, value.slice(0, 256)]));
  return Object.freeze({ status: head.status, finalUrl: head.finalUrl, headers: Object.freeze(headers) });
}

function transportFailure(outcome: 'unknown', responseHead?: SafeFetchHead, code = 'TRANSPORT_FAILURE', phase: 'after-send' | 'body' = 'after-send'): FetchTransportFailure {
  return Object.assign(new Error('Transport request failed.'), { kind: 'transport-failure' as const, outcome, phase, ...(responseHead ? { responseHead: Object.freeze(responseHead) } : {}), code });
}
