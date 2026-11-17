import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compare, observe } from '../src/diff/compare.js';
import { MANIFEST_NAME, type DesiredState } from '../src/emit/plan.js';
import { isCodegenError } from '../src/errors.js';
import { resolveRoots, type Roots } from '../src/fs/safety.js';
import { applyGeneration, SimulatedCrash } from '../src/ownership/apply.js';
import { parseManifest } from '../src/ownership/manifest.js';
import { addExplicitDeny, allowDirectoryWrites, denyDirectoryWrites, DenyRefusedError, deniedMasks, descriptorsMatch, desiredFor, directoryPermissions, fileSymlinksAvailable, listFiles, makeWorkspace, memoized, normalizeAutoInherited, snapshotTree, type Workspace } from './helpers.js';
import { syntheticTenant } from './fixtures/tenant.js';

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });
async function setup() {
  const ws = await makeWorkspace();
  workspaces.push(ws);
  const roots = await resolveRoots(ws.root, ws.output, ws.state);
  return { ws, roots };
}
// Constant for this file, so each is built once (see `memoized`).
const both = memoized(() => desiredFor(syntheticTenant(), ['account', 'contact']));
const accountOnly = memoized(() => desiredFor(syntheticTenant(), ['account']));
const inspect = async (roots: Roots, desired: DesiredState) => compare(desired, await observe(roots, desired));
async function codeOf(promise: Promise<unknown>): Promise<string> {
  try { await promise; } catch (error) { if (isCodegenError(error)) return error.code; throw error; }
  return 'NO_ERROR';
}

describe('ownership: fresh and idempotent generation', () => {
  it('creates source, state and the manifest into empty roots, then reports no drift', async () => {
    const { roots } = await setup();
    const desired = await both();
    const before = await inspect(roots, desired);
    expect(before.changes.every((change) => change.action === 'create')).toBe(true);
    await applyGeneration(roots, desired);
    const after = await inspect(roots, desired);
    expect(after.changes).toEqual([]);
    expect(after.conflicts).toEqual([]);
    expect(after.blockers).toEqual([]);
    expect(await listFiles(roots.output)).toContain(MANIFEST_NAME);
    expect(await listFiles(roots.output)).not.toContain('.codegen.lock');
    expect(await listFiles(roots.state)).toEqual(['generation.json', 'schema.snapshot.json']);
  });

  it('records exactly the written files, with hashes, in the manifest', async () => {
    const { roots } = await setup();
    const desired = await both();
    await applyGeneration(roots, desired);
    const manifest = parseManifest(await readFile(path.join(roots.output, MANIFEST_NAME), 'utf8'));
    expect(manifest.files.map((entry) => entry.path)).toEqual([...desired.files.keys()].sort());
    expect(manifest.stateFiles.map((entry) => entry.path)).toEqual(['generation.json', 'schema.snapshot.json']);
    expect(manifest.generationFingerprint).toBe(desired.generationFingerprint);
  });

  it('a second generate is a byte-identical no-op', async () => {
    const { roots } = await setup();
    const desired = await both();
    await applyGeneration(roots, desired);
    const first = { output: await snapshotTree(roots.output), state: await snapshotTree(roots.state) };
    await applyGeneration(roots, await both());
    expect({ output: await snapshotTree(roots.output), state: await snapshotTree(roots.state) }).toEqual(first);
  });
});

