import http from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDataverseClient, type HttpRequest } from 'dataverse-weave';
import { resolveServerConnection } from 'dataverse-weave/node';
import { createDataverseDevProxyMiddleware, createDataverseViteConfig } from '../../docs/examples/start/hosts/vite-dev-proxy.js';
import { createDevProxyTransport } from '../../docs/examples/start/dom/vite-dev-transport.js';

const TENANT = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const SECRET = 'synthetic-dx-secret-do-not-print';
const ORIGIN = 'https://example.crm.dynamics.com';
const LOCAL = 'http://127.0.0.1:5173';
const PREFIX = '/__dataverse_dev';
const PATH = '/api/data/v9.2/accounts';
const VALID_CONN = `Url=${ORIGIN};AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`;
const ADMISSION = { 'x-dataverse-dev-request': '1' };

let server: http.Server | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  if (!server) return;
  const closing = new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server.closeAllConnections();
  server = undefined;
  await closing;
});

function token(number = 1) {
  return Response.json({ token_type: 'Bearer', access_token: `synthetic-token-${number}`, expires_in: 3600 });
}

async function start(upstream: typeof fetch) {
  const { middleware } = createDataverseDevProxyMiddleware(VALID_CONN, upstream);
  const instance = http.createServer((req, res) => {
    // Each test rebinds the documented port. Close idle connections before the next test gets a new server.
    res.setHeader('connection', 'close');
    void middleware(req, res, () => res.writeHead(404).end());
  });
  await new Promise<void>((resolve, reject) => {
    instance.once('error', reject);
    instance.listen(5173, '127.0.0.1', resolve);
  });
  server = instance;
  vi.stubGlobal('window', { location: { origin: LOCAL } });
  return createDevProxyTransport(ORIGIN, (input, init) => {
    const headers = new Headers(init?.headers);
    // The documented port is rebound for every fixture. Prevent Fetch from reusing the previous connection.
    headers.set('connection', 'close');
    return fetch(new URL(String(input), LOCAL), { ...init, headers });
  });
}

function openDirect(path: string, options: http.RequestOptions = {}, chunks: readonly Uint8Array[] = []) {
  return new Promise<http.IncomingMessage>((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: 5173, agent: false, path, ...options }, resolve);
    request.once('error', reject);
    for (const chunk of chunks) request.write(chunk);
    request.end();
  });
}

async function direct(path: string, options: http.RequestOptions = {}, chunks: readonly Uint8Array[] = []) {
  const response = await openDirect(path, options, chunks);
  for await (const _ of response) { /* Drain to check that the response completed. */ }
  return { status: response.statusCode, headers: response.headers };
}

