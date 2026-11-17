import { composeResult, type ResultQuery } from './query.js';
/**
 * The operation engine (planning/36 section 8.5, 7.1): serializes typed input, builds the Web API request for one Action or Function, runs it
 * through the one existing execution pipeline, and decodes the result strictly. It loads on first use, so a client that never calls an
 * operation never carries it. Nothing here owns transport, retry or auth: actions go through `executeWrite` (never replayed), functions through the
 * context's read execution with the retry profile switched off unless a hand-authored descriptor opts in.
 *
 * Failure model: invalid input or descriptor is a `query` error with outcome `not-submitted`; a successful response that cannot be mapped
 * truthfully is a `mapping` error with outcome `succeeded`. No error echoes a value, a response body or a header.
 */
import { isDataverseError, type EntityRef } from '../index.js';
import type { ReadResponse, WriteContext } from '../internal/read-context.js';
import { isDateOnlyText, isInstantText } from '../internal/temporal.js';
import { contextOfHandle } from '../write/record.js';
import { executeWrite, guarded } from '../write/execute.js';
import { asDescriptor, type FieldView, type HeaderView } from '../read/descriptor.js';
import { validateExecutionOptions } from '../read/execution.js';
import { dataGraph } from '../schema/validate.js';
import { mappingError, queryError } from '../read/errors.js';
import { odataString, serializeLiteral } from '../read/literal.js';
import { decodeScalar, isPlainRecord, mapRow, type MapContext } from '../read/mapping.js';
import type { ExecutionOptions } from '../read/types.js';
import type { OperationDescriptor, OperationRawOptions, OperationRawRequest, OperationType } from './types.js';

const FEATURE = 'operation' as const;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NAMESPACE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const LOGICAL = /^[a-z_][a-z0-9_]*$/;
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const DEFAULT_NAMESPACE = 'Microsoft.Dynamics.CRM';
export const OPERATION_LIMITS = Object.freeze({ maxParameters: 128, maxTypeDepth: 6, maxTypeNodes: 20_000, maxMembers: 10_000, maxProperties: 256, maxItems: 10_000, maxRawParameters: 128, maxRawDepth: 8, maxBinaryChars: 8 * 1024 * 1024 });
/** Range of each Edm integer width (OData CSDL 4.01 section 3.3); a descriptor without `edm` accepts any safe integer. */
const INTEGER_RANGE: Readonly<Record<string, readonly [number, number]>> = { Byte: [0, 255], SByte: [-128, 127], Int16: [-32_768, 32_767], Int32: [-2_147_483_648, 2_147_483_647] };
const PRIMITIVES: ReadonlySet<string> = new Set(['string', 'boolean', 'integer', 'double', 'bigint', 'decimal', 'guid', 'instant', 'dateOnly', 'binary']);

const invalid = (code: string, message: string, path: readonly string[]): never => { throw queryError(code, message, path, FEATURE); };
/** A JavaScript number cannot hold every integer exactly, so an unsafe integer is refused (never rounded) and the message names the property and the exact type to use. */
const unsafeIntegerMessage = (path: readonly string[]): string => `The value${path.length > 0 ? ` of ${path.join(".")}` : ""} is an integer outside the safe range (-9007199254740991 to 9007199254740991), which a JavaScript number cannot hold exactly. Integers outside the safe range must be passed as exact strings: an Int64 string (Int64String, for example "9007199254740993") for an Int64 parameter, or a DecimalString for an exact decimal.`;
const plain = isPlainRecord;

/* ---------- descriptor validation (memoized per descriptor object) ---------- */
const validated = new WeakSet<object>();
interface Budget { nodes: number }

/** True when the whole descriptor graph is frozen, so it cannot change after it was validated (a generated schema is deep-frozen by `createSchema`). */
function deepFrozen(root: unknown): boolean {
  const pending: unknown[] = [root];
  const seen = new Set<unknown>();
  let steps = 0;
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value !== 'object' || value === null || seen.has(value)) continue;
    if (!Object.isFrozen(value) || ++steps > OPERATION_LIMITS.maxTypeNodes * 4) return false;
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) pending.push((value as Record<PropertyKey, unknown>)[key]);
  }
  return true;
}

function checkHeader(value: unknown, path: readonly string[]): HeaderView {
  if (!plain(value) || typeof value.logicalName !== 'string' || !LOGICAL.test(value.logicalName) || typeof value.entitySetName !== 'string' || !IDENTIFIER.test(value.entitySetName) || typeof value.primaryIdField !== 'string' || !LOGICAL.test(value.primaryIdField)) {
    return invalid('OPERATION_DESCRIPTOR_INVALID', 'The entity header of the operation descriptor is invalid.', path);
  }
  return value as unknown as HeaderView;
}