describe('ownership: collisions and edits', () => {
  it('never overwrites an unowned file, even one at a generated path', async () => {
    const { roots } = await setup();
    await mkdir(roots.output, { recursive: true });
    await writeFile(path.join(roots.output, 'client.ts'), '// mine\n');
    const desired = await both();
    expect((await inspect(roots, desired)).conflicts).toEqual([{ kind: 'unowned-collision', area: 'source', path: 'client.ts' }]);
    expect(await codeOf(applyGeneration(roots, desired))).toBe('CODEGEN_OWNERSHIP_CONFLICT');
    expect(await readFile(path.join(roots.output, 'client.ts'), 'utf8')).toBe('// mine\n');
    expect(await listFiles(roots.output)).toEqual(['client.ts']);
    expect(await listFiles(roots.state)).toEqual([]);
  });

  it('leaves unrelated user files alone and never claims them', async () => {
    const { roots } = await setup();
    await mkdir(roots.output, { recursive: true });
    await writeFile(path.join(roots.output, 'notes.md'), 'keep');
    await applyGeneration(roots, await both());
    expect(await readFile(path.join(roots.output, 'notes.md'), 'utf8')).toBe('keep');
    expect(parseManifest(await readFile(path.join(roots.output, MANIFEST_NAME), 'utf8')).files.some((entry) => entry.path === 'notes.md')).toBe(false);
  });

  it('fails when an owned file was edited locally and changes nothing', async () => {
    const { roots } = await setup();
    await applyGeneration(roots, await both());
    const file = path.join(roots.output, 'entities', 'account.ts');
    await writeFile(file, '// local edit\n');
    const tenant = syntheticTenant();
    tenant.entities[0]!.attributes.push({ name: 'new_added', type: 'String', maxLength: 5 });
    const desired = await desiredFor(tenant, ['account', 'contact']);
    const before = await snapshotTree(roots.output);
    expect(await codeOf(applyGeneration(roots, desired))).toBe('CODEGEN_OWNERSHIP_CONFLICT');
    expect(await snapshotTree(roots.output)).toEqual(before);
  });

  it('treats a locally edited owned file as a conflict even when nothing upstream changed', async () => {
    const { roots } = await setup();
    const desired = await both();
    await applyGeneration(roots, desired);
    await writeFile(path.join(roots.output, 'index.ts'), '// edited\n');
    const comparison = await inspect(roots, desired);
    expect(comparison.conflicts).toEqual([{ kind: 'modified-owned', area: 'source', path: 'index.ts' }]);
  });

  it('updates an owned, unmodified file in place', async () => {
    const { roots } = await setup();
    await applyGeneration(roots, await both());
    const tenant = syntheticTenant();
    tenant.entities[0]!.attributes.push({ name: 'new_added', type: 'String', maxLength: 5 });
    const desired = await desiredFor(tenant, ['account', 'contact']);
    await applyGeneration(roots, desired);
    expect(await readFile(path.join(roots.output, 'entities', 'account.ts'), 'utf8')).toContain('new_added');
    expect((await inspect(roots, desired)).changes).toEqual([]);
  });

  it('refuses when a generated path is a directory, a link or another special entry', async () => {
    const { roots } = await setup();
    await mkdir(path.join(roots.output, 'client.ts'), { recursive: true });
    expect(await codeOf(applyGeneration(roots, await both()))).toBe('CODEGEN_OWNERSHIP_CONFLICT');
    await rm(path.join(roots.output, 'client.ts'), { recursive: true });
  });

  // A file symlink needs a privilege on Windows; skipped only where the platform cannot create the entry (see helpers).
  it.skipIf(!fileSymlinksAvailable)('refuses to write through a symlinked generated file', async () => {
    const { ws, roots } = await setup();
    await mkdir(roots.output, { recursive: true });
    const outside = path.join(ws.root, 'outside.txt');
    await writeFile(outside, 'outside');
    await symlink(outside, path.join(roots.output, 'client.ts'));
    expect(await codeOf(applyGeneration(roots, await both()))).toBe('CODEGEN_OWNERSHIP_CONFLICT');
    expect(await readFile(outside, 'utf8')).toBe('outside');
  });
});

