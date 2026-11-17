import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cli, CLIENT_ID, CLIENT_SECRET, CONNECTION_STRING, CONNECTION_VARIABLE, listFiles, makeWorkspace, ORG, snapshotTree, TENANT_ID, type Workspace } from './helpers.js';
import { syntheticTenant, tenantTransport } from './fixtures/tenant.js';

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });
const workspace = async (config: Record<string, unknown> = {}) => { const made = await makeWorkspace(config); workspaces.push(made); return made; };
const errorCode = (result: { err: string }) => /error (\w+)/.exec(result.err)?.[1];

// Synthetic values only. The secret and token are markers that must never appear in any output.
const SYNTHETIC_ENV = { [CONNECTION_VARIABLE]: CONNECTION_STRING };
const TOKEN = 'synthetic-access-token-marker';
const PROVIDER = `export default { kind: 'bearer', async getToken() { return '${TOKEN}'; } };\n`;

function tokenFetch() {
  const seen: { url: string; form: URLSearchParams }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    seen.push({ url: String(url), form: new URLSearchParams(init?.body as URLSearchParams) });
    return new Response(JSON.stringify({ access_token: TOKEN, token_type: 'Bearer', expires_in: 3600 }), { status: 200 });
  });
  return { fetcher, seen };
}
// Uses the real tenant transport, which answers 401 unless a bearer header reaches it.
const liveSeams = (fetcher: typeof fetch) => ({ metadataSource: undefined, metadataTransport: tenantTransport(syntheticTenant()), authFetch: fetcher });

