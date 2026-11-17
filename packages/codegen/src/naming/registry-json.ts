import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { fail } from '../errors.js';
import { parseMetadataJson } from '../metadata/json.js';
import { canonicalJson, compareCodeUnits } from '../util/json.js';

/*
 * PRIVATE, UNUSED registry envelope codec (planning/50 first building block).
 * Scope: lexical, checksum and JSON-data admission of a registry envelope only.
 * This is NOT ownership proof and NOT a validated RegistryV1. Inner allocation and
 * domain schemas are intentionally not trusted or validated here. A future structural
 * and transition validator must consume UncheckedRegistryEnvelope separately.
 * Array order is preserved as given; semantic allocation ordering is not decided here.
 */

export type JsonValue =
  | null
  | boolean
  | string
  | number
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

type JsonObject = Readonly<Record<string, JsonValue>>;

/** UNCHECKED: lexical/checksum envelope admission only. Not a validated RegistryV1 and not ownership proof. */
export interface UncheckedRegistryEnvelope {
  readonly registryVersion: 1;
  readonly checksum: string;
  readonly entities: readonly JsonValue[];
  readonly globals: Readonly<Record<string, JsonValue>>;
}

interface RegistryBody {
  readonly registryVersion: 1;
  readonly entities: readonly JsonValue[];
  readonly globals: Readonly<Record<string, JsonValue>>;
}

const MAX_DEPTH = 64;
const CHECKSUM_PATTERN = /^[0-9a-f]{64}$/;
const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const PAYLOAD_KEYS: readonly string[] = ['entities', 'globals', 'registryVersion'];
const ENVELOPE_KEYS: readonly string[] = ['checksum', 'entities', 'globals', 'registryVersion'];
const PAYLOAD_MESSAGE = 'Registry payload is not a valid envelope payload. Regenerate it from reviewed state.';
const SOURCE_MESSAGE = 'Registry source is not canonical envelope JSON. Restore the reviewed registry from version control or run recovery.';
const CHECKSUM_MESSAGE = 'Registry checksum does not match its canonical body. Restore the reviewed registry from version control or run recovery.';
const SIZE_MESSAGE = 'Registry envelope exceeds maxSourceBytes. Raise the reviewed limit or reduce registry content.';
const identityReviver = (_key: string, value: unknown): unknown => value;

/** Serializes a three-member payload (registryVersion, entities, globals) into the canonical four-member envelope. */
export function serializeRegistryEnvelope(payload: unknown, maxSourceBytes: number): string {
  assertMaxSourceBytes(maxSourceBytes);
  const body = registryBody(admitRootMembers(payload, PAYLOAD_KEYS, PAYLOAD_MESSAGE), PAYLOAD_MESSAGE);
  const checksum = checksumOf(body);
  const source = canonicalJson({ ...body, checksum });
  assertWithinBytes(source, maxSourceBytes);
  return source;
}

/** Admits exact canonical envelope bytes. Returns UNCHECKED lexical/checksum admission only. */
export function parseRegistryEnvelope(source: string, maxSourceBytes: number): UncheckedRegistryEnvelope {
  assertMaxSourceBytes(maxSourceBytes);
  if (typeof source !== 'string') reject(SOURCE_MESSAGE);
  assertWithinBytes(source, maxSourceBytes);
  let parsed: unknown;
  try {
    parsed = parseMetadataJson(source, maxSourceBytes, identityReviver);
  } catch {
    reject(SOURCE_MESSAGE);
  }
  const root = admitRootMembers(parsed, ENVELOPE_KEYS, SOURCE_MESSAGE);
  const body = registryBody(root, SOURCE_MESSAGE);
  const checksum = root['checksum'];
  if (typeof checksum !== 'string' || !CHECKSUM_PATTERN.test(checksum)) reject(SOURCE_MESSAGE);
  if (checksumOf(body) !== checksum) reject(CHECKSUM_MESSAGE);
  if (canonicalJson({ ...body, checksum }) !== source) reject(SOURCE_MESSAGE);
  return { registryVersion: 1, checksum, entities: body.entities, globals: body.globals };
}

function assertMaxSourceBytes(maxSourceBytes: number): void {
  if (!Number.isSafeInteger(maxSourceBytes) || maxSourceBytes < 1) {
    throw new RangeError('maxSourceBytes must be a positive safe integer');
  }
}

function assertWithinBytes(source: string, maxSourceBytes: number): void {
  if (Buffer.byteLength(source, 'utf8') > maxSourceBytes) reject(SIZE_MESSAGE);
}

function reject(message: string): never {
  throw fail('state', 'CODEGEN_RECOVERY_REQUIRED', message);
}

function checksumOf(body: RegistryBody): string {
  return createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
}

function isJsonArray(value: unknown): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function isJsonObject(value: unknown): value is JsonObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !types.isProxy(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/** Admits a root object: JSON data only, then exact member names. Types are checked by registryBody and the caller. */
function admitRootMembers(value: unknown, keys: readonly string[], message: string): JsonObject {
  admitJson(value, 1, new Set<object>(), message);
  if (!isJsonObject(value)) reject(message);
  const actual = Object.keys(value).sort(compareCodeUnits);
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) reject(message);
  return value;
}

function registryBody(root: JsonObject, message: string): RegistryBody {
  const registryVersion = root['registryVersion'];
  const entities = root['entities'];
  const globals = root['globals'];
  if (registryVersion !== 1 || !isJsonArray(entities) || !isJsonObject(globals)) reject(message);
  return { registryVersion: 1, entities, globals };
}

/**
 * Recursive JSON-data admission. Accepts null, boolean, string, safe integers, arrays and plain
 * objects with own enumerable data properties. Uses descriptors, so getters are never invoked,
 * and never calls toJSON. Shared noncyclic subtrees are allowed; cycles and depth above 64 are refused.
 */
function admitJson(value: unknown, depth: number, ancestors: Set<object>, message: string): asserts value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value)) return;
    reject(message);
  }
  if (typeof value !== 'object' || depth > MAX_DEPTH || ancestors.has(value) || types.isProxy(value)) reject(message);
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) reject(message);
    ancestors.add(value);
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, index);
      if (descriptor === undefined || !('value' in descriptor)) reject(message);
      admitJson(descriptor.value, depth + 1, ancestors, message);
    }
    ancestors.delete(value);
    return;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) reject(message);
  ancestors.add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || UNSAFE_KEYS.has(key)) reject(message);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !('value' in descriptor) || descriptor.enumerable !== true) reject(message);
    admitJson(descriptor.value, depth + 1, ancestors, message);
  }
  ancestors.delete(value);
}