function checkType(type: unknown, path: readonly string[], depth: number, budget: Budget): void {
  budget.nodes += 1;
  if (budget.nodes > OPERATION_LIMITS.maxTypeNodes || depth > OPERATION_LIMITS.maxTypeDepth) invalid('OPERATION_DESCRIPTOR_INVALID', 'The operation type nesting or size exceeds the supported bound.', path);
  if (!plain(type)) return invalid('OPERATION_DESCRIPTOR_INVALID', 'An operation type must be a plain object.', path);
  switch (type.kind) {
    case 'primitive':
      if (typeof type.primitive !== 'string' || !PRIMITIVES.has(type.primitive)) invalid('OPERATION_DESCRIPTOR_INVALID', 'Unsupported primitive type.', path);
      if (type.edm !== undefined && (type.primitive !== 'integer' || typeof type.edm !== 'string' || !Object.hasOwn(INTEGER_RANGE, type.edm))) invalid('OPERATION_DESCRIPTOR_INVALID', 'edm applies only to an integer primitive and must be Byte, SByte, Int16 or Int32.', path);
      return;
    case 'entity':
      if (type.entity !== undefined) checkHeader(type.entity, [...path, 'entity']);
      return;
    case 'enum': {
      if (typeof type.type !== 'string' || !NAMESPACE.test(type.type) || !plain(type.members)) return invalid('OPERATION_DESCRIPTOR_INVALID', 'An enum type needs a qualified name and members.', path);
      const names = Object.keys(type.members);
      if (names.length === 0 || names.length > OPERATION_LIMITS.maxMembers) invalid('OPERATION_DESCRIPTOR_INVALID', 'An enum type needs a bounded, non-empty member set.', path);
      for (const name of names) if (!IDENTIFIER.test(name) || !Number.isSafeInteger((type.members as Record<string, unknown>)[name])) invalid('OPERATION_DESCRIPTOR_INVALID', 'An enum member is invalid.', [...path, name]);
      return;
    }
    case 'complex': {
      if (typeof type.type !== 'string' || !NAMESPACE.test(type.type) || !plain(type.properties)) return invalid('OPERATION_DESCRIPTOR_INVALID', 'A complex type needs a qualified name and properties.', path);
      const names = Object.keys(type.properties);
      if (names.length > OPERATION_LIMITS.maxProperties) invalid('OPERATION_DESCRIPTOR_INVALID', 'A complex type has too many properties.', path);
      for (const name of names) {
        const property = (type.properties as Record<string, unknown>)[name];
        if (!IDENTIFIER.test(name) || !plain(property) || (property.nullable !== undefined && property.nullable !== true)) invalid('OPERATION_DESCRIPTOR_INVALID', 'A complex property is invalid.', [...path, name]);
        if ((property as { readonly nullable?: unknown }).nullable === true && plain((property as { readonly type?: unknown }).type) && ((property as { readonly type: { readonly kind?: unknown } }).type).kind === 'collection') invalid('OPERATION_DESCRIPTOR_INVALID', 'A collection property is never null; mark its items nullable instead.', [...path, name]);
        checkType((property as { readonly type?: unknown }).type, [...path, name], depth + 1, budget);
      }
      return;
    }
    case 'collection':
      if (type.itemsNullable !== undefined && type.itemsNullable !== true) invalid('OPERATION_DESCRIPTOR_INVALID', 'itemsNullable must be true when present.', path);
      checkType(type.of, [...path, 'of'], depth + 1, budget);
      if (plain(type.of) && type.of.kind === 'collection') invalid('OPERATION_DESCRIPTOR_INVALID', 'Collections of collections are not supported.', path);
      return;
    default: return invalid('OPERATION_DESCRIPTOR_INVALID', 'Unsupported operation type kind.', path);
  }
}

function isBinary(type: OperationType): boolean {
  if (type.kind === 'primitive') return type.primitive === 'binary';
  if (type.kind === 'collection') return isBinary(type.of);
  if (type.kind === 'complex') return Object.values(type.properties).some((property) => isBinary(property.type));
  return false;
}

export function validateOperationDescriptor(descriptor: unknown): OperationDescriptor {
  if (typeof descriptor === 'object' && descriptor !== null && validated.has(descriptor)) return descriptor as OperationDescriptor;
  const path = ['operation'];
  try { dataGraph(descriptor); }
  catch { return invalid('OPERATION_DESCRIPTOR_INVALID', 'Operation facts must be bounded acyclic data properties.', path); }
  if (!plain(descriptor)) return invalid('OPERATION_DESCRIPTOR_INVALID', 'An operation descriptor is required.', path);
  if (descriptor.kind !== 'action' && descriptor.kind !== 'function') invalid('OPERATION_DESCRIPTOR_INVALID', 'The operation kind must be action or function.', path);
  if (typeof descriptor.name !== 'string' || !IDENTIFIER.test(descriptor.name)) invalid('OPERATION_DESCRIPTOR_INVALID', 'The operation name is invalid.', path);
  if (descriptor.namespace !== undefined && (typeof descriptor.namespace !== 'string' || !NAMESPACE.test(descriptor.namespace))) invalid('OPERATION_DESCRIPTOR_INVALID', 'The operation namespace is invalid.', path);
  if (descriptor.binding !== undefined) {
    checkHeader(descriptor.binding, [...path, 'binding']);
    if ((descriptor.binding as Record<string, unknown>).collection !== undefined && (descriptor.binding as Record<string, unknown>).collection !== true) invalid('OPERATION_DESCRIPTOR_INVALID', 'The binding collection marker must be true when present.', [...path, 'binding']);
    if (descriptor.namespace === undefined) invalid('OPERATION_DESCRIPTOR_INVALID', 'A bound operation needs its namespace.', path);
  }
  if (descriptor.composable !== undefined && (descriptor.composable !== true || descriptor.kind !== 'function')) invalid('OPERATION_DESCRIPTOR_INVALID', 'Only a Function can be composable (composable: true).', path);
  if (descriptor.retry !== undefined && (descriptor.retry !== 'safe-read' || descriptor.kind !== 'function')) invalid('OPERATION_DESCRIPTOR_INVALID', 'Only a Function may declare the safe-read retry profile.', path);
  if (!plain(descriptor.parameters)) return invalid('OPERATION_DESCRIPTOR_INVALID', 'The operation parameters must be a plain object.', path);
  const budget: Budget = { nodes: 0 };
  const names = Object.keys(descriptor.parameters);
  if (names.length > OPERATION_LIMITS.maxParameters) invalid('OPERATION_DESCRIPTOR_INVALID', 'The operation has too many parameters.', path);
  for (const name of names) {
    const parameter = descriptor.parameters[name];
    if (!IDENTIFIER.test(name) || !plain(parameter) || (parameter.required !== undefined && parameter.required !== true) || (parameter.nullable !== undefined && typeof parameter.nullable !== 'boolean')) return invalid('OPERATION_DESCRIPTOR_INVALID', 'An operation parameter is invalid.', [...path, name]);
    checkType(parameter.type, [...path, name], 0, budget);
    if (descriptor.kind === 'function' && isBinary(parameter.type as OperationType)) invalid('OPERATION_DESCRIPTOR_INVALID', 'A Function cannot take a binary parameter.', [...path, name]);
  }
  if (descriptor.result !== undefined) {
    if (!plain(descriptor.result) || (descriptor.result.nullable !== undefined && descriptor.result.nullable !== true)) invalid('OPERATION_DESCRIPTOR_INVALID', 'The operation result is invalid.', [...path, 'result']);
    checkType((descriptor.result as { readonly type?: unknown }).type, [...path, 'result'], 0, budget);
    const resultType = (descriptor.result as { readonly type?: unknown }).type;
    if ((descriptor.result as { readonly nullable?: unknown }).nullable === true && plain(resultType) && resultType.kind === 'collection') invalid('OPERATION_DESCRIPTOR_INVALID', 'A collection result is never null; mark its items nullable instead.', [...path, 'result']);
  } else if (descriptor.kind === 'function') invalid('OPERATION_DESCRIPTOR_INVALID', 'A Function needs a result.', path);
  // Only a deeply frozen descriptor is remembered: a mutable one is validated again on every call, so editing it after the first call cannot slip past the checks (finding N25).
  if (deepFrozen(descriptor)) validated.add(descriptor);
  return descriptor as unknown as OperationDescriptor;
}

