import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fail } from '../errors.js';

export interface Roots {
  /** Canonical (real) workspace directory. */
  readonly workspace: string;
  /** Canonical output directory (may not exist yet). */
  readonly output: string;
  /** Canonical state directory (may not exist yet). */
  readonly state: string;
}

const RESERVED_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const FORBIDDEN_CHARS = /[<>:"|?*\\\0]/;
export const MAX_COMPONENT_LENGTH = 100;

const unsafe = (message: string) => fail('filesystem', 'CODEGEN_PATH_UNSAFE', message);

/** Case-folded, normalized key used for overlap and collision checks (conservative on case-sensitive filesystems). */
export const foldPath = (value: string): string => value.normalize('NFC').toLowerCase();

/** True when a relative path climbs out of its base: a whole `..` segment or an absolute path. `..generated` is an ordinary name. */
const escapesBase = (relative: string): boolean => relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);

/** Component-aware containment: true when `child` equals or lies below `parent`. */
export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(foldPath(parent), foldPath(child));
  return relative === '' || !escapesBase(relative);
}

export function isStrictlyInside(parent: string, child: string): boolean {
  return foldPath(parent) !== foldPath(child) && isInside(parent, child);
}

/** Validates one generated file or directory name component. */
export function assertSafeComponent(component: string, label: string): void {
  if (component.length === 0 || component === '.' || component === '..' || component.length > MAX_COMPONENT_LENGTH
    || FORBIDDEN_CHARS.test(component) || /[. ]$/.test(component) || RESERVED_DEVICE.test(component) || /[\u0000-\u001f]/.test(component)) {
    throw unsafe(`${label} contains an unsafe path component.`);
  }
}

async function kind(target: string): Promise<'missing' | 'dir' | 'file' | 'link' | 'other'> {
  try {
    const info = await lstat(target);
    return info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'dir' : info.isFile() ? 'file' : 'other';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return 'missing';
    throw error;
  }
}

export const entryKind = kind;

async function resolveDestination(workspaceLexical: string, workspaceReal: string, lexical: string, label: string): Promise<string> {
  if (lexical.includes('\0')) throw unsafe(`${label} contains a NUL byte.`);
  const relative = path.relative(foldPath(workspaceLexical), foldPath(lexical));
  if (relative === '') throw unsafe(`${label} must not be the workspace root itself.`);
  if (escapesBase(relative)) throw unsafe(`${label} is outside the workspace.`);
  // Re-derive the case-preserving relative part from the lexical (not folded) path.
  const segments = path.relative(workspaceLexical, lexical).split(path.sep);
  let current = workspaceReal;
  let exists = true;
  for (const segment of segments) {
    assertSafeComponent(segment, label);
    current = path.join(current, segment);
    if (!exists) continue;
    const entry = await kind(current);
    if (entry === 'missing') { exists = false; continue; }
    if (entry === 'link') throw unsafe(`${label} passes through a symbolic link or junction.`);
    if (entry !== 'dir') throw unsafe(`${label} is not a directory.`);
  }
  return current;
}

