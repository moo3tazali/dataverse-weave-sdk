import { readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compare, observe, JOURNAL_NAME } from '../src/diff/compare.js';
import { GENERATION_NAME, MANIFEST_NAME, type DesiredState } from '../src/emit/plan.js';
import { isCodegenError } from '../src/errors.js';
import { resolveRoots, type Roots } from '../src/fs/safety.js';
import { applyGeneration, SimulatedCrash } from '../src/ownership/apply.js';
import { desiredFor, linkDirectory, listFiles, makeWorkspace, memoized, snapshotTree, type Workspace } from './helpers.js';
import { syntheticTenant } from './fixtures/tenant.js';

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });

// Constant for this file, so each is built once (see `memoized`).
const original = memoized(() => desiredFor(syntheticTenant(), ['account', 'contact']));
const changed = memoized(async (): Promise<DesiredState> => {
  const tenant = syntheticTenant();
  tenant.entities[0]!.attributes.push({ name: 'new_added', type: 'String', maxLength: 5 });
  return desiredFor(tenant, ['account', 'contact']);
});
async function seeded() {
  const ws = await makeWorkspace();
  workspaces.push(ws);
  const roots = await resolveRoots(ws.root, ws.output, ws.state);
  const first = await original();
  await applyGeneration(roots, first);
  return { ws, roots, first, second: await changed() };
}
async function crashAt(roots: Roots, desired: DesiredState, point: string): Promise<void> {
  const fault = (name: string) => { if (name === point) throw new SimulatedCrash(point); };
  await expect(applyGeneration(roots, desired, { fault })).rejects.toBeInstanceOf(SimulatedCrash);
}
const blockerCodes = async (roots: Roots, desired: DesiredState) => compare(desired, await observe(roots, desired)).blockers.map((blocker) => blocker.code);
async function codeOf(promise: Promise<unknown>): Promise<string> {
  try { await promise; } catch (error) { if (isCodegenError(error)) return error.code; throw error; }
  return 'NO_ERROR';
}

const CRASH_POINTS = ['after-stage', 'after-source-replace:0', 'after-source-replace:1', 'after-prune', 'after-state-replace:generation.json', 'after-state-replace:schema.snapshot.json', 'before-manifest', 'after-manifest'];

describe('interrupted generation', () => {
  it.each(CRASH_POINTS)('a crash at %s leaves evidence that blocks check, diff, generate and dry-run', async (point) => {
    const { roots, second } = await seeded();
    await crashAt(roots, second, point);
    const codes = await blockerCodes(roots, second);
    expect(codes).toContain('CODEGEN_BUSY');
    expect(codes).toContain('CODEGEN_RECOVERY_REQUIRED');
    expect(await codeOf(applyGeneration(roots, second))).toBe('CODEGEN_BUSY');
  });

  it.each(CRASH_POINTS)('a crash at %s never deletes user files or files outside the manifest', async (point) => {
    const { ws, roots, second } = await seeded();
    const mine = path.join(roots.output, 'mine.md');
    const sentinel = path.join(ws.root, 'outside.ts');
    await writeFile(mine, 'keep');
    await writeFile(sentinel, 'keep');
    await crashAt(roots, second, point);
    expect(await readFile(mine, 'utf8')).toBe('keep');
    expect(await readFile(sentinel, 'utf8')).toBe('keep');
  });

  it.each(CRASH_POINTS)('after a crash at %s and manual cleanup of lock, journal and temps, a partial result is never silently adopted', async (point) => {
    const { roots, second } = await seeded();
    await crashAt(roots, second, point);
    await rm(path.join(roots.output, '.codegen.lock'));
    await rm(path.join(roots.state, '.codegen.lock'));
    await unlink(path.join(roots.state, JOURNAL_NAME));
    for (const directory of [roots.output, path.join(roots.output, 'entities'), roots.state]) {
      for (const name of await listFiles(directory)) if (name.endsWith('.dwtmp')) await unlink(path.join(directory, name));
    }
    const comparison = compare(second, await observe(roots, second));
    expect(comparison.blockers.map((blocker) => blocker.code).every((code) => code === 'CODEGEN_RECOVERY_REQUIRED')).toBe(true);
    if (point === 'after-manifest') {
      expect(comparison.blockers).toEqual([]);
      expect(comparison.changes).toEqual([]);
      expect(await codeOf(applyGeneration(roots, second))).toBe('NO_ERROR');
      return;
    }
    if (point === 'after-stage' || point === 'after-source-replace:0') {
      // Every on-disk owned file still equals either its owned (old) bytes or exactly the desired bytes, so a rerun is a safe, convergent resume.
      expect(comparison.conflicts).toEqual([]);
      expect(await codeOf(applyGeneration(roots, second))).toBe('NO_ERROR');
      expect(compare(second, await observe(roots, second)).changes).toEqual([]);
      return;
    }
    // Mixed on-disk state: either a fingerprint blocker or a conflict (owned file matching neither old nor new content) — never a clean apply.
    expect(comparison.blockers.length + comparison.conflicts.length).toBeGreaterThan(0);
    expect(await codeOf(applyGeneration(roots, second))).toMatch(/^CODEGEN_(RECOVERY_REQUIRED|OWNERSHIP_CONFLICT)$/);
  });

  it('a crash before any replacement leaves the previous generation fully intact', async () => {
    const { roots, first, second } = await seeded();
    const before = { output: await snapshotTree(roots.output), state: await snapshotTree(roots.state) };
    await crashAt(roots, second, 'after-stage');
    for (const [name, content] of Object.entries(before.output)) expect(await readFile(path.join(roots.output, name), 'utf8')).toBe(content);
    const comparison = compare(first, await observe(roots, first));
    expect(comparison.conflicts).toEqual([]);
  });

  it('removes staging and the journal when the run fails before any replacement', async () => {
    const { roots, second } = await seeded();
    await unlink(path.join(roots.output, 'client.ts'));
    await writeFile(path.join(roots.output, 'client.ts'), '// edited\n');
    expect(await codeOf(applyGeneration(roots, second))).toBe('CODEGEN_OWNERSHIP_CONFLICT');
    expect(await listFiles(roots.state)).not.toContain(JOURNAL_NAME);
    expect((await listFiles(roots.output)).filter((name) => name.endsWith('.dwtmp') || name === '.codegen.lock')).toEqual([]);
  });
});

