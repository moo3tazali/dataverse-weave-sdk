// #region vite-dev-proxy-server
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
// #endregion vite-dev-proxy-server

// #region vite-dev-config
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
// #endregion vite-dev-config
