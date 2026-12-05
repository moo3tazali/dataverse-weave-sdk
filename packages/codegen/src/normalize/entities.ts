import { fail } from '../errors.js';
import type { AttributeIr, ChoiceDomainIr, DiagnosticIr, EntityHeaderIr, EntityIr, FieldKind, KeyIr, LookupTargetIr, NamingIr, SchemaIr, TableIr } from '../ir/schema.js';
import { IR_VERSION } from '../version.js';
import type { NamingMode, RawAttribute, RawEntity, RawMetadata } from '../metadata/wire.js';
import { compareCodeUnits } from '../util/json.js';
import { INT32, INT64, compareDecimal } from '../util/decimal.js';
import { deriveFacets } from './facets.js';
import { choiceDomainFor, registerDomain } from './choices.js';
import { normalizeRelationships } from './relationships.js';
import { diagnosticKey } from '../ir/schema.js';

type Mapped = { readonly kind: FieldKind } | { readonly diagnostic: DiagnosticIr['reason'] };

const SIMPLE_KINDS: Readonly<Record<string, FieldKind>> = {
  String: 'string', Memo: 'memo', Boolean: 'boolean', Integer: 'integer', BigInt: 'bigint', Double: 'double',
  Decimal: 'decimal', Money: 'money', DateTime: 'datetime', Uniqueidentifier: 'guid', Picklist: 'choice', State: 'choice', Status: 'choice',
  Lookup: 'lookup', Customer: 'lookup', Owner: 'lookup',
};
/** The platform assigns these on create, so SystemRequired does not oblige the caller. */
const PLATFORM_DEFAULTED = new Set(['Owner', 'State', 'Status']);

function mapKind(attribute: RawAttribute): Mapped {
  if (attribute.attributeType === 'Virtual') {
    if (attribute.typeName === 'MultiSelectPicklistType') return { kind: 'multichoice' };
    if (attribute.typeName === 'FileType') return { kind: 'file' };
    if (attribute.typeName === 'ImageType') return { kind: 'image' };
    return { diagnostic: 'unsupported-attribute-type' };
  }
  if (attribute.attributeType === 'ManagedProperty') {
    if ((attribute.typeName === undefined || attribute.typeName === 'ManagedPropertyType') && attribute.managedPropertyValueType === 'Boolean') {
      return { kind: 'managedboolean' };
    }
    return { diagnostic: 'unsupported-attribute-type' };
  }
  const kind = SIMPLE_KINDS[attribute.attributeType];
  return kind === undefined ? { diagnostic: 'unsupported-attribute-type' } : { kind };
}

// Dataverse SourceType: 0 simple, 1 calculated, 2 rollup, 3 formula (Power Fx), 4 prompt (AI Builder). Formula and prompt columns are
// server-computed and read-only with no recalculation API, so they are categorized as calculated and are never writable (P7-051).
const SOURCES = ['simple', 'calculated', 'rollup', 'calculated', 'calculated'] as const;
const SERVER_COMPUTED_TYPES = new Set<number>([3, 4]);
const BOUNDED = new Set<FieldKind>(['integer', 'double', 'bigint', 'decimal', 'money']);
/** Field kinds that expose an OData-filterable column in the Dataverse Web API (binary file/image columns are not filterable). */
const FILTERABLE_KINDS: ReadonlySet<FieldKind> = new Set<FieldKind>([
  'string', 'memo', 'boolean', 'managedboolean',
  'integer', 'double', 'bigint', 'decimal', 'money',
  'datetime', 'guid', 'choice', 'multichoice', 'lookup',
]);
const RESERVED_KEY = '__proto__';

/**
 * Bounds as canonical decimal text, kept only when they say more than the SDK type already does: an Integer or BigInt bound equal to (or wider than) the 32-/64-bit range is the type itself.
 * Decimal, Money and Double bounds are always kept when the metadata established them. A bound that cannot belong to the kind (a fractional integer bound, min above max) is invalid metadata.
 */
