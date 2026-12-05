# Browser and Vite

Use this guide for a single-page application built with Vite, or any bundler-based browser app that talks to Dataverse directly. The browser build of the SDK is the same portable core the server uses. It differs only in how authentication is supplied, because a browser must never hold a client secret.

## What to use and why

Choose the browser setup by where the page is served. Every browser setup imports `createClient` from `./dataverse.generated/client.js` (or `index.js`)—never `./dataverse.generated/server.js` and never `dataverse-weave/node`.

| Browser host | Origin & session | Recommended setup |
| --- | --- | --- |
| **Dataverse Web Resource** | Served from `https://<org>.crm.dynamics.com` | `createClient({ url: window.location.origin, auth: { kind: 'session' } })` (cookies stay same-origin; redirects rejected) |
| **Local Vite development** (for Web Resource or proxied UI) | Served from `http://127.0.0.1:5173` | Route via a Node-only Vite `configureServer` middleware (`fromConnectionString(env.DATAVERSE_CONNECTION)`) paired with a dev-only `HttpTransport` under `import.meta.env.DEV` |
| **Standalone Web Application** (SPA / non-Dataverse origin) | Served from your own domain (for example `https://app.example.test`) | `createClient({ url: dataverseUrl, auth: bearerProvider })` backed by MSAL, OIDC, or a Backend-for-Frontend (`getToken` / `invalidate`) |
| **Model-driven Form Script** | Running inside a Dataverse form host (`Xrm`) | Use `createXrmContext` from `./dataverse.generated/xrm.js` (`dataverse-weave/xrm`); see [XRM host guide](../xrm/host-guide.md) |

Two authentication shapes cover browsers. A standalone app signs the user in with its own identity library and hands the SDK a bearer provider that returns an access token. A page that is itself served from the Dataverse origin, such as a web resource, uses `{ kind: 'session' }` and relies on the browser's existing sign-in, so no token is handled at all. Delegated sign-in, consent and account selection stay in your application on purpose. Dataverse Weave never opens a login window.

`dataverse-weave/node` is not available in browsers, and a browser build cannot include it by accident. Its `browser` export condition points to a module that only throws, the package lists that module in `sideEffects` so no bundler drops it, and the browser declarations are empty. In esbuild, Rolldown, Vite 8, Rollup 4.63.5 and webpack 5.111.1 (the versions the package gate builds with) a named import that is used (`import { clientCredentialsAuth } from 'dataverse-weave/node'`) fails the build (Rollup checks an import only when the binding is used, so an unused named import is tree-shaken away instead, still with no secret-capable code), TypeScript with the `browser` condition rejects it, and any other import form (side effect, namespace, dynamic) keeps the throwing module, which raises `dataverse-weave/node is unavailable in browser builds` as soon as it loads. No secret-capable code reaches the browser output. This is intentional: a client secret in a browser bundle is public. Server, SSR and Node builds still resolve the real adapter. Other bundlers and other versions are not covered by the package gate; if you use one, check that a browser build that imports `/node` fails or throws, and search your bundle for `client_credentials`. For webpack, set `module.parser.javascript.exportsPresence` to `'error'`, otherwise a missing export is only a warning.

## Dataverse Web Resource (same-origin session)

For a page served directly from the Dataverse origin (such as a bundled HTML Web Resource), keep the generated `./dataverse.generated/client.js` explicit: pass `window.location.origin` and `{ kind: 'session' }`. Passing `window.location.origin` explicitly rather than hiding it in a zero-arg wrapper avoids silently sending cookies from `localhost`, avoids SSR `window` errors, and shows immediately which origin receives credentials. Same-origin session requests never expose bearer tokens, reject redirects, and require zero extra runtime bytes.

<!-- snippet: examples/start/dom/web-resource.ts#session-client -->
```ts
import { createClient } from '../../../dataverse.generated/client.js';

/** A page served from the Dataverse origin (for example a web resource) can use the signed-in browser session. */
export function createSessionClient() {
  return createClient({ url: window.location.origin, auth: { kind: 'session' } });
}
```

## Local Vite development for a Web Resource

Open `http://127.0.0.1:5173` with `vite dev`. The development server binds to IPv4 loopback and fails if port 5173 is already in use. For a different port, change the port in `vite-dev-proxy.ts` and open the corresponding origin.

