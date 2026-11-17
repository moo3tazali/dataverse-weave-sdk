import { createServer, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { readBoundedText } from '../../packages/runtime/src/internal/bounded-response.js';
import type { HttpRequest, HttpTransport } from '../../packages/runtime/src/transport.js';

let server: Server | undefined;
async function serve(handler: Parameters<typeof createServer>[0]): Promise<string> {
  server = createServer(handler);
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local test server did not bind a TCP port');
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (server?.listening) await new Promise<void>((resolve, reject) => server?.close((error) => error ? reject(error) : resolve()));
  server = undefined;
});

describe('controlled Fetch response transport', () => {
  it('bounds responses with missing and misleading Content-Length', async () => {
    const origin = await serve((_request, response) => { response.write('abcd'); response.end('efgh'); });
    const response = await fetch(origin);
    expect(response.headers.has('content-length')).toBe(false);
    await expect(readBoundedText(response, 4)).rejects.toThrow(/maxResponseBytes/);
  });
  it('counts decompressed response bytes rather than compressed wire bytes', async () => {
    const compressed = gzipSync(Buffer.from('0123456789'.repeat(100)));
    const origin = await serve((_request, response) => { response.setHeader('Content-Encoding', 'gzip'); response.setHeader('Content-Length', String(compressed.length)); response.end(compressed); });
    const response = await fetch(origin);
    await expect(readBoundedText(response, 32)).rejects.toThrow(/maxResponseBytes/);
  });
  it('does not trust a false large Content-Length as a size guarantee', async () => {
    // The peer closes the connection after its 10 bytes. With keep-alive the Fetch body stays open waiting for the declared 99999 bytes and
    // delivers nothing (measured: no chunk after 2 s); with `Connection: close` the 10 bytes arrive and the reader rejects on the size limit.
    const origin = await serve((_request, response) => { response.setHeader('Content-Length', '99999'); response.setHeader('Connection', 'close'); response.end('0123456789'); });
    const response = await fetch(origin);
    await expect(readBoundedText(response, 4)).rejects.toThrow(/maxResponseBytes/);
  });
  it('propagates a Fetch abort while consuming the response body', async () => {
    const origin = await serve((_request, response) => { response.write('first'); setTimeout(() => response.end('second'), 500); });
    const controller = new AbortController();
    const response = await fetch(origin, { signal: controller.signal });
    controller.abort();
    await expect(readBoundedText(response, 100)).rejects.toThrow();
  });
  it('passes the decoded response budget to a custom transport adapter', async () => {
    let receivedLimit = 0;
    const adapter: HttpTransport = {
      capabilities: { rawText: true, abort: true, headers: true, redirects: 'reject' },
      async send(request: HttpRequest) {
        receivedLimit = request.maxResponseBytes;
        const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(74)); controller.close(); } });
        const bodyText = await readBoundedText(new Response(body), request.maxResponseBytes);
        return { status: 200, headers: {}, bodyText, finalUrl: request.url };
      }
    };
    await expect(adapter.send({ method: 'GET', url: 'https://example.test/api/data/v9.2/accounts', headers: {}, intent: 'read', maxResponseBytes: 73 })).rejects.toThrow(/maxResponseBytes/);
    expect(receivedLimit).toBe(73);
  });
});
