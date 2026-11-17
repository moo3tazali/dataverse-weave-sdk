import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cli, listFiles, makeWorkspace, snapshotTree, writeFile as writeUser, ORG, type Workspace } from './helpers.js';
import { bearerAuth, syntheticTenant, tenantTransport, type Tenant, type WireEntity } from './fixtures/tenant.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';

/** Schema changes must produce the same output for a full and a targeted run, and never overwrite unowned or edited files (CG-20..25, CG-31). */
const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });
const workspace = async (entities = ['account', 'contact']) => { const made = await makeWorkspace({ entities }); workspaces.push(made); return made; };
const live = (tenant: Tenant) => ({ metadataSource: async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(tenant)) });
const errorLine = (result: { err: string }) => /^error (CODEGEN_[A-Z_]+) \((\w+)\)/m.exec(result.err);
const table = (tenant: Tenant, name: string) => tenant.entities.find((item) => item.logicalName === name)!;
const field = (tenant: Tenant, entity: string, name: string) => table(tenant, entity).attributes.find((item) => item.name === name)!;
const filesWith = (tree: Record<string, string>, text: string) => Object.keys(tree).filter((file) => tree[file]!.includes(text));
const changedFiles = (before: Record<string, string>, after: Record<string, string>) => [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().filter((file) => before[file] !== after[file]);
/** The manifest embeds the hash of generation.json, whose reservations depend on history, so output is compared without it. */
const withoutManifest = (tree: Record<string, string>) => Object.fromEntries(Object.entries(tree).filter(([file]) => file !== '.manifest.json'));
const choiceFiles = (tree: Record<string, string>) => Object.keys(tree).filter((file) => file.startsWith('choices/'));

type Mode = 'full' | 'targeted';

/**
 * Generates the before metadata in full, applies the change with the requested mode and asserts the result equals a fresh full
 * generation of the changed metadata. `--entity` runs only for `target`; every other table must be unaffected by the run.
 */
async function change(mode: Mode, before: Tenant, after: Tenant, target = 'account', entities?: string[]) {
  const ws = await workspace(entities);
  expect((await cli(['generate', '--config', ws.configPath], ws.root, live(before))).code).toBe(0);
  const beforeTree = await snapshotTree(ws.output);
  const args = mode === 'full' ? [] : ['--entity', target];
  const result = await cli(['generate', ...args, '--config', ws.configPath], ws.root, live(after));
  expect(result.code).toBe(0);
  const reference = await workspace(entities);
  expect((await cli(['generate', '--config', reference.configPath], reference.root, live(after))).code).toBe(0);
  const afterTree = await snapshotTree(ws.output);
  expect(withoutManifest(afterTree)).toEqual(withoutManifest(await snapshotTree(reference.output)));
  expect((await cli(['check', '--config', ws.configPath], ws.root, live(after))).code).toBe(0);
  return { beforeTree, afterTree, ws };
}

const cases: [string, (tenant: Tenant) => void, (before: Record<string, string>, after: Record<string, string>) => void][] = [
  ['a deleted attribute removes its field', (tenant) => { table(tenant, 'account').attributes = table(tenant, 'account').attributes.filter((item) => item.name !== 'description'); },
    (before, after) => { expect(before['entities/account.ts']).toMatch(/\bdescription\b/); expect(after['entities/account.ts']).not.toMatch(/\bdescription\b/); }],
  ['an attribute type change updates the field type', (tenant) => { const item = field(tenant, 'account', 'description'); item.type = 'String'; item.maxLength = 100; },
    (before, after) => { expect(after['entities/account.ts']).not.toBe(before['entities/account.ts']); }],
  ['a choice option is added', (tenant) => { field(tenant, 'account', 'industrycode').options!.items.push({ value: 6, label: 'Gardening' }); },
    (before, after) => { expect(filesWith(before, 'Gardening')).toEqual([]); expect(filesWith(after, 'Gardening')).toHaveLength(1); }],
  ['a choice option label is changed', (tenant) => { field(tenant, 'account', 'industrycode').options!.items[0]!.label = 'Accounting & Finance'; },
    (before, after) => { expect(changedFiles(before, after).filter((file) => file.startsWith('choices/'))).toHaveLength(1); expect(filesWith(before, 'Finance')).toEqual([]); expect(filesWith(after, 'Finance').length).toBeGreaterThan(0); }],
  ['a choice option is removed', (tenant) => { field(tenant, 'account', 'industrycode').options!.items = field(tenant, 'account', 'industrycode').options!.items.filter((item) => item.value !== 2); },
    (before, after) => { expect(changedFiles(before, after).some((file) => file.startsWith('choices/'))).toBe(true); expect(filesWith(before, 'Agriculture').length).toBeGreaterThan(0); expect(filesWith(after, 'Agriculture')).toEqual([]); }],
  ['a relationship removal removes its navigation', (tenant) => { table(tenant, 'account').manyToMany = []; },
    (before, after) => { expect(before['entities/account.ts']).toMatch(/new_account_contact/); expect(after['entities/account.ts']).not.toMatch(/new_account_contact/); }],
];

describe.each<Mode>(['full', 'targeted'])('schema change, %s generation (CG-20..25)', (mode) => {
  it.each(cases)('%s', async (_label, mutate, assertion) => {
    const before = syntheticTenant();
    const after = syntheticTenant();
    mutate(after);
    const { beforeTree, afterTree } = await change(mode, before, after);
    assertion(beforeTree, afterTree);
  }, 120_000);
});

describe('schema change: renamed names and removed files (CG-20, CG-21)', () => {
  const custom = (schemaName: string): WireEntity => ({
    logicalName: 'new_widget', entitySetName: 'new_widgets', primaryId: 'new_widgetid', schemaName, custom: true,
    attributes: [{ name: 'new_name', type: 'String', maxLength: 50 }],
  });
  const withWidget = (schemaName: string): Tenant => ({ ...syntheticTenant(), publishers: ['new'], entities: [...syntheticTenant().entities, custom(schemaName)] });

  it.each<Mode>(['full', 'targeted'])('a renamed SchemaName changes the export name in %s generation and keeps the file', async (mode) => {
    const { beforeTree, afterTree } = await change(mode, withWidget('new_Widget'), withWidget('new_Gizmo'), 'new_widget', ['account', 'new_widget']);
    expect(beforeTree['entities/new_widget.ts']).toMatch(/export const Widget\b/);
    expect(afterTree['entities/new_widget.ts']).toMatch(/export const Gizmo\b/);
    expect(afterTree['entities/new_widget.ts']).not.toMatch(/export const Widget\b/);
  });

  it('a renamed global choice set removes the old choice file in a full generation', async () => {
    const before = syntheticTenant();
    const after = syntheticTenant();
    for (const tenant of [after]) for (const entity of ['account', 'contact']) {
      const item = tenant.entities.find((candidate) => candidate.logicalName === entity)!.attributes.find((candidate) => candidate.name === 'new_category')!;
      item.options = { ...item.options!, name: 'new_sharedcategory_v2' };
    }
    const { beforeTree, afterTree } = await change('full', before, after);
    const old = /sharedcategory(?![-_]v2)/i;
    const renamed = /sharedcategory[-_]v2/i;
    expect(choiceFiles(beforeTree).filter((file) => old.test(file))).toHaveLength(1);
    expect(choiceFiles(afterTree).filter((file) => old.test(file))).toEqual([]);
    expect(choiceFiles(afterTree).filter((file) => renamed.test(file))).toHaveLength(1);
  }, 120_000);
});

describe.each<Mode>(['full', 'targeted'])('unowned and edited files are never overwritten, %s (CG-31)', (mode) => {
  it('refuses an edited generated file and leaves it as it was', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()));
    const file = path.join(ws.output, 'entities', 'account.ts');
    await writeFile(file, 'edited locally\n');
    const changed = syntheticTenant();
    changed.entities[0]!.attributes.push({ name: 'new_added', type: 'String', maxLength: 5 });
    const args = mode === 'full' ? [] : ['--entity', 'account'];
    const result = await cli(['generate', ...args, '--config', ws.configPath], ws.root, live(changed));
    expect(result.code).toBe(2);
    expect(errorLine(result)?.[1]).toBe('CODEGEN_OWNERSHIP_CONFLICT');
    expect(await readFile(file, 'utf8')).toBe('edited locally\n');
  }, 120_000);

  it('refuses a user file at a generated path when the ownership manifest is gone', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()));
    for (const file of await listFiles(ws.output)) await rm(path.join(ws.output, file), { force: true });
    await rm(path.join(ws.output, '.manifest.json'), { force: true });
    await writeUser(path.join(ws.output, 'entities', 'account.ts'), 'user owned\n');
    const before = await snapshotTree(ws.output);
    const args = mode === 'full' ? [] : ['--entity', 'account'];
    const result = await cli(['generate', ...args, '--config', ws.configPath], ws.root, live(syntheticTenant()));
    expect(result.code).toBe(2);
    expect(errorLine(result)?.[1]).toMatch(/^CODEGEN_(OWNERSHIP_CONFLICT|RECOVERY_REQUIRED|MANIFEST_INVALID)$/);
    expect(await snapshotTree(ws.output)).toEqual(before);
  }, 120_000);
});
