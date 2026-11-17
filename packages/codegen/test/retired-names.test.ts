import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cli, makeWorkspace, snapshotTree, ORG, type Workspace } from './helpers.js';
import { bearerAuth, syntheticTenant, tenantTransport, type Tenant, type WireEntity } from './fixtures/tenant.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });
const workspace = async (entities: string[]) => { const made = await makeWorkspace({ entities }); workspaces.push(made); return made; };
const live = (tenant: Tenant) => ({ metadataSource: async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(tenant)) });
const errorLine = (result: { err: string }) => /^error (CODEGEN_[A-Z_]+) \((\w+)\)/m.exec(result.err);

/** A custom table in the `new` publisher, so the default prefix strip applies: new_Widget exports Widget. */
const custom = (logicalName: string, schemaName: string): WireEntity => ({
  logicalName, entitySetName: `${logicalName}s`, primaryId: `${logicalName}id`, schemaName, custom: true,
  attributes: [{ name: 'new_name', type: 'String', maxLength: 50 }],
});
const tenantWith = (...entities: WireEntity[]): Tenant => ({ ...syntheticTenant(), publishers: ['new'], entities: [...syntheticTenant().entities, ...entities] });

/** The descriptor constant the generated entity file exports (the first export is the descriptor). */
const descriptorOf = async (ws: Workspace, logicalName: string) => /export const (\w+)\b/.exec(await readFile(path.join(ws.output, 'entities', `${logicalName}.ts`), 'utf8'))![1];
const reservations = async (ws: Workspace) => JSON.parse(await readFile(path.join(ws.state, 'generation.json'), 'utf8')).reservations as { name: string; owner: string }[];
async function setEntities(ws: Workspace, entities: string[]) {
  const config = JSON.parse(await readFile(ws.configPath, 'utf8'));
  await writeFile(ws.configPath, JSON.stringify({ ...config, entities }, null, 2));
}

describe('retired export names (CG-29, CG-30)', () => {
  // Per-test timeout for this test only. CI (Windows) failed it at the 5000 ms default and logged 4923 ms on a
  // passing run. Isolated local run: 913 ms; five consecutive local runs with the four-worker pool did not
  // exceed 2100 ms. 20000 ms is at least 3x the worst observed CI duration (3 x 5000 = 15000 ms). All assertions kept.
  it('keeps a renamed or removed name reserved for its owner; a different component escalates; the owner may reclaim it', async () => {
    const ws = await workspace(['account', 'new_widget']);
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(tenantWith(custom('new_widget', 'new_Widget'))))).code).toBe(0);
    expect(await descriptorOf(ws, 'new_widget')).toBe('Widget');

    // The table leaves the configuration; its name must stay reserved.
    await setEntities(ws, ['account', 'new_other']);
    const removed = await cli(['generate', '--config', ws.configPath], ws.root, live(tenantWith(custom('new_other', 'new_Widget'))));
    expect(removed.code).toBe(0);
    expect(await descriptorOf(ws, 'new_other')).toBe('Widget_new_other');
    expect(await reservations(ws)).toContainEqual({ name: 'Widget', owner: 'entity:new_widget' });

    // The original table returns with the same name: it reclaims Widget and the other table no longer exists.
    await setEntities(ws, ['account', 'new_widget']);
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(tenantWith(custom('new_widget', 'new_Widget'))))).code).toBe(0);
    expect(await descriptorOf(ws, 'new_widget')).toBe('Widget');
  }, 20_000);

  it('a targeted regeneration of a renamed table keeps its previous name reserved', async () => {
    const ws = await workspace(['account', 'new_widget']);
    await cli(['generate', '--config', ws.configPath], ws.root, live(tenantWith(custom('new_widget', 'new_Widget'))));
    const renamed = await cli(['generate', '--entity', 'new_widget', '--config', ws.configPath], ws.root, live(tenantWith(custom('new_widget', 'new_Gadget'))));
    expect(renamed.code).toBe(0);
    expect(await descriptorOf(ws, 'new_widget')).toBe('Gadget');
    expect(await reservations(ws)).toContainEqual({ name: 'Widget', owner: 'entity:new_widget' });
    expect(await reservations(ws)).toContainEqual({ name: 'Gadget', owner: 'entity:new_widget' });
  });

  it('refuses malformed reservations in generation.json without writing anything', async () => {
    const ws = await workspace(['account', 'new_widget']);
    await cli(['generate', '--config', ws.configPath], ws.root, live(tenantWith(custom('new_widget', 'new_Widget'))));
    await writeFile(path.join(ws.state, 'generation.json'), JSON.stringify({ generationFingerprint: 'x', generationVersion: 1, reservations: [{ name: 'Bad Name', owner: 'entity:x' }] }));
    const before = await snapshotTree(ws.output);
    const result = await cli(['generate', '--config', ws.configPath], ws.root, live(tenantWith(custom('new_widget', 'new_Gadget'))));
    expect(result.code).toBe(2);
    expect(errorLine(result)?.[1]).toBe('CODEGEN_STATE_INVALID');
    expect(await snapshotTree(ws.output)).toEqual(before);
  });
});