/* ---------- value serialization ---------- */
interface Registry { readonly entities: Readonly<Record<string, unknown>> }

function entityTarget(type: Extract<OperationType, { readonly kind: 'entity' }>, value: unknown, registry: Registry, path: readonly string[]): { readonly header: HeaderView; readonly id: string } {
  if (!plain(value) || typeof value.entity !== 'string' || typeof value.id !== 'string' || !GUID.test(value.id)) return invalid('OPERATION_INPUT_INVALID', 'Expected an entity reference { entity, id }.', path);
  if (type.entity !== undefined) {
    if (value.entity !== type.entity.logicalName) invalid('OPERATION_INPUT_INVALID', 'The entity reference targets a different entity than the operation expects.', path);
    return { header: type.entity as HeaderView, id: value.id.toLowerCase() };
  }
  if (!Object.hasOwn(registry.entities, value.entity)) invalid('OPERATION_ENTITY_UNKNOWN', 'The referenced entity is not part of the registered schema.', path);
  return { header: asDescriptor(registry.entities[value.entity]).header, id: value.id.toLowerCase() };
}

function jsonText(value: string, path: readonly string[]): string {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit === 0) return invalid('OPERATION_INPUT_INVALID', 'NUL is not allowed in text.', path);
    if (unit >= 0xd800 && unit <= 0xdbff) { const next = value.charCodeAt(index + 1); if (!(next >= 0xdc00 && next <= 0xdfff)) return invalid('OPERATION_INPUT_INVALID', 'Text contains a lone surrogate.', path); index += 1; }
    else if (unit >= 0xdc00 && unit <= 0xdfff) return invalid('OPERATION_INPUT_INVALID', 'Text contains a lone surrogate.', path);
  }
  return JSON.stringify(value);
}

/** True when `value` fits the Edm integer width; a descriptor without a width accepts any safe integer. */
function inIntegerRange(value: number, edm: string | undefined): boolean {
  if (edm === undefined || !Object.hasOwn(INTEGER_RANGE, edm)) return true;
  const [low, high] = INTEGER_RANGE[edm] as readonly [number, number];
  return value >= low && value <= high;
}

/** Exact JSON text of one typed value (Int64 and Decimal stay validated number tokens). */
function toJson(type: OperationType, value: unknown, registry: Registry, path: readonly string[]): string {
  switch (type.kind) {
    case 'primitive': return primitiveJson(type.primitive, value, path, type.edm);
    case 'entity': {
      const target = entityTarget(type, value, registry, path);
      return `{"@odata.type":${JSON.stringify(`${DEFAULT_NAMESPACE}.${target.header.logicalName}`)},${JSON.stringify(target.header.primaryIdField)}:${JSON.stringify(target.id)}}`;
    }
    case 'enum':
      if (typeof value !== 'string' || !Object.hasOwn(type.members, value)) return invalid('OPERATION_INPUT_INVALID', 'Expected a member name of the enum.', path);
      return JSON.stringify(value);
    case 'complex': {
      if (!plain(value)) return invalid('OPERATION_INPUT_INVALID', 'Expected an object.', path);
      for (const key of Object.keys(value)) if (!Object.hasOwn(type.properties, key)) invalid('OPERATION_INPUT_UNKNOWN', 'The object has a property the type does not declare.', [...path, key]);
      const parts = [`"@odata.type":${JSON.stringify(type.type)}`];
      for (const [name, property] of Object.entries(type.properties)) {
        const entry = Object.hasOwn(value, name) ? value[name] : undefined;
        if (entry === undefined) { if (property.nullable !== true) invalid('OPERATION_INPUT_REQUIRED', 'A required property is missing.', [...path, name]); continue; }
        if (entry === null) { if (property.nullable !== true) invalid('OPERATION_INPUT_INVALID', 'The property cannot be null.', [...path, name]); parts.push(`${JSON.stringify(name)}:null`); continue; }
        parts.push(`${JSON.stringify(name)}:${toJson(property.type, entry, registry, [...path, name])}`);
      }
      return `{${parts.join(',')}}`;
    }
    case 'collection': {
      if (!Array.isArray(value) || value.length > OPERATION_LIMITS.maxItems) return invalid('OPERATION_INPUT_INVALID', 'Expected a bounded array.', path);
      return `[${value.map((item, index) => (item === null ? (type.itemsNullable === true ? 'null' : invalid('OPERATION_INPUT_INVALID', 'An item of this collection cannot be null.', [...path, String(index)])) : toJson(type.of, item, registry, [...path, String(index)]))).join(',')}]`;
    }
  }
}

