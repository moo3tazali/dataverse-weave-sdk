import { types } from 'node:util';

import { fail } from '../errors.js';

export type RegistryName = string;
export type RegistryQualifiedName = string;
export type RegistryTypeName = string;
export type RegistryOperationSignature = string;
export type RegistryCallKind = 'action' | 'function';
export type RegistryBindingKind = 'unbound' | 'bound-entity' | 'bound-collection';
export type RegistryExportRole =
  | 'entity-descriptor'
  | 'entity-row-alias'
  | 'entity-create-alias'
  | 'entity-update-alias'
  | 'choice-constant'
  | 'choice-domain'
  | 'operation-descriptor'
  | 'form-descriptor';
export type RegistryFileStemRole = 'entity-module' | 'choice-module' | 'operation-module' | 'form-module';

export type RegistryEntityOwner = readonly ['entity', RegistryName];
export type RegistryConfiguredFormOwner = readonly ['configured-form', RegistryName, RegistryName];
export type RegistryChoiceSetOwner =
  | readonly ['choice-set', 'global', RegistryName]
  | readonly ['choice-set', 'local', RegistryName, RegistryName];
export type RegistryOperationOwner = readonly [
  'operation',
  RegistryCallKind,
  RegistryQualifiedName,
  RegistryBindingKind,
  RegistryName | null,
  RegistryOperationSignature,
];
export type RegistryUnderlyingOwner =
  | RegistryEntityOwner
  | RegistryChoiceSetOwner
  | RegistryOperationOwner
  | RegistryConfiguredFormOwner;
export type RegistryAllocationOwner =
  | readonly ['field', RegistryName, RegistryName]
  | readonly ['alternate-key', RegistryName, RegistryName]
  | RegistryChoiceSetOwner
  | readonly ['choice-member', 'global', RegistryName, number]
  | readonly ['choice-member', 'local', RegistryName, RegistryName, number]
  | RegistryOperationOwner
  | readonly ['export', RegistryExportRole, RegistryUnderlyingOwner]
  | readonly ['file-stem', RegistryFileStemRole, RegistryUnderlyingOwner];

type RegistryOperationParameter = readonly [
  RegistryName,
  RegistryTypeName,
  'nullable' | 'non-nullable',
];

type RegistryUnderlyingTag = RegistryUnderlyingOwner[0];

// Absolute end of input is required so that a final line terminator is never admitted.
const NAME_PATTERN = /^[A-Za-z0-9_]{1,256}$(?![\s\S])/;
const QUALIFIED_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$(?![\s\S])/;
const ASCII_NO_SPACE_PATTERN = /^[\x21-\x7E]*$(?![\s\S])/;
const COLLECTION_PREFIX = 'Collection(';
const COLLECTION_SUFFIX = ')';
const MAX_QUALIFIED_NAME_LENGTH = 256;
const MAX_SIGNATURE_LENGTH = 2048;
const MAX_OWNER_LENGTH = 4096;
const MAX_OWNER_ARITY = 6;
const MAX_PARAMETER_ARITY = 3;
const REFUSAL_MESSAGE =
  'Registry allocation owner identity is not canonical. Regenerate it from reviewed metadata or restore the registry record from version control.';

/**
 * Closed role tables. Each role admits exactly one underlying owner tag. Lookups use Map, so
 * inherited property names such as constructor never match. Any role or pairing absent here refuses.
 */
const EXPORT_ROLE_UNDERLYING_TAG: ReadonlyMap<string, RegistryUnderlyingTag> = new Map<string, RegistryUnderlyingTag>([
  ['entity-descriptor', 'entity'],
  ['entity-row-alias', 'entity'],
  ['entity-create-alias', 'entity'],
  ['entity-update-alias', 'entity'],
  ['choice-constant', 'choice-set'],
  ['choice-domain', 'choice-set'],
  ['operation-descriptor', 'operation'],
  ['form-descriptor', 'configured-form'],
]);

const FILE_STEM_ROLE_UNDERLYING_TAG: ReadonlyMap<string, RegistryUnderlyingTag> = new Map<string, RegistryUnderlyingTag>([
  ['entity-module', 'entity'],
  ['choice-module', 'choice-set'],
  ['operation-module', 'operation'],
  ['form-module', 'configured-form'],
]);

function refuse(): never {
  throw fail('state', 'CODEGEN_RECOVERY_REQUIRED', REFUSAL_MESSAGE);
}

/**
 * Reads an own-data array into a fresh plain array without invoking user code.
 * Arity is bounded before any element is walked; accessors, holes, symbol keys,
 * custom properties, subclasses and proxies are refused.
 */
