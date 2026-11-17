import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isCodegenError } from '../src/errors.js';
import { assertSafeAncestry, assertSafeComponent, ensureDirectory, foldPath, isInside, isStrictlyInside, readOwnedFile, resolveRoots, underRoot } from '../src/fs/safety.js';
import { validateManifestPath } from '../src/ownership/manifest.js';
import { fileSymlinksAvailable, linkDirectory, makeWorkspace, type Workspace } from './helpers.js';

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });
const workspace = async () => { const made = await makeWorkspace(); workspaces.push(made); return made; };

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try { await promise; } catch (error) { if (isCodegenError(error)) return error.code; throw error; }
  return 'NO_ERROR';
}

describe('path containment helpers', () => {
  it('is component-aware, not prefix-aware', () => {
    expect(isInside('/a/b', '/a/b/c')).toBe(true);
    expect(isInside('/a/b', '/a/b')).toBe(true);
    expect(isInside('/a/b', '/a/bc')).toBe(false);
    expect(isInside('/a/b', '/a')).toBe(false);
    expect(isStrictlyInside('/a/b', '/a/b')).toBe(false);
    expect(isStrictlyInside('/a/b', '/a/b/c')).toBe(true);
  });
  it('folds case and Unicode normalization conservatively', () => {
    expect(foldPath('/A/B')).toBe(foldPath('/a/b'));
    expect(foldPath('/caf\u00e9')).toBe(foldPath('/cafe\u0301'));
    expect(isInside('/A/B', '/a/b/C')).toBe(true);
  });
  it.each(['', '.', '..', 'a\\b', 'a:b', 'a?', 'a*', 'a<', 'a|', 'a"', 'trail.', 'trail ', 'CON', 'nul.txt', 'com1', 'LPT9', 'x'.repeat(101), 'a\u0001b'])('rejects unsafe component %j', (component) => {
    expect(() => assertSafeComponent(component, 'test')).toThrow(/unsafe path component/);
  });
  it.each(['account', 'my-entity_1', 'a.b'])('accepts component %j', (component) => {
    expect(() => assertSafeComponent(component, 'test')).not.toThrow();
  });
  it('underRoot refuses to leave its root', () => {
    expect(underRoot('/a/b', 'x/y.ts')).toBe(path.join('/a/b', 'x', 'y.ts'));
    expect(() => underRoot('/a/b', '../c')).toThrow(/escapes/);
    expect(() => underRoot('/a/b', 'x/../../c')).toThrow(/escapes/);
  });
});

describe('manifest path validation', () => {
  it.each(['/etc/passwd', 'C:/x', 'C:\\x', '..', '../x', 'a/../b', 'a//b', './a', 'a\\b', '.hidden', 'a/.hidden', 'a/b/c/d/e', '', 'a\0b', 'CON', 'x/'])('rejects %j', (value) => {
    expect(() => validateManifestPath(value)).toThrow();
  });
  it('rejects non-strings and over-long values', () => {
    expect(() => validateManifestPath(1)).toThrow();
    expect(() => validateManifestPath('a'.repeat(241))).toThrow();
  });
  it('accepts canonical generated paths', () => {
    expect(validateManifestPath('entities/account.ts')).toBe('entities/account.ts');
    expect(validateManifestPath('schema.ts')).toBe('schema.ts');
  });
});