function boundsFor(entity: string, attribute: RawAttribute, kind: FieldKind): { min?: string; max?: string } {
  if (!BOUNDED.has(kind) || (attribute.min === undefined && attribute.max === undefined)) return {};
  const where = `${entity}.${attribute.logicalName}`;
  const range = kind === 'integer' ? INT32 : kind === 'bigint' ? INT64 : undefined;
  if (range !== undefined) for (const bound of [attribute.min, attribute.max]) if (bound !== undefined && bound.includes('.')) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Bound of ${where} is not an integer.`);
  if (attribute.min !== undefined && attribute.max !== undefined && compareDecimal(attribute.min, attribute.max) > 0) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Bounds of ${where} are inverted.`);
  const min = attribute.min !== undefined && (range === undefined || compareDecimal(attribute.min, range.min) > 0) ? attribute.min : undefined;
  const max = attribute.max !== undefined && (range === undefined || compareDecimal(attribute.max, range.max) < 0) ? attribute.max : undefined;
  return { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}

/** Table kind from evidence only. `standard` needs a documented `Standard` type AND a null data provider; anything else that is not clearly elastic or virtual stays unknown, with a diagnostic. */
function tableFor(entity: RawEntity, diagnostics: DiagnosticIr[]): TableIr | undefined {
  const { type, provider, concurrency } = entity.table;
  const note = (reason: DiagnosticIr['reason']): undefined => { diagnostics.push({ entity: entity.logicalName, subject: 'table', reason }); return undefined; };
  const kind: TableIr['kind'] | undefined = provider === true ? 'virtual' : type === 'Elastic' ? 'elastic' : type === 'Standard' && provider === false ? 'standard' : undefined;
  if (kind === undefined) return note(type === undefined || (type === 'Standard' && provider === undefined) ? 'table-type-unavailable' : 'table-type-unrecognized');
  return { kind, ...(concurrency === undefined ? {} : { concurrency }) };
}

interface Context {
  readonly selected: ReadonlySet<string>;
  readonly headers: ReadonlyMap<string, EntityHeaderIr>;
  readonly domains: Map<string, ChoiceDomainIr>;
  readonly referencedTargets: Set<string>;
  readonly diagnostics: DiagnosticIr[];
  /** Requested display-label language; undefined when labels were not requested. */
  readonly labelLanguage?: number;
}

/**
 * The navigation property a lookup column binds a given target through. Normally the relationship row of (column, target) names it: that is the one-navigation-per-table shape (`parentcustomerid_account`).
 * An Owner-type column has a different documented shape: the Web API types its one navigation (`ownerid`) to the base type `principal`, and a write binds either derived table through that single
 * navigation (`ownerid@odata.bind` to `systemusers(...)` or `teams(...)`, Learn: aad-group-team; account and principal EntityType references), so the column's only relationship row references the base
 * table (`owner`), not a target. For an Owner-type column, and only when no per-target row exists, that single row's navigation is the bind navigation of every target. A column whose type is not Owner
 * never takes this fallback: an unresolved navigation stays unresolved and the column read-only.
 */
function navigationFor(entity: RawEntity, attribute: string, target: string, baseTypedTargets?: readonly string[]): { navigation?: string; ambiguous: boolean } {
  const matches = entity.manyToOne.filter((row) => row.referencingAttribute === attribute && row.referencedEntity === target && row.referencingNavigation !== undefined);
  const names = [...new Set(matches.map((row) => row.referencingNavigation as string))];
  if (names.length === 1) return { navigation: names[0] as string, ambiguous: false };
  if (names.length === 0 && baseTypedTargets !== undefined) {
    const shared = [...new Set(entity.manyToOne.filter((row) => row.referencingAttribute === attribute && !baseTypedTargets.includes(row.referencedEntity) && row.referencingNavigation !== undefined).map((row) => row.referencingNavigation as string))];
    if (shared.length === 1) return { navigation: shared[0] as string, ambiguous: false };
  }
  return { ambiguous: names.length > 1 };
}