function readArray(value: unknown, maxLength: number): unknown[] {
  if (typeof value !== 'object' || value === null || types.isProxy(value)) refuse();
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) refuse();
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  if (lengthDescriptor === undefined || !('value' in lengthDescriptor)) refuse();
  const length: unknown = lengthDescriptor.value;
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 || length > maxLength) {
    refuse();
  }
  if (Reflect.ownKeys(value).length !== length + 1) refuse();
  const elements: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (descriptor === undefined || !('value' in descriptor)) refuse();
    elements.push(descriptor.value);
  }
  return elements;
}

function isName(value: unknown): value is RegistryName {
  return typeof value === 'string' && NAME_PATTERN.test(value);
}

function isQualifiedName(value: unknown): value is RegistryQualifiedName {
  return (
    typeof value === 'string' &&
    value.length <= MAX_QUALIFIED_NAME_LENGTH &&
    QUALIFIED_NAME_PATTERN.test(value)
  );
}

/**
 * TypeName is a QualifiedName or exactly Collection(QualifiedName). The collection
 * branch is decided first so no predicate is applied to a string that is already
 * known to be a non-collection; nested Collection(...) fails the inner QualifiedName check.
 */
function isTypeName(value: unknown): value is RegistryTypeName {
  if (typeof value !== 'string') return false;
  if (value.startsWith(COLLECTION_PREFIX)) {
    return (
      value.endsWith(COLLECTION_SUFFIX) &&
      isQualifiedName(value.slice(COLLECTION_PREFIX.length, -COLLECTION_SUFFIX.length))
    );
  }
  return isQualifiedName(value);
}

function isCollectionType(typeName: string): boolean {
  return typeName.startsWith(COLLECTION_PREFIX);
}

function isNullability(value: unknown): value is 'nullable' | 'non-nullable' {
  return value === 'nullable' || value === 'non-nullable';
}

function isChoiceValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function isExportRole(value: unknown): value is RegistryExportRole {
  return typeof value === 'string' && EXPORT_ROLE_UNDERLYING_TAG.has(value);
}

function isFileStemRole(value: unknown): value is RegistryFileStemRole {
  return typeof value === 'string' && FILE_STEM_ROLE_UNDERLYING_TAG.has(value);
}

function admitParameter(raw: unknown): RegistryOperationParameter {
  const parameter = readArray(raw, MAX_PARAMETER_ARITY);
  const [name, typeName, nullability] = parameter;
  if (parameter.length !== MAX_PARAMETER_ARITY) refuse();
  if (!isName(name) || !isTypeName(typeName) || !isNullability(nullability)) refuse();
  return [name, typeName, nullability];
}

/** Signature bytes must equal JSON.stringify of the admitted triples, in declared order. */
function admitSignature(value: unknown): {
  readonly text: RegistryOperationSignature;
  readonly parameters: readonly RegistryOperationParameter[];
} {
  if (typeof value !== 'string' || value.length > MAX_SIGNATURE_LENGTH) refuse();
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    refuse();
  }
  const parameters = readArray(decoded, MAX_SIGNATURE_LENGTH).map(admitParameter);
  if (JSON.stringify(parameters) !== value) refuse();
  return { text: value, parameters };
}

function admitOperation(tuple: readonly unknown[]): RegistryOperationOwner {
  if (tuple.length !== 6) refuse();
  const [, callKind, qualifiedName, bindingKind, bindingEntity, signature] = tuple;
  if (callKind !== 'action' && callKind !== 'function') refuse();
  if (!isQualifiedName(qualifiedName)) refuse();
  if (bindingKind !== 'unbound' && bindingKind !== 'bound-entity' && bindingKind !== 'bound-collection') {
    refuse();
  }
  const admittedSignature = admitSignature(signature);
  let bindingName: RegistryName | null;
  if (bindingKind === 'unbound') {
    if (bindingEntity !== null) refuse();
    bindingName = null;
  } else {
    if (!isName(bindingEntity)) refuse();
    const firstParameter = admittedSignature.parameters[0];
    if (admittedSignature.parameters.length === 0 || firstParameter === undefined) refuse();
    if (isCollectionType(firstParameter[1]) !== (bindingKind === 'bound-collection')) refuse();
    bindingName = bindingEntity;
  }
  return ['operation', callKind, qualifiedName, bindingKind, bindingName, admittedSignature.text];
}

function admitChoiceSet(tuple: readonly unknown[]): RegistryChoiceSetOwner {
  const [, scope, first, second] = tuple;
  if (scope === 'global') {
    if (tuple.length !== 3 || !isName(first)) refuse();
    return ['choice-set', 'global', first];
  }
  if (scope === 'local') {
    if (tuple.length !== 4 || !isName(first) || !isName(second)) refuse();
    return ['choice-set', 'local', first, second];
  }
  return refuse();
}