function primitiveJson(primitive: string, value: unknown, path: readonly string[], edm?: string): string {
  switch (primitive) {
    case 'string': return typeof value === 'string' ? jsonText(value, path) : invalid('OPERATION_INPUT_INVALID', 'Expected a string.', path);
    case 'boolean': return typeof value === 'boolean' ? String(value) : invalid('OPERATION_INPUT_INVALID', 'Expected a boolean.', path);
    case 'integer': return typeof value === 'number' && Number.isSafeInteger(value) && inIntegerRange(value, edm) ? String(Object.is(value, -0) ? 0 : value) : invalid('OPERATION_INPUT_INVALID', edm !== undefined ? `Expected an integer in the range of Edm.${edm}.` : Number.isInteger(value) ? unsafeIntegerMessage(path) : 'Expected a safe integer.', path);
    case 'double': return typeof value === 'number' && Number.isFinite(value) ? String(Object.is(value, -0) ? 0 : value) : invalid('OPERATION_INPUT_INVALID', 'Expected a finite number.', path);
    case 'bigint': case 'decimal': {
      try { return serializeLiteral({ kind: primitive, logicalName: 'p' }, value).text; }
      catch { return invalid('OPERATION_INPUT_INVALID', primitive === 'bigint' ? 'Expected an Int64 string; JavaScript numbers are not accepted.' : 'Expected an exact decimal string; JavaScript numbers are not accepted.', path); }
    }
    case 'guid': return typeof value === 'string' && GUID.test(value) ? JSON.stringify(value.toLowerCase()) : invalid('OPERATION_INPUT_INVALID', 'Expected a GUID.', path);
    case 'instant': return typeof value === 'string' && isInstantText(value) ? JSON.stringify(value) : invalid('OPERATION_INPUT_INVALID', 'Expected an instant with an offset.', path);
    case 'dateOnly': return typeof value === 'string' && isDateOnlyText(value) ? JSON.stringify(value) : invalid('OPERATION_INPUT_INVALID', 'Expected a DateOnly value.', path);
    default: // binary
      return typeof value === 'string' && value.length <= OPERATION_LIMITS.maxBinaryChars && BASE64.test(value) ? JSON.stringify(value) : invalid('OPERATION_INPUT_INVALID', 'Expected base64 text.', path);
  }
}

/** The URL-literal form of one function parameter value (used behind a parameter alias). */
function toAlias(type: OperationType, value: unknown, registry: Registry, path: readonly string[]): string {
  switch (type.kind) {
    case 'primitive': {
      const primitive = type.primitive;
      if (primitive === 'binary') return invalid('OPERATION_INPUT_INVALID', 'A Function cannot take a binary parameter.', path);
      if (primitive === 'integer' && !(typeof value === 'number' && Number.isSafeInteger(value) && inIntegerRange(value, type.edm))) return invalid('OPERATION_INPUT_INVALID', type.edm !== undefined ? `Expected an integer in the range of Edm.${type.edm}.` : typeof value === 'number' && Number.isInteger(value) ? unsafeIntegerMessage(path) : 'Expected a safe integer.', path);
      const view: FieldView = primitive === 'instant' ? { kind: 'datetime', logicalName: 'p', behavior: 'UserLocal' } : primitive === 'dateOnly' ? { kind: 'datetime', logicalName: 'p', behavior: 'DateOnly' } : { kind: primitive, logicalName: 'p' };
      try { return serializeLiteral(view, value).text; }
      catch { return invalid('OPERATION_INPUT_INVALID', 'The value does not match the parameter type.', path); }
    }
    case 'enum':
      if (typeof value !== 'string' || !Object.hasOwn(type.members, value)) return invalid('OPERATION_INPUT_INVALID', 'Expected a member name of the enum.', path);
      return `${type.type}'${value}'`;
    case 'entity': {
      const target = entityTarget(type, value, registry, path);
      return JSON.stringify({ '@odata.id': `${target.header.entitySetName}(${target.id})` });
    }
    default: return toJson(type, value, registry, path);
  }
}

interface Prepared {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly query?: string;
  readonly bodyText?: string;
}

function entityPath(header: HeaderView, id: string): string { return `${header.entitySetName}(${id})`; }

/** The path prefix of a bound operation: the record for a record-bound one, the entity set for a collection-bound one, nothing for an unbound one (which takes no record). */
function boundPath(descriptor: OperationDescriptor, bound: unknown, registry: Registry): string | undefined {
  if (descriptor.binding === undefined) {
    if (bound !== undefined) invalid('OPERATION_TARGET_UNEXPECTED', 'The operation is not bound to a record.', ['target']);
    return undefined;
  }
  if (descriptor.binding.collection === true) {
    if (bound !== undefined) invalid('OPERATION_TARGET_UNEXPECTED', 'The operation is bound to a collection, not to a record.', ['target']);
    return descriptor.binding.entitySetName;
  }
  const checked = entityTarget({ kind: 'entity', entity: descriptor.binding }, bound, registry, ['target']);
  return entityPath(checked.header, checked.id);
}