describe('ownership: manifest trust', () => {
  it('grants no ownership from a missing manifest even when files match byte for byte', async () => {
    const { roots } = await setup();
    const desired = await both();
    await applyGeneration(roots, desired);
    await rm(path.join(roots.output, MANIFEST_NAME));
    expect(await codeOf(applyGeneration(roots, desired))).toBe('CODEGEN_OWNERSHIP_CONFLICT');
  });

  it('treats a corrupt manifest as no ownership and reports it distinctly', async () => {
    const { roots } = await setup();
    const desired = await both();
    await applyGeneration(roots, desired);
    await writeFile(path.join(roots.output, MANIFEST_NAME), '{ not json');
    const comparison = await inspect(roots, desired);
    expect(comparison.blockers.map((blocker) => blocker.code)).toContain('CODEGEN_MANIFEST_INVALID');
    expect(comparison.changes).toEqual([]);
    expect(await codeOf(applyGeneration(roots, desired))).toBe('CODEGEN_MANIFEST_INVALID');
  });

  const hostileManifests: [string, (manifest: Record<string, any>) => void][] = [
    ['absolute path', (m) => { m.files[0].path = '/etc/passwd'; }],
    ['traversal', (m) => { m.files[0].path = '../outside.ts'; }],
    ['backslash', (m) => { m.files[0].path = 'a\\b.ts'; }],
    ['drive path', (m) => { m.files[0].path = 'C:/x.ts'; }],
    ['hidden segment', (m) => { m.files[0].path = '.git/config'; }],
    ['duplicate entry', (m) => { m.files.push({ ...m.files[0] }); }],
    ['case-colliding entry', (m) => { m.files.push({ path: m.files[0].path.toUpperCase(), sha256: m.files[0].sha256 }); }],
    ['unsorted entries', (m) => { m.files.reverse(); }],
    ['bad hash', (m) => { m.files[0].sha256 = 'zz'; }],
    ['unknown field', (m) => { m.extra = true; }],
    ['unknown state file', (m) => { m.stateFiles[0].path = 'elsewhere.json'; }],
    ['manifest self-reference', (m) => { m.files[0].path = '.manifest.json'; }],
    ['wrong version', (m) => { m.manifestVersion = 99; }],
    ['bad fingerprint', (m) => { m.generationFingerprint = 'sha256:short'; }],
  ];
  it.each(hostileManifests)('rejects a manifest with %s and deletes or reads nothing outside the roots', async (_name, mutate) => {
    const { ws, roots } = await setup();
    const desired = await both();
    await applyGeneration(roots, desired);
    const manifestPath = path.join(roots.output, MANIFEST_NAME);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    mutate(manifest);
    await writeFile(manifestPath, JSON.stringify(manifest));
    const sentinel = path.join(ws.root, 'outside.ts');
    await writeFile(sentinel, 'sentinel');
    const before = await snapshotTree(roots.output);
    expect(await codeOf(applyGeneration(roots, desired))).toBe('CODEGEN_MANIFEST_INVALID');
    expect(await readFile(sentinel, 'utf8')).toBe('sentinel');
    const after = await snapshotTree(roots.output);
    expect(after).toEqual({ ...before });
  });
});

describe('ownership: obsolete files', () => {
  it('prunes unchanged owned files that fell out of the selection and keeps unrelated files', async () => {
    const { roots } = await setup();
    await applyGeneration(roots, await both());
    await writeFile(path.join(roots.output, 'mine.md'), 'keep');
    const reduced = await accountOnly();
    await applyGeneration(roots, reduced);
    const files = await listFiles(roots.output);
    expect(files).not.toContain('entities/contact.ts');
    expect(files).toContain('mine.md');
    expect((await inspect(roots, reduced)).changes).toEqual([]);
  });

  it('refuses to delete an obsolete owned file that was edited', async () => {
    const { roots } = await setup();
    await applyGeneration(roots, await both());
    await writeFile(path.join(roots.output, 'entities', 'contact.ts'), '// my changes\n');
    const reduced = await accountOnly();
    expect((await inspect(roots, reduced)).conflicts).toContainEqual({ kind: 'modified-obsolete', area: 'source', path: 'entities/contact.ts' });
    expect(await codeOf(applyGeneration(roots, reduced))).toBe('CODEGEN_OWNERSHIP_CONFLICT');
    expect(await readFile(path.join(roots.output, 'entities', 'contact.ts'), 'utf8')).toBe('// my changes\n');
  });

  it('never prunes a file the manifest does not own', async () => {
    const { roots } = await setup();
    await applyGeneration(roots, await both());
    await writeFile(path.join(roots.output, 'entities', 'stray.ts'), 'stray');
    await applyGeneration(roots, await accountOnly());
    expect(await readFile(path.join(roots.output, 'entities', 'stray.ts'), 'utf8')).toBe('stray');
  });
});