async function nearestGitRoot(start: string): Promise<string | undefined> {
  let current = start;
  for (;;) {
    if (await kind(path.join(current, '.git')) !== 'missing') return current;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * Validates workspace/output/state and returns canonical roots.
 * `workspaceLexical`, `outputLexical` and `stateLexical` are absolute, already config-relative resolved.
 */
export async function resolveRoots(workspaceLexical: string, outputLexical: string, stateLexical: string): Promise<Roots> {
  let workspace: string;
  try { workspace = await realpath(workspaceLexical); } catch { throw unsafe('The workspace root does not exist.'); }
  if ((await kind(workspace)) !== 'dir') throw unsafe('The workspace root is not a directory.');
  const output = await resolveDestination(workspaceLexical, workspace, outputLexical, 'The output path');
  const state = await resolveDestination(workspaceLexical, workspace, stateLexical, 'The state path');
  const home = await realpath(homedir()).catch(() => homedir());
  for (const [label, destination] of [['output', output], ['state', state]] as const) {
    if (destination === path.parse(destination).root) throw unsafe(`The ${label} path is a filesystem or drive root.`);
    if (isInside(destination, home)) throw unsafe(`The ${label} path is or contains the home directory.`);
    if (await kind(path.join(destination, '.git')) !== 'missing') throw unsafe(`The ${label} path is a repository root.`);
  }
  const repository = await nearestGitRoot(workspace);
  if (repository !== undefined) for (const destination of [output, state]) if (foldPath(destination) === foldPath(repository)) throw unsafe('A destination must not be the repository root.');
  if (isInside(output, state) || isInside(state, output)) throw unsafe('The output and state paths must not overlap.');
  return { workspace, output, state };
}

/** Joins a validated canonical relative path under a root; caller supplies already-validated manifest paths. */
export function underRoot(root: string, relative: string): string {
  const target = path.join(root, ...relative.split('/'));
  if (!isStrictlyInside(root, target)) throw unsafe('A generated path escapes its root.');
  return target;
}

/**
 * Walks the chain from the canonical workspace down to `root` and returns the first segment that does not exist yet (or undefined when the whole
 * chain exists). Every existing segment must be a plain directory: a link, junction, file or special entry anywhere between the workspace and the
 * root is refused. The workspace itself must still be its own canonical path, so a swapped ancestor above it is caught too.
 */
async function walkChain(workspace: string, root: string, create: boolean): Promise<void> {
  if (!isStrictlyInside(workspace, root)) throw unsafe('A generation root is outside the workspace.');
  let real: string;
  try { real = await realpath(workspace); } catch { throw unsafe('The workspace root is no longer available.'); }
  if (foldPath(real) !== foldPath(workspace) || (await kind(workspace)) !== 'dir') throw unsafe('The workspace root changed during generation.');
  let current = workspace;
  for (const segment of path.relative(workspace, root).split(path.sep)) {
    assertSafeComponent(segment, 'A generation root');
    current = path.join(current, segment);
    const entry = await kind(current);
    if (entry === 'missing') {
      if (!create) return;
      try { await mkdir(current); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      if ((await kind(current)) !== 'dir') throw unsafe('A generation root ancestor is a link or not a directory.');
    } else if (entry !== 'dir') throw unsafe('A generation root ancestor is a link or not a directory.');
  }
}

/** Revalidates, at a guarded operation, the whole chain from the workspace down to `root` (state, locks, journals and sources included). */
export const assertRootChain = (workspace: string, root: string): Promise<void> => walkChain(workspace, root, false);

/** Revalidates, at a mutation boundary, the chain down to `root` and then that every existing ancestor between the root and the target is a real directory. */
export async function assertSafeAncestry(workspace: string, root: string, target: string): Promise<void> {
  if (!isStrictlyInside(root, target)) throw unsafe('A generated path escapes its root.');
  await assertRootChain(workspace, root);
  const relative = path.relative(root, target).split(path.sep);
  let current = root;
  const rootKind = await kind(root);
  if (rootKind === 'link' || (rootKind !== 'dir' && rootKind !== 'missing')) throw unsafe('A generation root is not a plain directory.');
  if (rootKind === 'missing') return;
  for (const segment of relative.slice(0, -1)) {
    current = path.join(current, segment);
    const entry = await kind(current);
    if (entry === 'missing') return;
    if (entry !== 'dir') throw unsafe('A generated directory is a link or not a directory.');
  }
}

/**
 * Creates the generation root and any missing directories below it, one level at a time. A new nested root (for example `src/generated/dataverse`)
 * gets its missing ancestors created from the workspace downward; each existing level must be a plain directory, so this is never a blind recursive mkdir.
 */
export async function ensureDirectory(workspace: string, root: string, directory: string): Promise<void> {
  if (!isInside(root, directory)) throw unsafe('A generated directory escapes its root.');
  await walkChain(workspace, root, true);
  const relative = path.relative(root, directory);
  let current = root;
  const segments = relative === '' ? [] : relative.split(path.sep);
  for (const segment of segments) {
    assertSafeComponent(segment, 'A generated directory');
    current = path.join(current, segment);
    const entry = await kind(current);
    if (entry === 'missing') await mkdir(current);
    else if (entry !== 'dir') throw unsafe('A generated directory is a link or not a directory.');
  }
}

export const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
export const MAX_STATE_BYTES = 128 * 1024 * 1024;

/** Reads a plain regular file below a root, or null when absent. Links and non-files are errors. */
export async function readOwnedFile(workspace: string, root: string, target: string, maxBytes: number): Promise<Buffer | null> {
  await assertSafeAncestry(workspace, root, target);
  const entry = await kind(target);
  if (entry === 'missing') return null;
  if (entry !== 'file') throw unsafe('A generated path is a link, directory or special file.');
  const info = await lstat(target);
  if (info.size > maxBytes) throw unsafe('A generated file exceeds the supported size.');
  return readFile(target);
}
