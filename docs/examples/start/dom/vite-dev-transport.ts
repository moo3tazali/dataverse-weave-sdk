// #region vite-dev-transport
import { DataverseError, type HttpRequest, type HttpTransport } from 'dataverse-weave';

function beforeSend() {
  return Object.assign(new Error('Dev proxy refused the request before send.'), {
    kind: 'transport-failure' as const, phase: 'before-send' as const, outcome: 'not-submitted' as const,
  });
}

type ResponseHead = { status: number; headers: Readonly<Record<string, string>>; finalUrl: string };

function bodyFailure(responseHead: ResponseHead, code: 'TRANSPORT_FAILURE' | 'RESPONSE_LIMIT_EXCEEDED') {
  return Object.assign(new Error('Dev proxy response body could not be read.'), {
    kind: 'transport-failure' as const, phase: 'body' as const, outcome: 'unknown' as const, code, responseHead,
  });
}

function boundedChunks(response: Response, head: ResponseHead, limit: number): AsyncIterableIterator<Uint8Array> {
  const reader = response.body?.getReader();
  let bytes = 0;
  let stopped = false;
  async function stop(cancel: boolean) {
    if (stopped) return;
    stopped = true;
    if (!reader) return;
    try {
      if (cancel) await reader.cancel().catch(() => undefined);
    } finally {
      reader.releaseLock();
    }
  }
  const chunks: AsyncIterableIterator<Uint8Array> = {
    [Symbol.asyncIterator]: () => chunks,
    async next() {
      if (stopped || !reader) return { done: true, value: undefined };
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await reader.read();
      } catch {
        await stop(true);
        throw bodyFailure(head, 'TRANSPORT_FAILURE');
      }
      if (result.done) {
        await stop(false);
        return { done: true, value: undefined };
      }
      bytes += result.value.byteLength;
      if (bytes > limit) {
        await stop(true);
        throw bodyFailure(head, 'RESPONSE_LIMIT_EXCEEDED');
      }
      return { done: false, value: result.value };
    },
    async return() {
      await stop(true);
      return { done: true, value: undefined };
    },
  };
  return chunks;
}

/** Browser-side transport for the application-owned Vite dev proxy. */
export function createDevProxyTransport(dataverseOrigin: string, fetchImpl: typeof fetch = globalThis.fetch): HttpTransport {
  async function open(request: HttpRequest) {
    const url = new URL(request.url);
    if (url.origin !== dataverseOrigin || url.username || url.password || url.hash) throw beforeSend();
    const local = `/__dataverse_dev${url.pathname}${url.search}`;
    const headers = new Headers(request.headers);
    headers.delete('authorization');
    headers.set('x-dataverse-dev-request', '1');
    const body = request.body instanceof Uint8Array ? new Uint8Array(request.body) : request.body;
    const afterSend = () => Object.assign(new Error('Dev proxy request failed.'), {
      kind: 'transport-failure' as const, phase: 'after-send' as const, outcome: 'unknown' as const,
    });
    let response: Response;
    try {
      response = await fetchImpl(local, {
        method: request.method, headers, ...(body === undefined ? {} : { body }),
        ...(request.signal ? { signal: request.signal } : {}),
        redirect: 'error', credentials: 'omit', cache: 'no-store',
      });
    } catch {
      throw afterSend();
    }
    if (response.redirected || (response.url && response.url !== new URL(local, window.location.origin).href)) {
      await response.body?.cancel().catch(() => undefined);
      throw afterSend();
    }
    const marker = response.headers.get('x-dataverse-dev-proxy-error');
    if (marker !== null) {
      await response.body?.cancel().catch(() => undefined);
      if (marker === 'not-submitted' && [400, 403, 405, 413, 503].includes(response.status)) throw beforeSend();
      if (marker === 'auth-not-submitted' && response.status === 502) {
        throw new DataverseError('Dev proxy token acquisition failed.', {
          kind: 'auth', code: 'AUTH_TOKEN_UNAVAILABLE', outcome: 'not-submitted',
        });
      }
      throw afterSend();
    }
    const received: Record<string, string> = Object.create(null);
    response.headers.forEach((value, name) => { received[name] = value; });
    const head = {
      status: response.status,
      headers: Object.freeze(received),
      finalUrl: request.url,
    };
    return { head, body: boundedChunks(response, head, request.maxResponseBytes) };
  }

  return Object.freeze({
    capabilities: Object.freeze({ rawText: true as const, abort: true as const, headers: true as const, redirects: 'reject' as const }),
    async send(request: HttpRequest) {
      const { head, body } = await open(request);
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let bodyText = '';
      try {
        for await (const chunk of body) bodyText += decoder.decode(chunk, { stream: true });
        bodyText += decoder.decode();
      } catch (error) {
        if (error instanceof TypeError) throw bodyFailure(head, 'TRANSPORT_FAILURE');
        throw error;
      }
      return Object.freeze({ ...head, bodyText });
    },
    binary: Object.freeze({
      async send(request: Parameters<NonNullable<HttpTransport['binary']>['send']>[0]) {
        const { body, ...head } = request;
        if (body !== undefined && !(body instanceof Uint8Array)) throw beforeSend();
        const response = await open({ ...head, ...(body === undefined ? {} : { body }) });
        return Object.freeze({ ...response.head, body: response.body });
      },
    }),
  });
}
// #endregion vite-dev-transport