describe('ownership: locking', () => {
  it('fails closed while a lock exists and never clears it automatically', async () => {
    const { roots } = await setup();
    await mkdir(roots.output, { recursive: true });
    await writeFile(path.join(roots.output, '.codegen.lock'), '{}');
    const desired = await both();
    expect(await codeOf(applyGeneration(roots, desired))).toBe('CODEGEN_BUSY');
    expect(await listFiles(roots.output)).toEqual(['.codegen.lock']);
    expect(await listFiles(roots.state)).toEqual([]);
  });

  // The operating system's own failure is simulated through the apply fault hook: the same EACCES-shaped error on every platform,
  // thrown after some temporary files already exist, so the real cleanup path (temps, journal, own lock) is what is proven.
  const accessDenied = () => Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  const changedDesired = memoized(async () => {
    const tenant = syntheticTenant();
    tenant.entities[0]!.attributes.push({ name: 'new_added', type: 'String', maxLength: 5 });
    return desiredFor(tenant, ['account', 'contact']);
  });
  async function everything(roots: Roots) { return { output: await snapshotTree(roots.output), state: await snapshotTree(roots.state) }; }

  it('a write failure while staging leaves owned files, unowned files, state and locks exactly as they were', async () => {
    const { roots } = await setup();
    await applyGeneration(roots, await both());
    await writeFile(path.join(roots.output, 'notes.md'), 'user file');
    const before = await everything(roots);
    let staged = 0;
    const failed = applyGeneration(roots, await changedDesired(), { fault: (point) => { if (point.startsWith('before-stage:') && (staged += 1) === 2) throw accessDenied(); } });
    await expect(failed).rejects.toMatchObject({ code: 'EACCES' });
    expect(staged).toBe(2);
    expect(await everything(roots)).toEqual(before);
    expect(await listFiles(roots.output)).not.toContain('.codegen.lock');
    expect(await listFiles(roots.state)).not.toContain('.codegen.lock');
    expect([...(await listFiles(roots.output)), ...(await listFiles(roots.state))].filter((name) => name.endsWith('.dwtmp'))).toEqual([]);
    // Nothing was lost: the same generation succeeds on retry.
    await applyGeneration(roots, await changedDesired());
    expect(await inspect(roots, await changedDesired()).then((result) => result.changes)).toEqual([]);
  });

  it('a failure after replacement began keeps the journal, removes temps and locks, and demands recovery', async () => {
    const { roots } = await setup();
    await applyGeneration(roots, await both());
    const failed = applyGeneration(roots, await changedDesired(), { fault: (point) => { if (point === 'after-source-replace:0') throw accessDenied(); } });
    await expect(failed).rejects.toMatchObject({ code: 'EACCES' });
    expect(await listFiles(roots.output)).not.toContain('.codegen.lock');
    expect([...(await listFiles(roots.output)), ...(await listFiles(roots.state))].filter((name) => name.endsWith('.dwtmp'))).toEqual([]);
    expect(await listFiles(roots.state)).toContain('.generation.pending.json');
    expect(await codeOf(applyGeneration(roots, await changedDesired()))).toBe('CODEGEN_RECOVERY_REQUIRED');
  });

  it('a simulated crash, unlike an error, leaves its lock and temps behind', async () => {
    const { roots } = await setup();
    await applyGeneration(roots, await both());
    await expect(applyGeneration(roots, await changedDesired(), { fault: (point) => { if (point === 'after-stage') throw new SimulatedCrash(point); } })).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await listFiles(roots.output)).toContain('.codegen.lock');
    expect(await codeOf(applyGeneration(roots, await changedDesired()))).toBe('CODEGEN_BUSY');
  });

  // The real file-system check. It runs on every platform with no skip: the denial is applied with the real ACL (Windows) or mode
  // (POSIX), then proven by a plain write that must fail with an access error before the generation is judged. If the denial is not
  // enforced (for example, root on POSIX ignores modes), this test fails loudly rather than passing without evidence.
  // Per-test timeout for this test only. It starts PowerShell four times for a real deny and exact restore. Measured:
  // 1.9 s isolated, 3.5 s in the full suite with one worker on a 2-CPU runner, 5.0 s with two workers. 15 s is about
  // four times the one-worker figure. The assertions are unchanged.
  it('a real read-only directory fails the write and still cleans up', async () => {
    const { roots } = await setup();
    await applyGeneration(roots, await both());
    const before = await everything(roots);
    const sourceDirectory = path.join(roots.output, 'entities');
    await denyDirectoryWrites(sourceDirectory);
    try {
      const denial = await writeFile(path.join(sourceDirectory, 'denial-probe'), 'x', { flag: 'wx' }).then(
        () => 'WRITE_SUCCEEDED',
        (error: { code?: string }) => error.code ?? 'UNKNOWN',
      );
      expect(denial, 'the directory denial must be enforced by the operating system before the generation is judged').toMatch(/^(EACCES|EPERM)$/);
      await expect(applyGeneration(roots, await changedDesired())).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/) });
    } finally { await allowDirectoryWrites(sourceDirectory); }
    expect(await everything(roots)).toEqual(before);
    expect(await listFiles(roots.output)).not.toContain('.codegen.lock');
  }, 15_000);
});