function prepare(descriptor: OperationDescriptor, bound: unknown, input: unknown, registry: Registry): Prepared {
  const prefix = boundPath(descriptor, bound, registry);
  const parameters = Object.entries(descriptor.parameters);
  let supplied: Readonly<Record<string, unknown>> = {};
  if (parameters.length > 0) {
    if (!plain(input)) return invalid('OPERATION_INPUT_INVALID', 'The operation input must be an object.', ['input']);
    for (const key of Object.keys(input)) if (!Object.hasOwn(descriptor.parameters, key)) invalid('OPERATION_INPUT_UNKNOWN', 'The input has a parameter the operation does not declare.', ['input', key]);
    supplied = input;
  } else if (input !== undefined) invalid('OPERATION_INPUT_UNEXPECTED', 'The operation takes no input.', ['input']);
  const qualified = descriptor.binding === undefined ? descriptor.name : `${descriptor.namespace}.${descriptor.name}`;
  const name = prefix === undefined ? qualified : `${prefix}/${qualified}`;
  const present: [string, OperationDescriptor['parameters'][string], unknown][] = [];
  for (const [key, parameter] of parameters) {
    const value = Object.hasOwn(supplied, key) ? supplied[key] : undefined;
    if (value === undefined) { if (parameter.required === true) invalid('OPERATION_INPUT_REQUIRED', 'A required parameter is missing.', ['input', key]); continue; }
    // Presence and null are separate facts. Without a stated `nullable`, a required parameter cannot be null and any other can (hand-authored descriptors).
    if (value === null && (parameter.nullable === undefined ? parameter.required === true : !parameter.nullable)) invalid('OPERATION_INPUT_INVALID', 'The parameter cannot be null.', ['input', key]);
    present.push([key, parameter, value]);
  }
  if (descriptor.kind === 'action') {
    const body = present.map(([key, parameter, value]) => `${JSON.stringify(key)}:${value === null ? 'null' : toJson(parameter.type, value, registry, ['input', key])}`);
    return { method: 'POST', path: name, bodyText: `{${body.join(',')}}` };
  }
  const bindings: string[] = [];
  const query: string[] = [];
  present.forEach(([key, parameter, value], index) => {
    const alias = `@p${index + 1}`;
    bindings.push(`${key}=${alias}`);
    query.push(`${alias}=${encodeURIComponent(value === null ? 'null' : toAlias(parameter.type, value, registry, ['input', key]))}`);
  });
  return { method: 'GET', path: `${name}(${bindings.join(',')})`, ...(query.length > 0 ? { query: query.join('&') } : {}) };
}

/* ---------- response decoding ---------- */
function resultFailure(code: string, message: string, ctx: MapContext, path: readonly string[]): never { throw mappingError(code, message, ctx.status, path, FEATURE); }

const SCALAR_VIEW: Readonly<Record<string, FieldView>> = {
  string: { kind: 'string', logicalName: 'p' }, boolean: { kind: 'boolean', logicalName: 'p' }, integer: { kind: 'integer', logicalName: 'p' }, double: { kind: 'double', logicalName: 'p' },
  bigint: { kind: 'bigint', logicalName: 'p' }, decimal: { kind: 'decimal', logicalName: 'p' }, guid: { kind: 'guid', logicalName: 'p' },
  instant: { kind: 'datetime', logicalName: 'p', behavior: 'UserLocal' }, dateOnly: { kind: 'datetime', logicalName: 'p', behavior: 'DateOnly' },
};

function odataTypeEntity(raw: Readonly<Record<string, unknown>>): string | undefined {
  const value = raw['@odata.type'];
  if (typeof value !== 'string') return undefined;
  const match = /^#?(?:[A-Za-z_][A-Za-z0-9_]*\.)+([a-z_][a-z0-9_]*)$/.exec(value);
  return match?.[1];
}

function decodeEntity(type: Extract<OperationType, { readonly kind: 'entity' }>, value: unknown, registry: Registry, ctx: MapContext, path: readonly string[]): EntityRef<string> {
  if (!isPlainRecord(value)) return resultFailure('MAPPING_ROW_INVALID', 'Expected an entity object.', ctx, path);
  const annotated = odataTypeEntity(value);
  let header: HeaderView;
  if (type.entity !== undefined) {
    if (annotated !== undefined && annotated !== type.entity.logicalName) return resultFailure('MAPPING_ENTITY_MISMATCH', 'The returned entity differs from the declared entity.', ctx, path);
    header = type.entity as HeaderView;
  } else {
    if (annotated === undefined || !Object.hasOwn(registry.entities, annotated)) return resultFailure('MAPPING_ENTITY_UNKNOWN', 'The returned entity is not part of the registered schema.', ctx, path);
    header = asDescriptor(registry.entities[annotated]).header;
  }
  const id = value[header.primaryIdField];
  if (typeof id !== 'string' || !GUID.test(id)) return resultFailure('MISSING_ENTITY_ID', 'The returned entity has no valid identifier.', ctx, path);
  return Object.freeze({ entity: header.logicalName, id: id.toLowerCase() }) as unknown as EntityRef<string>;
}