function admitChoiceMember(tuple: readonly unknown[]): RegistryAllocationOwner {
  const [, scope] = tuple;
  if (scope === 'global') {
    if (tuple.length !== 4) refuse();
    const [, , name, value] = tuple;
    if (!isName(name) || !isChoiceValue(value)) refuse();
    return ['choice-member', 'global', name, value === 0 ? 0 : value];
  }
  if (scope === 'local') {
    if (tuple.length !== 5) refuse();
    const [, , entity, field, value] = tuple;
    if (!isName(entity) || !isName(field) || !isChoiceValue(value)) refuse();
    return ['choice-member', 'local', entity, field, value === 0 ? 0 : value];
  }
  return refuse();
}

/** Nested underlying owners are finite: entity, choice-set, operation or configured-form only. */
function admitUnderlyingOwner(raw: unknown): RegistryUnderlyingOwner {
  const tuple = readArray(raw, MAX_OWNER_ARITY);
  const [tag, first, second] = tuple;
  switch (tag) {
    case 'entity':
      if (tuple.length !== 2 || !isName(first)) refuse();
      return ['entity', first];
    case 'configured-form':
      if (tuple.length !== 3 || !isName(first) || !isName(second)) refuse();
      return ['configured-form', first, second];
    case 'choice-set':
      return admitChoiceSet(tuple);
    case 'operation':
      return admitOperation(tuple);
    default:
      return refuse();
  }
}

/**
 * Admits a role-tagged owner: exactly three elements, a role present in the supplied closed
 * table, and an underlying owner whose tag is the single tag that role requires.
 */
function admitRoleOwner(
  tuple: readonly unknown[],
  requiredTags: ReadonlyMap<string, RegistryUnderlyingTag>,
): readonly [string, RegistryUnderlyingOwner] {
  const [, role, underlying] = tuple;
  if (tuple.length !== 3 || typeof role !== 'string') refuse();
  const requiredTag = requiredTags.get(role);
  if (requiredTag === undefined) refuse();
  const admitted = admitUnderlyingOwner(underlying);
  if (admitted[0] !== requiredTag) refuse();
  return [role, admitted];
}

function admitAllocationOwner(tuple: readonly unknown[]): RegistryAllocationOwner {
  const [tag, first, second] = tuple;
  switch (tag) {
    case 'field':
      if (tuple.length !== 3 || !isName(first) || !isName(second)) refuse();
      return ['field', first, second];
    case 'alternate-key':
      if (tuple.length !== 3 || !isName(first) || !isName(second)) refuse();
      return ['alternate-key', first, second];
    case 'choice-set':
      return admitChoiceSet(tuple);
    case 'choice-member':
      return admitChoiceMember(tuple);
    case 'operation':
      return admitOperation(tuple);
    case 'export': {
      const [role, underlying] = admitRoleOwner(tuple, EXPORT_ROLE_UNDERLYING_TAG);
      if (!isExportRole(role)) refuse();
      return ['export', role, underlying];
    }
    case 'file-stem': {
      const [role, underlying] = admitRoleOwner(tuple, FILE_STEM_ROLE_UNDERLYING_TAG);
      if (!isFileStemRole(role)) refuse();
      return ['file-stem', role, underlying];
    }
    default:
      return refuse();
  }
}

function encodeOwner(owner: RegistryAllocationOwner): string {
  const encoded = JSON.stringify(owner);
  if (encoded.length > MAX_OWNER_LENGTH || !ASCII_NO_SPACE_PATTERN.test(encoded)) refuse();
  return encoded;
}

/** Validates the actual input first, then emits the compact canonical owner string (no LF). */
export function serializeRegistryOwner(value: unknown): string {
  return encodeOwner(admitAllocationOwner(readArray(value, MAX_OWNER_ARITY)));
}

/** Parses native JSON, applies the same exact admission, then requires byte-identical re-serialization. */
export function parseRegistryOwner(source: string): RegistryAllocationOwner {
  if (typeof source !== 'string' || source.length > MAX_OWNER_LENGTH) refuse();
  if (!ASCII_NO_SPACE_PATTERN.test(source)) refuse();
  let decoded: unknown;
  try {
    decoded = JSON.parse(source);
  } catch {
    refuse();
  }
  const owner = admitAllocationOwner(readArray(decoded, MAX_OWNER_ARITY));
  if (encodeOwner(owner) !== source) refuse();
  return owner;
}