1. Put `DATAVERSE_CONNECTION` in `.env.local` on the dev machine and keep that file out of source control. Use the [connection string format](node.md). A custom name can be passed as the third argument to `createDataverseViteConfig`. Use an unprefixed name in both cases.
2. Copy the two server files below to the project root next to `package.json`. Keep `vite-dev-proxy.ts` out of browser imports.
3. Copy the browser modules below to their named files. In `src/dataverse-client.ts`, add `import { createClient } from './dataverse.generated/client.js';` (adjust to your generated folder), and use `getDataverseClient()` in the application. The production build uses the Dataverse host session. The connection is only read by the dev middleware, which is also disabled in `vite preview`. The build config keeps original source text out of any source maps it emits.

### vite.config.ts

<!-- snippet: examples/start/hosts/vite.config.ts#vite-config-file -->
```ts
import { defineConfig, loadEnv } from 'vite';
import { createDataverseViteConfig } from './vite-dev-proxy.js';

export default defineConfig((environment) => createDataverseViteConfig(environment, loadEnv));
```

### vite-dev-proxy.ts

<!-- snippet: examples/start/hosts/vite-dev-proxy.ts#vite-dev-proxy-server -->
```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fromConnectionString } from 'dataverse-weave/node';

const HOST = '127.0.0.1';
const PORT = 5173;
const AUTHORITY = `${HOST}:${PORT}`;
const ORIGIN = `http://${AUTHORITY}`;
const PREFIX = '/__dataverse_dev';
const PROXY_ERROR = 'x-dataverse-dev-proxy-error';
const METHODS = new Set(['GET', 'POST', 'PATCH', 'DELETE', 'PUT', 'HEAD']);
const SEARCH_METHODS = new Map([
  ['query', 'POST'], ['suggest', 'POST'], ['autocomplete', 'POST'],
  ['status', 'GET'], ['statistics', 'GET'],
]);
const REQUEST_HEADERS = new Set([
  'accept', 'content-type', 'odata-version', 'odata-maxversion', 'prefer',
  'if-match', 'if-none-match', 'range', 'mscrm.suppressduplicatedetection',
]);
const RESPONSE_HEADERS = [
  'content-type', 'content-range', 'accept-ranges', 'etag', 'odata-version',
  'odata-entityid', 'preference-applied', 'retry-after', 'req_id',
  'x-ms-service-request-id', 'x-ms-file-name', 'x-ms-file-size', 'mimetype',
];
const REQUEST_BYTES = 16 * 1024 * 1024;
const RESPONSE_BYTES = 65 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const CONCURRENT_REQUESTS = 16;

function trusted(req: IncomingMessage): boolean {
  const { host, origin, 'sec-fetch-site': site, 'x-dataverse-dev-request': request } = req.headersDistinct;
  return req.socket.remoteAddress === HOST && host?.length === 1 && host[0] === AUTHORITY
    && (origin === undefined || (origin.length === 1 && origin[0] === ORIGIN))
    && (site === undefined || (site.length === 1 && site[0] === 'same-origin'))
    && request?.length === 1 && request[0] === '1';
}

