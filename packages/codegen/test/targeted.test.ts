import path from 'node:path';
import { stat, utimes } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { cli, listFiles, makeWorkspace, readFile, snapshotTree, writeFile, ORG, type Workspace } from './helpers.js';
import { bearerAuth, syntheticTenant, tenantTransport, type Tenant } from './fixtures/tenant.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });
const workspace = async () => { const made = await makeWorkspace(); workspaces.push(made); return made; };
const live = (tenant: Tenant) => ({ metadataSource: async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(tenant)) });
const trees = async (ws: Workspace) => ({ output: await snapshotTree(ws.output), state: await snapshotTree(ws.state) });
const errorLine = (result: { err: string }) => /^error (CODEGEN_[A-Z_]+) \((\w+)\)/m.exec(result.err);
const table = (tenant: Tenant, name: string) => tenant.entities.find((item) => item.logicalName === name)!;
const field = (tenant: Tenant, entity: string, name: string) => table(tenant, entity).attributes.find((item) => item.name === name)!;
const PAST = new Date('2001-01-01T00:00:00Z');

async function ageEverything(ws: Workspace): Promise<void> {
  for (const root of [ws.output, ws.state]) for (const file of await listFiles(root)) await utimes(path.join(root, file), PAST, PAST);
}

const mutations: [string, (tenant: Tenant) => void][] = [
  ['a deleted attribute removes its field', (tenant) => { table(tenant, 'account').attributes = table(tenant, 'account').attributes.filter((item) => item.name !== 'description'); }],
  ['an added attribute appears', (tenant) => { table(tenant, 'account').attributes.push({ name: 'new_added', type: 'String', maxLength: 5 }); }],
  ['a local choice option is added', (tenant) => { field(tenant, 'account', 'industrycode').options!.items.push({ value: 6, label: 'Gardening' }); }],
  ['an attribute type changes', (tenant) => { const item = field(tenant, 'account', 'description'); item.type = 'String'; item.maxLength = 100; }],
];

describe('targeted generate (--entity): output equals a full generation of the same metadata', () => {
  // Per-test timeout for this block only. Measured: isolated local cases take 0.7 to 2.1 s each; five consecutive
  // local runs with the four-worker pool peaked at 2757 ms. CI (Windows) failed the added- and deleted-attribute cases
  // at the 5000 ms default and logged 5572 ms for the deleted-attribute case. 20000 ms is at least 3x the worst
  // observed CI duration (3 x 5572 = 16716 ms). Every case keeps all of its assertions.
  it.each(mutations)('%s', async (_label, mutate) => {
    const ws = await workspace();
    const base = syntheticTenant();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    mutate(base);
    const targeted = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(base));
    expect(targeted.code).toBe(0);
    expect(targeted.out).toContain('entity: account');
    const full = await workspace();
    expect((await cli(['generate', '--config', full.configPath], full.root, live(base))).code).toBe(0);
    expect(await trees(ws)).toEqual(await trees(full));
    expect((await cli(['check', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
  }, 20_000);
});

describe('targeted generate: unrelated tables are untouched (CG-27, CG-35)', () => {
  it('rewrites only the target entity and shared artifacts, preserving bytes and mtimes of every other file', async () => {
    const ws = await workspace();
    const base = syntheticTenant();
    await cli(['generate', '--config', ws.configPath], ws.root, live(base));
    await ageEverything(ws);
    const before = await snapshotTree(ws.output);
    table(base, 'account').attributes.push({ name: 'new_added', type: 'String', maxLength: 5 });
    expect((await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    const after = await snapshotTree(ws.output);
    const changed = Object.keys(after).filter((file) => after[file] !== before[file]);
    expect(changed).toContain('entities/account.ts');
    expect(changed.every((file) => /account|^index\.ts$|^schema\.ts$|^\.manifest\.json$/.test(file))).toBe(true);
    for (const file of await listFiles(ws.output)) {
      if (changed.includes(file)) continue;
      expect((await stat(path.join(ws.output, file))).mtime.getTime()).toBe(PAST.getTime());
    }
  });

  it('with unchanged metadata rewrites nothing, including mtimes', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()));
    await ageEverything(ws);
    const before = await trees(ws);
    const again = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(syntheticTenant()));
    expect(again.code).toBe(0);
    expect(again.out).toContain('already up to date');
    expect(await trees(ws)).toEqual(before);
    for (const root of [ws.output, ws.state]) for (const file of await listFiles(root)) expect((await stat(path.join(root, file))).mtime.getTime()).toBe(PAST.getTime());
  });
});

describe('targeted generate: shared dependencies and ownership', () => {
  it('fails precisely when a global choice used by another configured table changes (CG-28)', async () => {
    const ws = await workspace();
    const base = syntheticTenant();
    await cli(['generate', '--config', ws.configPath], ws.root, live(base));
    const before = await trees(ws);
    field(base, 'account', 'new_category').options!.items.push({ value: 4, label: 'Gamma' });
    const result = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(base));
    expect(result.code).toBe(2);
    expect(errorLine(result)?.[1]).toBe('CODEGEN_TARGET_SHARED');
    expect(result.err).toContain('dvwe generate');
    expect(await trees(ws)).toEqual(before);
  });

  it('refuses a targeted run when the strip-mode publisher prefix list changed, and writes nothing (P7-012)', async () => {
    const ws = await workspace();
    const base = syntheticTenant();
    base.publishers = ['ctx'];
    await cli(['generate', '--config', ws.configPath], ws.root, live(base));
    const before = await trees(ws);
    base.publishers = ['ctx', 'zzq'];
    const result = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(base));
    expect(result.code).toBe(2);
    expect(errorLine(result)?.[1]).toBe('CODEGEN_TARGET_SHARED');
    expect(result.err).toContain('dvwe generate');
    expect(await trees(ws)).toEqual(before);
  });

  it('refuses to overwrite an edited generated file and leaves it as it was (CG-31)', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()));
    const file = path.join(ws.output, (await listFiles(ws.output)).find((name) => name.startsWith('entities/') && name.includes('account'))!);
    await writeFile(file, 'edited locally\n');
    const result = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(syntheticTenant()));
    expect(result.code).toBe(2);
    expect(errorLine(result)?.[1]).toBe('CODEGEN_OWNERSHIP_CONFLICT');
    expect(await readFile(file, 'utf8')).toBe('edited locally\n');
  });

  it('never modifies dataverse.config.json', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()));
    const config = await readFile(ws.configPath, 'utf8');
    expect((await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(syntheticTenant()))).code).toBe(0);
    expect(await readFile(ws.configPath, 'utf8')).toBe(config);
  });
});

