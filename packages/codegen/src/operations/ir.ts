/**
 * The canonical operation IR (planning/13): kind, binding, ordered parameters, result and type shapes, with every referenced enum and complex
 * type inlined, so the emitter and the offline snapshot need no CSDL and no XML node ever reaches them. Retry classification is not part of
 * the IR on purpose: CSDL cannot prove replay safety, so generated descriptors are never vetted (planning/10, planning/13, planning/36).
 */
import { fail } from '../errors.js';
import { compareCodeUnits } from '../util/json.js';

export const OPERATION_LIMITS = Object.freeze({
  maxOperations: 2_000,
  maxParameters: 128,
  maxTypeDepth: 6,
  maxComplexProperties: 256,
  maxEnumMembers: 10_000,
  maxTypeNodes: 20_000,
});

export type PrimitiveKind = 'string' | 'boolean' | 'integer' | 'double' | 'bigint' | 'decimal' | 'guid' | 'instant' | 'dateOnly' | 'binary';
export const PRIMITIVE_KINDS: ReadonlySet<string> = new Set<PrimitiveKind>(['string', 'boolean', 'integer', 'double', 'bigint', 'decimal', 'guid', 'instant', 'dateOnly', 'binary']);

/** Width of an Edm integer type; its range is part of the contract (Edm.Byte 0..255, Edm.SByte -128..127, Edm.Int16, Edm.Int32). Absent for every non-integer primitive. */
export type IntegerWidth = 'Byte' | 'SByte' | 'Int16' | 'Int32';
export const INTEGER_WIDTHS: ReadonlySet<string> = new Set<IntegerWidth>(['Byte', 'SByte', 'Int16', 'Int32']);

export type TypeIr =
  | { readonly kind: 'primitive'; readonly primitive: PrimitiveKind; /** Present exactly for `integer` primitives that come from an Edm integer type. */ readonly edm?: IntegerWidth }
  /** `entity` is a selected entity's logical name; absent for the dynamic base entity (`crmbaseentity` / `Edm.EntityType`). */
  | { readonly kind: 'entity'; readonly entity?: string }
  | { readonly kind: 'enum'; readonly type: string; readonly members: readonly { readonly name: string; readonly value: number }[] }
  | { readonly kind: 'complex'; readonly type: string; readonly properties: readonly PropertyIr[] }
  /**
   * `itemsNullable`: whether an item may be null. For a collection-valued property or return type the CSDL `Nullable` facet applies to the ITEMS (OData CSDL 4.01 sections 7.2.1 and 12.8) and
   * the collection itself is never null; for a parameter the facet is not stated for items, so items are non-null (fail closed).
   */
  | { readonly kind: 'collection'; readonly of: TypeIr; readonly itemsNullable: boolean };
/** `nullable` of a property whose type is a collection is always false: the facet moved to the collection's `itemsNullable`. */
export interface PropertyIr { readonly name: string; readonly type: TypeIr; readonly nullable: boolean }
/**
 * `required` is PRESENCE: the caller must supply the parameter. A Function parameter is omittable only when it carries `Core.OptionalParameter`; an Action parameter is omittable when it is nullable
 * or optional (OData Protocol 4.01 sections 11.5.4.1 and 11.5.5.1). `nullable` is VALUE: whether `null` is a valid value (CSDL `Nullable`, default true). The two are independent.
 */
export interface ParameterIr { readonly name: string; readonly type: TypeIr; readonly required: boolean; readonly nullable: boolean }
export interface OperationIr {
  readonly kind: 'action' | 'function';
  readonly namespace: string;
  readonly name: string;
  /** Only for a function: CSDL IsComposable. */
  readonly composable: boolean;
  /**
   * Logical name of the binding type; absent for an unbound operation. `collection` marks an operation bound to the entity SET (`Collection(T)` binding parameter): it takes no record and is addressed
   * as `<entity set>/<namespace>.<name>`.
   */
  readonly binding?: { readonly entity: string; readonly collection?: true };
  /** CSDL order, binding parameter excluded. */
  readonly parameters: readonly ParameterIr[];
  /** `nullable` of a collection result is always false (see `itemsNullable`). */
  readonly result?: { readonly type: TypeIr; readonly nullable: boolean };
}

export const operationKey = (operation: Pick<OperationIr, 'namespace' | 'name' | 'binding'>): string => `${operation.namespace}.${operation.name}@${operation.binding?.entity ?? ''}${operation.binding?.collection === true ? '[]' : ''}`;

const NAMESPACE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LOGICAL_NAME = /^[a-z_][a-z0-9_]*$/;