describe('fingerprint consistency', () => {
  it('flags a new manifest paired with old state', async () => {
    const { roots, second } = await seeded();
    await applyGeneration(roots, second);
    const generation = path.join(roots.state, GENERATION_NAME);
    await writeFile(generation, JSON.stringify({ generationFingerprint: `sha256:${'a'.repeat(64)}`, generationVersion: 1 }));
    expect(await blockerCodes(roots, second)).toContain('CODEGEN_RECOVERY_REQUIRED');
  });

  it('flags new source paired with an old manifest', async () => {
    const { roots, first, second } = await seeded();
    await applyGeneration(roots, second);
    await writeFile(path.join(roots.output, MANIFEST_NAME), (await observe(roots, first)).manifestText ?? '', 'utf8').catch(() => undefined);
    const stale = JSON.parse(await readFile(path.join(roots.output, MANIFEST_NAME), 'utf8'));
    stale.generationFingerprint = first.generationFingerprint;
    await writeFile(path.join(roots.output, MANIFEST_NAME), JSON.stringify(stale));
    expect(await blockerCodes(roots, second)).toContain('CODEGEN_RECOVERY_REQUIRED');
  });

  it('flags an unreadable generation.json', async () => {
    const { roots, first } = await seeded();
    await writeFile(path.join(roots.state, GENERATION_NAME), 'garbage');
    expect(await blockerCodes(roots, first)).toContain('CODEGEN_RECOVERY_REQUIRED');
  });

  it('flags a schema.ts whose embedded fingerprint differs from the manifest', async () => {
    const { roots, first } = await seeded();
    const schemaPath = path.join(roots.output, 'schema.ts');
    await writeFile(schemaPath, (await readFile(schemaPath, 'utf8')).replace(/sha256:[0-9a-f]{64}/, `sha256:${'b'.repeat(64)}`));
    expect(await blockerCodes(roots, first)).toContain('CODEGEN_RECOVERY_REQUIRED');
  });

  it('flags staging residue left by a killed process', async () => {
    const { roots, first } = await seeded();
    await writeFile(path.join(roots.output, '.client.ts.deadbeef.dwtmp'), 'partial');
    expect(await blockerCodes(roots, first)).toContain('CODEGEN_RECOVERY_REQUIRED');
    expect(await codeOf(applyGeneration(roots, first))).toBe('CODEGEN_RECOVERY_REQUIRED');
  });

  it('does not adopt a foreign journal as its own', async () => {
    const { roots, first } = await seeded();
    await writeFile(path.join(roots.state, JOURNAL_NAME), JSON.stringify({ token: 'someone-else' }));
    expect(await codeOf(applyGeneration(roots, first))).toBe('CODEGEN_RECOVERY_REQUIRED');
    expect(await readFile(path.join(roots.state, JOURNAL_NAME), 'utf8')).toContain('someone-else');
  });
});

