import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { MANIFEST_NAME, STATE_FILE_NAMES, SNAPSHOT_NAME, GENERATION_NAME, type DesiredState } from '../emit/plan.js';
import { MAX_SOURCE_BYTES, MAX_STATE_BYTES, assertRootChain, entryKind, readOwnedFile, underRoot, type Roots } from '../fs/safety.js';
import { parseSnapshot, type SchemaIr } from '../ir/schema.js';
import { LOCK_NAME, readManifest, type Manifest, type ManifestRead } from '../ownership/manifest.js';
import { sha256Hex } from '../util/hash.js';
import { compareCodeUnits } from '../util/json.js';
import { semanticDiff, type SemanticChange } from './semantic.js';

export const JOURNAL_NAME = '.generation.pending.json';
export const TEMP_SUFFIX = '.dwtmp';
const TEMP_PATTERN = /^\..+\.dwtmp$/;

export type ChangeArea = 'source' | 'state' | 'manifest';
export interface Change { readonly action: 'create' | 'update' | 'delete'; readonly area: ChangeArea; readonly path: string }
export interface Conflict { readonly kind: 'unowned-collision' | 'modified-owned' | 'modified-obsolete' | 'not-a-file'; readonly area: ChangeArea; readonly path: string }
export interface Blocker { readonly code: 'CODEGEN_RECOVERY_REQUIRED' | 'CODEGEN_BUSY' | 'CODEGEN_MANIFEST_INVALID'; readonly message: string }

type DiskHash = string | 'missing' | 'not-file';
export interface Observation {
  readonly manifest: ManifestRead;
  readonly manifestText: string | undefined;
  readonly source: ReadonlyMap<string, DiskHash>;
  readonly state: ReadonlyMap<string, DiskHash>;
  readonly snapshotText: string | undefined;
  readonly generationText: string | undefined;
  readonly schemaText: string | undefined;
  readonly journal: boolean;
  readonly locks: readonly string[];
  readonly residue: readonly string[];
}

export interface Comparison {
  readonly changes: readonly Change[];
  readonly conflicts: readonly Conflict[];
  readonly blockers: readonly Blocker[];
  readonly unchanged: number;
  readonly semantic: readonly SemanticChange[];
  readonly baseline: 'snapshot' | 'none' | 'invalid';
}

async function hashOf(workspace: string, root: string, target: string, max: number): Promise<{ hash: DiskHash; text?: string }> {
  const kind = await entryKind(target);
  if (kind === 'missing') return { hash: 'missing' };
  if (kind !== 'file') return { hash: 'not-file' };
  const content = await readOwnedFile(workspace, root, target, max);
  if (content === null) return { hash: 'missing' };
  return { hash: sha256Hex(content), text: content.toString('utf8') };
}

async function residueIn(roots: Roots, root: string, directory: string): Promise<string[]> {
  await assertRootChain(roots.workspace, root);
  if ((await entryKind(directory)) !== 'dir') return [];
  return (await readdir(directory)).filter((name) => TEMP_PATTERN.test(name)).map((name) => path.join(directory, name));
}

/** Read-only inspection of the output and state roots. Creates nothing. */
export interface OwnArtifacts {
  readonly locks: readonly string[];
  readonly token: string;
}

/** Locks cover directory resources: a writer above or below either resource overlaps it. Never follow directory links during discovery. */
async function overlappingLocks(roots: Roots, own: readonly string[]): Promise<string[]> {
  const found = new Set<string>();
  const check = async (directory: string): Promise<void> => {
    const lock = path.join(directory, LOCK_NAME);
    if (!own.includes(lock) && (await entryKind(lock)) !== 'missing') found.add(lock);
  };
  for (const root of [roots.output, roots.state]) {
    for (let directory = root; ; directory = path.dirname(directory)) {
      await check(directory);
      if (path.dirname(directory) === directory) break;
    }
    const pending = [root];
    while (pending.length > 0) {
      const directory = pending.pop()!;
      await assertRootChain(roots.workspace, directory);
      if ((await entryKind(directory)) !== 'dir') continue;
      await check(directory);
      for (const entry of await readdir(directory, { withFileTypes: true })) if (entry.isDirectory()) pending.push(path.join(directory, entry.name));
    }
  }
  return [...found].sort(compareCodeUnits);
}