describe('DW-AUTH-003 DX onboarding regressions', () => {
  it('preserves server timeout options and rejects partial overrides', () => {
    vi.stubEnv('DATAVERSE_CONNECTION', VALID_CONN);
    try {
      const resolved = resolveServerConnection({ timeoutMs: 30_000 }, 'DATAVERSE_CONNECTION');
      expect(resolved).toMatchObject({ url: ORIGIN, auth: { kind: 'bearer' }, timeoutMs: 30_000 });
      expect(() => resolveServerConnection({ url: ORIGIN } as never, 'DATAVERSE_CONNECTION')).toThrow();
      expect(() => resolveServerConnection({ auth: { kind: 'session' } } as never, 'DATAVERSE_CONNECTION')).toThrow();
    } finally { vi.unstubAllEnvs(); }
  });

  it('loads only the selected dev connection and leaves preview and builds independent of it', () => {
    const load = vi.fn(() => ({ SYNTHETIC_CONNECTION: VALID_CONN, DATAVERSE_CONNECTION: 'invalid' }));
    const serve = { command: 'serve', mode: 'development' };
    expect(createDataverseViteConfig({ command: 'build', mode: 'production' }, load)).toMatchObject({ build: { target: 'es2022' } });
    expect(createDataverseViteConfig({ ...serve, isPreview: true }, load)).toMatchObject({ build: { target: 'es2022' } });
    expect(load).not.toHaveBeenCalled();
    expect(() => createDataverseViteConfig(serve, () => ({}))).toThrow();
    expect(() => createDataverseViteConfig(serve, load)).toThrow();
    expect(() => createDataverseViteConfig(serve, load, 'VITE_CONNECTION')).toThrow();
    expect(createDataverseViteConfig(serve, load, 'SYNTHETIC_CONNECTION')).toMatchObject({
      server: { host: '127.0.0.1', port: 5173, strictPort: true, cors: false },
      define: { __DATAVERSE_DEV_ORIGIN__: JSON.stringify(ORIGIN) },
    });
  });

  it('rejects untrusted requests and unsupported write semantics before acquiring a token', async () => {
    const upstream = vi.fn(async () => token());
    await start(upstream);
    const target = PREFIX + PATH;
    for (const headers of [
      {}, { ...ADMISSION, Origin: 'http://127.0.0.1:5174' },
      { ...ADMISSION, Origin: 'http://localhost:5173' },
      { ...ADMISSION, Host: 'example.test:5173' },
      { ...ADMISSION, 'Sec-Fetch-Site': 'cross-site' },
    ]) {
      expect((await direct(target, { headers })).status).toBe(403);
    }
    for (const targetPath of [PATH + '/%2e%2e', PATH + '/%2f', PATH + '/%25', PATH + '/%', '/api/search/v2.0/other', '/api/data/v9.2/$batch']) {
      expect((await direct(PREFIX + targetPath, { headers: ADMISSION })).status).toBe(400);
    }
    for (const headers of [
      { MSCRMCallerID: CLIENT }, { CallerObjectId: CLIENT },
      { 'MSCRM.BypassCustomPluginExecution': 'true' },
      { 'X-HTTP-Method-Override': 'DELETE' }, { 'Content-Type': 'multipart/mixed' },
      { Connection: 'If-Match', 'If-Match': '*' }, { 'If-Match': ['*', 'W/"7"'] },
    ]) {
      expect((await direct(target, { method: 'PATCH', headers: { ...ADMISSION, ...headers } })).status).toBe(400);
    }
    expect((await direct(target, { method: 'OPTIONS', headers: ADMISSION })).status).toBe(405);
    const large = await direct(target, { method: 'POST', headers: { ...ADMISSION, 'Content-Length': 16 * 1024 * 1024 + 1 } });
    expect(large).toMatchObject({ status: 413, headers: { 'x-dataverse-dev-proxy-error': 'not-submitted' } });
    const chunk = Buffer.alloc(1024 * 1024);
    const refused = new Promise<{ status: number; marker: unknown }>((resolve) => {
      server!.once('request', (_req, res) => {
        res.once('finish', () => resolve({ status: res.statusCode, marker: res.getHeader('x-dataverse-dev-proxy-error') }));
      });
    });
    const chunks = [...Array<Buffer>(16).fill(chunk), Buffer.alloc(1)];
    try {
      expect(await direct(target, { method: 'POST', headers: ADMISSION }, chunks)).toMatchObject({
        status: 413, headers: { 'x-dataverse-dev-proxy-error': 'not-submitted' },
      });
    } catch (error) {
      // Some stacks reset an upload whose unread bytes are still in flight when the server closes.
      expect(error).toMatchObject({ code: 'ECONNRESET' });
    }
    await expect(refused).resolves.toEqual({ status: 413, marker: 'not-submitted' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('preserves the supported write headers and ETags, drops marker spoofing, and invalidates 401 without replay', async () => {
    const calls: Array<{ method?: string; headers: Headers; body: unknown }> = [];
    let tokens = 0;
    const transport = await start(async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === 'login.microsoftonline.com') return token(++tokens);
      expect(url.origin).toBe(ORIGIN);
      const headers = new Headers(init?.headers);
      calls.push({ ...(init?.method === undefined ? {} : { method: init.method }), headers, body: init?.body });
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
      if (url.pathname.endsWith('/reject')) return new Response(null, { status: 401 });
      return Response.json({ value: [] }, {
        headers: { etag: 'W/"7"', 'set-cookie': 'synthetic=1', 'x-dataverse-dev-proxy-error': 'not-submitted',
          connection: 'x-ms-file-name', 'x-ms-file-name': 'synthetic.bin' },
      });
    });
    const request = { url: ORIGIN + PATH, intent: 'write', maxResponseBytes: 128 } as const;
    const reply = await transport.send({ ...request, method: 'PATCH', headers: { 'If-Match': 'W/"7"', 'MSCRM.SuppressDuplicateDetection': 'false' }, body: '{"name":"Synthetic"}' });
    expect(reply.headers).toMatchObject({ etag: 'W/"7"' });
    for (const name of ['set-cookie', 'x-dataverse-dev-proxy-error', 'x-ms-file-name']) expect(reply.headers[name]).toBeUndefined();
    expect(calls[0]?.headers.get('if-match')).toBe('W/"7"');
    expect(calls[0]?.headers.get('mscrm.suppressduplicatedetection')).toBe('false');
    expect(Buffer.from(calls[0]?.body as Uint8Array).toString()).toBe('{"name":"Synthetic"}');
    const get = await direct(PREFIX + PATH, { headers: { ...ADMISSION, Origin: LOCAL, Authorization: 'synthetic-browser-auth', Cookie: 'synthetic=1' } });
    expect(get.status).toBe(200);
    expect(calls[1]?.headers.get('authorization')).toBe(['Bearer', 'synthetic-token-1'].join(' '));
    expect(calls[1]?.headers.get('cookie')).toBeNull();
    expect(tokens).toBe(1);
    expect((await transport.send({ ...request, method: 'POST', url: request.url + '/reject', headers: {}, body: '{}' })).status).toBe(401);
    expect(calls.map(({ method }) => method)).toEqual(['PATCH', 'GET', 'POST']);
    await transport.send({ ...request, method: 'DELETE', headers: { 'If-None-Match': '*' } });
    expect(calls[3]?.headers.get('authorization')).toBe(['Bearer', 'synthetic-token-2'].join(' '));
    expect(calls[3]?.headers.get('if-none-match')).toBe('*');
    expect(tokens).toBe(2);
  });

  it('preserves SDK write outcomes and response evidence for auth, HTTP, transport and malformed responses', async () => {
    let failAuth = true;
    const transport = await start(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'login.microsoftonline.com') return failAuth ? new Response(null, { status: 400 }) : token();
      if (url.pathname.endsWith('/transport')) throw new Error('Synthetic connection failure');
      if (url.pathname.endsWith('/redirect')) return Response.redirect(ORIGIN + PATH);
      if (url.pathname.endsWith('/invalid-head')) return new Response(null, { status: 206, headers: { 'content-length': '-1' } });
      if (url.pathname.endsWith('/precondition')) return new Response(null, { status: 412 });
      if (url.pathname.endsWith('/invalid-body')) return new Response(Uint8Array.of(255), { status: 200 });
      return new Response('€€', { status: 200 });
    });
    const client = createDataverseClient({ schema: {}, url: ORIGIN, auth: { kind: 'session' }, transport, limits: { maxResponseBytes: 5 } });
    const post = (path: string) => client.raw.request({ method: 'POST', path, body: { name: 'Synthetic' } });
    await expect(post('accounts')).rejects.toMatchObject({ details: { code: 'AUTH_TOKEN_UNAVAILABLE', outcome: 'not-submitted' } });
    failAuth = false;
    for (const path of ['accounts/transport', 'accounts/redirect', 'accounts/invalid-head']) {
      await expect(post(path)).rejects.toMatchObject({ details: { code: 'TRANSPORT_FAILURE', outcome: 'unknown' } });
    }
    await expect(post('accounts/precondition')).rejects.toMatchObject({ details: { code: 'PRECONDITION_FAILED', outcome: 'failed', status: 412 } });
    await expect(post('accounts/invalid-body')).rejects.toMatchObject({ details: { code: 'TRANSPORT_FAILURE', outcome: 'succeeded', status: 200 } });
    await expect(post('accounts')).rejects.toMatchObject({ details: { code: 'RESPONSE_LIMIT_EXCEEDED', outcome: 'succeeded', status: 200 } });
  });

  it('decodes split UTF-8 and cancels a response reader at the byte limit', async () => {
    const request: HttpRequest = { url: ORIGIN + PATH, method: 'GET', headers: {}, intent: 'read', maxResponseBytes: 3 };
    const cancelled = vi.fn();
    const pending = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(Uint8Array.of(0xe2, 0x82)); controller.enqueue(Uint8Array.of(0xac)); },
      cancel: cancelled,
    });
    const transport = createDevProxyTransport(ORIGIN, async () => new Response(pending, { headers: { etag: 'W/"7"' } }));
    await expect(transport.send({ ...request, maxResponseBytes: 2 })).rejects.toMatchObject({
      code: 'RESPONSE_LIMIT_EXCEEDED', responseHead: { status: 200, headers: { etag: 'W/"7"' } },
    });
    expect(cancelled).toHaveBeenCalledOnce();
    expect(pending.locked).toBe(false);
    const split = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(Uint8Array.of(0xe2, 0x82)); controller.enqueue(Uint8Array.of(0xac)); controller.close(); },
    });
    const exact = createDevProxyTransport(ORIGIN, async () => new Response(split));
    await expect(exact.send(request)).resolves.toMatchObject({ bodyText: '€' });
    expect(split.locked).toBe(false);
  });

  it('cuts off an oversized upstream stream even without a browser transport', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const canceled = vi.fn();
    let produced = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { produced += 1; controller.enqueue(chunk); },
      cancel: canceled,
    });
    await start(async (input) => new URL(String(input)).hostname === 'login.microsoftonline.com' ? token() : new Response(body));
    const response = await openDirect(PREFIX + PATH, { headers: ADMISSION });
    expect(response.statusCode).toBe(200);
    let bytes = 0;
    async function drain() {
      for await (const part of response) bytes += part.byteLength;
    }
    await expect(drain()).rejects.toThrow();
    expect(response.complete).toBe(false);
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(65 * chunk.byteLength);
    expect(produced).toBeLessThanOrEqual(67);
    await vi.waitFor(() => expect(canceled).toHaveBeenCalledOnce());
  });

  it('propagates browser cancellation to an in-flight upstream request', async () => {
    let entered!: () => void;
    let aborted!: () => void;
    const upstreamEntered = new Promise<void>((resolve) => { entered = resolve; });
    const upstreamAborted = new Promise<void>((resolve) => { aborted = resolve; });
    const transport = await start(async (input, init) => {
      if (new URL(String(input)).hostname === 'login.microsoftonline.com') return token();
      const pending = new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted();
          reject(new Error('Synthetic disconnect'));
        }, { once: true });
      });
      entered();
      return pending;
    });
    const controller = new AbortController();
    const result = transport.send({ url: ORIGIN + PATH, method: 'GET', headers: {}, intent: 'read', maxResponseBytes: 128, signal: controller.signal });
    await upstreamEntered;
    controller.abort();
    await expect(result).rejects.toMatchObject({ outcome: 'unknown' });
    await upstreamAborted;
  });

  it('streams range metadata and bytes and stops upstream when iteration is abandoned', async () => {
    const canceled = vi.fn();
    const bytes = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(Uint8Array.of(3, 4)); },
      cancel: canceled,
    });
    await start(async (input, init) => {
      if (new URL(String(input)).hostname === 'login.microsoftonline.com') return token();
      if (init?.method === 'PUT') {
        expect(init.body).toEqual(Buffer.from([7, 8]));
        return new Response(null, { status: 204 });
      }
      expect(new Headers(init?.headers).get('range')).toBe('bytes=2-4');
      return new Response(bytes, { status: 206, headers: { 'content-range': 'bytes 2-4/5', 'x-ms-file-name': 'synthetic.bin' } });
    });
    // Use a fresh HTTP socket to test wire streaming after the preceding fixture aborts its Fetch request.
    // The separate packed Chromium check covers the production Fetch integration.
    const transport = createDevProxyTransport(ORIGIN, async (input, init) => {
      const chunks = init?.body instanceof Uint8Array ? [init.body] : [];
      const incoming = await openDirect(String(input), {
        method: init?.method ?? 'GET',
        headers: Object.fromEntries(new Headers(init?.headers)),
      }, chunks);
      const status = incoming.statusCode;
      if (status === undefined) throw new Error('Missing loopback response status');
      const headers = new Headers();
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
        headers.append(incoming.rawHeaders[i]!, incoming.rawHeaders[i + 1]!);
      }
      if (status === 204) {
        incoming.resume();
        return new Response(null, { status, headers });
      }
      return new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, { status, headers });
    });
    const request = { url: ORIGIN + PATH, method: 'GET', headers: { Range: 'bytes=2-4' }, intent: 'read', maxResponseBytes: 3 } as const;
    const reply = await transport.binary!.send(request);
    expect(reply).toMatchObject({ status: 206, headers: { 'content-range': 'bytes 2-4/5', 'x-ms-file-name': 'synthetic.bin' } });
    for await (const chunk of reply.body) {
      expect([...chunk]).toEqual([3, 4]);
      break;
    }
    await vi.waitFor(() => {
      expect(canceled).toHaveBeenCalledOnce();
      expect(bytes.locked).toBe(false);
    });
    await expect(transport.binary!.send({ ...request, method: 'PUT', headers: {}, body: Uint8Array.of(7, 8) })).resolves.toMatchObject({ status: 204 });
    await expect(transport.binary!.send({ ...request, method: 'PUT', body: { async *[Symbol.asyncIterator]() { yield Uint8Array.of(1); } } })).rejects.toMatchObject({ outcome: 'not-submitted' });
  });
});