/** Windows descriptors compare with `descriptorsMatch` (the auto-inherited flag only is normalized); elsewhere the modes compare exactly. */
const samePermissions = (actual: string, expected: string): boolean =>
  process.platform === 'win32' ? descriptorsMatch(actual, expected) : actual === expected;

// The test may only undo its own denial: the directory's permissions text (the saved security descriptor on Windows, which holds
// every ACE; the mode elsewhere) must be identical after the restore, whatever it was before.
describe('ownership: test-owned directory permissions are restored exactly', () => {
  // The "before" text is the snapshot that the deny itself takes, in the same PowerShell start and immediately before the deny rule.
  it.each([
    ['the default permissions', {}],
    ['an explicit permission the denial must leave alone', { explicitAllow: true }],
  ])('a directory with %s returns to the exact text it had before the denial', async (_label, options) => {
    const { ws } = await setup();
    const before = await denyDirectoryWrites(ws.root, options);
    const after = await allowDirectoryWrites(ws.root);
    expect(samePermissions(after, before)).toBe(true);
  });

  // The denial must block only creating entries. After it, the directory must still be listable and its ACL readable, and the deny
  // must hold exactly add-file and add-subfolder (mask 0x6 on Windows, no read, list, read-control, synchronize or delete right).
  it('after the denial the directory is still listable and its ACL readable, and the deny is exactly add-file and add-subfolder', async () => {
    const { ws } = await setup();
    await writeFile(path.join(ws.root, 'entry'), 'x');
    const before = await denyDirectoryWrites(ws.root);
    let after = '';
    try {
      expect(await readdir(ws.root)).toContain('entry');
      if (process.platform === 'win32') expect(deniedMasks(ws.root)).toEqual([0x6]);
    } finally { after = await allowDirectoryWrites(ws.root); }
    expect(samePermissions(after, before)).toBe(true);
    expect(await readdir(ws.root)).toContain('entry');
  });

  it('refuses to restore a directory this test never denied, and changes nothing', async () => {
    const { ws } = await setup();
    const before = await directoryPermissions(ws.root);
    await expect(allowDirectoryWrites(ws.root)).rejects.toThrow('was not denied');
    expect(await directoryPermissions(ws.root)).toBe(before);
  });

  // One test on every OS, with no platform skip. Windows: icacls cannot remove one deny without removing every deny for the principal,
  // so a directory with a deny ACE is refused before anything changes. POSIX: there is no deny ACE; the same helpers
  // restore the exact non-default mode 0o750, and a second denial is refused without changing the mode.
  it('refuses to deny a directory the helper cannot restore exactly, and changes nothing', async () => {
    const { ws } = await setup();
    if (process.platform === 'win32') {
      addExplicitDeny(ws.root);
      // The refusal carries the snapshot read in its own start, so the only other read is the after-state: two starts in all.
      const refusal = await denyDirectoryWrites(ws.root).then(() => undefined, (error: unknown) => error);
      expect(refusal).toBeInstanceOf(DenyRefusedError);
      expect((refusal as Error).message).toContain('already has a deny ACE');
      expect(samePermissions(await directoryPermissions(ws.root), (refusal as DenyRefusedError).snapshot)).toBe(true);
      return;
    }
    await chmod(ws.root, 0o750);
    expect(await directoryPermissions(ws.root)).toBe('0o750');
    await denyDirectoryWrites(ws.root);
    try {
      expect(await directoryPermissions(ws.root)).toBe('0o500');
      await expect(denyDirectoryWrites(ws.root)).rejects.toThrow('already denied');
      expect(await directoryPermissions(ws.root)).toBe('0o500');
    } finally { await allowDirectoryWrites(ws.root); }
    expect(await directoryPermissions(ws.root)).toBe('0o750');
  });

  // Reproduces the windows-latest failure: a parent pwsh 7 exports its PSModulePath, which made Windows PowerShell 5.1 load pwsh 7's
  // modules and fail to autoload Get-Acl. The helper removes the variable from the child environment, so the same denial and restore
  // must succeed with a pwsh-7-style value present. Runs on every OS; POSIX exercises the same API without PowerShell.
  it('denies and restores exactly with a pwsh-7-style PSModulePath in the environment', async () => {
    const { ws } = await setup();
    await writeFile(path.join(ws.root, 'entry'), 'x');
    let before = '';
    const savedModulePath = process.env.PSModulePath;
    process.env.PSModulePath = 'C:\\Program Files\\PowerShell\\7\\Modules;C:\\Program Files\\WindowsPowerShell\\Modules';
    let after = '';
    try {
      before = await denyDirectoryWrites(ws.root);
      try {
        expect(await readdir(ws.root)).toContain('entry');
      } finally { after = await allowDirectoryWrites(ws.root); }
    } finally {
      if (savedModulePath === undefined) delete process.env.PSModulePath;
      else process.env.PSModulePath = savedModulePath;
    }
    expect(samePermissions(after, before)).toBe(true);
  });
});

