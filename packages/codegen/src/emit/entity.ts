import type { AttributeIr, EntityHeaderIr, EntityIr, RelationshipIr, SchemaIr } from '../ir/schema.js';
import { RUNTIME_PACKAGE } from '../version.js';
import { BANNER, SourceRef, inline, propertyKey, typeLiteral } from './literals.js';
import type { ChoiceNames, EntityNames, NamePlan } from './names.js';
import { attributeLines, commentBlock, entityLines, primaryKeyLines, type EmitOptions } from './jsdoc.js';

type Plain = Record<string, unknown>;

/** Runtime descriptor ABI projection of one entity. SourceRef marks choice-domain references. */
export interface EntityModel {
  readonly header: Plain;
  readonly fields: Record<string, Plain>;
  readonly relationships: Record<string, Plain>;
  readonly keys: Record<string, Plain>;
  /** File and Image columns; empty (and not emitted) for entities without them. */
  readonly binary: Record<string, Plain>;
}

export interface ProjectionContext {
  readonly ir: SchemaIr;
  readonly names: NamePlan;
  readonly headers: ReadonlyMap<string, EntityHeaderIr>;
  /** Domain id → reference to its generated constant, and the plain value for validation. */
  readonly domainRefs: ReadonlyMap<string, SourceRef>;
}

/** Attributes that become scalar runtime fields; file and image columns are described by the separate `binary` section. */
export const emitsField = (attribute: AttributeIr): boolean => attribute.kind !== 'file' && attribute.kind !== 'image';

function projectBinary(attribute: AttributeIr): Plain {
  return {
    kind: attribute.kind,
    logicalName: attribute.logicalName,
    ...(attribute.read ? { read: true } : {}),
    ...(attribute.create ? { create: true } : {}),
    ...(attribute.update ? { update: true } : {}),
    ...(attribute.full === undefined ? {} : { full: attribute.full }),
    ...(attribute.primary === true ? { primary: true } : {}),
  };
}

/** Money PrecisionSource numbers as the descriptor names them (Microsoft Learn, MoneyAttributeMetadata). */
const PRECISION_SOURCE = ['attribute', 'organization', 'currency'] as const;
/** Integer and double bounds are numbers in the descriptor; bigint, decimal and money bounds stay exact text. */
const boundValue = (attribute: AttributeIr, text: string): number | string => (attribute.kind === 'integer' || attribute.kind === 'double' ? Number(text) : text);

function flags(attribute: AttributeIr): Plain {
  return {
    ...(attribute.read ? { read: true } : {}),
    ...(attribute.create ? { create: true } : {}),
    ...(attribute.update ? { update: true } : {}),
    ...(attribute.required ? { required: true } : {}),
    ...(attribute.clearable ? { clearable: true } : {}),
    ...(attribute.filter ? { filter: true } : {}),
    ...(attribute.source === 'rollup' ? { rollup: true } : {}),
  };
}

/** The table profile of an entity header; absent for an unknown table kind. */
function profile(entity: EntityIr): Plain {
  return entity.table === undefined ? {} : { profile: { kind: entity.table.kind, ...(entity.table.concurrency === undefined ? {} : { concurrency: entity.table.concurrency }) } };
}

function header(entity: EntityHeaderIr, extra: Plain = {}): Plain {
  return { logicalName: entity.logicalName, entitySetName: entity.entitySetName, primaryIdField: entity.primaryIdAttribute, ...extra };
}

function projectField(attribute: AttributeIr, context: ProjectionContext): Plain {
  const base: Plain = { kind: attribute.kind, logicalName: attribute.logicalName };
  if (attribute.maxLength !== undefined) base.maxLength = attribute.maxLength;
  if (attribute.precision !== undefined) base.precision = attribute.precision;
  if (attribute.precisionSource !== undefined) base.precisionSource = PRECISION_SOURCE[attribute.precisionSource] as string;
  if (attribute.min !== undefined) base.min = boundValue(attribute, attribute.min);
  if (attribute.max !== undefined) base.max = boundValue(attribute, attribute.max);
  if (attribute.behavior !== undefined) base.behavior = attribute.behavior;
  if (attribute.domain !== undefined) base.domain = context.domainRefs.get(attribute.domain) as SourceRef;
  if (attribute.targets !== undefined) {
    const target = (name: string, navigation: string | undefined): Plain => header(context.headers.get(name) as EntityHeaderIr, navigation === undefined ? {} : { navigation });
    base.lookup = attribute.targets.length === 1
      ? { kind: 'single', target: target((attribute.targets[0] as { entity: string }).entity, attribute.targets[0]?.navigation) }
      : { kind: 'polymorphic', targets: Object.fromEntries(attribute.targets.map((item) => [item.entity, target(item.entity, item.navigation)])) };
  }
  return { ...base, ...flags(attribute) };
}