describe('fromEnv connection string through the real auth-and-metadata chain', () => {
  it('acquires a client-credentials token from the connection string values', async () => {
    const ws = await workspace();
    const { fetcher, seen } = tokenFetch();
    const result = await cli(['generate', '--config', ws.configPath], ws.root, { env: SYNTHETIC_ENV, ...liveSeams(fetcher) });
    expect(result.code).toBe(0);
    expect(seen.length).toBe(1);
    expect(seen[0]?.url).toBe(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`);
    expect(seen[0]?.form.get('grant_type')).toBe('client_credentials');
    expect(seen[0]?.form.get('client_id')).toBe(CLIENT_ID);
    expect(seen[0]?.form.get('scope')).toBe(`${ORG}/.default`);
  });

  it('never leaks the secret, token, tenant, client or URL into output, source, snapshot or config', async () => {
    const ws = await workspace();
    const { fetcher } = tokenFetch();
    const result = await cli(['generate', '--config', ws.configPath], ws.root, { env: SYNTHETIC_ENV, ...liveSeams(fetcher) });
    const produced = [result.out, result.err, ...Object.values(await snapshotTree(ws.output)), ...Object.values(await snapshotTree(ws.state))].join('\n');
    const everything = `${produced}\n${await readFile(ws.configPath, 'utf8')}`;
    for (const value of [CLIENT_SECRET, TOKEN, TENANT_ID, CLIENT_ID, 'example.crm.dynamics.com', 'ClientSecret=', CONNECTION_STRING]) expect(everything).not.toContain(value);
    expect(produced).not.toMatch(/authorization|client_secret|Bearer/i);
  });

  it('reports an unset variable by name with a placeholder-only example, and makes no network call', async () => {
    const ws = await workspace();
    const { fetcher } = tokenFetch();
    const result = await cli(['check', '--config', ws.configPath], ws.root, { env: {}, ...liveSeams(fetcher) });
    expect(result.code).toBe(2);
    expect(errorCode(result)).toBe('CODEGEN_CONNECTION_MISSING');
    expect(result.err).toContain(CONNECTION_VARIABLE);
    expect(result.err).toContain('Url=https://<org>.crm.dynamics.com;AuthType=ClientSecret;TenantId=<tenant-guid>');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects an invalid connection string before any network call, without echoing values', async () => {
    const ws = await workspace();
    const { fetcher } = tokenFetch();
    const bad = `Url=http://example.crm.dynamics.com;AuthType=ClientSecret;TenantId=${TENANT_ID};ClientId=${CLIENT_ID};ClientSecret=${CLIENT_SECRET}`;
    const result = await cli(['check', '--config', ws.configPath], ws.root, { env: { [CONNECTION_VARIABLE]: bad }, ...liveSeams(fetcher) });
    expect(result.code).toBe(2);
    expect(errorCode(result)).toBe('CODEGEN_CONNECTION_INVALID');
    expect(result.err).toContain(CONNECTION_VARIABLE);
    expect(result.err + result.out).not.toContain(CLIENT_SECRET);
    expect(result.err).not.toContain('example.crm.dynamics.com');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('surfaces a token-endpoint failure without echoing the secret or response body', async () => {
    const ws = await workspace();
    const failing = vi.fn<typeof fetch>(async () => new Response(`{"error":"invalid_client","detail":"${CLIENT_SECRET}"}`, { status: 401 }));
    const result = await cli(['check', '--config', ws.configPath], ws.root, { env: SYNTHETIC_ENV, ...liveSeams(failing) });
    expect(result.code).toBe(2);
    expect(errorCode(result)).toBe('CODEGEN_AUTH_FAILED');
    expect(result.err + result.out).not.toContain(CLIENT_SECRET);
  });

  it('offline mode needs no connection string and makes no token request', async () => {
    const ws = await workspace();
    const { fetcher } = tokenFetch();
    await cli(['generate', '--config', ws.configPath], ws.root, { env: SYNTHETIC_ENV, ...liveSeams(fetcher) });
    const before = fetcher.mock.calls.length;
    const offline = await cli(['check', '--offline', '--config', ws.configPath], ws.root, { env: {}, metadataSource: undefined, metadataTransport: undefined, authFetch: fetcher });
    expect(offline.code).toBe(0);
    expect(fetcher.mock.calls.length).toBe(before);
  });
});

describe('advanced connection: url or urlEnv with a provider module', () => {
  const providerConfig = (module: string, extra: Record<string, unknown> = {}) => ({ connection: { urlEnv: 'DATAVERSE_URL', auth: { kind: 'provider', module, ...extra } } });

  it('loads a bearer provider from inside the workspace for a live command', async () => {
    const ws = await workspace(providerConfig('./auth/provider.mjs'));
    await mkdir(path.join(ws.root, 'auth'));
    await writeFile(path.join(ws.root, 'auth', 'provider.mjs'), PROVIDER);
    const result = await cli(['generate', '--config', ws.configPath], ws.root, { env: { DATAVERSE_URL: ORG }, metadataSource: undefined, metadataTransport: tenantTransport(syntheticTenant()) });
    expect(result.code).toBe(0);
    expect(Object.values(await snapshotTree(ws.output)).join('\n')).not.toContain(TOKEN);
  });

  it('accepts a literal https origin without the environment and never stores it', async () => {
    const ws = await workspace({ connection: { url: ORG, auth: { kind: 'provider', module: './provider.mjs' } } });
    await writeFile(path.join(ws.root, 'provider.mjs'), PROVIDER);
    const result = await cli(['generate', '--config', ws.configPath], ws.root, { env: {}, metadataSource: undefined, metadataTransport: tenantTransport(syntheticTenant()) });
    expect(result.code).toBe(0);
    // The config file holds the literal origin by design; generated output and state must never carry it.
    const stored = [...Object.values(await snapshotTree(ws.output)), ...Object.values(await snapshotTree(ws.state))].join('\n');
    expect(stored).not.toContain('example.crm.dynamics.com');
  });

  it('honours a named export', async () => {
    const ws = await workspace(providerConfig('./provider.mjs', { export: 'named' }));
    await writeFile(path.join(ws.root, 'provider.mjs'), PROVIDER.replace('export default', 'export const named ='));
    const result = await cli(['check', '--config', ws.configPath], ws.root, { env: { DATAVERSE_URL: ORG }, metadataSource: undefined, metadataTransport: tenantTransport(syntheticTenant()) });
    expect(errorCode(result)).not.toBe('CODEGEN_AUTH_FAILED');
  });

  it('refuses a module outside the workspace root without importing it', async () => {
    const outside = await mkdtemp(path.join(tmpdir(), 'dwc-outside-'));
    try {
      const marker = path.join(outside, 'imported.txt');
      await writeFile(path.join(outside, 'provider.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'x'); ${PROVIDER}`);
      const ws = await workspace(providerConfig(path.join(outside, 'provider.mjs')));
      const result = await cli(['check', '--config', ws.configPath], ws.root, { env: { DATAVERSE_URL: ORG }, metadataSource: undefined, metadataTransport: tenantTransport(syntheticTenant()) });
      expect(result.code).toBe(2);
      expect(errorCode(result)).toBe('CODEGEN_PATH_UNSAFE');
      expect(result.err).toContain('outside the workspace root');
      await expect(readFile(marker, 'utf8')).rejects.toThrow();
    } finally { await rm(outside, { recursive: true, force: true }); }
  });

  it.each([
    ['not a bearer provider', "export default { kind: 'session' };\n"],
    ['no getToken', "export default { kind: 'bearer' };\n"],
    ['missing export', 'export const other = 1;\n'],
    ['module that throws on load', "throw new Error('boom synthetic-detail');\n"],
  ])('rejects %s with a generic auth error', async (_name, source) => {
    const ws = await workspace(providerConfig('./provider.mjs'));
    await writeFile(path.join(ws.root, 'provider.mjs'), source);
    const result = await cli(['check', '--config', ws.configPath], ws.root, { env: { DATAVERSE_URL: ORG }, metadataSource: undefined, metadataTransport: tenantTransport(syntheticTenant()) });
    expect(result.code).toBe(2);
    expect(errorCode(result)).toBe('CODEGEN_AUTH_FAILED');
    expect(result.err).not.toContain('synthetic-detail');
  });

  it.each(['http://example.crm.dynamics.com', 'https://example.crm.dynamics.com/api/data', 'https://user:pw@example.crm.dynamics.com', 'not a url'])('rejects environment URL %s without echoing it', async (value) => {
    const ws = await workspace(providerConfig('./provider.mjs'));
    await writeFile(path.join(ws.root, 'provider.mjs'), PROVIDER);
    const { fetcher } = tokenFetch();
    const result = await cli(['check', '--config', ws.configPath], ws.root, { env: { DATAVERSE_URL: value }, ...liveSeams(fetcher) });
    expect(result.code).toBe(2);
    expect(errorCode(result)).toBe('CODEGEN_CONFIG_INVALID');
    expect(result.err).not.toContain(value);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reports an unset URL variable by name', async () => {
    const ws = await workspace(providerConfig('./provider.mjs'));
    const result = await cli(['check', '--config', ws.configPath], ws.root, { env: {} });
    expect(errorCode(result)).toBe('CODEGEN_CONNECTION_MISSING');
    expect(result.err).toContain('DATAVERSE_URL');
  });

  it('is not loaded for --offline', async () => {
    const ws = await workspace(providerConfig('./provider.mjs'));
    await writeFile(path.join(ws.root, 'provider.mjs'), PROVIDER);
    await cli(['generate', '--config', ws.configPath], ws.root, { env: { DATAVERSE_URL: ORG }, metadataSource: undefined, metadataTransport: tenantTransport(syntheticTenant()) });
    await writeFile(path.join(ws.root, 'provider.mjs'), "throw new Error('must not be imported offline');\n");
    const offline = await cli(['check', '--offline', '--config', ws.configPath], ws.root, { env: {}, metadataSource: undefined, metadataTransport: undefined });
    expect(offline.code).toBe(0);
  });
});

describe('config discovery and help', () => {
  it('discovers ./dataverse.config.json in the current directory only, never in a parent', async () => {
    const ws = await workspace();
    const child = path.join(ws.root, 'nested');
    await mkdir(child);
    const result = await cli(['check'], child, { env: {} });
    expect(result.code).toBe(2);
    expect(errorCode(result)).toBe('CODEGEN_CONFIG_UNREADABLE');
    expect(result.err).toContain(path.join(child, 'dataverse.config.json'));
    expect(await listFiles(child)).toEqual([]);
  });

  it('uses the current-directory config without --config', async () => {
    const ws = await workspace();
    const { fetcher } = tokenFetch();
    const result = await cli(['generate'], ws.root, { env: SYNTHETIC_ENV, ...liveSeams(fetcher) });
    expect(result.code).toBe(0);
  });

  it('init creates the default fromEnv config and prints a placeholder-only hint, and never overwrites', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dwc-init-cwd-'));
    try {
      const first = await cli(['init'], root);
      expect(first.code).toBe(0);
      expect(JSON.parse(await readFile(path.join(root, 'dataverse.config.json'), 'utf8')).connection).toEqual({ fromEnv: CONNECTION_VARIABLE });
      expect(first.out).toContain(`Set ${CONNECTION_VARIABLE} to a connection string such as Url=https://<org>.crm.dynamics.com;`);
      expect(first.out).not.toContain(CLIENT_SECRET);
      const second = await cli(['init'], root);
      expect(errorCode(second)).toBe('CODEGEN_CONFIG_EXISTS');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('shows --config as optional in the help text and carries no removed options', async () => {
    const result = await cli(['help'], tmpdir());
    expect(result.err).toContain('dvwe');
    expect(result.err).toContain('[--config <file>]');
    expect(result.err).not.toMatch(/dataverse-weave-codegen|--check/);
    expect(result.err).not.toMatch(/--config <file>\]?\s+\S*\s*required/i);
    expect(result.err).not.toMatch(/labelLanguage|tokenProvider|--label|\bdvw\b/);
  });
});