function bad(path: string, reason: string): never {
  throw fail('state', 'CODEGEN_SNAPSHOT_INVALID', `Snapshot is invalid at ${path}: ${reason}. Regenerate from live metadata or restore the reviewed snapshot.`);
}
type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);
function rec(value: unknown, path: string, allowed: readonly string[]): Rec {
  if (!isRec(value)) return bad(path, 'expected an object');
  for (const key of Object.keys(value)) if (!allowed.includes(key)) bad(`${path}.${key}`, 'unknown field');
  return value;
}
function str(value: unknown, path: string, pattern: RegExp, max = 512): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || !pattern.test(value)) return bad(path, 'invalid string');
  return value;
}
function bool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') return bad(path, 'expected a boolean');
  return value;
}
function list(value: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) return bad(path, 'expected a bounded array');
  return value;
}

interface Budget { nodes: number }
function readType(value: unknown, path: string, depth: number, budget: Budget): TypeIr {
  budget.nodes += 1;
  if (budget.nodes > OPERATION_LIMITS.maxTypeNodes || depth > OPERATION_LIMITS.maxTypeDepth) return bad(path, 'type nesting or size exceeds the supported bound');
  const source = rec(value, path, ['kind', 'primitive', 'edm', 'entity', 'type', 'members', 'properties', 'of', 'itemsNullable']);
  switch (source.kind) {
    case 'primitive': {
      const primitive = source.primitive;
      if (typeof primitive !== 'string' || !PRIMITIVE_KINDS.has(primitive) || Object.keys(source).some((key) => key !== 'kind' && key !== 'primitive' && key !== 'edm')) return bad(path, 'invalid primitive type');
      if (source.edm !== undefined && (primitive !== 'integer' || typeof source.edm !== 'string' || !INTEGER_WIDTHS.has(source.edm))) return bad(`${path}.edm`, 'edm applies only to an integer primitive and must be Byte, SByte, Int16 or Int32');
      return { kind: 'primitive', primitive: primitive as PrimitiveKind, ...(source.edm === undefined ? {} : { edm: source.edm as IntegerWidth }) };
    }
    case 'entity': {
      if (Object.keys(source).some((key) => key !== 'kind' && key !== 'entity')) return bad(path, 'invalid entity type');
      return source.entity === undefined ? { kind: 'entity' } : { kind: 'entity', entity: str(source.entity, `${path}.entity`, LOGICAL_NAME, 256) };
    }
    case 'enum': {
      if (Object.keys(source).some((key) => key !== 'kind' && key !== 'type' && key !== 'members')) return bad(path, 'invalid enum type');
      const members = list(source.members, `${path}.members`, OPERATION_LIMITS.maxEnumMembers).map((member, index) => {
        const item = rec(member, `${path}.members[${index}]`, ['name', 'value']);
        const memberValue = item.value;
        if (typeof memberValue !== 'number' || !Number.isSafeInteger(memberValue)) return bad(`${path}.members[${index}].value`, 'invalid integer');
        return { name: str(item.name, `${path}.members[${index}].name`, IDENTIFIER, 256), value: memberValue };
      });
      if (members.length === 0) bad(`${path}.members`, 'an enum needs members');
      for (let index = 1; index < members.length; index += 1) if (compareCodeUnits((members[index - 1] as { name: string }).name, (members[index] as { name: string }).name) >= 0) bad(`${path}.members`, 'members must be unique and sorted by name');
      return { kind: 'enum', type: str(source.type, `${path}.type`, NAMESPACE, 512), members };
    }
    case 'complex': {
      if (Object.keys(source).some((key) => key !== 'kind' && key !== 'type' && key !== 'properties')) return bad(path, 'invalid complex type');
      const properties = readProperties(source.properties, `${path}.properties`, depth + 1, budget);
      return { kind: 'complex', type: str(source.type, `${path}.type`, NAMESPACE, 512), properties };
    }
    case 'collection': {
      if (Object.keys(source).some((key) => key !== 'kind' && key !== 'of' && key !== 'itemsNullable')) return bad(path, 'invalid collection type');
      const of = readType(source.of, `${path}.of`, depth + 1, budget);
      if (of.kind === 'collection') return bad(`${path}.of`, 'collections of collections are not supported');
      return { kind: 'collection', of, itemsNullable: bool(source.itemsNullable, `${path}.itemsNullable`) };
    }
    default: return bad(`${path}.kind`, 'unsupported type kind');
  }
}
function readProperties(value: unknown, path: string, depth: number, budget: Budget): PropertyIr[] {
  const properties = list(value, path, OPERATION_LIMITS.maxComplexProperties).map((entry, index): PropertyIr => {
    const item = rec(entry, `${path}[${index}]`, ['name', 'type', 'nullable']);
    const type = readType(item.type, `${path}[${index}].type`, depth, budget);
    const nullable = bool(item.nullable, `${path}[${index}].nullable`);
    if (type.kind === 'collection' && nullable) bad(`${path}[${index}].nullable`, 'a collection property is never null; its Nullable facet is the items\' (itemsNullable)');
    return { name: str(item.name, `${path}[${index}].name`, IDENTIFIER, 256), type, nullable };
  });
  for (let index = 1; index < properties.length; index += 1) if (compareCodeUnits((properties[index - 1] as PropertyIr).name, (properties[index] as PropertyIr).name) >= 0) bad(path, 'properties must be unique and sorted by name');
  return properties;
}