export async function observe(roots: Roots, desired: DesiredState, own?: OwnArtifacts): Promise<Observation> {
  // Every guarded operation below revalidates its own chain; checking both roots first also covers the plain existence probes (locks, journal).
  await assertRootChain(roots.workspace, roots.output);
  await assertRootChain(roots.workspace, roots.state);
  const manifestRead = await readManifest(roots.workspace, roots.output);
  const owned = manifestRead.status === 'ok' ? manifestRead.manifest : undefined;
  const sourcePaths = new Set<string>([...desired.files.keys(), ...(owned?.files.map((entry) => entry.path) ?? [])]);
  const statePaths = new Set<string>([...STATE_FILE_NAMES]);
  const source = new Map<string, DiskHash>();
  let schemaText: string | undefined;
  for (const rel of [...sourcePaths].sort(compareCodeUnits)) {
    const read = await hashOf(roots.workspace, roots.output, underRoot(roots.output, rel), MAX_SOURCE_BYTES);
    source.set(rel, read.hash);
    if (rel === 'schema.ts') schemaText = read.text;
  }
  const state = new Map<string, DiskHash>();
  let snapshotText: string | undefined;
  let generationText: string | undefined;
  for (const rel of [...statePaths].sort(compareCodeUnits)) {
    const read = await hashOf(roots.workspace, roots.state, underRoot(roots.state, rel), MAX_STATE_BYTES);
    state.set(rel, read.hash);
    if (rel === SNAPSHOT_NAME) snapshotText = read.text;
    if (rel === GENERATION_NAME) generationText = read.text;
  }
  const manifestFile = await hashOf(roots.workspace, roots.output, path.join(roots.output, MANIFEST_NAME), MAX_SOURCE_BYTES);
  const journalPath = path.join(roots.state, JOURNAL_NAME);
  let journal = (await entryKind(journalPath)) !== 'missing';
  if (journal && own) {
    // Our own journal is not evidence of an interrupted run.
    try { journal = (JSON.parse(await readFile(journalPath, 'utf8')) as { token?: unknown }).token !== own.token; } catch { journal = true; }
  }
  const locks = await overlappingLocks(roots, own?.locks ?? []);
  const residueDirectories = new Map<string, string>([[roots.output, roots.output], [roots.state, roots.state]]);
  for (const rel of sourcePaths) residueDirectories.set(path.dirname(underRoot(roots.output, rel)), roots.output);
  const ownSuffix = own ? `.${own.token}${TEMP_SUFFIX}` : undefined;
  const residue = (await Promise.all([...residueDirectories.keys()].sort(compareCodeUnits).map((directory) => residueIn(roots, residueDirectories.get(directory) as string, directory)))).flat().filter((file) => ownSuffix === undefined || !file.endsWith(ownSuffix)).sort(compareCodeUnits);
  return { manifest: manifestRead, manifestText: manifestFile.text, source, state, snapshotText, generationText, schemaText, journal, locks, residue };
}

const EMBEDDED_FINGERPRINT = /fingerprint: '(sha256:[0-9a-f]{64})'/;

function fingerprintBlockers(observation: Observation, manifest: Manifest | undefined): Blocker[] {
  if (!manifest) return [];
  const found = new Set<string>([manifest.generationFingerprint]);
  if (observation.generationText !== undefined) {
    try {
      const parsed = JSON.parse(observation.generationText) as { generationFingerprint?: unknown };
      if (typeof parsed.generationFingerprint === 'string') found.add(parsed.generationFingerprint);
      else found.add('generation.json: unreadable');
    } catch { found.add('generation.json: unreadable'); }
  }
  const embedded = observation.schemaText === undefined ? undefined : EMBEDDED_FINGERPRINT.exec(observation.schemaText)?.[1];
  if (embedded !== undefined) found.add(embedded);
  return found.size > 1
    ? [{ code: 'CODEGEN_RECOVERY_REQUIRED', message: 'The manifest, generation.json and schema.ts carry different generation fingerprints, which indicates an interrupted or mixed generation.' }]
    : [];
}