function decodeValue(type: OperationType, value: unknown, nullable: boolean, registry: Registry, ctx: MapContext, path: readonly string[]): unknown {
  if (value === null) return nullable ? null : resultFailure('MAPPING_FIELD_TYPE', 'A value the operation declares as non-null was null.', ctx, path);
  switch (type.kind) {
    case 'primitive':
      if (type.primitive === 'binary') return typeof value === 'string' && BASE64.test(value) ? value : resultFailure('MAPPING_FIELD_TYPE', 'Expected base64 text.', ctx, path);
    {
      const decoded = decodeScalar(SCALAR_VIEW[type.primitive] as FieldView, value, ctx, path);
      if (type.primitive === 'integer' && typeof decoded === 'number' && !inIntegerRange(decoded, type.edm)) return resultFailure('MAPPING_FIELD_TYPE', `The integer is outside the range of Edm.${type.edm}.`, ctx, path);
      return decoded;
    }
    case 'enum':
      return typeof value === 'string' && Object.hasOwn(type.members, value) ? value : resultFailure('MAPPING_FIELD_TYPE', 'Expected a member name of the enum.', ctx, path);
    case 'entity': return decodeEntity(type, value, registry, ctx, path);
    case 'complex': {
      if (!isPlainRecord(value)) return resultFailure('MAPPING_ROW_INVALID', 'Expected a complex value.', ctx, path);
      const out: Record<string, unknown> = {};
      for (const [name, property] of Object.entries(type.properties)) {
        const nullableProperty = property.nullable === true;
        if (!Object.hasOwn(value, name)) { if (nullableProperty) { out[name] = null; continue; } return resultFailure('MAPPING_FIELD_MISSING', 'A declared property is missing from the response.', ctx, [...path, name]); }
        out[name] = decodeValue(property.type, value[name], nullableProperty, registry, ctx, [...path, name]);
      }
      return Object.freeze(out);
    }
    case 'collection': {
      if (!Array.isArray(value) || value.length > OPERATION_LIMITS.maxItems) return resultFailure('MAPPING_EXPANSION_CARDINALITY', 'Expected a bounded array.', ctx, path);
      return Object.freeze(value.map((item, index) => decodeValue(type.of, item, type.itemsNullable === true, registry, ctx, [...path, String(index)])));
    }
  }
}

function decodeResult(descriptor: OperationDescriptor, response: ReadResponse, registry: Registry, composition?: ResultQuery): unknown {
  const result = descriptor.result;
  if (result === undefined) return undefined;
  const ctx: MapContext = { status: response.status, feature: FEATURE, ...(response.requestId === undefined ? {} : { requestId: response.requestId }) };
  const nullable = result.nullable === true;
  const body = response.body;
  if (body === undefined || response.status === 204) {
    return nullable ? null : resultFailure('MAPPING_RESULT_MISSING', 'The operation returned no content for a non-null result.', ctx, ['result']);
  }
  const wrapped = result.type.kind === 'primitive' || result.type.kind === 'enum' || result.type.kind === 'collection';
  if (wrapped) {
    if (!isPlainRecord(body) || !Object.hasOwn(body, 'value')) return resultFailure('MAPPING_RESULT_INVALID', 'The response has no value envelope.', ctx, ['result']);
    const value = body.value;
    if (composition?.codec !== undefined && value !== null) {
      if (!Array.isArray(value) || value.length > OPERATION_LIMITS.maxItems) return resultFailure('MAPPING_EXPANSION_CARDINALITY', 'Expected a bounded array.', ctx, ['result']);
      return Object.freeze(value.map((row, index) => {
        const path = ['result', String(index)];
        if (row === null && composition.type.itemsNullable === true) return null;
        decodeEntity(composition.type.of as Extract<OperationType, { kind: 'entity' }>, row, registry, ctx, path);
        return dataGraph(mapRow(composition.codec!, row, ctx, path), true);
      }));
    }
    return decodeValue(composition?.type ?? result.type, value, nullable, registry, ctx, ['result']);
  }
  return decodeValue(result.type, body, nullable, registry, ctx, ['result']);
}

/* ---------- execution ---------- */
const registryOf = (context: WriteContext): Registry => ({ entities: context.entities });

function executionOptions(value: unknown, kind: 'action' | 'function', retry: 'safe-read' | undefined): ExecutionOptions {
  const checked = validateExecutionOptions(value);
  if (checked.formatted !== undefined) invalid('OPERATION_OPTION_INVALID', 'The formatted option does not apply to an operation.', ['options', 'formatted']);
  if (checked.retry === 'safe-read' && (kind === 'action' || retry === undefined)) invalid('OPERATION_RETRY_UNSUPPORTED', 'This operation is never replayed; only a hand-authored Function may opt in to the safe-read profile.', ['options', 'retry']);
  return checked;
}

async function dispatch(context: WriteContext, prepared: Prepared, execution: ExecutionOptions, retry: 'never' | 'safe-read'): Promise<ReadResponse> {
  const url = context.webApiUrl(prepared.path, prepared.query, FEATURE);
  if (prepared.method === 'POST') {
    const { retry: _retry, ...shared } = execution;
    void _retry;
    return executeWrite(context, { method: 'POST', url, bodyText: prepared.bodyText as string, options: shared, replay: false, feature: FEATURE });
  }
  return context.execute({ profile: 'web-api', method: 'GET', url, options: { ...execution, retry }, feature: FEATURE });
}

async function run(context: WriteContext, descriptor: OperationDescriptor, bound: unknown, input: unknown, options: unknown, generated = false): Promise<unknown> {
  const registry = registryOf(context);
  let composition: ResultQuery | undefined;
  if (generated && plain(options) && Object.hasOwn(options, 'query')) {
    const { query, ...shared } = options;
    composition = composeResult(descriptor, context.entities, query, (type, value) => toAlias(type, value, registry, ['options', 'query', 'where']));
    options = shared;
  }
  const execution = executionOptions(options, descriptor.kind, descriptor.retry);
  const base = prepare(descriptor, bound, input, registry);
  const prepared = composition === undefined ? base : { ...base, query: [base.query, composition.query].filter(Boolean).join('&') };
  const retry = descriptor.retry === 'safe-read' && execution.retry !== 'never' ? 'safe-read' : 'never';
  return decodeResult(descriptor, await dispatch(context, prepared, execution, retry), registry, composition);
}

