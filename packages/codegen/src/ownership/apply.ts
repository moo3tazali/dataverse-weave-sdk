import { randomBytes } from 'node:crypto';
import { open, readFile, rename, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { compare, observe, JOURNAL_NAME, TEMP_SUFFIX, type Comparison, type Observation } from '../diff/compare.js';
import { MANIFEST_NAME, type DesiredState } from '../emit/plan.js';
import { fail } from '../errors.js';
import { assertRootChain, assertSafeAncestry, ensureDirectory, entryKind, foldPath, underRoot, type Roots } from '../fs/safety.js';
import { compareCodeUnits } from '../util/json.js';
import { LOCK_NAME } from './manifest.js';

/**
 * Test seam, called at named points. Throwing SimulatedCrash emulates process death (no cleanup runs); throwing any other error
 * emulates an operating-system failure at that point (for example EACCES) and runs the real cleanup path. Production passes none.
 */
export type FaultHook = (point: string) => void;
export class SimulatedCrash extends Error { override readonly name = 'SimulatedCrash'; }

export interface ApplyOptions {
  readonly fault?: FaultHook;
  /** Internal seams for deterministic fault-injection testing; production callers omit these. */
  readonly rename?: typeof rename;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly platform?: NodeJS.Platform;
}

const WIN32_TRANSIENT_RENAME_DELAYS_MS = [15, 30, 60, 120, 200] as const;
const TRANSIENT_WIN32_RENAME_CODES = new Set(['EPERM', 'EBUSY']);

function isTransientWin32RenameError(error: unknown, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32' || !error || typeof error !== 'object') return false;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' && TRANSIENT_WIN32_RENAME_CODES.has(code);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Replaces one owned destination atomically from its staged temp file. Re-verifies root ancestry and link safety before every
 * attempt and retries only bounded transient win32 EPERM/EBUSY contention from antivirus/indexer handle holds.
 */
async function replaceFile(roots: Roots, root: string, temp: string, dest: string, options: ApplyOptions): Promise<void> {
  const renameFn = options.rename ?? rename;
  const sleepFn = options.sleep ?? defaultSleep;
  const platform = options.platform ?? process.platform;
  for (let attempt = 0; ; attempt += 1) {
    await assertSafeAncestry(roots.workspace, root, dest);
    if ((await entryKind(dest)) === 'link') throw fail('filesystem', 'CODEGEN_PATH_UNSAFE', 'A generated file became a link during generation.');
    if ((await entryKind(temp)) === 'link') throw fail('filesystem', 'CODEGEN_PATH_UNSAFE', 'A staged file became a link during generation.');
    try {
      await renameFn(temp, dest);
      return;
    } catch (error) {
      const delay = WIN32_TRANSIENT_RENAME_DELAYS_MS[attempt];
      if (delay === undefined || !isTransientWin32RenameError(error, platform)) throw error;
      await sleepFn(delay);
    }
  }
}

interface Staged { readonly dest: string; readonly temp: string; readonly root: string; readonly label: string }

export function throwForComparison(comparison: Comparison): never {
  const first = comparison.blockers[0];
  if (first) {
    const advice = first.code === 'CODEGEN_BUSY'
      ? 'Another generator may be running. After verifying no writer remains, remove the leftover .codegen.lock file(s); a lock is never cleared automatically.'
      : first.code === 'CODEGEN_RECOVERY_REQUIRED'
        ? 'Restore the generated source, manifest, schema.snapshot.json and generation.json as one reviewed version-control set, or generate into fresh empty roots and review the diff. Then remove leftover .generation.pending.json and staging files. Partial output is never adopted automatically.'
        : 'Restore the reviewed manifest from version control or choose a fresh output root.';
    throw fail(first.code === 'CODEGEN_MANIFEST_INVALID' ? 'ownership' : first.code === 'CODEGEN_BUSY' ? 'filesystem' : 'state', first.code, `${first.message} ${advice}`);
  }
  const conflict = comparison.conflicts[0];
  if (conflict) {
    const total = comparison.conflicts.length;
    throw fail('ownership', 'CODEGEN_OWNERSHIP_CONFLICT', `Ownership conflict: ${conflict.kind} at ${conflict.area}:${conflict.path}${total > 1 ? ` (and ${total - 1} more)` : ''}. Unowned and locally edited files are never overwritten; restore the reviewed file from version control or choose a fresh root.`);
  }
  throw fail('generation', 'CODEGEN_INTERNAL', 'Nothing to report.');
}

async function writeExclusive(target: string, content: string): Promise<void> {
  const handle = await open(target, 'wx');
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally { await handle.close(); }
}

async function syncDirectory(directory: string): Promise<void> {
  let handle: FileHandle | undefined;
  try { handle = await open(directory, 'r'); await handle.sync(); } catch { /* directory fsync is best effort and unsupported on some platforms */ } finally { await handle?.close(); }
}

async function acquireLocks(roots: Roots, token: string): Promise<string[]> {
  const targets = [path.join(roots.output, LOCK_NAME), path.join(roots.state, LOCK_NAME)].sort((left, right) => compareCodeUnits(foldPath(left), foldPath(right)));
  const held: string[] = [];
  try {
    for (const target of targets) {
      try {
        await assertRootChain(roots.workspace, path.dirname(target));
        await writeExclusive(target, JSON.stringify({ token, pid: process.pid }));
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw fail('filesystem', 'CODEGEN_BUSY', 'A generation lock is present; another writer may be active. After verifying no writer remains, remove the leftover .codegen.lock file(s); a lock is never cleared automatically.');
        throw error;
      }
      held.push(target);
    }
  } catch (error) {
    await releaseLocks(roots, held, token);
    throw error;
  }
  return held;
}

/** A lock is released only when the chain to its root is still intact; otherwise it stays, as an unreleased lock always may, and the next run reports it. */
async function releaseLocks(roots: Roots, held: readonly string[], token: string): Promise<void> {
  for (const target of held) {
    try {
      await assertRootChain(roots.workspace, path.dirname(target));
      const recorded = JSON.parse(await readFile(target, 'utf8')) as { token?: unknown };
      if (recorded.token === token) await unlink(target);
    } catch { /* a lock that is gone or not ours is left alone */ }
  }
}

function tempName(dest: string, token: string): string {
  return path.join(path.dirname(dest), `.${path.basename(dest)}.${token}${TEMP_SUFFIX}`);
}

async function stage(roots: Roots, root: string, dest: string, content: string, token: string, label: string, staged: Staged[], fault: FaultHook): Promise<void> {
  await ensureDirectory(roots.workspace, root, path.dirname(dest));
  const temp = tempName(dest, token);
  fault(`before-stage:${label}`);
  try { await writeExclusive(temp, content); }
  catch (error) {
    // The staging name carries a fresh random token, so an existing entry there is unexpected (a path the generator must create is occupied).
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw fail('filesystem', 'CODEGEN_PATH_UNSAFE', 'A generated file path is occupied by an unexpected entry during staging. Remove the unexpected entry or choose a fresh output root.');
    throw error;
  }
  staged.push({ dest, temp, root, label });
}

/** Removes only staging files that still sit under an intact chain; a swapped ancestor means the path no longer names what was staged, so nothing is unlinked through it. */
async function removeTemps(roots: Roots, staged: readonly Staged[]): Promise<void> {
  for (const item of staged) {
    try { await assertRootChain(roots.workspace, item.root); await unlink(item.temp); } catch { /* an unsafe or missing path is left for the next run to report */ }
  }
}

/**
 * Applies one reviewed comparison. Order: lock → journal → stage → verify → replace sources →
 * prune obsolete → replace state → manifest last → clear journal → unlock.
 * Atomicity is per file; there is no cross-filesystem transaction (see recovery).
 */
export async function applyGeneration(roots: Roots, desired: DesiredState, options: ApplyOptions = {}): Promise<void> {
  const fault = options.fault ?? (() => undefined);
  const token = randomBytes(8).toString('hex');
  await ensureDirectory(roots.workspace, roots.output, roots.output);
  await ensureDirectory(roots.workspace, roots.state, roots.state);
  const held = await acquireLocks(roots, token);
  const staged: Staged[] = [];
  let mutated = false;
  let journalWritten = false;
  const journalPath = path.join(roots.state, JOURNAL_NAME);
  try {
    // Re-inspect under the locks: anything seen before locking may have changed.
    fault('after-locks');
    const own = { locks: held, token };
    const observation: Observation = await observe(roots, desired, own);
    const comparison = compare(desired, observation);
    if (comparison.blockers.length > 0 || comparison.conflicts.length > 0) throwForComparison(comparison);
    const writes = comparison.changes.filter((change) => change.action !== 'delete');
    const deletes = comparison.changes.filter((change) => change.action === 'delete' && change.area === 'source');
    const previousFingerprint = observation.manifest.status === 'ok' ? observation.manifest.manifest.generationFingerprint : null;
    await assertRootChain(roots.workspace, roots.state);
    await writeExclusive(journalPath, JSON.stringify({
      journalVersion: 1,
      token,
      previousManifestFingerprint: previousFingerprint,
      generationFingerprint: desired.generationFingerprint,
      writes: writes.map((change) => ({ area: change.area, path: change.path })),
      deletes: deletes.map((change) => change.path),
    }));
    journalWritten = true;
    for (const change of writes) {
      if (change.area === 'source') await stage(roots, roots.output, underRoot(roots.output, change.path), desired.files.get(change.path) as string, token, change.path, staged, fault);
      else if (change.area === 'state') await stage(roots, roots.state, underRoot(roots.state, change.path), desired.stateFiles.get(change.path) as string, token, change.path, staged, fault);
    }
    const manifestDest = path.join(roots.output, MANIFEST_NAME);
    await stage(roots, roots.output, manifestDest, desired.manifest, token, MANIFEST_NAME, staged, fault);
    fault('after-stage');
    // Compare current owned hashes immediately before replacement.
    const again = compare(desired, await observe(roots, desired, own));
    if (again.blockers.length > 0 || again.conflicts.length > 0) throwForComparison(again);
    const source = staged.filter((item) => item.root === roots.output && item.dest !== manifestDest);
    mutated = true;
    for (const [index, item] of source.entries()) {
      await replaceFile(roots, item.root, item.temp, item.dest, options);
      fault(`after-source-replace:${index}`);
    }
    for (const change of deletes) {
      const target = underRoot(roots.output, change.path);
      await assertSafeAncestry(roots.workspace, roots.output, target);
      await unlink(target);
    }
    fault('after-prune');
    for (const item of staged.filter((entry) => entry.root === roots.state)) {
      await replaceFile(roots, item.root, item.temp, item.dest, options);
      fault(`after-state-replace:${path.basename(item.dest)}`);
    }
    fault('before-manifest');
    const manifestStage = staged.find((item) => item.dest === manifestDest) as Staged;
    await replaceFile(roots, roots.output, manifestStage.temp, manifestDest, options);
    await syncDirectory(roots.output);
    fault('after-manifest');
    await assertRootChain(roots.workspace, roots.state);
    await unlink(journalPath);
  } catch (error) {
    if (error instanceof SimulatedCrash) throw error;
    // Staged temps that were already renamed are gone; unlink errors are ignored.
    await removeTemps(roots, staged);
    // Before the first replacement nothing changed, so the journal is not evidence of a partial run.
    if (journalWritten && !mutated) await assertRootChain(roots.workspace, roots.state).then(() => unlink(journalPath)).catch(() => undefined);
    await releaseLocks(roots, held, token);
    throw error;
  }
  await releaseLocks(roots, held, token);
}
