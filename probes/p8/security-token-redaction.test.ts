import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createDataverseClient, getServerErrorDetails, isDataverseError, type HttpRequest, type HttpResponse, type HttpTransport, type SafeDiagnosticEvent } from '../../packages/runtime/src/index.js';

// P8 security review: a bearer token must never surface in an error message, error details, JSON of an error, a diagnostic event or a URL.
const ORIGIN = 'https://example.crm.dynamics.com';
const TOKEN = 'synthetic-token-Zk93QpLm7TnV2xWb';
const GUID = '00000000-0000-0000-0000-0000000000a1';

type Reply = Partial<HttpResponse> | Error | ((request: HttpRequest) => Partial<HttpResponse> | Error);

function rig(reply: Reply, options: { getToken?: () => Promise<string> } = {}) {
  const requests: HttpRequest[] = [];
  const events: SafeDiagnosticEvent[] = [];
  const transport: HttpTransport = {
    capabilities: { rawText: true, abort: true, headers: true, redirects: 'reject' },
    async send(request) {
      requests.push(request);
      const value = typeof reply === 'function' ? reply(request) : reply;
      if (value instanceof Error) throw value;
      return { status: 200, headers: { 'content-type': 'application/json' }, bodyText: '{}', finalUrl: request.url, ...value };
    },
  };
  const client = createDataverseClient({
    schema: {}, url: ORIGIN, transport, retry: { maxAttempts: 1 }, diagnostics: (event) => { events.push(event); },
    auth: { kind: 'bearer', getToken: options.getToken ?? (async () => TOKEN) },
  } as never);
  return { client, requests, events };
}

/** Every string form an application could log from a thrown value. */
function renderings(failure: unknown): string[] {
  const error = failure as Error;
  return [String(error?.message), String(error), String(error?.stack), JSON.stringify(failure), inspect(failure, { depth: 10, showHidden: true }), JSON.stringify((failure as { details?: unknown }).details)];
}
const expectClean = (failure: unknown) => { for (const text of renderings(failure)) expect(text).not.toContain(TOKEN); };

describe('P8 security: token redaction', () => {
  it('omits a Retry-After hint that echoes the bearer token', async () => {
    const token = '123456789';
    const { client, events } = rig({ status: 429, headers: { 'retry-after': token }, bodyText: '{"error":{"message":"throttled"}}' }, { getToken: async () => token });
    const error = await client.raw.request({ method: 'GET', path: 'accounts' }).catch((caught: unknown) => caught);
    expect((error as { details: { retryAfterMs?: number } }).details.retryAfterMs).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain(token);
    expect(JSON.stringify(events)).not.toContain(token);
  });

  it('never exposes a bearer token echoed in a correlation header', async () => {
    const token = 'abcdef' + '0123456789';
    const { client, events } = rig({ status: 400, headers: { req_id: token }, bodyText: '{"error":{"message":"refused"}}' }, { getToken: async () => token });
    const error = await client.raw.request({ method: 'GET', path: 'accounts' }).catch((caught: unknown) => caught);
    expect(JSON.stringify(error)).not.toContain(token);
    expect(JSON.stringify(events)).not.toContain(token);
  });

  it('sends the token only in the Authorization header, never in a URL or another header', async () => {
    const { client, requests } = rig({ body: undefined, bodyText: '{"value":[]}' } as never);
    await client.raw.request({ method: 'GET', path: 'accounts', query: { $top: 1 } });
    const [request] = requests as [HttpRequest];
    expect(request.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(request.url).not.toContain(TOKEN);
    for (const [name, value] of Object.entries(request.headers)) if (name !== 'Authorization') expect(String(value)).not.toContain(TOKEN);
  });

  it.each([
    ['a 400 whose body echoes the token', { status: 400, bodyText: JSON.stringify({ error: { code: '0x80040203', message: `Bad request for Bearer ${TOKEN}` } }) }],
    ['a 401 whose body and challenge echo the token', { status: 401, headers: { 'www-authenticate': `Bearer error="invalid_token", error_description="${TOKEN}"` }, bodyText: JSON.stringify({ error: { code: '0x80072560', message: TOKEN } }) }],
    ['a 500 HTML page that echoes the token', { status: 500, headers: { 'content-type': 'text/html' }, bodyText: `<html>${TOKEN}</html>` }],
    ['a 200 that is not JSON and echoes the token', { status: 200, headers: { 'content-type': 'text/html' }, bodyText: `<html>${TOKEN}</html>` }],
    ['a response that ended on another origin and carries the token in its URL', (request: HttpRequest) => ({ status: 200, finalUrl: `https://login.example.test/authorize?access_token=${TOKEN}&from=${encodeURIComponent(request.url)}` })],
    ['a transport that throws an error mentioning the token', new Error(`socket hang up while sending Authorization: Bearer ${TOKEN}`)],
  ] as const)('keeps the token out of every rendering of the error for %s', async (_label, reply) => {
    const { client, events } = rig(reply as Reply);
    const failure = await client.raw.request({ method: 'GET', path: `accounts(${GUID})` }).catch((error: unknown) => error);
    expect(isDataverseError(failure)).toBe(true);
    expectClean(failure);
    expect(String(JSON.stringify(getServerErrorDetails(failure)))).not.toContain(TOKEN);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it('keeps the token out of a write failure after dispatch (unknown outcome)', async () => {
    const { client } = rig(new Error(`ECONNRESET ${TOKEN}`));
    const failure = await client.raw.request({ method: 'POST', path: 'accounts', body: { name: 'x' } }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ details: { kind: 'transport', outcome: 'unknown' } });
    expectClean(failure);
  });

  it('does not repeat a token provider failure message, even when the provider message contains a secret', async () => {
    const { client, requests, events } = rig({}, { getToken: async () => { throw new Error(`provider failed for client_secret=${TOKEN}`); } });
    const failure = await client.raw.request({ method: 'GET', path: 'accounts' }).catch((error: unknown) => error);
    expect(isDataverseError(failure)).toBe(true);
    expect(requests).toHaveLength(0);
    expectClean(failure);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it('delivers diagnostics that are plain closed events with no URL, host or header text', async () => {
    const { client, events } = rig({ status: 200, bodyText: '{"value":[]}' });
    await client.raw.request({ method: 'GET', path: `accounts(${GUID})`, query: { $select: 'name' } });
    expect(events.length).toBeGreaterThan(0);
    const text = JSON.stringify(events);
    for (const forbidden of [TOKEN, 'example.crm.dynamics.com', 'Bearer', GUID, '$select', 'Authorization']) expect(text).not.toContain(forbidden);
  });

  it('keeps an error serializable and secret-free after toJSON', async () => {
    const { client } = rig({ status: 404, bodyText: JSON.stringify({ error: { code: '0x80040217', message: `Account With Id = ${GUID} Does Not Exist ${TOKEN}` } }) });
    const failure = await client.raw.request({ method: 'GET', path: `accounts(${GUID})` }).catch((error: unknown) => error);
    const json = JSON.parse(JSON.stringify(failure)) as Record<string, unknown>;
    expect(JSON.stringify(json)).not.toContain(TOKEN);
    expect(Object.isFrozen((failure as { details: object }).details)).toBe(true);
  });
});