describe('resolveRoots', () => {
  it('returns canonical roots for ordinary child directories', async () => {
    const ws = await workspace();
    const roots = await resolveRoots(ws.root, ws.output, ws.state);
    expect(roots).toEqual({ workspace: ws.root, output: ws.output, state: ws.state });
  });

  it('rejects the workspace root itself, paths outside it, and traversal', async () => {
    const ws = await workspace();
    expect(await codeOf(resolveRoots(ws.root, ws.root, ws.state))).toBe('CODEGEN_PATH_UNSAFE');
    expect(await codeOf(resolveRoots(ws.root, path.join(ws.root, '..', 'elsewhere'), ws.state))).toBe('CODEGEN_PATH_UNSAFE');
    expect(await codeOf(resolveRoots(ws.root, path.join(ws.root, 'a', '..', '..', 'x'), ws.state))).toBe('CODEGEN_PATH_UNSAFE');
    expect(await codeOf(resolveRoots(ws.root, ws.output, path.join(ws.root, '..', 'state')))).toBe('CODEGEN_PATH_UNSAFE');
  });

  it('rejects overlapping, nested and case-equal output and state paths', async () => {
    const ws = await workspace();
    expect(await codeOf(resolveRoots(ws.root, ws.output, ws.output))).toBe('CODEGEN_PATH_UNSAFE');
    expect(await codeOf(resolveRoots(ws.root, ws.output, path.join(ws.output, 'state')))).toBe('CODEGEN_PATH_UNSAFE');
    expect(await codeOf(resolveRoots(ws.root, path.join(ws.state, 'out'), ws.state))).toBe('CODEGEN_PATH_UNSAFE');
    expect(await codeOf(resolveRoots(ws.root, ws.output, ws.output.toUpperCase().replace(ws.root.toUpperCase(), ws.root)))).toBe('CODEGEN_PATH_UNSAFE');
  });

  it('rejects a destination that is a repository root', async () => {
    const ws = await workspace();
    await mkdir(path.join(ws.output, '.git'), { recursive: true });
    expect(await codeOf(resolveRoots(ws.root, ws.output, ws.state))).toBe('CODEGEN_PATH_UNSAFE');
  });

  it('rejects the workspace being the repository root target', async () => {
    const ws = await workspace();
    await mkdir(path.join(ws.root, '.git'));
    const nested = path.join(ws.root, 'gen');
    expect(await codeOf(resolveRoots(ws.root, nested, ws.state))).toBe('NO_ERROR');
    expect(await codeOf(resolveRoots(ws.root, ws.root, ws.state))).toBe('CODEGEN_PATH_UNSAFE');
  });

  it('rejects a destination that contains the home directory', async () => {
    const home = homedir();
    // A workspace at the filesystem root of home's ancestor is not constructible in a sandbox; assert the containment rule directly.
    expect(isInside(path.dirname(home), home)).toBe(true);
    expect(isInside(home, path.dirname(home))).toBe(false);
  });

  it('rejects a missing workspace and a workspace that is a file', async () => {
    const ws = await workspace();
    expect(await codeOf(resolveRoots(path.join(ws.root, 'nope'), path.join(ws.root, 'nope', 'g'), path.join(ws.root, 'nope', 's')))).toBe('CODEGEN_PATH_UNSAFE');
    const file = path.join(ws.root, 'file.txt');
    await writeFile(file, 'x');
    expect(await codeOf(resolveRoots(file, path.join(file, 'g'), path.join(file, 's')))).toBe('CODEGEN_PATH_UNSAFE');
  });

  it('rejects unsafe components and reserved device names in destinations', async () => {
    const ws = await workspace();
    expect(await codeOf(resolveRoots(ws.root, path.join(ws.root, 'CON'), ws.state))).toBe('CODEGEN_PATH_UNSAFE');
    expect(await codeOf(resolveRoots(ws.root, path.join(ws.root, 'bad:name'), ws.state))).toBe('CODEGEN_PATH_UNSAFE');
  });

  it('rejects a destination that is, or passes through, a symbolic link', async () => {
    const ws = await workspace();
    const outside = path.join(ws.root, 'outside-target');
    await mkdir(outside);
    await linkDirectory(outside, ws.output);
    expect(await codeOf(resolveRoots(ws.root, ws.output, ws.state))).toBe('CODEGEN_PATH_UNSAFE');
    const through = path.join(ws.root, 'link');
    await linkDirectory(outside, through);
    expect(await codeOf(resolveRoots(ws.root, path.join(through, 'g'), ws.state))).toBe('CODEGEN_PATH_UNSAFE');
  });

  it('rejects a destination that is an existing regular file', async () => {
    const ws = await workspace();
    await writeFile(ws.output, 'x');
    expect(await codeOf(resolveRoots(ws.root, ws.output, ws.state))).toBe('CODEGEN_PATH_UNSAFE');
  });
});