describe('win32 transient rename contention handling', () => {
  const errno = (code: string, message: string) => Object.assign(new Error(message), { code });
  const instantSleep = () => Promise.resolve();

  it.each(['EPERM', 'EBUSY'] as const)('retries bounded transient win32 %s contention across source, state, and manifest replacements', async (code) => {
    const { roots, second } = await seeded();
    const attempts = new Map<string, number>();
    const sleeps: number[] = [];
    const flakyRename: typeof rename = async (temp, dest) => {
      const name = path.basename(String(dest));
      const count = (attempts.get(name) ?? 0) + 1;
      attempts.set(name, count);
      if ((name === 'schema.ts' || name === GENERATION_NAME || name === MANIFEST_NAME) && count <= 2) {
        throw errno(code, `${code}: transient lock on ${name}`);
      }
      await rename(temp, dest);
    };

    await applyGeneration(roots, second, { rename: flakyRename, sleep: async (ms) => { sleeps.push(ms); }, platform: 'win32' });
    expect(attempts.get('schema.ts')).toBe(3);
    expect(attempts.get(GENERATION_NAME)).toBe(3);
    expect(attempts.get(MANIFEST_NAME)).toBe(3);
    expect(sleeps).toEqual([15, 30, 15, 30, 15, 30]);
    expect(await listFiles(roots.state)).not.toContain(JOURNAL_NAME);
    expect(compare(second, await observe(roots, second)).changes).toEqual([]);
  });

  it('propagates persistent win32 EPERM after bounded retries and retains journal for recovery', async () => {
    const { roots, second } = await seeded();
    const sleeps: number[] = [];
    let calls = 0;
    const stuckRename: typeof rename = async (temp, dest) => {
      if (path.basename(String(dest)) === GENERATION_NAME) {
        calls += 1;
        throw errno('EPERM', 'EPERM: persistent handle lock');
      }
      await rename(temp, dest);
    };

    await expect(applyGeneration(roots, second, { rename: stuckRename, sleep: async (ms) => { sleeps.push(ms); }, platform: 'win32' })).rejects.toMatchObject({ code: 'EPERM' });
    expect(calls).toBe(6);
    expect(sleeps).toEqual([15, 30, 60, 120, 200]);
    expect(await listFiles(roots.state)).toContain(JOURNAL_NAME);
    expect(await codeOf(applyGeneration(roots, second))).toBe('CODEGEN_RECOVERY_REQUIRED');
  });

  it.each([
    ['EACCES', 'win32'],
    ['EPERM', 'linux'],
  ] as const)('does not retry %s on %s', async (code, platform) => {
    const { roots, second } = await seeded();
    const sleeps: number[] = [];
    let calls = 0;
    const failingRename: typeof rename = async (temp, dest) => {
      if (path.basename(String(dest)) === GENERATION_NAME) {
        calls += 1;
        throw errno(code, `${code}: immediate failure`);
      }
      await rename(temp, dest);
    };

    await expect(applyGeneration(roots, second, { rename: failingRename, sleep: async (ms) => { sleeps.push(ms); }, platform })).rejects.toMatchObject({ code });
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
    expect(await listFiles(roots.state)).toContain(JOURNAL_NAME);
  });

  it('re-verifies ancestry before every retry attempt and refuses a swapped junction', async () => {
    const { roots, second } = await seeded();
    const outside = await makeWorkspace();
    workspaces.push(outside);
    let swapCalls = 0;
    let swapped = false;
    const hijackRename: typeof rename = async (temp, dest) => {
      if (path.dirname(String(dest)).endsWith(`${path.sep}entities`)) {
        swapCalls += 1;
        throw errno('EPERM', 'EPERM: brief hold before swap');
      }
      await rename(temp, dest);
    };
    const swapDuringBackoff = async () => {
      if (swapped) return;
      swapped = true;
      const entitiesDir = path.join(roots.output, 'entities');
      await rm(entitiesDir, { recursive: true, force: true });
      await linkDirectory(outside.root, entitiesDir);
    };

    await expect(applyGeneration(roots, second, { rename: hijackRename, sleep: swapDuringBackoff, platform: 'win32' })).rejects.toMatchObject({ code: 'CODEGEN_PATH_UNSAFE' });
    expect(swapCalls).toBe(1);
  });

  it('completes consecutive repeated generations without transient rename failures', async () => {
    const { roots, first, second } = await seeded();
    for (let round = 0; round < 5; round += 1) {
      await applyGeneration(roots, second, { sleep: instantSleep });
      await applyGeneration(roots, first, { sleep: instantSleep });
    }
    expect(compare(first, await observe(roots, first)).changes).toEqual([]);
  });
});