/** Strictly validates the `operations` snapshot section. Order is canonical: sorted by namespace, name, then binding entity. */
export function readOperations(value: unknown, path: string, entityNames: ReadonlySet<string>): OperationIr[] {
  const budget: Budget = { nodes: 0 };
  const operations = list(value, path, OPERATION_LIMITS.maxOperations).map((entry, index): OperationIr => {
    const at = `${path}[${index}]`;
    const source = rec(entry, at, ['kind', 'namespace', 'name', 'composable', 'binding', 'parameters', 'result']);
    const kind = source.kind;
    if (kind !== 'action' && kind !== 'function') return bad(`${at}.kind`, 'unsupported operation kind');
    const composable = bool(source.composable, `${at}.composable`);
    if (composable && kind !== 'function') bad(`${at}.composable`, 'only a function can be composable');
    const bindingSource = source.binding === undefined ? undefined : rec(source.binding, `${at}.binding`, ['entity', 'collection']);
    if (bindingSource?.collection !== undefined && bindingSource.collection !== true) bad(`${at}.binding.collection`, 'collection must be true when present');
    const binding = bindingSource === undefined ? undefined : { entity: str(bindingSource.entity, `${at}.binding.entity`, LOGICAL_NAME, 256), ...(bindingSource.collection === true ? { collection: true as const } : {}) };
    if (binding && !entityNames.has(binding.entity)) bad(`${at}.binding.entity`, `${binding.entity} is not a selected entity`);
    const parameters = list(source.parameters, `${at}.parameters`, OPERATION_LIMITS.maxParameters).map((parameter, parameterIndex): ParameterIr => {
      const item = rec(parameter, `${at}.parameters[${parameterIndex}]`, ['name', 'type', 'required', 'nullable']);
      return { name: str(item.name, `${at}.parameters[${parameterIndex}].name`, IDENTIFIER, 256), type: readType(item.type, `${at}.parameters[${parameterIndex}].type`, 0, budget), required: bool(item.required, `${at}.parameters[${parameterIndex}].required`), nullable: bool(item.nullable, `${at}.parameters[${parameterIndex}].nullable`) };
    });
    const names = new Set<string>();
    for (const parameter of parameters) {
      if (names.has(parameter.name)) bad(`${at}.parameters`, `parameter ${parameter.name} is repeated`);
      names.add(parameter.name);
    }
    let result: OperationIr['result'];
    if (source.result !== undefined) {
      const item = rec(source.result, `${at}.result`, ['type', 'nullable']);
      result = { type: readType(item.type, `${at}.result.type`, 0, budget), nullable: bool(item.nullable, `${at}.result.nullable`) };
      if (result.type.kind === 'collection' && result.nullable) bad(`${at}.result.nullable`, 'a collection result is never null; its Nullable facet is the items\' (itemsNullable)');
    }
    if (kind === 'function' && result === undefined) bad(`${at}.result`, 'a function needs a result');
    return {
      kind, namespace: str(source.namespace, `${at}.namespace`, NAMESPACE, 512), name: str(source.name, `${at}.name`, IDENTIFIER, 256), composable,
      ...(binding === undefined ? {} : { binding }), parameters, ...(result === undefined ? {} : { result }),
    };
  });
  for (let index = 1; index < operations.length; index += 1) if (compareCodeUnits(operationKey(operations[index - 1] as OperationIr), operationKey(operations[index] as OperationIr)) >= 0) bad(path, 'operations must be unique and sorted');
  return operations;
}

/** Statically referenced entity logical names, used to check that the schema selection covers every typed entity reference. */
export function referencedEntities(type: TypeIr, into: Set<string>): void {
  if (type.kind === 'entity') { if (type.entity !== undefined) into.add(type.entity); }
  else if (type.kind === 'collection') referencedEntities(type.of, into);
  else if (type.kind === 'complex') for (const property of type.properties) referencedEntities(property.type, into);
}