function normalizeAttribute(entity: RawEntity, raw: RawAttribute, context: Context): AttributeIr | undefined {
  if (raw.isPrimaryId || raw.logicalName === entity.primaryIdAttribute) return undefined;
  if (raw.attributeOf !== undefined) return undefined;
  if (raw.isLogical && (raw.attributeType === 'Lookup' || raw.attributeType === 'Customer')) return undefined;
  if (!raw.validForRead && !raw.validForCreate && !raw.validForUpdate) return undefined;
  const note = (reason: DiagnosticIr['reason']): undefined => { context.diagnostics.push({ entity: entity.logicalName, subject: raw.logicalName, reason }); return undefined; };
  if (raw.logicalName === RESERVED_KEY) return note('reserved-name');
  const mapped = mapKind(raw);
  if ('diagnostic' in mapped) return note(mapped.diagnostic);
  const kind = mapped.kind;
  // An unknown SourceType is never coerced to a simple column: the column is dropped with a diagnostic (P7-051).
  const source: (typeof SOURCES)[number] | undefined = SOURCES[raw.sourceType];
  if (source === undefined) return note('unknown-source-type');
  const systemRequired = raw.requiredLevel === 'SystemRequired';
  const serverComputed = SERVER_COMPUTED_TYPES.has(raw.sourceType);
  let create = raw.validForCreate && !serverComputed;
  let update = raw.validForUpdate && !serverComputed;
  let behavior: AttributeIr['behavior'];
  let targets: LookupTargetIr[] | undefined;
  let domain: string | undefined;
  if (kind === 'datetime') {
    if (raw.dateTimeBehavior !== 'UserLocal' && raw.dateTimeBehavior !== 'DateOnly' && raw.dateTimeBehavior !== 'TimeZoneIndependent') return note('unknown-datetime-behavior');
    behavior = raw.dateTimeBehavior;
  }
  if (kind === 'choice' || kind === 'multichoice') {
    if (raw.optionSet === undefined) return note('unsupported-attribute-type');
    const choice = choiceDomainFor(entity.logicalName, raw.logicalName, raw.optionSet, raw.attributeType === 'Status', context.labelLanguage);
    // Missing pairs remain unknown; they do not erase independent known pairs.
    if (raw.attributeType === 'Status' && choice.members.some((member) => member.state === undefined) && choice.members.some((member) => member.state !== undefined)) {
      context.diagnostics.push({ entity: entity.logicalName, subject: raw.logicalName, reason: 'status-state-incomplete' });
    }
    registerDomain(context.domains, choice);
    domain = choice.id;
  }
  if (kind === 'lookup') {
    if (raw.targets === undefined || raw.targets.length === 0) return note('unsupported-attribute-type');
    const unique = [...new Set(raw.targets)].sort(compareCodeUnits);
    if (unique.includes(RESERVED_KEY)) return note('reserved-name');
    let unresolved = false;
    targets = unique.map((target) => {
      if (!context.selected.has(target)) {
        if (!context.headers.has(target)) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Lookup ${entity.logicalName}.${raw.logicalName} targets ${target}, which the environment metadata does not list.`);
        context.referencedTargets.add(target);
      }
      const found = navigationFor(entity, raw.logicalName, target, raw.attributeType === 'Owner' ? unique : undefined);
      if (found.navigation === RESERVED_KEY) {
        // The navigation name cannot be a plain own key; the lookup stays readable but is not writable, exactly like an unresolved navigation.
        context.diagnostics.push({ entity: entity.logicalName, subject: raw.logicalName, reason: 'reserved-name' });
        unresolved = true;
        return { entity: target };
      }
      if (found.navigation === undefined) unresolved = true;
      return found.navigation === undefined ? { entity: target } : { entity: target, navigation: found.navigation };
    });
    if (unresolved) {
      context.diagnostics.push({ entity: entity.logicalName, subject: raw.logicalName, reason: 'lookup-navigation-unresolved' });
      create = false;
      update = false;
    }
  }
  const polymorphic = kind === 'lookup' && (targets?.length ?? 0) > 1;
  const writable = create || update;
  const required = create && systemRequired && !PLATFORM_DEFAULTED.has(raw.attributeType);
  const clearable = writable && !systemRequired && !polymorphic && kind !== 'file' && kind !== 'image' && kind !== 'managedboolean';
  const filter = raw.validForRead && raw.validForOData !== false && FILTERABLE_KINDS.has(kind);
  let precision: number | undefined;
  if (kind === 'decimal' || (kind === 'money' && raw.precisionSource === 0)) precision = raw.precision;
  // Money PrecisionSource: 0 attribute, 1 organization pricing precision, 2 currency (Microsoft Learn, MoneyAttributeMetadata). Another value is not guessed at.
  let precisionSource: number | undefined;
  if (kind === 'money' && raw.precisionSource !== undefined) {
    if ([0, 1, 2].includes(raw.precisionSource)) precisionSource = raw.precisionSource;
    else throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Money precision source of ${entity.logicalName}.${raw.logicalName} is unsupported.`);
  }
  return {
    logicalName: raw.logicalName,
    schemaName: raw.schemaName,
    custom: raw.custom,
    kind,
    source,
    read: raw.validForRead,
    create,
    update,
    required,
    clearable,
    filter,
    ...((kind === 'string' || kind === 'memo') && raw.maxLength !== undefined ? { maxLength: raw.maxLength } : {}),
    ...(precision === undefined ? {} : { precision }),
    ...(precisionSource === undefined ? {} : { precisionSource }),
    ...boundsFor(entity.logicalName, raw, kind),
    ...(kind === 'image' && raw.canStoreFullImage !== undefined ? { full: raw.canStoreFullImage } : {}),
    ...(kind === 'image' && raw.isPrimaryImage !== undefined ? { primary: raw.isPrimaryImage } : {}),
    ...(behavior === undefined ? {} : { behavior }),
    ...(domain === undefined ? {} : { domain }),
    ...(targets === undefined ? {} : { targets }),
    ...(raw.displayName === undefined ? {} : { displayName: raw.displayName }),
    ...(raw.description === undefined ? {} : { description: raw.description }),
  };
}

function normalizeEntity(raw: RawEntity, context: Context): EntityIr {
  const attributes: AttributeIr[] = [];
  for (const attribute of raw.attributes) {
    const normalized = normalizeAttribute(raw, attribute, context);
    if (normalized) attributes.push(normalized);
  }
  attributes.sort((left, right) => compareCodeUnits(left.logicalName, right.logicalName));
  const names = new Set(attributes.map((attribute) => attribute.logicalName));
  const primaryId = raw.attributes.find((attribute) => attribute.logicalName === raw.primaryIdAttribute);
  if (primaryId === undefined) throw fail('metadata', 'CODEGEN_METADATA_INCOMPLETE', `Metadata for ${raw.logicalName} does not list its primary id column ${raw.primaryIdAttribute}.`);
  const keys: KeyIr[] = [];
  for (const key of raw.keys) {
    // Inactive alternate keys stay excluded from generated upserts; the exclusion is reported (P7-013).
    if (!key.active) { context.diagnostics.push({ entity: raw.logicalName, subject: `key:${key.logicalName}`, reason: 'key-inactive' }); continue; }
    if (key.logicalName === RESERVED_KEY) { context.diagnostics.push({ entity: raw.logicalName, subject: `key:${key.logicalName}`, reason: 'reserved-name' }); continue; }
    if (!key.attributes.every((member) => names.has(member))) {
      context.diagnostics.push({ entity: raw.logicalName, subject: `key:${key.logicalName}`, reason: 'key-member-unavailable' });
      continue;
    }
    keys.push({ logicalName: key.logicalName, schemaName: key.schemaName, fields: [...new Set(key.attributes)].sort(compareCodeUnits) });
  }
  keys.sort((left, right) => compareCodeUnits(left.logicalName, right.logicalName));
  const primaryName = raw.primaryNameAttribute !== undefined && names.has(raw.primaryNameAttribute) ? raw.primaryNameAttribute : undefined;
  const table = tableFor(raw, context.diagnostics);
  return {
    logicalName: raw.logicalName,
    schemaName: raw.schemaName,
    custom: raw.custom,
    ...(table === undefined ? {} : { table }),
    entitySetName: raw.entitySetName,
    primaryIdAttribute: raw.primaryIdAttribute,
    primaryIdSchemaName: primaryId.schemaName,
    primaryIdCustom: primaryId.custom,
    ...(primaryName === undefined ? {} : { primaryNameAttribute: primaryName }),
    ...(raw.displayName === undefined ? {} : { displayName: raw.displayName }),
    ...(raw.description === undefined ? {} : { description: raw.description }),
    attributes,
    relationships: normalizeRelationships(raw, context.selected, context.diagnostics),
    keys,
  };
}

/** Strip mode must carry the publisher prefixes it was fetched with; preserve mode carries none. */
function namingFor(mode: NamingMode, prefixes: readonly string[] | undefined): NamingIr {
  if (mode === 'preserve') return { publisherPrefix: 'preserve' };
  if (prefixes === undefined) throw fail('metadata', 'CODEGEN_METADATA_INCOMPLETE', 'Strip naming needs the publisher prefixes, and the metadata did not carry them.');
  return { publisherPrefix: 'strip', prefixes: [...prefixes].sort(compareCodeUnits) };
}

/** Normalizes raw metadata into the canonical IR. Input ordering has no effect on the result. */
export function normalizeMetadata(raw: RawMetadata, selection: readonly string[], mode: NamingMode, labelLanguage?: number): SchemaIr {
  if (selection.includes(RESERVED_KEY)) throw fail('metadata', 'CODEGEN_NAME_UNSUPPORTED', `The selected table name ${RESERVED_KEY} cannot be represented in generated code (it would set the prototype of a plain object). Remove it from the selection.`);
  const selected = new Set(selection);
  const headers = new Map<string, EntityHeaderIr>();
  for (const header of raw.headers) {
    if (headers.has(header.logicalName)) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `The entity list repeats ${header.logicalName}.`);
    headers.set(header.logicalName, header);
  }
  const context: Context = { selected, headers, domains: new Map(), referencedTargets: new Set(), diagnostics: [], ...(labelLanguage === undefined ? {} : { labelLanguage }) };
  const entities = raw.entities
    .map((entity) => normalizeEntity(entity, context))
    .sort((left, right) => compareCodeUnits(left.logicalName, right.logicalName));
  const targets = [...context.referencedTargets].sort(compareCodeUnits).map((name) => headers.get(name) as EntityHeaderIr);
  const choices = [...context.domains.values()].sort((left, right) => compareCodeUnits(left.id, right.id));
  const facets = deriveFacets(raw, selected, context.diagnostics);
  const sortedDiagnostics = [...context.diagnostics].sort((left, right) => compareCodeUnits(diagnosticKey(left), diagnosticKey(right)));
  return {
    irVersion: IR_VERSION,
    selection: { entities: [...selection].sort(compareCodeUnits) },
    naming: namingFor(mode, raw.publisherPrefixes),
    entities,
    targets: targets.map((header) => ({ logicalName: header.logicalName, entitySetName: header.entitySetName, primaryIdAttribute: header.primaryIdAttribute })),
    choices,
    diagnostics: sortedDiagnostics,
    ...(facets === undefined ? {} : { facets }),
    ...(labelLanguage === undefined ? {} : { labelLanguage }),
  };
}
