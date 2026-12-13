/** The built-in byte-preserving adapter over native fetch: redirects rejected, no ambient cache, response read incrementally. Loaded only by a File/Image download. */
import { attachTransportErrorCause } from '../internal/transport-cause.js';
import type { BinaryHttpRequest, BinaryHttpResponse, BinaryTransport } from './types.js';

type Credentials = 'omit' | 'same-origin';

export function createFetchBinary(credentials: Credentials, fetchImpl?: typeof fetch): BinaryTransport {
  return Object.freeze({ send: (request: BinaryHttpRequest) => sendFetchBinary(request, credentials, fetchImpl) });
}

function failure(phase: 'after-send' | 'body', cause: unknown): Error {
  return attachTransportErrorCause(Object.assign(new Error('Transport request failed.'), { kind: 'transport-failure' as const, outcome: 'unknown' as const, phase, code: 'TRANSPORT_FAILURE' }), cause);
}

async function sendFetchBinary(request: BinaryHttpRequest, credentials: Credentials, fetchImpl: typeof fetch | undefined): Promise<BinaryHttpResponse> {
  if (request.body !== undefined && !(request.body instanceof Uint8Array)) throw Object.assign(new Error('The built-in binary adapter sends byte arrays only.'), { kind: 'transport-failure' as const, outcome: 'not-submitted' as const, phase: 'before-send' as const, code: 'TRANSPORT_FAILURE' });
  let response: Response;
  try {
    response = await (fetchImpl ?? globalThis.fetch)(request.url, {
      method: request.method,
      headers: { ...request.headers },
      ...(request.body === undefined ? {} : { body: request.body as unknown as NonNullable<RequestInit['body']> }),
      ...(request.signal ? { signal: request.signal } : {}),
      redirect: 'error',
      credentials,
      cache: 'no-store',
    });
  } catch (cause) { throw failure('after-send', cause); }
  const headers = Object.create(null) as Record<string, string>;
  response.headers.forEach((value, name) => { headers[name.toLowerCase()] = value; });
  return Object.freeze({ status: response.status, headers: Object.freeze(headers), finalUrl: response.url || request.url, body: readBody(response) });
}

async function* readBody(response: Response): AsyncGenerator<Uint8Array> {
  if (!response.body) return;
  const reader = response.body.getReader();
  try {
    while (true) {
      let chunk: { readonly done: boolean; readonly value?: Uint8Array | undefined };
      try { chunk = await reader.read(); } catch (cause) { throw failure('body', cause); }
      if (chunk.done || chunk.value === undefined) return;
      yield chunk.value;
    }
  } finally { await reader.cancel().catch(() => undefined); }
}
