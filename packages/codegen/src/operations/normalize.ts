/**
 * Operation-signature normalization: selected CSDL Actions / Functions become the canonical operation IR. Selection is by config entry
 * (`Name`, `Namespace.Name` for an unbound operation, `Name@entity` for one bound to a selected entity). Anything unsupported or
 * ambiguous fails generation with a stable code and a source-local path; nothing is guessed.
 */
import { fail } from '../errors.js';
import type { CsdlComplexType, CsdlEntityType, CsdlModel, CsdlOperation } from '../csdl/parse.js';
import { compareCodeUnits } from '../util/json.js';
import { OPERATION_LIMITS, operationKey, type IntegerWidth, type OperationIr, type ParameterIr, type PrimitiveKind, type PropertyIr, type TypeIr } from './ir.js';

export interface OperationSelection {
  readonly entry: string;
  readonly namespace?: string;
  readonly name: string;
  /** Selected entity the operation must be bound to; absent selects an unbound operation. */
  readonly entity?: string;
}

const ENTRY = /^(?:([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\.)?([A-Za-z_][A-Za-z0-9_]*)(?:@([a-z_][a-z0-9_]*))?$/;
export const OPERATION_ENTRY_PATTERN = ENTRY;

export function parseSelection(entry: string): OperationSelection {
  const match = ENTRY.exec(entry);
  if (!match) throw fail('configuration', 'CODEGEN_CONFIG_INVALID', 'Config is invalid at operations: expected Name, Namespace.Name or Name@entity.');
  return { entry, ...(match[1] === undefined ? {} : { namespace: match[1] }), name: match[2] as string, ...(match[3] === undefined ? {} : { entity: match[3] }) };
}

const PRIMITIVES: Readonly<Record<string, PrimitiveKind>> = {
  'Edm.String': 'string', 'Edm.Boolean': 'boolean', 'Edm.Byte': 'integer', 'Edm.SByte': 'integer', 'Edm.Int16': 'integer', 'Edm.Int32': 'integer',
  'Edm.Int64': 'bigint', 'Edm.Single': 'double', 'Edm.Double': 'double', 'Edm.Decimal': 'decimal', 'Edm.Guid': 'guid',
  'Edm.DateTimeOffset': 'instant', 'Edm.Date': 'dateOnly', 'Edm.Binary': 'binary',
};

/** The Edm integer types and the width the descriptor records for them, so the SDK can reject a value the server's type cannot hold (OData CSDL 4.01 section 3.3). */
const INTEGER_EDM: Readonly<Record<string, IntegerWidth>> = { 'Edm.Byte': 'Byte', 'Edm.SByte': 'SByte', 'Edm.Int16': 'Int16', 'Edm.Int32': 'Int32' };
/** Longest chain of complex base types followed iteratively; a deeper (or cyclic) chain is refused with a stable code instead of exhausting the stack. */
const MAX_INHERITANCE = 32;

function unsupported(operation: string, where: string, reason: string): never {
  throw fail('generation', 'CODEGEN_OPERATION_TYPE_UNSUPPORTED', `Operation ${operation} cannot be generated at ${where}: ${reason}.`);
}

interface TypeContext {
  readonly model: CsdlModel;
  readonly entities: ReadonlySet<string>;
  readonly operation: string;
  nodes: number;
}

/** Properties of a complex type including those of its base types, base first. Iterative and bounded: no recursion depth depends on the document. */
function flattenComplex(model: CsdlModel, type: CsdlComplexType, operation: string, where: string): CsdlComplexType['properties'] {
  const chain: CsdlComplexType[] = [];
  const seen = new Set<string>();
  let current: CsdlComplexType | undefined = type;
  while (current !== undefined) {
    if (seen.has(current.qualifiedName)) return unsupported(operation, where, `complex type ${type.qualifiedName} inherits from itself`);
    if (chain.length >= MAX_INHERITANCE) return unsupported(operation, where, `complex type ${type.qualifiedName} has more than ${MAX_INHERITANCE} base types`);
    seen.add(current.qualifiedName);
    chain.push(current);
    if (current.baseType === undefined) break;
    const base: CsdlComplexType | undefined = model.complexTypes.get(current.baseType);
    if (!base) return unsupported(operation, where, `base type ${current.baseType} is not a complex type of this document`);
    current = base;
  }
  return chain.reverse().flatMap((link) => link.properties);
}

function resolveType(reference: string, context: TypeContext, where: string, depth: number, stack: readonly string[]): TypeIr {
  context.nodes += 1;
  if (context.nodes > OPERATION_LIMITS.maxTypeNodes || depth > OPERATION_LIMITS.maxTypeDepth) return unsupported(context.operation, where, 'the type nesting or size exceeds the supported bound');
  const collection = /^Collection\((.+)\)$/.exec(reference);
  if (collection) {
    const of = resolveType(collection[1] as string, context, where, depth + 1, stack);
    if (of.kind === 'collection') return unsupported(context.operation, where, 'collections of collections are not supported');
    // Items are non-null unless the caller moves a CSDL `Nullable` facet onto them (properties and results); see `itemsFacet`.
    return { kind: 'collection', of, itemsNullable: false };
  }
  const primitive = PRIMITIVES[reference];
  if (primitive !== undefined) return INTEGER_EDM[reference] === undefined ? { kind: 'primitive', primitive } : { kind: 'primitive', primitive, edm: INTEGER_EDM[reference] as IntegerWidth };
  if (reference === 'Edm.EntityType') return { kind: 'entity' };
  if (reference.startsWith('Edm.')) return unsupported(context.operation, where, `the primitive type ${reference} is not supported`);
  const entityType = context.model.entityTypes.get(reference);
  if (entityType) {
    if (entityType.name === 'crmbaseentity') return { kind: 'entity' };
    if (!context.entities.has(entityType.name)) return unsupported(context.operation, where, `the entity ${entityType.name} is not in the selected entities; add it to the config entities`);
    return { kind: 'entity', entity: entityType.name };
  }
  const enumType = context.model.enumTypes.get(reference);
  if (enumType) {
    if (enumType.isFlags) return unsupported(context.operation, where, `the flags enum ${reference} is not supported`);
    if (enumType.members.length === 0) return unsupported(context.operation, where, `the enum ${reference} has no members`);
    return { kind: 'enum', type: reference, members: [...enumType.members].sort((left, right) => compareCodeUnits(left.name, right.name)) };
  }
  const complexType = context.model.complexTypes.get(reference);
  if (complexType) {
    if (stack.includes(reference)) return unsupported(context.operation, where, `the complex type ${reference} is recursive`);
    const properties = flattenComplex(context.model, complexType, context.operation, where);
    if (properties.length > OPERATION_LIMITS.maxComplexProperties) return unsupported(context.operation, where, `the complex type ${reference} has too many properties`);
    const seen = new Set<string>();
    const resolved: PropertyIr[] = properties.map((property) => {
      if (seen.has(property.name)) return unsupported(context.operation, where, `the complex type ${reference} repeats property ${property.name}`);
      seen.add(property.name);
      const [type, nullable] = itemsFacet(resolveType(property.type, context, `${where}.${property.name}`, depth + 1, [...stack, reference]), property.nullable);
      return { name: property.name, type, nullable };
    });
    resolved.sort((left, right) => compareCodeUnits(left.name, right.name));
    return { kind: 'complex', type: reference, properties: resolved };
  }
  return unsupported(context.operation, where, `the type ${reference} is not defined in the CSDL document`);
}

/**
 * A collection-valued property or return type is never null: its CSDL `Nullable` facet applies to the ITEMS (OData CSDL 4.01 sections 7.2.1 and 12.8). Returns the type with that facet
 * moved onto `itemsNullable` and the value-level nullability that remains. Any other type keeps its facet.
 */
function itemsFacet(type: TypeIr, nullable: boolean): [TypeIr, boolean] {
  return type.kind === 'collection' ? [{ ...type, itemsNullable: nullable }, false] : [type, nullable];
}

function derivesFrom(model: CsdlModel, type: CsdlEntityType, ancestor: string): boolean {
  const seen = new Set<string>();
  let current: CsdlEntityType | undefined = type;
  while (current !== undefined && !seen.has(current.qualifiedName)) {
    if (current.qualifiedName === ancestor) return true;
    seen.add(current.qualifiedName);
    current = current.baseType === undefined ? undefined : model.entityTypes.get(current.baseType);
  }
  return false;
}

/** Qualified entity type of a selected logical name. A name defined in more than one namespace cannot be selected safely. */
function entityTypeOf(model: CsdlModel, logicalName: string): CsdlEntityType | undefined {
  const matches = [...model.entityTypes.values()].filter((type) => type.name === logicalName);
  if (matches.length > 1) throw fail('generation', 'CODEGEN_OPERATION_AMBIGUOUS', `The entity type ${logicalName} is defined in more than one CSDL namespace, so a bound operation cannot be matched to it safely.`);
  return matches[0];
}

/** `entity`: bound to one record of `type`; `collection`: bound to the collection of `type` (the entity set). */
type Binding = { readonly kind: 'unbound' } | { readonly kind: 'entity'; readonly type: string } | { readonly kind: 'collection'; readonly type: string };
function bindingOf(operation: CsdlOperation): Binding {
  if (!operation.isBound) return { kind: 'unbound' };
  const type = (operation.parameters[0] as { type: string }).type;
  const collection = /^Collection\((.+)\)$/.exec(type);
  return collection === null ? { kind: 'entity', type } : { kind: 'collection', type: collection[1] as string };
}

function containsBinary(type: TypeIr): boolean {
  if (type.kind === 'primitive') return type.primitive === 'binary';
  if (type.kind === 'collection') return containsBinary(type.of);
  if (type.kind === 'complex') return type.properties.some((property) => containsBinary(property.type));
  return false;
}

function describe(operation: CsdlOperation): string {
  const binding = bindingOf(operation);
  return `${operation.name}${binding.kind === 'entity' ? ` (bound to ${binding.type.split('.').pop()})` : binding.kind === 'collection' ? ` (bound to the ${binding.type.split('.').pop()} collection)` : ''}`;
}

/** Builds the IR for every selected entry, sorted canonically. Exactly one operation must match each entry. */
export function normalizeOperations(model: CsdlModel, selections: readonly OperationSelection[], entities: ReadonlySet<string>): OperationIr[] {
  const result = new Map<string, OperationIr>();
  for (const selection of selections) {
    if (selection.entity !== undefined && !entities.has(selection.entity)) throw fail('generation', 'CODEGEN_OPERATION_ENTITY_NOT_SELECTED', `Operation entry ${selection.entry} binds to ${selection.entity}, which is not in the selected entities.`);
    const target = selection.entity === undefined ? undefined : entityTypeOf(model, selection.entity);
    if (selection.entity !== undefined && target === undefined) throw fail('generation', 'CODEGEN_OPERATION_NOT_FOUND', `Operation entry ${selection.entry} names an entity type the CSDL document does not define.`);
    const candidates = model.operations.filter((operation) => {
      if (operation.name !== selection.name || (selection.namespace !== undefined && operation.namespace !== selection.namespace)) return false;
      const binding = bindingOf(operation);
      if (target === undefined) return binding.kind === 'unbound';
      if (binding.kind === 'unbound') return false;
      return derivesFrom(model, target, binding.type);
    });
    if (candidates.length === 0) throw fail('generation', 'CODEGEN_OPERATION_NOT_FOUND', `Operation entry ${selection.entry} matches no ${target === undefined ? 'unbound' : 'bound'} Action or Function in the CSDL document.`);
    if (candidates.length > 1) {
      const listing = candidates.map((candidate) => `${candidate.namespace}.${describe(candidate)}`).join('; ');
      throw fail('generation', 'CODEGEN_OPERATION_AMBIGUOUS', `Operation entry ${selection.entry} matches more than one operation (${listing}); qualify it with a namespace.`);
    }
    const operation = candidates[0] as CsdlOperation;
    const label = selection.entry;
    const context: TypeContext = { model, entities, operation: label, nodes: 0 };
    // Presence and nullability are separate facts. A Function parameter can be left out only when it is annotated optional; an Action parameter when it is nullable or annotated optional.
    const parameters: ParameterIr[] = (operation.isBound ? operation.parameters.slice(1) : operation.parameters).map((parameter) => ({
      name: parameter.name, type: resolveType(parameter.type, context, `parameter ${parameter.name}`, 0, []),
      required: operation.kind === 'function' ? !parameter.optional : !parameter.optional && !parameter.nullable,
      nullable: parameter.nullable,
    }));
    if (operation.kind === 'function') for (const parameter of parameters) if (containsBinary(parameter.type)) unsupported(label, `parameter ${parameter.name}`, 'a Function cannot take binary content (it travels in the URL)');
    const resultType = operation.returnType === undefined ? undefined : itemsFacet(resolveType(operation.returnType.type, context, 'result', 0, []), operation.returnType.nullable);
    const binding = bindingOf(operation);
    const ir: OperationIr = {
      kind: operation.kind, namespace: operation.namespace, name: operation.name, composable: operation.isComposable,
      ...(selection.entity === undefined ? {} : { binding: { entity: selection.entity, ...(binding.kind === 'collection' ? { collection: true as const } : {}) } }),
      parameters,
      ...(resultType === undefined ? {} : { result: { type: resultType[0], nullable: resultType[1] } }),
    };
    const key = operationKey(ir);
    if (result.has(key)) throw fail('configuration', 'CODEGEN_CONFIG_INVALID', `Config is invalid at operations: ${selection.entry} selects the same operation twice.`);
    result.set(key, ir);
  }
  return [...result.values()].sort((left, right) => compareCodeUnits(operationKey(left), operationKey(right)));
}
