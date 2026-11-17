import path from 'node:path';
import { MANIFEST_NAME, STATE_FILE_NAMES } from '../emit/plan.js';
import { assertSafeComponent, entryKind, foldPath, readOwnedFile, MAX_SOURCE_BYTES } from '../fs/safety.js';
import { MANIFEST_VERSION } from '../version.js';

export interface ManifestEntry { readonly path: string; readonly sha256: string }
export interface Manifest {
  readonly manifestVersion: number;
  readonly generatorVersion: string;
  readonly schemaAbiVersion: number;
  readonly minimumRuntimeVersion: string;
  readonly generationFingerprint: string;
  readonly selectionFingerprint: string;
  readonly files: readonly ManifestEntry[];
  readonly stateFiles: readonly ManifestEntry[];
}
export type ManifestRead =
  | { readonly status: 'missing' }
  | { readonly status: 'ok'; readonly manifest: Manifest }
  | { readonly status: 'corrupt'; readonly reason: string };

export const LOCK_NAME = '.codegen.lock';
const SHA = /^[0-9a-f]{64}$/;
const FINGERPRINT = /^sha256:[0-9a-f]{64}$/;
const MAX_ENTRIES = 20_000;
const MAX_DEPTH = 4;

/** Canonical relative manifest path: POSIX separators, no traversal, no hidden or reserved names. */
export function validateManifestPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 240 || value.includes('\0') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) throw new Error('not a canonical relative path');
  const segments = value.split('/');
  if (segments.length > MAX_DEPTH) throw new Error('path is too deep');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || segment.startsWith('.')) throw new Error('path has an unsafe segment');
    assertSafeComponent(segment, 'A manifest path');
  }
  if (path.posix.normalize(value) !== value) throw new Error('path is not normalized');
  return value;
}

function entries(value: unknown, label: string, state: boolean): ManifestEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) throw new Error(`${label} must be a bounded array`);
  const seen = new Set<string>();
  let previous = '';
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${label}[${index}] must be an object`);
    const record = item as Record<string, unknown>;
    for (const key of Object.keys(record)) if (key !== 'path' && key !== 'sha256') throw new Error(`${label}[${index}] has an unknown field`);
    const entryPath = validateManifestPath(record.path);
    if (state && !(STATE_FILE_NAMES as readonly string[]).includes(entryPath)) throw new Error(`${label}[${index}] is not a known state file`);
    if (!state && (entryPath === MANIFEST_NAME || entryPath === LOCK_NAME)) throw new Error(`${label}[${index}] names a reserved file`);
    if (typeof record.sha256 !== 'string' || !SHA.test(record.sha256)) throw new Error(`${label}[${index}] has an invalid hash`);
    const folded = foldPath(entryPath);
    if (seen.has(folded)) throw new Error(`${label} has duplicate or case-colliding entries`);
    seen.add(folded);
    if (entryPath < previous) throw new Error(`${label} must be sorted`);
    previous = entryPath;
    return { path: entryPath, sha256: record.sha256 };
  });
}

export function parseManifest(text: string): Manifest {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error('not valid JSON'); }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('expected an object');
  const record = parsed as Record<string, unknown>;
  const allowed = ['manifestVersion', 'generatorVersion', 'schemaAbiVersion', 'minimumRuntimeVersion', 'generationFingerprint', 'selectionFingerprint', 'files', 'stateFiles'];
  for (const key of Object.keys(record)) if (!allowed.includes(key)) throw new Error(`unknown field ${key}`);
  if (record.manifestVersion !== MANIFEST_VERSION) throw new Error('unsupported manifest version');
  for (const key of ['generatorVersion', 'minimumRuntimeVersion'] as const) if (typeof record[key] !== 'string' || (record[key] as string).length > 64) throw new Error(`invalid ${key}`);
  if (typeof record.schemaAbiVersion !== 'number' || !Number.isSafeInteger(record.schemaAbiVersion)) throw new Error('invalid schemaAbiVersion');
  for (const key of ['generationFingerprint', 'selectionFingerprint'] as const) if (typeof record[key] !== 'string' || !FINGERPRINT.test(record[key] as string)) throw new Error(`invalid ${key}`);
  const files = entries(record.files, 'files', false);
  const stateFiles = entries(record.stateFiles, 'stateFiles', true);
  return {
    manifestVersion: MANIFEST_VERSION,
    generatorVersion: record.generatorVersion as string,
    schemaAbiVersion: record.schemaAbiVersion,
    minimumRuntimeVersion: record.minimumRuntimeVersion as string,
    generationFingerprint: record.generationFingerprint as string,
    selectionFingerprint: record.selectionFingerprint as string,
    files,
    stateFiles,
  };
}

/** Reads the output manifest. A corrupt or missing manifest never grants ownership. */
export async function readManifest(workspace: string, outputRoot: string): Promise<ManifestRead> {
  const manifestPath = path.join(outputRoot, MANIFEST_NAME);
  if ((await entryKind(outputRoot)) === 'missing') return { status: 'missing' };
  const kind = await entryKind(manifestPath);
  if (kind === 'missing') return { status: 'missing' };
  if (kind !== 'file') return { status: 'corrupt', reason: 'the manifest path is a link or not a regular file' };
  const content = await readOwnedFile(workspace, outputRoot, manifestPath, MAX_SOURCE_BYTES);
  if (content === null) return { status: 'missing' };
  try { return { status: 'ok', manifest: parseManifest(content.toString('utf8')) }; }
  catch (error) { return { status: 'corrupt', reason: (error as Error).message }; }
}
