import { isPlainRecord } from '../internal/plain-record.js';
import { DataverseError } from '../base.js';

export const SCHEMA_LIMITS = Object.freeze({ maxEntities: 5_000, maxFieldsPerEntity: 5_000, maxRelationshipsPerEntity: 5_000, maxChoiceMembers: 10_000, maxNameLength: 128 });

const LOGICAL_NAME = /^[a-z_][a-z0-9_]*$/;
const NAVIGATION_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// A property KEY is a JavaScript property identifier chosen by generation; it need not equal the column logical name (the wire name).
const PROPERTY_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const FINGERPRINT = /^sha256:[0-9a-f]{64}$/;
const GLOBAL_DOMAIN = /^global:[a-z_][a-z0-9_]*$/;
const LOCAL_DOMAIN = /^local:[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;
// Only `__proto__` cannot be a plain own key (assigning it sets the prototype). Every other name, including ones that shadow Object.prototype members, is a valid own key and is looked up with `Object.hasOwn`.
const FIELD_KINDS = new Set(['string', 'memo', 'boolean', 'managedboolean', 'integer', 'double', 'bigint', 'decimal', 'money', 'datetime', 'guid', 'choice', 'multichoice', 'lookup']);
const FLAG_NAMES = ['read', 'create', 'update', 'required', 'clearable', 'filter', 'rollup'] as const;
const RELATIONSHIP_KINDS = new Set(['many-to-one', 'one-to-many', 'many-to-many']);
const BEHAVIORS = new Set(['UserLocal', 'DateOnly', 'TimeZoneIndependent']);

type PlainRecord = Record<string, unknown>;
interface HeaderShape { readonly logicalName: string; readonly entitySetName: string; readonly primaryIdField: string }

export function schemaInvalid(path: string, reason: string): DataverseError {
  return new DataverseError(`Invalid ${path}: ${reason}`, { kind: 'configuration', code: 'SCHEMA_INVALID', outcome: 'not-submitted' });
}

function record(value: unknown, path: string): PlainRecord {
  if (!isPlainRecord(value)) throw schemaInvalid(path, 'expected a plain object');
  return value;
}

function checkName(name: string, pattern: RegExp, path: string): void {
  if (name.length > SCHEMA_LIMITS.maxNameLength || name === '__proto__' || !pattern.test(name)) throw schemaInvalid(path, 'name is not a valid identifier');
}

function text(value: unknown, pattern: RegExp, path: string): string {
  if (typeof value !== 'string') throw schemaInvalid(path, 'expected a string');
  checkName(value, pattern, path);
  return value;
}

function header(value: unknown, path: string): HeaderShape {
  const source = record(value, path);
  if (source.referenceOnly !== undefined && source.referenceOnly !== true) throw schemaInvalid(path, 'invalid reference marker');
  if (source.primaryNameField !== undefined) text(source.primaryNameField, LOGICAL_NAME, `${path}.primaryNameField`);
  return {
    logicalName: text(source.logicalName, LOGICAL_NAME, `${path}.logicalName`),
    entitySetName: text(source.entitySetName, NAVIGATION_NAME, `${path}.entitySetName`),
    primaryIdField: text(source.primaryIdField, LOGICAL_NAME, `${path}.primaryIdField`),
  };
}

/** A target header must equal the registered entity of the same logical name, when there is one. */
function agrees(headers: Map<string, HeaderShape>, target: HeaderShape, path: string): void {
  const registered = headers.get(target.logicalName);
  if (registered && (registered.entitySetName !== target.entitySetName || registered.primaryIdField !== target.primaryIdField)) throw schemaInvalid(path, `target header disagrees with registered entity ${target.logicalName}`);
}

function flags(shape: PlainRecord, names: readonly string[], path: string): void {
  for (const flag of names) if (shape[flag] !== undefined && shape[flag] !== true) throw schemaInvalid(`${path}.${flag}`, 'capability flags must be true or absent');
}

function ownKeys(value: PlainRecord, limit: number, path: string): string[] {
  const keys = Object.keys(value);
  if (keys.length > limit) throw schemaInvalid(path, 'exceeds the supported size');
  if (Object.getOwnPropertySymbols(value).length > 0) throw schemaInvalid(path, 'symbol keys are not supported');
  return keys;
}

function validateDomain(value: unknown, path: string): { readonly id: string; readonly scope: string; readonly values: readonly number[] } {
  const domain = record(value, path);
  const id = domain.id;
  const scope = domain.scope;
  if (typeof id !== 'string' || (scope === 'global' ? !GLOBAL_DOMAIN.test(id) : scope === 'local' ? !LOCAL_DOMAIN.test(id) : true) || id.length > 256) throw schemaInvalid(`${path}.id`, 'invalid choice domain id');
  if (!Array.isArray(domain.values) || domain.values.length > SCHEMA_LIMITS.maxChoiceMembers) throw schemaInvalid(`${path}.values`, 'expected a bounded numeric array');
  const seen = new Set<number>();
  for (const member of domain.values as unknown[]) {
    if (typeof member !== 'number' || !Number.isSafeInteger(member) || seen.has(member)) throw schemaInvalid(`${path}.values`, 'members must be unique safe integers');
    seen.add(member);
  }
  return { id, scope: scope as string, values: domain.values as number[] };
}

function validateLookup(value: unknown, path: string): HeaderShape[] {
  const lookup = record(value, path);
  const targets: HeaderShape[] = [];
  const target = (candidate: unknown, targetPath: string): HeaderShape => {
    const shape = record(candidate, targetPath);
    const result = header(shape, targetPath);
    if (shape.navigation !== undefined) text(shape.navigation, NAVIGATION_NAME, `${targetPath}.navigation`);
    return result;
  };
  if (lookup.kind === 'single') targets.push(target(lookup.target, `${path}.target`));
  else if (lookup.kind === 'polymorphic') {
    const map = record(lookup.targets, `${path}.targets`);
    const keys = ownKeys(map, SCHEMA_LIMITS.maxEntities, `${path}.targets`);
    if (keys.length < 2) throw schemaInvalid(`${path}.targets`, 'polymorphic lookup needs two targets');
    for (const key of keys) {
      const shape = target(map[key], `${path}.targets.${key}`);
      if (shape.logicalName !== key) throw schemaInvalid(`${path}.targets.${key}`, 'target key must match logicalName');
      targets.push(shape);
    }
  } else throw schemaInvalid(`${path}.kind`, 'expected single or polymorphic');
  return targets;
}

function validateField(key: string, value: unknown, path: string, domains: Map<string, { scope: string; values: readonly number[] }>): HeaderShape[] | undefined {
  const field = record(value, path);
  ownKeys(field, 64, path);
  checkName(key, PROPERTY_KEY, path);
  text(field.logicalName, LOGICAL_NAME, `${path}.logicalName`);
  const kind = field.kind;
  if (typeof kind !== 'string' || !FIELD_KINDS.has(kind)) throw schemaInvalid(`${path}.kind`, 'unsupported field kind');
  flags(field, FLAG_NAMES, path);
  if (field.required === true && field.create !== true) throw schemaInvalid(`${path}.required`, 'required applies only to create-valid fields');
  const clearable = field.clearable === true;
  if (clearable) {
    if (field.create !== true && field.update !== true) throw schemaInvalid(`${path}.clearable`, 'clearable applies only to writable fields');
    if (kind === 'managedboolean') throw schemaInvalid(`${path}.clearable`, 'managed properties cannot be cleared');
  }
  if (kind === 'datetime' && (typeof field.behavior !== 'string' || !BEHAVIORS.has(field.behavior))) throw schemaInvalid(`${path}.behavior`, 'datetime behavior is required');
  if (field.maxLength !== undefined && (typeof field.maxLength !== 'number' || !Number.isSafeInteger(field.maxLength) || field.maxLength < 1)) throw schemaInvalid(`${path}.maxLength`, 'expected a positive integer');
  if (field.precision !== undefined && (typeof field.precision !== 'number' || !Number.isSafeInteger(field.precision) || field.precision < 0 || field.precision > 12)) throw schemaInvalid(`${path}.precision`, 'expected an integer from 0 to 12');
  if (kind === 'choice' || kind === 'multichoice') {
    const domain = validateDomain(field.domain, `${path}.domain`);
    const existing = domains.get(domain.id);
    if (existing && (existing.scope !== domain.scope || existing.values.length !== domain.values.length || existing.values.some((member, index) => member !== domain.values[index]))) throw schemaInvalid(`${path}.domain`, 'conflicting definitions');
    domains.set(domain.id, domain);
  } else if (kind === 'lookup') {
    const targets = validateLookup(field.lookup, `${path}.lookup`);
    if (clearable && (field.lookup as PlainRecord).kind === 'polymorphic') throw schemaInvalid(`${path}.clearable`, 'polymorphic lookups cannot be cleared');
    return targets;
  }
  return undefined;
}

export function validateSchemaDefinition(definition: unknown): void {
  const root = record(definition, 'schema');
  if (root.abi !== 1) throw new DataverseError('Schema descriptor ABI is unsupported.', { kind: 'configuration', code: 'SCHEMA_ABI_UNSUPPORTED', outcome: 'not-submitted' });
  if (typeof root.fingerprint !== 'string' || !FINGERPRINT.test(root.fingerprint)) throw schemaInvalid('schema.fingerprint', 'expected sha256:<64 lowercase hex>');
  const entities = record(root.entities, 'schema.entities');
  const names = ownKeys(entities, SCHEMA_LIMITS.maxEntities, 'schema.entities');
  if (root.operations !== undefined) record(root.operations, 'schema.operations');
  // Capability facts (`facets`, and the profile, bounds, precision source, state pairs and image facts inside descriptors) are validated by schema/facts.ts when the module that enforces them reads them.
  if (root.facets !== undefined) record(root.facets, 'schema.facets');
  // Operation descriptors are validated in depth by the lazily loaded operation engine on first use.
  const headers = new Map<string, HeaderShape>();
  const sets = new Map<string, string>();
  for (const name of names) {
    const path = `schema.entities.${name}`;
    checkName(name, LOGICAL_NAME, path);
    const descriptor = record(entities[name], path);
    const own = header(descriptor.header, `${path}.header`);
    if (own.logicalName !== name) throw schemaInvalid(`${path}.header.logicalName`, 'registry key must match logicalName');
    const clash = sets.get(own.entitySetName);
    if (clash !== undefined) throw schemaInvalid(`${path}.header.entitySetName`, `entity set name is shared with ${clash}`);
    sets.set(own.entitySetName, name);
    headers.set(name, own);
  }
  const domains = new Map<string, { scope: string; values: readonly number[] }>();
  for (const name of names) {
    const path = `schema.entities.${name}`;
    const descriptor = entities[name] as PlainRecord;
    const own = headers.get(name) as HeaderShape;
    const fieldsPath = `${path}.fields`;
    const fields = record(descriptor.fields, fieldsPath);
    const fieldNames = ownKeys(fields, SCHEMA_LIMITS.maxFieldsPerEntity, fieldsPath);
    // header.primaryIdField and header.primaryNameField are wire (logical) names: they must name a field's logicalName, not its key.
    const primaryName = (descriptor.header as PlainRecord).primaryNameField;
    if (primaryName !== undefined && !fieldNames.some((key) => (fields[key] as PlainRecord | null)?.logicalName === primaryName)) throw schemaInvalid(`${path}.header.primaryNameField`, 'must name a selected field');
    // Keys and column logical names are each unique within the entity (keys compared case-insensitively). Lookups are tracked by logical name because relationships reference columns.
    const folded = new Set<string>();
    const wires = new Set<string>();
    const lookups = new Set<string>();
    for (const fieldName of fieldNames) {
      const fieldPath = `${fieldsPath}.${fieldName}`;
      if (folded.has(fieldName.toLowerCase())) throw schemaInvalid(fieldPath, 'field key collides case-insensitively with another key');
      folded.add(fieldName.toLowerCase());
      const targets = validateField(fieldName, fields[fieldName], fieldPath, domains);
      const raw = fields[fieldName] as PlainRecord;
      const wire = raw.logicalName as string;
      if (wires.has(wire)) throw schemaInvalid(`${fieldPath}.logicalName`, 'logicalName is shared with another field');
      wires.add(wire);
      if (wire === own.primaryIdField ? raw.primaryKey !== name || raw.kind !== 'guid' || raw.create || raw.update : raw.primaryKey !== undefined) throw schemaInvalid(fieldPath, 'bad primaryKey');
      if (targets) {
        lookups.add(wire);
        for (const target of targets) agrees(headers, target, `${fieldPath}.lookup`);
      }
    }
    const relationshipsPath = `${path}.relationships`;
    const relationships = record(descriptor.relationships, relationshipsPath);
    for (const navigation of ownKeys(relationships, SCHEMA_LIMITS.maxRelationshipsPerEntity, relationshipsPath)) {
      const relPath = `${relationshipsPath}.${navigation}`;
      checkName(navigation, NAVIGATION_NAME, relPath);
      const relationship = record(relationships[navigation], relPath);
      if (typeof relationship.kind !== 'string' || !RELATIONSHIP_KINDS.has(relationship.kind)) throw schemaInvalid(`${relPath}.kind`, 'unsupported relationship kind');
      text(relationship.schemaName, NAVIGATION_NAME, `${relPath}.schemaName`);
      const target = header(relationship.target, `${relPath}.target`);
      agrees(headers, target, `${relPath}.target`);
      if (relationship.referencingAttribute !== undefined) text(relationship.referencingAttribute, LOGICAL_NAME, `${relPath}.referencingAttribute`);
      if (relationship.intersectEntity !== undefined) text(relationship.intersectEntity, LOGICAL_NAME, `${relPath}.intersectEntity`);
      if (relationship.kind === 'many-to-many' && relationship.intersectEntity === undefined) throw schemaInvalid(relPath, 'many-to-many requires an intersect entity');
      if (relationship.kind === 'many-to-one' && typeof relationship.referencingAttribute === 'string' && !lookups.has(relationship.referencingAttribute)) throw schemaInvalid(`${relPath}.referencingAttribute`, 'does not name a lookup field of this entity');
    }
    if (descriptor.binary !== undefined) {
      const binary = record(descriptor.binary, `${path}.binary`);
      for (const column of ownKeys(binary, SCHEMA_LIMITS.maxFieldsPerEntity, `${path}.binary`)) {
        const columnPath = `${path}.binary.${column}`;
        checkName(column, PROPERTY_KEY, columnPath);
        if (Object.hasOwn(fields, column)) throw schemaInvalid(columnPath, 'cannot also be a scalar field');
        if (folded.has(column.toLowerCase())) throw schemaInvalid(columnPath, 'binary key collides with another key');
        folded.add(column.toLowerCase());
        const shape = record(binary[column], columnPath);
        ownKeys(shape, 16, columnPath);
        if (shape.kind !== 'file' && shape.kind !== 'image') throw schemaInvalid(`${columnPath}.kind`, 'expected file or image');
        const wire = text(shape.logicalName, LOGICAL_NAME, `${columnPath}.logicalName`);
        if (wires.has(wire) || wire === own.primaryIdField) throw schemaInvalid(columnPath, 'logicalName collides with a scalar field or the primary id');
        wires.add(wire);
        flags(shape, ['read', 'create', 'update'], columnPath);
      }
    }
    const keysPath = `${path}.keys`;
    const keys = record(descriptor.keys, keysPath);
    for (const keyName of ownKeys(keys, 256, keysPath)) {
      const keyPath = `${keysPath}.${keyName}`;
      checkName(keyName, PROPERTY_KEY, keyPath);
      const key = record(keys[keyName], keyPath);
      if (!Array.isArray(key.fields) || key.fields.length === 0 || key.fields.length > 16) throw schemaInvalid(`${keyPath}.fields`, 'expected one to sixteen field names');
      for (const member of key.fields as unknown[]) if (typeof member !== 'string' || !Object.hasOwn(fields, member)) throw schemaInvalid(`${keyPath}.fields`, 'key members must be selected');
    }
  }
}

function badFacts(): DataverseError { return schemaInvalid('schema', 'bad facts'); }

/** Bounded data-only traversal. Own descriptors are inspected without evaluating accessors; shared data keeps its identity. */
export function dataGraph<Value>(value: Value, freeze = false): Value {
  const seen = new Map<object, 0 | 1>();
  const visit = (item: unknown, depth: number): void => {
    if (typeof item === 'function') throw badFacts();
    if (typeof item !== 'object' || item === null) return;
    if (!(Array.isArray(item) ? Object.getPrototypeOf(item) === Array.prototype : isPlainRecord(item))) throw badFacts();
    const mark = seen.get(item);
    if (mark === 0 || depth > 32) throw badFacts();
    if (mark) return;
    seen.set(item, 0);
    const keys = Reflect.ownKeys(item);
    if (keys.length > 10_001) throw badFacts();
    for (const key of keys) {
      const property = Object.getOwnPropertyDescriptor(item, key)!;
      if ('get' in property) throw badFacts();
      visit(property.value, depth + 1);
    }
    seen.set(item, 1);
    if (freeze) Object.freeze(item);
  };
  visit(value, 0);
  return value;
}

export const deepFreeze = <Value>(value: Value): Value => dataGraph(value, true);