function projectRelationship(relationship: RelationshipIr, context: ProjectionContext): Plain {
  return {
    kind: relationship.kind,
    schemaName: relationship.schemaName,
    target: header(context.headers.get(relationship.target) as EntityHeaderIr),
    ...(relationship.referencingAttribute === undefined ? {} : { referencingAttribute: relationship.referencingAttribute }),
    ...(relationship.intersectEntity === undefined ? {} : { intersectEntity: relationship.intersectEntity }),
  };
}

/** Maps are built with `Object.fromEntries`, which defines own data properties: a name that shadows an Object.prototype member (`constructor`, `toString`) stays an ordinary key. */
export function projectEntity(entity: EntityIr, context: ProjectionContext): EntityModel {
  // Property keys come from the names plan; every section is keyed by key, while `logicalName` inside each entry and the header's `primaryIdField`/`primaryNameField` stay wire names.
  const keyOf = context.names.fieldKeys.get(entity.logicalName) as ReadonlyMap<string, string>;
  // The primary key is not an IR attribute (the IR refuses it as one), but the generated descriptor exposes it as a read-only, filterable `guid` field marked `primaryKey` (planning/36 section 24), so
  // `select('accountId')`, `Account.Fields.accountId` and `where(f => f.eq('accountId', id))` are typed `Guid<'account'>` and checked at compile time. Keys stay in code-unit order.
  const primaryKey: Plain = { kind: 'guid', logicalName: entity.primaryIdAttribute, primaryKey: entity.logicalName, read: true, filter: true };
  const fields: Record<string, Plain> = Object.fromEntries([...entity.attributes.filter(emitsField).map((attribute): [string, Plain] => [keyOf.get(attribute.logicalName) as string, projectField(attribute, context)]), [keyOf.get(entity.primaryIdAttribute) as string, primaryKey] as [string, Plain]].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
  const relationships: Record<string, Plain> = Object.fromEntries(entity.relationships.map((relationship) => [relationship.navigation, projectRelationship(relationship, context)]));
  const binary: Record<string, Plain> = Object.fromEntries(entity.attributes.filter((attribute) => !emitsField(attribute)).map((attribute) => [keyOf.get(attribute.logicalName) as string, projectBinary(attribute)]));
  const keyKeyOf = context.names.keyKeys.get(entity.logicalName) as ReadonlyMap<string, string>;
  const keys: Record<string, Plain> = Object.fromEntries(entity.keys.map((key) => [keyKeyOf.get(key.logicalName) as string, { fields: key.fields.map((field) => keyOf.get(field) as string) }]));
  const primaryNameKey = entity.primaryNameAttribute === undefined ? undefined : keyOf.get(entity.primaryNameAttribute);
  const primaryName = primaryNameKey !== undefined && Object.hasOwn(fields, primaryNameKey) ? entity.primaryNameAttribute : undefined;
  return {
    header: header(context.headers.get(entity.logicalName) as EntityHeaderIr, { ...(primaryName === undefined ? {} : { primaryNameField: primaryName }), ...profile(entity) }),
    fields, relationships, keys, binary,
  };
}

/** Comment lines for one property of a section; absent when JSDoc is off. */
type PropertyDoc = (entry: Plain) => readonly (string | undefined)[] | undefined;

function sectionBody(entries: Record<string, Plain>, doc?: PropertyDoc): string {
  const keys = Object.keys(entries);
  if (keys.length === 0) return '{} as const';
  return `{\n${keys.map((key) => `${doc === undefined ? '' : commentBlock(doc(entries[key] as Plain) ?? [], '  ')}  ${propertyKey(key)}: ${inline(entries[key])},\n`).join('')}} as const`;
}

/**
 * JSDoc for a table, its scalar and binary columns and its primary key, keyed to the projected model by logical name. Lookups, relationships
 * and keys get no comment in this release (they are not in the decision scope).
 */
function documentation(entity: EntityIr): { readonly entity: string; readonly property: PropertyDoc } {
  const byName = new Map(entity.attributes.map((attribute) => [attribute.logicalName, attribute] as const));
  return {
    entity: commentBlock(entityLines(entity), ''),
    property: (entry) => {
      if (entry.primaryKey !== undefined) return primaryKeyLines(entity);
      const attribute = byName.get(entry.logicalName as string);
      return attribute === undefined ? undefined : attributeLines(attribute);
    },
  };
}

export function emitEntity(entity: EntityIr, model: EntityModel, names: EntityNames, choiceNames: ReadonlyMap<string, ChoiceNames>, options: EmitOptions = {}): string {
  const docs = options.jsdoc === true ? documentation(entity) : undefined;
  const domains = [...new Set(entity.attributes.filter(emitsField).flatMap((attribute) => (attribute.domain === undefined ? [] : [attribute.domain])))].sort();
  const imports = [...new Map(domains.map((id) => [id, choiceNames.get(id) as ChoiceNames])).values()]
    .map((choice) => ({ file: choice.file, name: choice.domain }))
    .sort((left, right) => (left.file < right.file ? -1 : left.file > right.file ? 1 : 0));
  let text = BANNER;
  text += `import type { CreateInput, EntityDescriptor, EntityRow, UpdateInput } from '${RUNTIME_PACKAGE}';\n`;
  for (const item of imports) text += `import { ${item.name} } from '../choices/${item.file}.js';\n`;
  // `fields`, `relationships`, `keys` (and `binary`) are declared once and aliased as `Fields`/`Relationships`/`Keys`, so `Account.Keys.by_number` is the same frozen object as `Account.keys.by_number`
  // (descriptor ownership is by identity).
  // The descriptor is ANNOTATED with its exact type: the header is spelled out and the sections are `typeof` references. A type query for a table (every `schema.`, `client.entity(...)` and
  // `select('')` completion has to relate all registered tables) then resolves a small declared type instead of inferring and checking the whole object literal of every table (finding I3:
  // 500 tables took about one second per edit). The sections keep their `as const` literal types, so nothing is widened, and the initializer is still checked against the annotation.
  const hasBinary = Object.keys(model.binary).length > 0;
  text += `\nconst fields = ${sectionBody(model.fields, docs?.property)};\n\nconst relationships = ${sectionBody(model.relationships)};\n\nconst keys = ${sectionBody(model.keys)};\n`;
  if (hasBinary) text += `\nconst binary = ${sectionBody(model.binary, docs?.property)};\n`;
  const annotation = `{ readonly header: ${typeLiteral(model.header)}; readonly fields: typeof fields; readonly relationships: typeof relationships; readonly keys: typeof keys; ${hasBinary ? 'readonly binary: typeof binary; ' : ''}readonly Fields: typeof fields; readonly Relationships: typeof relationships; readonly Keys: typeof keys }`;
  text += `\n${docs?.entity ?? ''}export const ${names.descriptor}: ${annotation} = {\n  header: ${inline(model.header)},\n  fields,\n  relationships,\n  keys,\n${hasBinary ? '  binary,\n' : ''}  Fields: fields,\n  Relationships: relationships,\n  Keys: keys,\n`;
  text += `};\n\n${names.descriptor} satisfies EntityDescriptor<${inline(entity.logicalName)}, object, object, object, object>;\n\n`;
  text += `export type ${names.row} = EntityRow<typeof ${names.descriptor}>;\n`;
  text += `export type ${names.create} = CreateInput<typeof ${names.descriptor}>;\n`;
  text += `export type ${names.update} = UpdateInput<typeof ${names.descriptor}>;\n`;
  return text;
}