function destination(raw: string, origin: string, method: string): URL | undefined {
  // Validate the original target before URL parsing can normalize it.
  if (raw.length > 8192 || /[^\x21-\x7e]|[\\#]|%(?![0-9a-f]{2})/i.test(raw)) return;
  const path = raw.split('?', 1)[0] ?? '';
  if (path.includes('//') || /%(?:2f|5c|25|3f|23|3b|[01][0-9a-f]|7f)/i.test(path)) return;
  const decoded = decodeURIComponent(path);
  if (/[;\\]/.test(decoded)
    || decoded.split('/').some((part) => part === '.' || part === '..' || part.toLowerCase() === '$batch')) return;
  const data = path.startsWith('/api/data/v9.2/') && decoded.length > '/api/data/v9.2/'.length;
  const search = /^\/api\/search\/v2\.0\/([a-z]+)$/.exec(path)?.[1];
  if (!data && (!search || SEARCH_METHODS.get(search) !== method)) return;
  const url = new URL(raw, origin);
  if (url.origin === origin && !url.username && !url.password && url.pathname === path) return url;
}

function requestHeaders(req: IncomingMessage): Headers | undefined {
  const incoming = req.headersDistinct;
  if (['mscrmcallerid', 'callerobjectid', 'x-http-method', 'x-http-method-override', 'x-method-override']
    .some((name) => incoming[name] !== undefined)) return;
  // Unrecognized Dataverse and conditional headers can change write semantics.
  for (const name of Object.keys(incoming)) {
    if (!REQUEST_HEADERS.has(name) && /^(?:mscrm|x-ms-|odata-|if-|content-encoding$|consistency$)/.test(name)) return;
  }
  const hopByHop = connectionNames(req.headers.connection);
  const headers = new Headers();
  for (const name of REQUEST_HEADERS) {
    const values = incoming[name];
    if (!values) continue;
    if (values.length !== 1 || hopByHop.has(name)) return;
    const value = values[0];
    if (value === undefined) return;
    headers.set(name, value);
  }
  const duplicate = headers.get('mscrm.suppressduplicatedetection');
  if (duplicate !== null && (duplicate !== 'false' || (req.method !== 'POST' && req.method !== 'PATCH'))) return;
  if (/^multipart\//i.test(headers.get('content-type') ?? '')) return;
  return headers;
}

function connectionNames(value: string | null | undefined): Set<string> {
  return new Set(value?.toLowerCase().split(',').map((name) => name.trim()));
}

function reject(res: ServerResponse, status: number, marker: string) {
  res.writeHead(status, { [PROXY_ERROR]: marker, 'cache-control': 'no-store', connection: 'close' }).end();
}

async function readRequest(req: IncomingMessage): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const length = req.headers['content-length'];
  if (length !== undefined && Number(length) > REQUEST_BYTES) throw new RangeError();
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) throw new TypeError('Expected request bytes.');
    bytes += chunk.byteLength;
    if (bytes > REQUEST_BYTES) throw new RangeError();
    chunks.push(chunk);
  }
  return chunks.length > 0 ? Buffer.concat(chunks, bytes) : undefined;
}

async function streamResponse(upstream: Response, res: ServerResponse, signal: AbortSignal, method: string) {
  const hopByHop = connectionNames(upstream.headers.get('connection'));
  const headers: Record<string, string> = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null && !hopByHop.has(name)) headers[name] = value;
  }
  // Node Fetch decodes compression. Preserve the length only when it describes the forwarded bytes.
  const length = upstream.headers.get('content-length');
  if (length !== null && !/^\d{1,16}$/.test(length)) throw new Error('Invalid upstream response length.');
  if (length !== null && !upstream.headers.has('content-encoding') && !hopByHop.has('content-length')) {
    headers['content-length'] = length;
  }
  res.writeHead(upstream.status, headers);
  if (!upstream.body || method === 'HEAD') {
    res.end();
    return;
  }
  res.flushHeaders();
  await pipeline(Readable.from(responseChunks(upstream.body, signal), { objectMode: false }), res, { signal });
}

