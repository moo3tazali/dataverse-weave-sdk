import { describe, expect, it } from 'vitest';
import { buildDesiredState } from '../src/emit/plan.js';
import { defaultDesired, desiredFor, irFor, ORG, TENANT_ID, CLIENT_ID, CLIENT_SECRET } from './helpers.js';
import { syntheticTenant } from './fixtures/tenant.js';

// DW-AUTH-002: server.ts is a generator-owned server entry. Only the connection variable name is ever written into it.
describe('generated server entry', () => {
  it('is emitted for every generation, with the default variable name', async () => {
    const desired = await defaultDesired();
    const server = desired.files.get('server.ts') as string;
    expect(server).toContain("import { resolveServerConnection } from 'dataverse-weave/node';");
    expect(server).toContain("resolveServerConnection(options, 'DATAVERSE_CONNECTION')");
    expect(server).toContain("export * from './index.js';");
    expect(server).toMatch(/export function createClient</);
    expect(server).toContain('createDataverseClient<Schema, Caps>({ ...resolveServerConnection(options, \'DATAVERSE_CONNECTION\'), schema })');
  });

  it('uses the configured connection.fromEnv variable name', async () => {
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    const server = buildDesiredState(ir, [], 'ACME_DV_CONNECTION').files.get('server.ts') as string;
    expect(server).toContain("resolveServerConnection(options, 'ACME_DV_CONNECTION')");
    expect(server).not.toContain('DATAVERSE_CONNECTION');
  });

  it('refuses a variable name that is not portable', async () => {
    const ir = await irFor(syntheticTenant(), ['account']);
    expect(() => buildDesiredState(ir, [], 'BAD-NAME')).toThrow(/portable environment variable/);
  });

  it('contains no secret, URL, tenant or client identity', async () => {
    const server = (await defaultDesired()).files.get('server.ts') as string;
    for (const secret of [CLIENT_SECRET, ORG, TENANT_ID, CLIENT_ID, 'ClientSecret=', 'AuthType', 'process.env']) expect(server).not.toContain(secret);
  });

  it('is the only generated file that reaches dataverse-weave/node, and index.ts and xrm.ts never reference it', async () => {
    const desired = await defaultDesired();
    const reaching = [...desired.files].filter(([, text]) => text.includes('dataverse-weave/node')).map(([file]) => file);
    expect(reaching).toEqual(['server.ts']);
    for (const file of ['index.ts', 'client.ts', 'xrm.ts']) expect(desired.files.get(file) ?? '').not.toMatch(/server|dataverse-weave\/node/);
  });

  it('is deterministic for the same selection and variable', async () => {
    const first = (await desiredFor(syntheticTenant(), ['account', 'contact'])).files.get('server.ts');
    const second = (await desiredFor(syntheticTenant(), ['contact', 'account'])).files.get('server.ts');
    expect(first).toBe(second);
  });
});