/** The generated call: `(target?, input?, options?)` positions follow the descriptor. */
export function invoke(context: WriteContext, descriptor: unknown, args: readonly unknown[]): Promise<unknown> {
  return guarded(context, async () => {
    const checked = validateOperationDescriptor(descriptor);
    let position = 0;
    const bound = checked.binding === undefined || checked.binding.collection === true ? undefined : args[position++];
    const input = Object.keys(checked.parameters).length === 0 ? undefined : args[position++];
    const options = args[position++];
    if (args.length > position) invalid('OPERATION_ARGUMENTS_INVALID', 'Too many arguments for the operation.', ['arguments']);
    return run(context, checked, bound, input, options, true);
  });
}

/** `createOperations(client).execute(descriptor, input, { boundTo?, ...options })`. */
export function executeDescriptor(context: WriteContext, descriptor: unknown, input: unknown, adapterOptions: unknown): Promise<unknown> {
  return guarded(context, async () => {
    const checked = validateOperationDescriptor(descriptor);
    let bound: unknown;
    let options: unknown = adapterOptions;
    if (adapterOptions !== undefined) {
      if (!plain(adapterOptions)) return invalid('OPERATION_OPTION_INVALID', 'The options must be an object.', ['options']);
      const { boundTo, ...rest } = adapterOptions;
      bound = boundTo;
      options = rest;
    }
    return run(context, checked, bound, input, options);
  });
}

/* ---------- raw operations ---------- */
function rawJson(value: unknown, registry: Registry, depth: number, path: readonly string[]): string {
  if (depth > OPERATION_LIMITS.maxRawDepth) return invalid('OPERATION_INPUT_INVALID', 'The raw parameter nests too deeply.', path);
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string': return jsonText(value, path);
    case 'boolean': return String(value);
    case 'number':
      if (!Number.isFinite(value)) return invalid('OPERATION_INPUT_INVALID', 'Numbers must be finite.', path);
      // A JavaScript number cannot hold every integer exactly: pass large integers and exact decimals as strings (Int64String or DecimalString).
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) return invalid('OPERATION_INPUT_INVALID', unsafeIntegerMessage(path), path);
      return String(Object.is(value, -0) ? 0 : value);
    case 'object': {
      if (Array.isArray(value)) {
        if (value.length > OPERATION_LIMITS.maxItems) return invalid('OPERATION_INPUT_INVALID', 'The array is too long.', path);
        return `[${value.map((item, index) => rawJson(item, registry, depth + 1, [...path, String(index)])).join(',')}]`;
      }
      if (!plain(value)) return invalid('OPERATION_INPUT_INVALID', 'Only plain JSON values are accepted.', path);
      if (isRegisteredRef(value, registry)) return toJson({ kind: 'entity' }, value, registry, path);
      const keys = Object.keys(value);
      if (keys.length > OPERATION_LIMITS.maxRawParameters) return invalid('OPERATION_INPUT_INVALID', 'The object has too many properties.', path);
      return `{${keys.map((key) => {
        // `__proto__` is the one name that cannot be an own key of a plain object; every other name (including `constructor`) is data.
        if (key === '__proto__') invalid('OPERATION_INPUT_INVALID', 'The property name is not allowed.', [...path, key]);
        return `${JSON.stringify(key)}:${rawJson(value[key], registry, depth + 1, [...path, key])}`;
      }).join(',')}}`;
    }
    default: return invalid('OPERATION_INPUT_INVALID', 'Only plain JSON values are accepted.', path);
  }
}

/** `{ entity, id }` of a schema-registered entity is an entity reference; any other object is data. */
function isRegisteredRef(value: Readonly<Record<string, unknown>>, registry: Registry): boolean {
  return Object.keys(value).length === 2 && typeof value.entity === 'string' && typeof value.id === 'string' && Object.hasOwn(registry.entities, value.entity);
}

function rawAlias(value: unknown, registry: Registry, path: readonly string[]): string {
  if (typeof value === 'string') { try { return odataString(value); } catch { return invalid('OPERATION_INPUT_INVALID', 'The text cannot be sent as a literal.', path); } }
  if (plain(value) && isRegisteredRef(value, registry)) return toAlias({ kind: 'entity' }, value, registry, path);
  return rawJson(value, registry, 0, path);
}

