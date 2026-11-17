import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { CONNECTION, ORG, cli, makeWorkspace, snapshotTree, type Workspace } from './helpers.js';
import { bearerAuth, syntheticTenant, tenantTransport, type Tenant } from './fixtures/tenant.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';

// Approved behaviour (docs/guides/codegen.md, "Naming" and "Targeted regeneration"; src/cli/targeted.ts mergeTargeted): the publisher
// prefix list is read and checked only in strip mode. preserve keeps every prefix and makes no request to publishers, so a changed
// environment prefix list cannot make a preserve-mode targeted run stale and is not a refusal reason. Other shared artifacts (global
// choice sets, email facets) still refuse with CODEGEN_TARGET_SHARED in every mode.

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });
const workspace = async (config: Record<string, unknown> = {}) => { const made = await makeWorkspace(config); workspaces.push(made); return made; };
const PRESERVE = { naming: { publisherPrefix: 'preserve' } };
const STRIP = { naming: { publisherPrefix: 'strip' } };

/** Live metadata served from `tenant`; every request path is appended to `log` (`GET publishers?...` for the publisher table). */
const live = (tenant: Tenant, log: string[] = []) => ({ metadataSource: async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(tenant, { log })) });
const trees = async (ws: Workspace) => ({ output: await snapshotTree(ws.output), state: await snapshotTree(ws.state) });
const errorCode = (result: { err: string }) => /^error (CODEGEN_[A-Z_]+) \(\w+\)/m.exec(result.err)?.[1];
const table = (tenant: Tenant, name: string) => tenant.entities.find((item) => item.logicalName === name)!;
const field = (tenant: Tenant, entity: string, name: string) => table(tenant, entity).attributes.find((item) => item.name === name)!;
const requestedPublishers = (log: string[]) => log.some((line) => line.includes(' publishers'));

describe('targeted generate with naming.publisherPrefix "preserve": a changed publisher prefix list is allowed', () => {
  it('succeeds, makes no publisher request, and equals a full generation of the same metadata', async () => {
    const ws = await workspace(PRESERVE);
    const base = syntheticTenant();
    base.publishers = ['ctx'];
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    base.publishers = ['ctx', 'new', 'zzq'];
    table(base, 'account').attributes.push({ name: 'new_added', type: 'String', maxLength: 5, custom: true });
    const log: string[] = [];
    const targeted = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(base, log));
    expect(targeted.code).toBe(0);
    expect(errorCode(targeted)).toBeUndefined();
    expect(targeted.out).toContain('entity: account');
    expect(requestedPublishers(log)).toBe(false);
    const full = await workspace(PRESERVE);
    expect((await cli(['generate', '--config', full.configPath], full.root, live(base))).code).toBe(0);
    expect(await trees(ws)).toEqual(await trees(full));
    expect((await cli(['check', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
  });

  it('keeps the publisher prefix in generated names, unlike strip mode', async () => {
    const ws = await workspace(PRESERVE);
    const base = syntheticTenant();
    base.publishers = ['new'];
    table(base, 'account').attributes.push({ name: 'new_added', type: 'String', maxLength: 5, custom: true });
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    const account = await readFile(path.join(ws.output, 'entities', 'account.ts'), 'utf8');
    expect(account).toContain('newAdded');
    expect(account).not.toMatch(/\badded\b\s*[?:]/);
  });

  it('a shared global choice change is still refused with CODEGEN_TARGET_SHARED, and writes nothing', async () => {
    const ws = await workspace(PRESERVE);
    const base = syntheticTenant();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    const before = await trees(ws);
    field(base, 'account', 'new_category').options!.items.push({ value: 4, label: 'Gamma' });
    const result = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(base));
    expect(result.code).toBe(2);
    expect(errorCode(result)).toBe('CODEGEN_TARGET_SHARED');
    expect(result.err).toContain('dvwe generate');
    expect(await trees(ws)).toEqual(before);
  });

  it('a strip-mode snapshot is refused by a preserve config before any metadata request, and writes nothing', async () => {
    const ws = await workspace(STRIP);
    const base = syntheticTenant();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    await writeFile(ws.configPath, JSON.stringify({ output: './generated', state: { directory: './.dataverse' }, entities: ['account', 'contact'], ...PRESERVE, connection: CONNECTION }, null, 2));
    const before = await trees(ws);
    const log: string[] = [];
    const result = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(base, log));
    expect(result.code).toBe(2);
    expect(errorCode(result)).toBe('CODEGEN_SNAPSHOT_INCOMPATIBLE');
    expect(log).toEqual([]);
    expect(await trees(ws)).toEqual(before);
  });
});

describe('targeted generate with naming.publisherPrefix "strip": control for the preserve cases', () => {
  it('the same publisher prefix list change is refused with CODEGEN_TARGET_SHARED, and writes nothing', async () => {
    const ws = await workspace(STRIP);
    const base = syntheticTenant();
    base.publishers = ['ctx'];
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    const before = await trees(ws);
    base.publishers = ['ctx', 'zzq'];
    const result = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(base));
    expect(result.code).toBe(2);
    expect(errorCode(result)).toBe('CODEGEN_TARGET_SHARED');
    expect(result.err).toContain('dvwe generate');
    expect(await trees(ws)).toEqual(before);
  });
});