/** The single drift model: every command derives its result from this comparison. */
export function compare(desired: DesiredState, observation: Observation): Comparison {
  const blockers: Blocker[] = [];
  const changes: Change[] = [];
  const conflicts: Conflict[] = [];
  let unchanged = 0;
  let baseline: Comparison['baseline'] = 'none';
  let previous: SchemaIr | undefined;
  if (observation.snapshotText !== undefined) {
    try { previous = parseSnapshot(observation.snapshotText); baseline = 'snapshot'; } catch { baseline = 'invalid'; }
  }
  const semantic = semanticDiff(previous, desired.ir);

  if (observation.manifest.status === 'corrupt') blockers.push({ code: 'CODEGEN_MANIFEST_INVALID', message: `The ownership manifest is unusable (${observation.manifest.reason}); it grants no ownership.` });
  if (observation.journal) blockers.push({ code: 'CODEGEN_RECOVERY_REQUIRED', message: 'An unfinished generation journal exists in the state directory.' });
  if (observation.residue.length > 0) blockers.push({ code: 'CODEGEN_RECOVERY_REQUIRED', message: `Staging residue from an interrupted run exists (${observation.residue.length} file(s)).` });
  if (observation.locks.length > 0) blockers.push({ code: 'CODEGEN_BUSY', message: 'A generation lock is present; another writer may be active.' });
  const manifest = observation.manifest.status === 'ok' ? observation.manifest.manifest : undefined;
  blockers.push(...fingerprintBlockers(observation, manifest));
  if (observation.manifest.status === 'corrupt') return { changes, conflicts, blockers, unchanged, semantic, baseline };

  const compareGroup = (area: 'source' | 'state', wanted: ReadonlyMap<string, string>, disk: ReadonlyMap<string, DiskHash>, ownedEntries: readonly { path: string; sha256: string }[]): void => {
    const owned = new Map(ownedEntries.map((entry) => [entry.path, entry.sha256]));
    for (const [rel, content] of [...wanted].sort(([left], [right]) => compareCodeUnits(left, right))) {
      const onDisk = disk.get(rel) ?? 'missing';
      const wantedHash = sha256Hex(content);
      if (onDisk === 'not-file') { conflicts.push({ kind: 'not-a-file', area, path: rel }); continue; }
      const ownedHash = owned.get(rel);
      if (onDisk === 'missing') { changes.push({ action: 'create', area, path: rel }); continue; }
      if (ownedHash === undefined) { conflicts.push({ kind: 'unowned-collision', area, path: rel }); continue; }
      if (onDisk === wantedHash) { unchanged += 1; continue; }
      if (onDisk !== ownedHash) { conflicts.push({ kind: 'modified-owned', area, path: rel }); continue; }
      changes.push({ action: 'update', area, path: rel });
    }
    for (const [rel, ownedHash] of [...owned].sort(([left], [right]) => compareCodeUnits(left, right))) {
      if (wanted.has(rel)) continue;
      const onDisk = disk.get(rel) ?? 'missing';
      if (onDisk === 'missing') continue;
      if (onDisk === 'not-file') conflicts.push({ kind: 'not-a-file', area, path: rel });
      else if (onDisk === ownedHash) changes.push({ action: 'delete', area, path: rel });
      else conflicts.push({ kind: 'modified-obsolete', area, path: rel });
    }
  };
  compareGroup('source', desired.files, observation.source, manifest?.files ?? []);
  compareGroup('state', desired.stateFiles, observation.state, manifest?.stateFiles ?? []);
  if (observation.manifestText === undefined) changes.push({ action: 'create', area: 'manifest', path: MANIFEST_NAME });
  else if (observation.manifestText !== desired.manifest) changes.push({ action: 'update', area: 'manifest', path: MANIFEST_NAME });
  else unchanged += 1;
  return { changes, conflicts, blockers, unchanged, semantic, baseline };
}