describe('targeted generate: dependents and shared choices (CG-23, DW-REVIEW-002 F1/F2)', () => {
  it('warns, naming the kept tables that reference the target, and recommends a full generation', async () => {
    const ws = await workspace();
    const base = syntheticTenant();
    await cli(['generate', '--config', ws.configPath], ws.root, live(base));
    const result = await cli(['generate', '--entity', 'contact', '--config', ws.configPath], ws.root, live(base));
    expect(result.code).toBe(0);
    const warning = /^note: warning CODEGEN_TARGET_STALE_DEPENDENTS: (.+)$/m.exec(result.out);
    expect(warning?.[1]).toBe('these kept tables reference contact and may be stale: account. They were not re-read; run dvwe generate (without --entity) to refresh every table.');
  });

  it('gives no warning when no other configured table references the target', async () => {
    const made = await makeWorkspace({ entities: ['account', 'unrelated'] });
    workspaces.push(made);
    const ws = made;
    const base = syntheticTenant();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    const result = await cli(['generate', '--entity', 'unrelated', '--config', ws.configPath], ws.root, live(base));
    expect(result.code).toBe(0);
    expect(result.out).toContain('entity: unrelated');
    expect(result.out).not.toContain('CODEGEN_TARGET_STALE_DEPENDENTS');
  });

  it('a shared choice that the target no longer uses does not refuse, and the result equals a full generation', async () => {
    const ws = await workspace();
    const base = syntheticTenant();
    await cli(['generate', '--config', ws.configPath], ws.root, live(base));
    const remaining = table(base, 'contact').attributes.filter((item) => item.name !== 'new_category');
    table(base, 'contact').attributes = remaining;
    const targeted = await cli(['generate', '--entity', 'contact', '--config', ws.configPath], ws.root, live(base));
    expect(targeted.code).toBe(0);
    const full = await workspace();
    expect((await cli(['generate', '--config', full.configPath], full.root, live(base))).code).toBe(0);
    expect(await trees(ws)).toEqual(await trees(full));
    expect((await cli(['check', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
  });
});

describe('targeted generate: validation', () => {
  it.each([
    [['--entity', 'systemuser'], 'CODEGEN_ENTITY_NOT_CONFIGURED', 'dataverse.config.json'],
    [['--entity', 'Bad Name'], 'CODEGEN_ENTITY_INVALID', 'logical name'],
    [['--entity', 'account', '--offline'], 'CODEGEN_TARGET_OFFLINE', 'offline'],
  ] as [string[], string, string][])('rejects %j with %s', async (args, code, fragment) => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()));
    const before = await trees(ws);
    const result = await cli(['generate', ...args, '--config', ws.configPath], ws.root, { ...live(syntheticTenant()), env: {} });
    expect(result.code).toBe(2);
    expect(errorLine(result)?.[1]).toBe(code);
    expect(result.err).toContain(fragment);
    expect(await trees(ws)).toEqual(before);
  });

  it('requires an existing snapshot and says to run a full generation first', async () => {
    const ws = await workspace();
    const result = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(syntheticTenant()));
    expect(result.code).toBe(2);
    expect(errorLine(result)?.[1]).toBe('CODEGEN_SNAPSHOT_MISSING');
    expect(await listFiles(ws.output)).toEqual([]);
  });
});