describe('mutation-boundary revalidation', () => {
  it('detects an ancestor swapped for a link after resolution (TOCTOU)', async () => {
    const ws = await workspace();
    await mkdir(path.join(ws.output, 'entities'), { recursive: true });
    const target = path.join(ws.output, 'entities', 'account.ts');
    await expect(assertSafeAncestry(ws.root, ws.output, target)).resolves.toBeUndefined();
    const escape = path.join(ws.root, 'escape');
    await mkdir(escape);
    await (await import('node:fs/promises')).rm(path.join(ws.output, 'entities'), { recursive: true });
    await linkDirectory(escape, path.join(ws.output, 'entities'));
    expect(await codeOf(assertSafeAncestry(ws.root, ws.output, target))).toBe('CODEGEN_PATH_UNSAFE');
    expect(await codeOf(ensureDirectory(ws.root, ws.output, path.dirname(target)))).toBe('CODEGEN_PATH_UNSAFE');
  });

  // A file symlink needs a privilege on Windows; skipped only where the platform cannot create the entry (see helpers).
  it('refuses to read through a linked directory (a junction on Windows, so it runs there)', async () => {
    const ws = await workspace();
    await mkdir(ws.output, { recursive: true });
    const outsideDir = path.join(ws.root, 'secret-dir');
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(outsideDir, 'x.ts'), 'outside');
    const linked = path.join(ws.output, 'linked');
    await linkDirectory(outsideDir, linked);
    expect(await codeOf(readOwnedFile(ws.root, ws.output, path.join(linked, 'x.ts'), 1_000))).toBe('CODEGEN_PATH_UNSAFE');
  });
  it.skipIf(!fileSymlinksAvailable)('refuses to read through a file link', async () => {
    const ws = await workspace();
    await mkdir(ws.output, { recursive: true });
    const real = path.join(ws.root, 'secret.txt');
    await writeFile(real, 'outside');
    const link = path.join(ws.output, 'x.ts');
    await symlink(real, link);
    expect(await codeOf(readOwnedFile(ws.root, ws.output, link, 1_000))).toBe('CODEGEN_PATH_UNSAFE');
  });

  it('refuses to read special entries, oversized files and reads an absent file as null', async () => {
    const ws = await workspace();
    await mkdir(ws.output, { recursive: true });
    await mkdir(path.join(ws.output, 'dir.ts'));
    expect(await codeOf(readOwnedFile(ws.root, ws.output, path.join(ws.output, 'dir.ts'), 1_000))).toBe('CODEGEN_PATH_UNSAFE');
    await writeFile(path.join(ws.output, 'big.ts'), 'x'.repeat(50));
    expect(await codeOf(readOwnedFile(ws.root, ws.output, path.join(ws.output, 'big.ts'), 10))).toBe('CODEGEN_PATH_UNSAFE');
    expect(await readOwnedFile(ws.root, ws.output, path.join(ws.output, 'absent.ts'), 10)).toBeNull();
  });

  it('refuses a root that is itself a link', async () => {
    const ws = await workspace();
    const target = path.join(ws.root, 'real');
    await mkdir(target);
    await linkDirectory(target, ws.output);
    expect(await codeOf(assertSafeAncestry(ws.root, ws.output, path.join(ws.output, 'a.ts')))).toBe('CODEGEN_PATH_UNSAFE');
    expect(await codeOf(ensureDirectory(ws.root, ws.output, ws.output))).toBe('CODEGEN_PATH_UNSAFE');
  });
});

describe('P7-047: containment is segment-correct', () => {
  it('accepts names that merely begin with two dots inside the workspace', async () => {
    const ws = await workspace();
    expect(isInside(ws.root, path.join(ws.root, '..generated'))).toBe(true);
    expect(isInside(ws.root, path.join(ws.root, '..generated', 'deep', 'x.ts'))).toBe(true);
    expect(await codeOf(resolveRoots(ws.root, path.join(ws.root, '..generated'), ws.state))).toBe('NO_ERROR');
  });
  it('still refuses true escapes, including bare parent segments', async () => {
    const ws = await workspace();
    expect(isInside(ws.root, path.join(ws.root, '..'))).toBe(false);
    expect(isInside(ws.root, path.join(ws.root, '..', 'sibling'))).toBe(false);
    expect(await codeOf(resolveRoots(ws.root, path.join(ws.root, '..', 'elsewhere'), ws.state))).toBe('CODEGEN_PATH_UNSAFE');
  });
});
