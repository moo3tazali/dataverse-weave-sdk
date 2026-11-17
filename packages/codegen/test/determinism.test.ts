import { stat, utimes, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runtimeMetadataSource } from '../src/metadata/source.js';
import { bearerAuth, syntheticTenant, tenantTransport, type Tenant } from './fixtures/tenant.js';
import { cli, listFiles, makeWorkspace, snapshotTree, ORG, type Workspace } from './helpers.js';

/** CG-35 and CG-36: a second generation rewrites nothing, check and diff are clean, and offline checks agree with live generation. */
const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });

const live = (tenant: Tenant) => ({ metadataSource: async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(tenant)) });
const errorCode = (result: { err: string }) => /^error (CODEGEN_[A-Z_]+) \(/m.exec(result.err)?.[1];
const OLD = new Date('2000-01-01T00:00:00Z');

/** Every file under a directory, aged to a fixed past time so any rewrite shows as a changed mtime. */
async function age(directory: string) {
  for (const name of await listFiles(directory)) await utimes(path.join(directory, name), OLD, OLD);
}
async function mtimes(directory: string) {
  const entries: Record<string, number> = {};
  for (const name of await listFiles(directory)) entries[name] = (await stat(path.join(directory, name))).mtimeMs;
  return entries;
}

async function workspaceWithAccountAndContact() {
  const ws = await makeWorkspace({ entities: ['account', 'contact'] });
  workspaces.push(ws);
  return ws;
}
const changed = (): Tenant => {
  const tenant = syntheticTenant();
  tenant.entities.find((entity) => entity.logicalName === 'account')!.attributes.push({ name: 'new_added', type: 'String', maxLength: 5 });
  return tenant;
};

describe('determinism and consistency (CG-35)', () => {
  it('a second full generation rewrites no output or state file', async () => {
    const ws = await workspaceWithAccountAndContact();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()))).code).toBe(0);
    await age(ws.output);
    await age(ws.state);
    const outputBefore = await snapshotTree(ws.output);
    const mtimeBefore = { output: await mtimes(ws.output), state: await mtimes(ws.state) };

    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()))).code).toBe(0);

    expect(await snapshotTree(ws.output)).toEqual(outputBefore);
    expect(await mtimes(ws.output)).toEqual(mtimeBefore.output);
    expect(await mtimes(ws.state)).toEqual(mtimeBefore.state);
  });

  it('a second targeted generation rewrites no output or state file', async () => {
    const ws = await workspaceWithAccountAndContact();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
    expect((await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
    await age(ws.output);
    await age(ws.state);
    const outputBefore = await snapshotTree(ws.output);
    const mtimeBefore = { output: await mtimes(ws.output), state: await mtimes(ws.state) };

    expect((await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);

    expect(await snapshotTree(ws.output)).toEqual(outputBefore);
    expect(await mtimes(ws.output)).toEqual(mtimeBefore.output);
    expect(await mtimes(ws.state)).toEqual(mtimeBefore.state);
  });

  it('check and diff are clean after a full generation and after a targeted generation', async () => {
    const ws = await workspaceWithAccountAndContact();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()))).code).toBe(0);
    expect((await cli(['check', '--config', ws.configPath], ws.root, live(syntheticTenant()))).code).toBe(0);
    expect((await cli(['diff', '--config', ws.configPath], ws.root, live(syntheticTenant()))).code).toBe(0);

    expect((await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
    expect((await cli(['check', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
    expect((await cli(['diff', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
  });
});

describe('offline check agrees with live generation (CG-36)', () => {
  it('an offline check and diff pass against the snapshot that a live generation wrote', async () => {
    const ws = await workspaceWithAccountAndContact();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
    expect((await cli(['check', '--offline', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
    expect((await cli(['diff', '--offline', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
  });

  it('an offline generate after a live generation rewrites nothing', async () => {
    const ws = await workspaceWithAccountAndContact();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
    await age(ws.output);
    await age(ws.state);
    const outputBefore = await snapshotTree(ws.output);
    const mtimeBefore = await mtimes(ws.output);

    expect((await cli(['generate', '--offline', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);

    expect(await snapshotTree(ws.output)).toEqual(outputBefore);
    expect(await mtimes(ws.output)).toEqual(mtimeBefore);
  });

  it('a hand-edited generated file is reported with the same code by live and offline checks', async () => {
    const ws = await workspaceWithAccountAndContact();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
    const file = path.join(ws.output, 'entities', 'account.ts');
    await writeFile(file, (await readFile(file, 'utf8')) + '\n// edited\n');

    const live_ = await cli(['check', '--config', ws.configPath], ws.root, live(changed()));
    const offline = await cli(['check', '--offline', '--config', ws.configPath], ws.root, live(changed()));
    expect(live_.code).not.toBe(0);
    expect(offline.code).not.toBe(0);
    expect(errorCode(live_)).toBe('CODEGEN_OWNERSHIP_CONFLICT');
    expect(errorCode(offline)).toBe(errorCode(live_));
  });
});
