import { readFile, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JOURNAL_NAME } from '../src/diff/compare.js';
import { SimulatedCrash } from '../src/ownership/apply.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';
import { bearerAuth, syntheticTenant, tenantTransport, type Tenant } from './fixtures/tenant.js';
import { cli, listFiles, makeWorkspace, snapshotTree, ORG, type Workspace } from './helpers.js';

/** CG-32: a targeted generation interrupted at any write point is detected, is never adopted as complete, and recovers once the evidence is cleared. */
const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });

const live = (tenant: Tenant) => ({ metadataSource: async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(tenant)) });
const errorCode = (result: { err: string }) => /^error (CODEGEN_[A-Z_]+) \(/m.exec(result.err)?.[1];
const withoutManifest = (tree: Record<string, string>) => Object.fromEntries(Object.entries(tree).filter(([file]) => file !== '.manifest.json'));

const changed = (): Tenant => {
  const tenant = syntheticTenant();
  tenant.entities.find((entity) => entity.logicalName === 'account')!.attributes.push({ name: 'new_added', type: 'String', maxLength: 5 });
  return tenant;
};

/**
 * Crash points after which the owned set is provably consistent: a rerun after clearing evidence converges by itself.
 * Every other point leaves a mixed set (new source with old state or manifest), which must be refused until the pre-run
 * state is restored, as the refusal message instructs.
 */
const CONSISTENT = new Set(['after-stage', 'after-source-replace:0', 'after-manifest']);
const CRASH_POINTS = ['after-stage', 'after-source-replace:0', 'after-source-replace:1', 'after-prune', 'after-state-replace:generation.json', 'after-state-replace:schema.snapshot.json', 'before-manifest', 'after-manifest'];

/** Remove what a killed process leaves behind: its lock, its journal and any staging residue. */
async function clearEvidence(ws: Workspace) {
  await rm(path.join(ws.output, '.codegen.lock'), { force: true });
  await rm(path.join(ws.state, '.codegen.lock'), { force: true });
  await unlink(path.join(ws.state, JOURNAL_NAME)).catch(() => undefined);
  for (const directory of [ws.output, path.join(ws.output, 'entities'), ws.state]) {
    for (const name of await listFiles(directory)) if (name.endsWith('.dwtmp')) await unlink(path.join(directory, name));
  }
}

/** Put a directory back to the exact bytes it had before the run, as version control would. */
async function restore(directory: string, before: Record<string, string>) {
  for (const name of await listFiles(directory)) if (!(name in before)) await rm(path.join(directory, name), { force: true });
  for (const [name, content] of Object.entries(before)) await writeFile(path.join(directory, name), content, 'utf8');
}

const crash = (point: string) => ({ fault: (name: string) => { if (name === point) throw new SimulatedCrash(point); } });

describe('interrupted targeted generation (CG-32)', () => {
  it.each(CRASH_POINTS)('a targeted crash at %s is detected by check and generate, never reported as success', async (point) => {
    const ws = await makeWorkspace({ entities: ['account', 'contact'] });
    workspaces.push(ws);
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()))).code).toBe(0);

    await expect(cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, { ...live(changed()), ...crash(point) })).rejects.toBeInstanceOf(SimulatedCrash);

    const check = await cli(['check', '--config', ws.configPath], ws.root, live(changed()));
    expect(check.code).not.toBe(0);
    expect(['CODEGEN_BUSY', 'CODEGEN_RECOVERY_REQUIRED']).toContain(errorCode(check));
    const generate = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(changed()));
    expect(generate.code).not.toBe(0);
    expect(['CODEGEN_BUSY', 'CODEGEN_RECOVERY_REQUIRED']).toContain(errorCode(generate));
  }, 120_000);

  it.each(CRASH_POINTS)('after a targeted crash at %s and cleared evidence, the rerun converges or is refused until the pre-run state is restored', async (point) => {
    const ws = await makeWorkspace({ entities: ['account', 'contact'] });
    workspaces.push(ws);
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()))).code).toBe(0);
    const before = { output: await snapshotTree(ws.output), state: await snapshotTree(ws.state) };

    await expect(cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, { ...live(changed()), ...crash(point) })).rejects.toBeInstanceOf(SimulatedCrash);
    await clearEvidence(ws);

    const reference = await makeWorkspace({ entities: ['account', 'contact'] });
    workspaces.push(reference);
    expect((await cli(['generate', '--config', reference.configPath], reference.root, live(changed()))).code).toBe(0);

    if (CONSISTENT.has(point)) {
      expect((await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
    } else {
      // A mixed owned set is never adopted silently: both targeted and full reruns refuse it.
      const refused = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(changed()));
      expect(refused.code).not.toBe(0);
      expect(errorCode(refused)).toBe('CODEGEN_RECOVERY_REQUIRED');
      expect(errorCode(await cli(['generate', '--config', ws.configPath], ws.root, live(changed())))).toBe('CODEGEN_RECOVERY_REQUIRED');
      // Restoring the pre-run bytes, as version control would, makes the targeted rerun succeed.
      await restore(ws.output, before.output);
      await restore(ws.state, before.state);
      expect((await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
    }

    expect(withoutManifest(await snapshotTree(ws.output))).toEqual(withoutManifest(await snapshotTree(reference.output)));
    expect((await cli(['check', '--config', ws.configPath], ws.root, live(changed()))).code).toBe(0);
  }, 120_000);

  it.each(CRASH_POINTS)('a targeted crash at %s never deletes files outside the generated set', async (point) => {
    const ws = await makeWorkspace({ entities: ['account', 'contact'] });
    workspaces.push(ws);
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()))).code).toBe(0);
    const mine = path.join(ws.output, 'mine.md');
    const sentinel = path.join(ws.root, 'outside.ts');
    await writeFile(mine, 'keep');
    await writeFile(sentinel, 'keep');
    await expect(cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, { ...live(changed()), ...crash(point) })).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await readFile(mine, 'utf8')).toBe('keep');
    expect(await readFile(sentinel, 'utf8')).toBe('keep');
  }, 120_000);
});