async function* responseChunks(body: NonNullable<Response['body']>, signal: AbortSignal) {
  const reader = body.getReader();
  const onAbort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', onAbort, { once: true });
  let bytes = 0;
  let ended = false;
  try {
    while (true) {
      signal.throwIfAborted();
      const next = await reader.read();
      if (next.done) { ended = true; return; }
      bytes += next.value.byteLength;
      if (bytes > RESPONSE_BYTES) throw new Error('Dev proxy response exceeded its limit.');
      yield next.value;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Node-only middleware for one configured Dataverse origin. */
export function createDataverseDevProxyMiddleware(connection: string | undefined, fetchImpl: typeof fetch = fetch) {
  const { url: dataverseOrigin, auth } = fromConnectionString(connection, { fetch: fetchImpl });
  let active = 0;

  async function middleware(req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> {
    const raw = req.url ?? '';
    if (raw !== PREFIX && !raw.startsWith(`${PREFIX}/`)) { next(); return; }
    if (!trusted(req)) { reject(res, 403, 'not-submitted'); return; }
    const method = req.method ?? '';
    if (!METHODS.has(method)) { reject(res, 405, 'not-submitted'); return; }

    let url: URL | undefined;
    let headers: Headers | undefined;
    try {
      url = destination(raw.slice(PREFIX.length), dataverseOrigin, method);
      headers = requestHeaders(req);
    } catch {
      reject(res, 400, 'not-submitted');
      return;
    }
    const read = method === 'GET' || method === 'HEAD';
    const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;
    if (!url || !headers || (read && hasBody)) { reject(res, 400, 'not-submitted'); return; }
    if (active >= CONCURRENT_REQUESTS) { reject(res, 503, 'not-submitted'); return; }

    active += 1;
    const controller = new AbortController();
    const onClose = () => { if (!res.writableFinished) controller.abort(); };
    res.once('close', onClose);
    const timer = setTimeout(() => { controller.abort(); res.destroy(); }, TIMEOUT_MS);
    let upstream: Response | undefined;
    let stage = 'not-submitted';
    try {
      const body = read ? undefined : await readRequest(req);
      controller.signal.throwIfAborted();
      stage = 'auth-not-submitted';
      const token = await auth.getToken({ origin: dataverseOrigin, intent: read ? 'read' : 'write', signal: controller.signal });
      if (!token) throw new Error('Token unavailable.');
      controller.signal.throwIfAborted();
      headers.set('authorization', `Bearer ${token}`);
      stage = 'upstream-transport';
      upstream = await fetchImpl(url, {
        method, headers, ...(body === undefined ? {} : { body }),
        redirect: 'error', credentials: 'omit', signal: controller.signal,
      });
      if (upstream.redirected || (upstream.url && upstream.url !== url.href)
        || upstream.status < 200 || (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304)) {
        throw new Error('Invalid upstream response head.');
      }
      if (upstream.status === 401) auth.invalidate?.({ origin: dataverseOrigin, rejectedToken: token, reason: 'unauthorized' });
      await streamResponse(upstream, res, controller.signal, method);
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else reject(res, stage === 'not-submitted' ? (error instanceof RangeError ? 413 : 400) : 502, stage);
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
      controller.abort();
      active -= 1;
      if (upstream?.body && !upstream.body.locked) await upstream.body.cancel().catch(() => undefined);
    }
  }
  return { dataverseOrigin, middleware };
}
```

<!-- snippet: examples/start/hosts/vite-dev-proxy.ts#vite-dev-config -->
```ts
interface ViteProxyServer {
  readonly middlewares: { use(fn: ReturnType<typeof createDataverseDevProxyMiddleware>['middleware']): void };
}

/** Pass Vite's config environment and loadEnv to keep the connection on the dev server. */
export function createDataverseViteConfig(
  { command, mode, isPreview }: { command: string; mode: string; isPreview?: boolean },
  loadEnv: (mode: string, cwd: string, prefix: string) => Record<string, string>,
  connectionVariable = 'DATAVERSE_CONNECTION',
  fetchImpl: typeof fetch = fetch,
) {
  const build = {
    target: 'es2022',
    rolldownOptions: { output: { sourcemapExcludeSources: true } },
  };
  if (command !== 'serve' || isPreview) return { build };
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(connectionVariable)
    || connectionVariable.startsWith('VITE_')) throw new Error('Use an unprefixed connection variable name.');
  const env = loadEnv(mode, process.cwd(), '');
  const connection = Object.hasOwn(env, connectionVariable) ? env[connectionVariable] : undefined;
  const { dataverseOrigin, middleware } = createDataverseDevProxyMiddleware(connection, fetchImpl);
  return {
    build,
    server: { host: HOST, port: PORT, strictPort: true, cors: false as const },
    define: { __DATAVERSE_DEV_ORIGIN__: JSON.stringify(dataverseOrigin) },
    plugins: [{ name: 'dataverse-dev-proxy', configureServer(server: ViteProxyServer) { server.middlewares.use(middleware); } }],
  };
}
```

### src/vite-dev-transport.ts

<!-- snippet: examples/start/dom/vite-dev-transport.ts#vite-dev-transport -->
```ts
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
```

### src/dataverse-client.ts

<!-- snippet: examples/start/dom/web-resource.ts#vite-dev-or-prod-client -->
```ts
import { createDevProxyTransport } from './vite-dev-transport.js';

declare const __DATAVERSE_DEV_ORIGIN__: string | undefined;

declare global {
  interface ImportMetaEnv {
    readonly DEV: boolean;
  }
  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
}

let clientInstance: ReturnType<typeof createClient> | undefined;

/**
 * Shared browser client factory: uses the local Vite dev proxy during `vite dev`,
 * and same-origin Dataverse session cookies when built for a Dataverse web resource.
 * Vite removes the `import.meta.env.DEV` branch completely during `vite build`.
 */
export function getDataverseClient() {
  if (clientInstance) return clientInstance;
  if (import.meta.env.DEV) {
    if (!__DATAVERSE_DEV_ORIGIN__) {
      throw new Error('Start Vite dev with DATAVERSE_CONNECTION configured on the dev server.');
    }
    clientInstance = createClient({
      url: __DATAVERSE_DEV_ORIGIN__,
      auth: { kind: 'session' },
      transport: createDevProxyTransport(__DATAVERSE_DEV_ORIGIN__),
    });
  } else {
    clientInstance = createClient({
      url: window.location.origin,
      auth: { kind: 'session' },
    });
  }
  return clientInstance;
}
```

### Development proxy limits and permissions

The middleware requires the exact loopback peer and HTTP authority, checks the exact origin when the browser sends it, and requires a custom request header on every call. This lets same-origin GET requests omit Origin. A cross-origin browser request would have to preflight that header, and the proxy rejects preflights and cross-origin fetch metadata. The upstream origin comes exclusively from the validated Node-side connection, and redirects are rejected.

The recipe is for local development only. Software already running on your machine can reach loopback and can supply its own headers. Use a least-privilege development application user. Its Dataverse permissions may differ from those of the interactive user running the published Web Resource.

The forwarded request headers are `Accept`, `Content-Type`, `OData-Version`, `OData-MaxVersion`, `Prefer`, `If-Match`, `If-None-Match`, `Range`, and `MSCRM.SuppressDuplicateDetection: false` for POST/PATCH. The ETag and write conditions are forwarded intact. Duplicate or connection-nominated allowed headers, impersonation headers, unrecognized Dataverse or conditional headers, and HTTP method overrides are rejected. The proxy supplies its own bearer token and discards client cookies and authorization. It forwards only the listed Dataverse response headers, including ETags, range and file metadata. It never copies upstream cookies, redirect locations or proxy error markers.

The proxy accepts ordinary v9.2 Web API routes and the listed Search v2.0 method/path pairs. Use a direct backend connection for multipart batch and impersonation. The proxy rejects batch envelopes because their inner requests have their own paths, headers and caller policy. The encoded upstream path and query together are capped at 8,192 characters. Batch-based long-query fallback is unavailable through this proxy. Ambiguous paths and encoded path separators are rejected, including alternate-key paths that require those encodings. The browser binary request body supports a byte array or no body. SDK File/Image uploads use the ordinary JSON actions and downloads stream bytes with range metadata.

The Node middleware reads at most 16 MiB of request body before getting a token, permits up to 16 concurrent requests and imposes a 60-second deadline. It streams upstream data with backpressure and interrupts any individual upstream response above the 65 MiB server safety cutoff. A ranged download can span multiple upstream responses. The browser applies the SDK's request-specific response limit to bytes as they are read, for both text and binary. Closing the browser request or stopping a download cancels the upstream transfer where possible.

Local validation or token acquisition failures are `not-submitted`. A broken upstream connection before a usable response head leaves a write outcome `unknown`. Once an upstream response head arrives, the SDK uses its status as evidence even if reading the body fails. A Dataverse 401 invalidates the rejected token for future requests. The proxy never replays a write.

## Standalone Web Application (bearer provider)

When your browser app runs on its own origin (`https://app.example.test`) and calls Dataverse directly, use a `bearer` provider backed by MSAL, OIDC, or your own backend-for-frontend (never client secrets, and never `{ kind: 'session' }` cross-origin). The provider is a small object with a `getToken` method. It receives the validated organization origin, the request intent and an `AbortSignal`, and it returns a token string or `null`. The optional `invalidate` hook is called, synchronously and once, when Dataverse answers `401` for a token you supplied, so your login library can drop its cached copy. The SDK does not replay the request afterwards.

<!-- snippet: examples/start/hosts/browser.ts#browser-provider -->
```ts
/** What your login library (MSAL, an OIDC client, a backend-for-frontend) exposes to the app. */
export interface LoginSession {
  /** Returns an access token for the Dataverse origin, or null when a user interaction is required. */
  acquire(origin: string, signal: AbortSignal | undefined): Promise<string | null>;
  /** Drops a cached token that Dataverse rejected with 401. */
  forget(origin: string, rejectedToken: string): void;
}
export function bearerFrom(session: LoginSession): BearerAuthProvider {
  return {
    kind: 'bearer',
    getToken: (context: TokenRequestContext) => session.acquire(context.origin, context.signal),
    invalidate: (context: TokenInvalidationContext) => {
      session.forget(context.origin, context.rejectedToken);
      return undefined;
    },
  };
}
```

The `LoginSession` type above stands in for MSAL, an OpenID Connect client or a call to your own backend. Microsoft's [MSAL overview](https://learn.microsoft.com/en-us/entra/identity-platform/msal-overview) describes the library options, and [OAuth with Dataverse](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/authenticate-oauth) explains the resource and permission model. Return `null` when your library needs an interactive step, instead of throwing, and handle the result as shown in the failure section.

Create the client once and share it across your components.

<!-- snippet: examples/start/hosts/browser.ts#browser-client -->
```ts
export function createBrowserClient(dataverseUrl: string, session: LoginSession) {
  return createClient({ url: dataverseUrl, auth: bearerFrom(session) });
}
```

Model-driven form scripts do not use any of the three patterns above. They use the generated `createXrmContext` from `dataverse-weave/xrm`, which reads the host's own context. See the [XRM host guide](../xrm/host-guide.md) and the [Client API reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference).

## Vite specifics

The generated folder is plain TypeScript with `.js` import specifiers, and Vite resolves them to the `.ts` sources. No plugin is required. Use `"moduleResolution": "Bundler"` in your `tsconfig.json`, and keep `build.target` at ES2022 or higher, because the runtime is compiled for ES2022 and uses `Object.hasOwn`.

Keep only non-secret values in Vite's `import.meta.env`. Vite exposes every variable with the `VITE_` prefix to client code, so the Dataverse URL and your public client id are fine, while a client secret is never acceptable. Vite documents this in [Env Variables and Modes](https://vite.dev/guide/env-and-mode).

```sh
# .env (public values only)
VITE_DATAVERSE_URL=https://example.crm.dynamics.com
VITE_ENTRA_CLIENT_ID=00000000-0000-0000-0000-000000000001
```

The root import stays small because feature code loads on demand. Search, SQL, saved views, FetchXML, operations, Email, relationships and file or image transfers are separate chunks fetched by dynamic `import()` the first time you call them. The batch engine lives behind `dataverse-weave/batch` and is bundled only if you import it. The packed Vite build in the SDK's own consumer checks asserts that none of those engines appear in the entry chunk, and that no Node.js builtin, codegen code or secret adapter reaches a browser bundle. See [performance and bundles](../guides/performance-and-bundles.md).

## Failure and recovery

The most useful browser distinction is between "nothing was sent" and "it may have been sent". When your provider returns `null`, the SDK throws `AUTH_TOKEN_UNAVAILABLE` with outcome `not-submitted`, so you can start an interactive sign-in and repeat the call safely. A `403` means the signed-in user lacks a Dataverse role, and no amount of re-authentication fixes it.

<!-- snippet: examples/start/hosts/browser.ts#browser-failure -->
```ts
export type LoadResult =
  | { readonly state: 'ready'; readonly names: readonly (string | null)[] }
  | { readonly state: 'sign-in-required' }
  | { readonly state: 'forbidden' }
  | { readonly state: 'error'; readonly code: string };
export async function loadAccountNames(client: ReturnType<typeof createBrowserClient>): Promise<LoadResult> {
  try {
    const page = await client.entity(Account).query((q) => q.select('name').pageSize(20));
    return { state: 'ready', names: page.items.map((row) => row.name) };
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    // The provider returned null: nothing was sent, so the call can be repeated after an interactive sign-in.
    if (error.details.code === 'AUTH_TOKEN_UNAVAILABLE') return { state: 'sign-in-required' };
    if (error.details.status === 403) return { state: 'forbidden' };
    // A 401 already told the provider to forget the rejected token; the SDK never replays the request itself.
    return { state: 'error', code: error.details.code };
  }
}
```

Two browser-specific failures look alike and deserve care. A call that the browser blocks, for example for cross-origin policy, and a connection that drops mid-request both surface as `TRANSPORT_FAILURE` with outcome `unknown`, because the page cannot see the difference. For reads that is harmless. For a write, read the record back before repeating it, as the [quickstart](../getting-started/quickstart.md) shows. Cross-origin access, token audience and consent are controlled by your app registration and the platform, not by the SDK.

If `getToken` throws an unexpected exception (not a `DataverseError`), the SDK normalizes it to `kind: 'auth'`, `code: 'AUTH_TOKEN_UNAVAILABLE'`, and `outcome: 'not-submitted'`, while scrubbing the raw message so secrets never leak. Even so, returning `null` when interactive sign-in is required—or throwing an explicit `DataverseError` with `kind: 'auth'` and `outcome: 'not-submitted'`—keeps failure handling uniform and avoids swallowing diagnostics inside your login library.

Continue with [authentication](../guides/authentication.md) for impersonation, [errors](../guides/errors.md) for the full vocabulary and [security](../guides/security.md) for the token handling rules.