function prepareRaw(request: OperationRawRequest, registry: Registry): Prepared {
  if (!plain(request) || (request.kind !== 'action' && request.kind !== 'function') || typeof request.name !== 'string' || !IDENTIFIER.test(request.name)) return invalid('OPERATION_REQUEST_INVALID', 'A raw operation needs kind and a valid name.', ['request']);
  if (request.namespace !== undefined && (typeof request.namespace !== 'string' || !NAMESPACE.test(request.namespace))) invalid('OPERATION_REQUEST_INVALID', 'The namespace is invalid.', ['request', 'namespace']);
  if (request.kind === 'function' && request.boundTo === undefined && request.namespace !== undefined) invalid('OPERATION_REQUEST_INVALID', 'An unbound function is invoked by its bare name; a namespace is only valid for an action or a bound operation.', ['request', 'namespace']);
  let prefix: string | undefined;
  if (request.boundTo !== undefined) {
    const checked = entityTarget({ kind: 'entity' }, request.boundTo, registry, ['request', 'boundTo']);
    prefix = entityPath(checked.header, checked.id);
  }
  const parameters = request.parameters ?? {};
  if (!plain(parameters)) return invalid('OPERATION_REQUEST_INVALID', 'The parameters must be an object.', ['request', 'parameters']);
  const keys = Object.keys(parameters);
  if (keys.length > OPERATION_LIMITS.maxRawParameters) invalid('OPERATION_REQUEST_INVALID', 'Too many parameters.', ['request', 'parameters']);
  for (const key of keys) if (!IDENTIFIER.test(key)) invalid('OPERATION_REQUEST_INVALID', 'A parameter name is invalid.', ['request', 'parameters', key]);
  const qualified = prefix === undefined ? (request.namespace === undefined ? request.name : `${request.namespace}.${request.name}`) : `${request.namespace ?? DEFAULT_NAMESPACE}.${request.name}`;
  const name = prefix === undefined ? qualified : `${prefix}/${qualified}`;
  const present = keys.filter((key) => parameters[key] !== undefined);
  if (request.kind === 'action') return { method: 'POST', path: name, bodyText: `{${present.map((key) => `${JSON.stringify(key)}:${rawJson(parameters[key], registry, 0, ['request', 'parameters', key])}`).join(',')}}` };
  const bindings = present.map((key, index) => `${key}=@p${index + 1}`);
  const query = present.map((key, index) => `@p${index + 1}=${encodeURIComponent(rawAlias(parameters[key], registry, ['request', 'parameters', key]))}`);
  return { method: 'GET', path: `${name}(${bindings.join(',')})`, ...(query.length > 0 ? { query: query.join('&') } : {}) };
}

export function executeRaw<Decoded>(context: WriteContext, request: OperationRawRequest, rawOptions: OperationRawOptions<Decoded>): Promise<Decoded> {
  return guarded(context, async () => {
    if (!plain(rawOptions) || typeof rawOptions.decode !== 'function') return invalid('OPERATION_OPTION_INVALID', 'executeRaw requires a decode function.', ['options', 'decode']);
    const { decode, ...rest } = rawOptions;
    const registry = registryOf(context);
    const execution = executionOptions(rest, request?.kind, undefined);
    const response = await dispatch(context, prepareRaw(request, registry), execution, 'never');
    try { return decode(Object.freeze({ status: response.status, headers: response.headers, body: response.body })); }
    catch (error) {
      if (isDataverseError(error)) throw error;
      throw mappingError('OPERATION_DECODE_FAILED', 'The decoder rejected the operation response.', response.status, ['result'], FEATURE);
    }
  });
}

/* ---------- record.calculateRollup ---------- */
/** `record.calculateRollup(field, options?)`: the official `CalculateRollupField` function, mapped to identity and the requested rollup field only. */
export function calculateRollup(handle: object, selector: unknown, options?: unknown): Promise<unknown> {
  const context = contextOfHandle(handle) as WriteContext | undefined;
  if (context === undefined) throw queryError('ROLLUP_HANDLE_INVALID', 'calculateRollup requires a record handle.', ['record'], FEATURE);
  return guarded(context, async () => {
    const { entity, id } = handle as unknown as { readonly entity: string; readonly id: string };
    const descriptor = asDescriptor(context.entities[entity]);
    // The selector is the property KEY or the generated field descriptor; the key is what the result exposes, the logical name is what the wire carries.
    const name = typeof selector === 'string' ? selector : Object.keys(descriptor.fields).find((candidate) => descriptor.fields[candidate] === selector);
    if (typeof name !== 'string' || !Object.hasOwn(descriptor.fields, name)) return invalid('ROLLUP_FIELD_UNKNOWN', 'The field is not part of the generated entity.', ['field']);
    const field = descriptor.fields[name] as FieldView & { readonly rollup?: true };
    if (typeof selector === 'object' && selector !== null && selector !== field) invalid('ROLLUP_FIELD_FOREIGN', 'The field descriptor does not belong to this entity.', ['field']);
    if (field.rollup !== true) invalid('ROLLUP_FIELD_INVALID', 'The field is not a generated rollup field.', ['field']);
    const wire = field.logicalName;
    const execution = executionOptions(options, 'function', undefined);
    // CalculateRollupField is an UNBOUND Function (Microsoft Learn: no "Bound entities", unbound in Xrm.WebApi): `Target` is the record as an entity reference and `FieldName` the rollup column's logical name.
    const prepared: Prepared = { method: 'GET', path: 'CalculateRollupField(Target=@p1,FieldName=@p2)', query: `@p1=${encodeURIComponent(toAlias({ kind: 'entity', entity: descriptor.header }, { entity, id }, registryOf(context), ['record']))}&@p2=${encodeURIComponent(odataString(wire))}` };
    const response = await dispatch(context, prepared, execution, 'never');
    const ctx: MapContext = { status: response.status, feature: FEATURE, ...(response.requestId === undefined ? {} : { requestId: response.requestId }) };
    const body = response.body;
    if (!isPlainRecord(body)) return resultFailure('MAPPING_ROW_INVALID', 'The rollup response is not an entity object.', ctx, ['result']);
    const returned = body[descriptor.header.primaryIdField];
    if (typeof returned !== 'string' || !GUID.test(returned)) return resultFailure('MISSING_ENTITY_ID', 'The rollup response has no valid entity identifier.', ctx, ['result']);
    if (returned.toLowerCase() !== id) return resultFailure('MAPPING_ENTITY_MISMATCH', 'The rollup response identifies a different record.', ctx, ['result']);
    if (!Object.hasOwn(body, wire)) return resultFailure('MAPPING_FIELD_MISSING', 'The rollup field is missing from the response.', ctx, ['result', wire]);
    return Object.freeze({ id, field: name, value: decodeScalar(field, body[wire], ctx, ['result', wire]) });
  });
}
