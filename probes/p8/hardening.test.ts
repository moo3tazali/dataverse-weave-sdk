import { describe, expect, it } from 'vitest';
import { createDataverseClient, isDataverseError, type HttpRequest, type HttpTransport } from '../../packages/runtime/src/index.js';

const origin = 'https://example.crm.dynamics.com';
const sent: HttpRequest[] = [];
const transport: HttpTransport = {
  capabilities: { rawText: true, abort: true, headers: true, redirects: 'reject' },
  async send(request) { sent.push(request); return { status: 200, headers: {}, bodyText: '{}', finalUrl: request.url }; },
};

describe('P8 security hardening regressions', () => {
  it('reports a token provider that throws before dispatch as not-submitted, never as an unknown outcome', async () => {
    sent.length = 0;
    const client = createDataverseClient({ schema: {}, url: origin, auth: { kind: 'bearer', async getToken() { throw new Error('token service unavailable'); } }, transport });
    const failure = await client.raw.request({ method: 'POST', path: 'accounts', body: { name: 'x' } }).catch((error: unknown) => error);
    expect(isDataverseError(failure)).toBe(true);
    expect(failure).toMatchObject({ details: { kind: 'auth', code: 'AUTH_TOKEN_UNAVAILABLE', outcome: 'not-submitted' } });
    expect(sent).toHaveLength(0); // nothing reached the transport
    // The failure text carries neither the provider's message nor any token material.
    expect(JSON.stringify((failure as { details: unknown }).details)).not.toMatch(/token service unavailable/);
  });

  it('still reports a failure after dispatch started as unknown', async () => {
    const throwing: HttpTransport = { capabilities: transport.capabilities, async send() { throw new Error('socket closed'); } };
    const client = createDataverseClient({ schema: {}, url: origin, auth: { kind: 'session' }, transport: throwing });
    const failure = await client.raw.request({ method: 'POST', path: 'accounts', body: { name: 'x' } }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ details: { kind: 'transport', outcome: 'unknown' } });
  });

  it('rejects absolute-URL looking raw paths and empty segments before any request', async () => {
    sent.length = 0;
    const client = createDataverseClient({ schema: {}, url: origin, auth: { kind: 'session' }, transport });
    for (const path of ['https://other.test/x', 'HTTP://other.test', 'accounts//x', 'accounts/', '//other.test/x', '/accounts', '..%2F..%2Fx']) {
      await expect(client.raw.request({ method: 'GET', path })).rejects.toMatchObject({ details: { code: 'CONFIG_INVALID_URL', outcome: 'not-submitted' } });
    }
    expect(sent).toHaveLength(0);
    await expect(client.raw.request({ method: 'GET', path: "accounts(name='a:b')" })).resolves.toBeDefined();
  });
});