// Pure-string tests of the comparison that `allowDirectoryWrites` uses. They run on every platform and need no PowerShell.
describe('ownership: descriptor comparison normalizes only the auto-inherited flag', () => {
  const saved = 'O:BAG:SYD:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)';

  it('an AI-only difference in the DACL flags passes, in either direction', () => {
    const restoredWithoutAI = 'O:BAG:SYD:(A;ID;FA;;;SY)(A;ID;FA;;;BA)';
    expect(normalizeAutoInherited(saved)).toBe('O:BAG:SYD:(A;ID;FA;;;SY)(A;ID;FA;;;BA)');
    expect(descriptorsMatch(saved, restoredWithoutAI)).toBe(true);
    expect(descriptorsMatch(restoredWithoutAI, saved)).toBe(true);
  });

  it('a protected-flag difference fails, even when AI also differs', () => {
    expect(descriptorsMatch(saved, 'O:BAG:SYD:PAI(A;ID;FA;;;SY)(A;ID;FA;;;BA)')).toBe(false);
    expect(descriptorsMatch('O:BAG:SYD:P(A;ID;FA;;;SY)', 'O:BAG:SYD:(A;ID;FA;;;SY)')).toBe(false);
  });

  it('any ACE difference fails, including a changed right, a removed ACE and a reordered pair', () => {
    expect(descriptorsMatch(saved, 'O:BAG:SYD:AI(A;ID;FR;;;SY)(A;ID;FA;;;BA)')).toBe(false);
    expect(descriptorsMatch(saved, 'O:BAG:SYD:AI(A;ID;FA;;;SY)')).toBe(false);
    expect(descriptorsMatch(saved, 'O:BAG:SYD:AI(A;ID;FA;;;BA)(A;ID;FA;;;SY)')).toBe(false);
  });

  it('an owner difference fails, and so does a group difference', () => {
    expect(descriptorsMatch(saved, 'O:SYG:SYD:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)')).toBe(false);
    expect(descriptorsMatch(saved, 'O:BAG:BAD:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)')).toBe(false);
  });
});
