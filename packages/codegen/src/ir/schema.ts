import { fail } from '../errors.js';
import { IR_VERSION, SNAPSHOT_VERSION } from '../version.js';
import { canonicalJson, compareCodeUnits } from '../util/json.js';
import { INT32, INT64, canonicalDecimal, compareDecimal } from '../util/decimal.js';
import { OPERATION_LIMITS, readOperations, referencedEntities, type OperationIr } from '../operations/ir.js';
import { OPERATION_ENTRY_PATTERN } from '../operations/normalize.js';
import { PUBLISHER_PREFIX } from '../metadata/wire.js';

export const LOGICAL_NAME = /^[a-z_][a-z0-9_]*$/;
export const SCHEMA_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const GLOBAL_DOMAIN = /^global:[a-z_][a-z0-9_]*$/;
const LOCAL_DOMAIN = /^local:[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

export const IR_LIMITS = Object.freeze({
  maxEntities: 5_000,
  maxAttributesPerEntity: 5_000,
  maxRelationshipsPerEntity: 5_000,
  maxKeysPerEntity: 256,
  maxChoiceDomains: 20_000,
  maxChoiceMembers: 10_000,
  maxStringLength: 4_096,
  maxLabelLength: 512,
  /** Longest display name or description kept in the IR; a longer label is treated as missing. */
  maxDisplayLength: 1_024,
  maxDiagnostics: 100_000,
});

export type FieldKind =
  | 'string' | 'memo' | 'boolean' | 'managedboolean' | 'integer' | 'double' | 'bigint' | 'decimal' | 'money'
  | 'datetime' | 'guid' | 'choice' | 'multichoice' | 'lookup' | 'file' | 'image';
export const FIELD_KINDS: ReadonlySet<string> = new Set<FieldKind>(['string', 'memo', 'boolean', 'managedboolean', 'integer', 'double', 'bigint', 'decimal', 'money', 'datetime', 'guid', 'choice', 'multichoice', 'lookup', 'file', 'image']);
export type DateTimeBehavior = 'UserLocal' | 'DateOnly' | 'TimeZoneIndependent';
export type AttributeSource = 'simple' | 'calculated' | 'rollup';
export type RelationshipKind = 'many-to-one' | 'one-to-many' | 'many-to-many';

export interface LookupTargetIr {
  /** Target entity logical name. */
  readonly entity: string;
  /** Web API single-valued navigation property used for bind; absent when metadata does not establish it. */
  readonly navigation?: string;
}

export interface AttributeIr {
  readonly logicalName: string;
  /** SchemaName as the environment reports it; the generated property key derives from it. */
  readonly schemaName: string;
  /** IsCustomAttribute: the publisher prefix of a custom column is stripped only in strip mode. */
  readonly custom: boolean;
  readonly kind: FieldKind;
  readonly source: AttributeSource;
  readonly read: boolean;
  readonly create: boolean;
  readonly update: boolean;
  /** SystemRequired with no platform-assigned default. */
  readonly required: boolean;
  readonly clearable: boolean;
  readonly filter: boolean;
  readonly maxLength?: number;
  /** Fixed scale: decimal Precision, or money Precision when PrecisionSource is 0. */
  readonly precision?: number;
  /** Money PrecisionSource when the platform reports it. */
  readonly precisionSource?: number;
  readonly behavior?: DateTimeBehavior;
  /** Choice domain id for choice and multichoice. */
  readonly domain?: string;
  readonly targets?: readonly LookupTargetIr[];
  /** Numeric bounds as canonical decimal text (integer, double, bigint, decimal, money). Absent when the metadata did not establish them or they equal the type's own range. */
  readonly min?: string;
  readonly max?: string;
  /** Image columns: whether the column can store a full-size image / is the table's primary image. Absent means the metadata did not say. */
  readonly full?: boolean;
  readonly primary?: boolean;
  /** Display name and description in the requested language. Present only when labels were requested and the metadata carried a non-blank label. */
  readonly displayName?: string;
  readonly description?: string;
}

export interface RelationshipIr {
  /** Web API navigation property name; unique per entity. */
  readonly navigation: string;
  readonly kind: RelationshipKind;
  readonly schemaName: string;
  readonly target: string;
  readonly referencingAttribute?: string;
  readonly intersectEntity?: string;
}

export interface KeyIr {
  readonly logicalName: string;
  /** The alternate key SchemaName; the property key under `keys` derives from it. */
  readonly schemaName: string;
  readonly fields: readonly string[];
}

/** What the metadata established about the kind of table. Absent means unknown (see the `table-type-*` diagnostics); it is never `standard` by default. */
export interface TableIr {
  readonly kind: 'standard' | 'elastic' | 'virtual';
  /** `IsOptimisticConcurrencyEnabled`, when reported. */
  readonly concurrency?: boolean;
}

export interface EntityIr {
  readonly logicalName: string;
  /** SchemaName as the environment reports it; the generated entity name derives from it. */
  readonly schemaName: string;
  /** IsCustomEntity: the publisher prefix of a custom table is stripped only in strip mode. */
  readonly custom: boolean;
  readonly table?: TableIr;
  readonly entitySetName: string;
  readonly primaryIdAttribute: string;
  /** SchemaName and IsCustomAttribute of the primary id column: not an IR attribute, but it has a generated key. */
  readonly primaryIdSchemaName: string;
  readonly primaryIdCustom: boolean;
  readonly primaryNameAttribute?: string;
  readonly attributes: readonly AttributeIr[];
  readonly relationships: readonly RelationshipIr[];
  readonly keys: readonly KeyIr[];
  /** Display name and description in the requested language. Present only when labels were requested and the metadata carried a non-blank label. */
  readonly displayName?: string;
  readonly description?: string;
}

export interface EntityHeaderIr {
  readonly logicalName: string;
  readonly entitySetName: string;
  readonly primaryIdAttribute: string;
}

export interface ChoiceMemberIr {
  readonly value: number;
  /** Status members: the state value the status belongs to. */
  readonly state?: number;
  /** English (1033) label, trimmed; used only for deterministic symbol naming. Absent when the option has no usable English label. */
  readonly label?: string;
  /** Option label in the requested language, trimmed. Present only when labels were requested and the option has a non-blank label in that language. */
  readonly displayName?: string;
}

export interface ChoiceDomainIr {
  /** `global:<name>` or `local:<entity>.<attribute>`. */
  readonly id: string;
  readonly scope: 'global' | 'local';
  /** A global set created by a publisher (`IsCustomOptionSet`); only its prefix may be stripped. Absent for built-in and local sets. */
  readonly custom?: true;
  readonly members: readonly ChoiceMemberIr[];
}

export const DIAGNOSTIC_REASONS = [
  'unsupported-attribute-type', 'unknown-datetime-behavior', 'file-image-not-emitted', 'lookup-navigation-unresolved', 'key-member-unavailable',
  'table-type-unavailable', 'table-type-unrecognized', 'precision-source-unrecognized', 'status-state-incomplete', 'reserved-name', 'facet-source-unavailable', 'facet-target-not-selected', 'facet-navigation-unresolved', 'polymorphic-navigation', 'key-inactive', 'unknown-source-type', 'shared-navigation-reconciled',
] as const;
export type DiagnosticReason = (typeof DIAGNOSTIC_REASONS)[number];
export interface DiagnosticIr {
  readonly entity: string;
  readonly subject: string;
  readonly reason: DiagnosticReason;
}

/** Field kinds a host form can expose (Int64, Guid, File and Image columns have no form attribute). */
export const HOST_FORM_KINDS: ReadonlySet<string> = new Set(['string', 'memo', 'boolean', 'integer', 'double', 'decimal', 'money', 'datetime', 'choice', 'multichoice', 'lookup']);
export const FORM_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
/** Host member names (controls, tabs, sections, quick views, subgrids, party-list attributes). */
export const MEMBER_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
export const IR_FORM_LIMITS = Object.freeze({ maxForms: 500, maxMembers: 2_000 });

/** Statically known membership of one form (planning 12): form-only facts, never runtime values. Every list is sorted by name; section controls keep their declared order. */
export interface FormIr {
  /** Source name; the emitted export is `<PascalCase(name)>Form`. */
  readonly name: string;
  readonly entity: string;
  /** Form identity of the consumer's own form, when the consumer declares one. */
  readonly id?: string;
  readonly attributes: readonly { readonly name: string; readonly settable?: false }[];
  readonly partyLists: readonly { readonly name: string; readonly targets: readonly string[] }[];
  readonly controls: readonly { readonly name: string; readonly attribute?: string }[];
  readonly tabs: readonly { readonly name: string; readonly sections: readonly { readonly name: string; readonly controls: readonly string[] }[] }[];
  readonly quickViews: readonly { readonly name: string; readonly entity: string; readonly fields: readonly string[] }[];
  readonly subgrids: readonly { readonly name: string; readonly target?: string }[];
}

export type PartyRole = 'from' | 'to' | 'cc' | 'bcc';
export const PARTY_ROLES: readonly PartyRole[] = ['from', 'to', 'cc', 'bcc'];
/** A table a facet admits and the single-valued navigation property that binds it. */
export interface FacetTargetIr { readonly entity: string; readonly navigation: string }
/**
 * Environment facts about the email activity (planning/07 Revision 3 "ActivityParty target domains"): the tables an email may be regarding and the tables each party column may reference, restricted to
 * selected tables and bound only through navigation names the metadata established. Absent when `email` is not selected; a role the metadata did not establish is absent from `parties`.
 */
export interface EmailFacetIr {
  readonly regarding: readonly FacetTargetIr[];
  readonly parties: readonly { readonly role: PartyRole; readonly targets: readonly FacetTargetIr[] }[];
}
export interface FacetsIr { readonly email?: EmailFacetIr }

/** Name policy of the snapshot. `prefixes` (sorted publisher customization prefixes) is present exactly for `strip`, so an offline snapshot reproduces the names without reading the publisher table. */
export interface NamingIr { readonly publisherPrefix: 'strip' | 'preserve'; readonly prefixes?: readonly string[] }

export interface SchemaIr {
  readonly irVersion: typeof IR_VERSION;
  readonly selection: { readonly entities: readonly string[]; /** Sorted operation entries (planning/13); present exactly when `operations` is. */ readonly operations?: readonly string[] };
  readonly naming: NamingIr;
  readonly entities: readonly EntityIr[];
  /** Headers of lookup/relationship targets that are not selected. */
  readonly targets: readonly EntityHeaderIr[];
  readonly choices: readonly ChoiceDomainIr[];
  readonly diagnostics: readonly DiagnosticIr[];
  /** Form declarations. Absent when the consumer selects no XRM output (non-XRM snapshots are unchanged); present, possibly empty, when `forms` is configured. */
  readonly forms?: readonly FormIr[];
  /** Normalized Actions/Functions/Custom APIs. Absent when the consumer selects none (snapshots without operations are unchanged). */
  readonly operations?: readonly OperationIr[];
  /** Capability facets that belong to the schema rather than to one table. Absent when none could be derived. */
  readonly facets?: FacetsIr;
  /** Language code of the display labels carried by this IR. Present exactly when `jsdoc` is on; absent means no labels were requested. */
  readonly labelLanguage?: number;
}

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
function str(value: unknown, path: string, pattern?: RegExp, max: number = IR_LIMITS.maxStringLength): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || (pattern && !pattern.test(value))) return bad(path, 'invalid string');
  return value;
}
function bool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') return bad(path, 'expected a boolean');
  return value;
}
function int(value: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return bad(path, 'invalid integer');
  return value;
}
function arr(value: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) return bad(path, 'expected a bounded array');
  return value;
}
function sortedUnique<Item>(items: readonly Item[], key: (item: Item) => string, path: string): void {
  for (let index = 1; index < items.length; index += 1) {
    const previous = key(items[index - 1] as Item);
    const current = key(items[index] as Item);
    if (compareCodeUnits(previous, current) >= 0) bad(path, `entries must be unique and sorted (${current})`);
  }
}
function opt<Value>(source: Rec, key: string, read: (value: unknown) => Value): Value | undefined {
  return source[key] === undefined ? undefined : read(source[key]);
}

const ATTRIBUTE_KEYS = ['logicalName', 'schemaName', 'custom', 'kind', 'source', 'read', 'create', 'update', 'required', 'clearable', 'filter', 'maxLength', 'precision', 'precisionSource', 'behavior', 'domain', 'targets', 'min', 'max', 'full', 'primary', 'displayName', 'description'];
/** Optional display label: present only when labels were requested; a blank or over-long value cannot be in a snapshot. */
function optLabel(source: Rec, key: string, path: string): string | undefined {
  return opt(source, key, (entry) => str(entry, `${path}.${key}`, undefined, IR_LIMITS.maxDisplayLength));
}
const BOUNDED_KINDS: ReadonlySet<string> = new Set(['integer', 'double', 'bigint', 'decimal', 'money']);

function readAttribute(value: unknown, path: string): AttributeIr {
  const source = rec(value, path, ATTRIBUTE_KEYS);
  const kind = str(source.kind, `${path}.kind`);
  if (!FIELD_KINDS.has(kind)) bad(`${path}.kind`, 'unsupported kind');
  const sourceKind = str(source.source, `${path}.source`);
  if (sourceKind !== 'simple' && sourceKind !== 'calculated' && sourceKind !== 'rollup') bad(`${path}.source`, 'unsupported source');
  const behavior = opt(source, 'behavior', (entry) => str(entry, `${path}.behavior`));
  if (behavior !== undefined && behavior !== 'UserLocal' && behavior !== 'DateOnly' && behavior !== 'TimeZoneIndependent') bad(`${path}.behavior`, 'unsupported behavior');
  if (kind === 'datetime' && behavior === undefined) bad(`${path}.behavior`, 'datetime requires a behavior');
  const domain = opt(source, 'domain', (entry) => str(entry, `${path}.domain`, undefined, 256));
  if ((kind === 'choice' || kind === 'multichoice') !== (domain !== undefined)) bad(`${path}.domain`, 'domain is required exactly for choice kinds');
  const targets = opt(source, 'targets', (entry) => arr(entry, `${path}.targets`, 1_000).map((target, index) => {
    const item = rec(target, `${path}.targets[${index}]`, ['entity', 'navigation']);
    const navigation = opt(item, 'navigation', (nav) => str(nav, `${path}.targets[${index}].navigation`, SCHEMA_NAME, 256));
    return { entity: str(item.entity, `${path}.targets[${index}].entity`, LOGICAL_NAME, 256), ...(navigation === undefined ? {} : { navigation }) };
  }));
  if ((kind === 'lookup') !== (targets !== undefined)) bad(`${path}.targets`, 'targets are required exactly for lookups');
  if (targets) sortedUnique(targets, (target) => target.entity, `${path}.targets`);
  const maxLength = opt(source, 'maxLength', (entry) => int(entry, `${path}.maxLength`, 1));
  const precision = opt(source, 'precision', (entry) => int(entry, `${path}.precision`, 0, 12));
  const precisionSource = opt(source, 'precisionSource', (entry) => int(entry, `${path}.precisionSource`, 0, 2));
  if (precisionSource !== undefined && kind !== 'money') bad(`${path}.precisionSource`, 'precision source applies only to money');
  const bound = (key: 'min' | 'max'): string | undefined => opt(source, key, (entry) => {
    const text = str(entry, `${path}.${key}`, undefined, 512);
    if (!BOUNDED_KINDS.has(kind) || canonicalDecimal(text) !== text) return bad(`${path}.${key}`, 'a bound must be canonical decimal text on a numeric column');
    if (kind === 'integer' && (text.includes('.') || compareDecimal(text, INT32.min) < 0 || compareDecimal(text, INT32.max) > 0)) return bad(`${path}.${key}`, 'an integer bound must be a 32-bit integer');
    if (kind === 'bigint' && (text.includes('.') || compareDecimal(text, INT64.min) < 0 || compareDecimal(text, INT64.max) > 0)) return bad(`${path}.${key}`, 'a bigint bound must be a 64-bit integer');
    return text;
  });
  const min = bound('min');
  const max = bound('max');
  if (min !== undefined && max !== undefined && compareDecimal(min, max) > 0) bad(`${path}.min`, 'min is greater than max');
  const full = opt(source, 'full', (entry) => bool(entry, `${path}.full`));
  const primary = opt(source, 'primary', (entry) => bool(entry, `${path}.primary`));
  if ((full !== undefined || primary !== undefined) && kind !== 'image') bad(`${path}.full`, 'image facts apply only to an image column');
  const clearable = bool(source.clearable, `${path}.clearable`);
  if (kind === 'managedboolean' && clearable) bad(`${path}.clearable`, 'managed properties cannot be cleared');
  const displayName = optLabel(source, 'displayName', path);
  const description = optLabel(source, 'description', path);
  return {
    ...(displayName === undefined ? {} : { displayName }),
    ...(description === undefined ? {} : { description }),
    logicalName: str(source.logicalName, `${path}.logicalName`, LOGICAL_NAME, 256),
    schemaName: str(source.schemaName, `${path}.schemaName`, SCHEMA_NAME, 256),
    custom: bool(source.custom, `${path}.custom`),
    kind: kind as FieldKind,
    source: sourceKind,
    read: bool(source.read, `${path}.read`),
    create: bool(source.create, `${path}.create`),
    update: bool(source.update, `${path}.update`),
    required: bool(source.required, `${path}.required`),
    clearable,
    filter: bool(source.filter, `${path}.filter`),
    ...(maxLength === undefined ? {} : { maxLength }),
    ...(precision === undefined ? {} : { precision }),
    ...(precisionSource === undefined ? {} : { precisionSource }),
    ...(behavior === undefined ? {} : { behavior: behavior as DateTimeBehavior }),
    ...(domain === undefined ? {} : { domain }),
    ...(targets === undefined ? {} : { targets }),
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(full === undefined ? {} : { full }),
    ...(primary === undefined ? {} : { primary }),
  };
}

const PREFIX_LIMIT = 64;
function readNaming(value: unknown, path: string): NamingIr {
  const source = rec(value, path, ['publisherPrefix', 'prefixes']);
  const mode = str(source.publisherPrefix, `${path}.publisherPrefix`);
  if (mode === 'preserve') {
    if (source.prefixes !== undefined) bad(`${path}.prefixes`, 'prefixes are present only for strip');
    return { publisherPrefix: 'preserve' };
  }
  if (mode !== 'strip') bad(`${path}.publisherPrefix`, 'unsupported naming mode');
  const prefixes = arr(source.prefixes, `${path}.prefixes`, PREFIX_LIMIT).map((entry, index) => str(entry, `${path}.prefixes[${index}]`, PUBLISHER_PREFIX, 8));
  sortedUnique(prefixes, (entry) => entry, `${path}.prefixes`);
  return { publisherPrefix: 'strip', prefixes };
}

function readEntity(value: unknown, path: string): EntityIr {
  const source = rec(value, path, ['logicalName', 'schemaName', 'custom', 'table', 'entitySetName', 'primaryIdAttribute', 'primaryIdSchemaName', 'primaryIdCustom', 'primaryNameAttribute', 'attributes', 'relationships', 'keys', 'displayName', 'description']);
  const table = opt(source, 'table', (entry): TableIr => {
    const item = rec(entry, `${path}.table`, ['kind', 'concurrency']);
    const kind = str(item.kind, `${path}.table.kind`);
    if (kind !== 'standard' && kind !== 'elastic' && kind !== 'virtual') bad(`${path}.table.kind`, 'unsupported table kind');
    const concurrency = opt(item, 'concurrency', (flag) => bool(flag, `${path}.table.concurrency`));
    return { kind, ...(concurrency === undefined ? {} : { concurrency }) };
  });
  const attributes = arr(source.attributes, `${path}.attributes`, IR_LIMITS.maxAttributesPerEntity).map((attribute, index) => readAttribute(attribute, `${path}.attributes[${index}]`));
  sortedUnique(attributes, (attribute) => attribute.logicalName, `${path}.attributes`);
  const relationships = arr(source.relationships, `${path}.relationships`, IR_LIMITS.maxRelationshipsPerEntity).map((relationship, index): RelationshipIr => {
    const item = rec(relationship, `${path}.relationships[${index}]`, ['navigation', 'kind', 'schemaName', 'target', 'referencingAttribute', 'intersectEntity']);
    const kind = str(item.kind, `${path}.relationships[${index}].kind`);
    if (kind !== 'many-to-one' && kind !== 'one-to-many' && kind !== 'many-to-many') bad(`${path}.relationships[${index}].kind`, 'unsupported kind');
    const referencingAttribute = opt(item, 'referencingAttribute', (entry) => str(entry, `${path}.relationships[${index}].referencingAttribute`, LOGICAL_NAME, 256));
    const intersectEntity = opt(item, 'intersectEntity', (entry) => str(entry, `${path}.relationships[${index}].intersectEntity`, LOGICAL_NAME, 256));
    return {
      navigation: str(item.navigation, `${path}.relationships[${index}].navigation`, SCHEMA_NAME, 256),
      kind,
      schemaName: str(item.schemaName, `${path}.relationships[${index}].schemaName`, SCHEMA_NAME, 256),
      target: str(item.target, `${path}.relationships[${index}].target`, LOGICAL_NAME, 256),
      ...(referencingAttribute === undefined ? {} : { referencingAttribute }),
      ...(intersectEntity === undefined ? {} : { intersectEntity }),
    };
  });
  sortedUnique(relationships, (relationship) => relationship.navigation, `${path}.relationships`);
  const keys = arr(source.keys, `${path}.keys`, IR_LIMITS.maxKeysPerEntity).map((key, index): KeyIr => {
    const item = rec(key, `${path}.keys[${index}]`, ['logicalName', 'schemaName', 'fields']);
    const fields = arr(item.fields, `${path}.keys[${index}].fields`, 16).map((field, fieldIndex) => str(field, `${path}.keys[${index}].fields[${fieldIndex}]`, LOGICAL_NAME, 256));
    if (fields.length === 0) bad(`${path}.keys[${index}].fields`, 'a key needs members');
    sortedUnique(fields, (field) => field, `${path}.keys[${index}].fields`);
    return { logicalName: str(item.logicalName, `${path}.keys[${index}].logicalName`, LOGICAL_NAME, 256), schemaName: str(item.schemaName, `${path}.keys[${index}].schemaName`, SCHEMA_NAME, 256), fields };
  });
  sortedUnique(keys, (key) => key.logicalName, `${path}.keys`);
  const primaryNameAttribute = opt(source, 'primaryNameAttribute', (entry) => str(entry, `${path}.primaryNameAttribute`, LOGICAL_NAME, 256));
  const displayName = optLabel(source, 'displayName', path);
  const description = optLabel(source, 'description', path);
  return {
    ...(displayName === undefined ? {} : { displayName }),
    ...(description === undefined ? {} : { description }),
    logicalName: str(source.logicalName, `${path}.logicalName`, LOGICAL_NAME, 256),
    schemaName: str(source.schemaName, `${path}.schemaName`, SCHEMA_NAME, 256),
    custom: bool(source.custom, `${path}.custom`),
    ...(table === undefined ? {} : { table }),
    entitySetName: str(source.entitySetName, `${path}.entitySetName`, SCHEMA_NAME, 256),
    primaryIdAttribute: str(source.primaryIdAttribute, `${path}.primaryIdAttribute`, LOGICAL_NAME, 256),
    primaryIdSchemaName: str(source.primaryIdSchemaName, `${path}.primaryIdSchemaName`, SCHEMA_NAME, 256),
    primaryIdCustom: bool(source.primaryIdCustom, `${path}.primaryIdCustom`),
    ...(primaryNameAttribute === undefined ? {} : { primaryNameAttribute }),
    attributes,
    relationships,
    keys,
  };
}

function readFacetTargets(value: unknown, path: string, selected: ReadonlySet<string>): FacetTargetIr[] {
  const targets = arr(value, path, 1_000).map((entry, index): FacetTargetIr => {
    const item = rec(entry, `${path}[${index}]`, ['entity', 'navigation']);
    const entity = str(item.entity, `${path}[${index}].entity`, LOGICAL_NAME, 256);
    if (!selected.has(entity)) bad(`${path}[${index}].entity`, `${entity} is not a selected entity`);
    return { entity, navigation: str(item.navigation, `${path}[${index}].navigation`, SCHEMA_NAME, 256) };
  });
  sortedUnique(targets, (target) => target.entity, path);
  return targets;
}

function readFacets(value: unknown, selected: ReadonlySet<string>): FacetsIr {
  const facets = rec(value, 'ir.facets', ['email']);
  const email = opt(facets, 'email', (entry): EmailFacetIr => {
    const body = rec(entry, 'ir.facets.email', ['regarding', 'parties']);
    const parties = arr(body.parties, 'ir.facets.email.parties', PARTY_ROLES.length).map((party, index) => {
      const item = rec(party, `ir.facets.email.parties[${index}]`, ['role', 'targets']);
      const role = str(item.role, `ir.facets.email.parties[${index}].role`);
      if (!(PARTY_ROLES as readonly string[]).includes(role)) bad(`ir.facets.email.parties[${index}].role`, 'unknown party role');
      return { role: role as PartyRole, targets: readFacetTargets(item.targets, `ir.facets.email.parties[${index}].targets`, selected) };
    });
    sortedUnique(parties, (party) => party.role, 'ir.facets.email.parties');
    return { regarding: readFacetTargets(body.regarding, 'ir.facets.email.regarding', selected), parties };
  });
  return email === undefined ? {} : { email };
}

const guidText = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function readNames(value: unknown, path: string, pattern: RegExp, max: number): string[] {
  return arr(value, path, max).map((entry, index) => str(entry, `${path}[${index}]`, pattern, 256));
}

function readForm(value: unknown, path: string): FormIr {
  const source = rec(value, path, ['name', 'entity', 'id', 'attributes', 'partyLists', 'controls', 'tabs', 'quickViews', 'subgrids']);
  const max = IR_FORM_LIMITS.maxMembers;
  const named = <Item extends { readonly name: string }>(list: readonly Item[], section: string): readonly Item[] => { sortedUnique(list, (item) => item.name, `${path}.${section}`); return list; };
  const id = opt(source, 'id', (entry) => str(entry, `${path}.id`, guidText, 36));
  const attributes = named(arr(source.attributes, `${path}.attributes`, max).map((entry, index) => {
    const item = rec(entry, `${path}.attributes[${index}]`, ['name', 'settable']);
    if (item.settable !== undefined && item.settable !== false) bad(`${path}.attributes[${index}].settable`, 'only false is recorded');
    return { name: str(item.name, `${path}.attributes[${index}].name`, LOGICAL_NAME, 256), ...(item.settable === false ? { settable: false as const } : {}) };
  }), 'attributes');
  const partyLists = named(arr(source.partyLists, `${path}.partyLists`, max).map((entry, index) => {
    const item = rec(entry, `${path}.partyLists[${index}]`, ['name', 'targets']);
    const targets = readNames(item.targets, `${path}.partyLists[${index}].targets`, LOGICAL_NAME, 64);
    if (targets.length === 0) bad(`${path}.partyLists[${index}].targets`, 'a party list needs targets');
    sortedUnique(targets, (target) => target, `${path}.partyLists[${index}].targets`);
    return { name: str(item.name, `${path}.partyLists[${index}].name`, MEMBER_NAME, 256), targets };
  }), 'partyLists');
  const controls = named(arr(source.controls, `${path}.controls`, max).map((entry, index) => {
    const item = rec(entry, `${path}.controls[${index}]`, ['name', 'attribute']);
    const attribute = opt(item, 'attribute', (name) => str(name, `${path}.controls[${index}].attribute`, MEMBER_NAME, 256));
    return { name: str(item.name, `${path}.controls[${index}].name`, MEMBER_NAME, 256), ...(attribute === undefined ? {} : { attribute }) };
  }), 'controls');
  const tabs = named(arr(source.tabs, `${path}.tabs`, max).map((entry, index) => {
    const item = rec(entry, `${path}.tabs[${index}]`, ['name', 'sections']);
    const sections = named(arr(item.sections, `${path}.tabs[${index}].sections`, max).map((section, at) => {
      const body = rec(section, `${path}.tabs[${index}].sections[${at}]`, ['name', 'controls']);
      return { name: str(body.name, `${path}.tabs[${index}].sections[${at}].name`, MEMBER_NAME, 256), controls: readNames(body.controls, `${path}.tabs[${index}].sections[${at}].controls`, MEMBER_NAME, max) };
    }), `tabs[${index}].sections`);
    return { name: str(item.name, `${path}.tabs[${index}].name`, MEMBER_NAME, 256), sections };
  }), 'tabs');
  const quickViews = named(arr(source.quickViews, `${path}.quickViews`, max).map((entry, index) => {
    const item = rec(entry, `${path}.quickViews[${index}]`, ['name', 'entity', 'fields']);
    const fields = readNames(item.fields, `${path}.quickViews[${index}].fields`, LOGICAL_NAME, max);
    if (fields.length === 0) bad(`${path}.quickViews[${index}].fields`, 'a quick view needs fields');
    sortedUnique(fields, (field) => field, `${path}.quickViews[${index}].fields`);
    return { name: str(item.name, `${path}.quickViews[${index}].name`, MEMBER_NAME, 256), entity: str(item.entity, `${path}.quickViews[${index}].entity`, LOGICAL_NAME, 256), fields };
  }), 'quickViews');
  const subgrids = named(arr(source.subgrids, `${path}.subgrids`, max).map((entry, index) => {
    const item = rec(entry, `${path}.subgrids[${index}]`, ['name', 'target']);
    const target = opt(item, 'target', (name) => str(name, `${path}.subgrids[${index}].target`, LOGICAL_NAME, 256));
    return { name: str(item.name, `${path}.subgrids[${index}].name`, MEMBER_NAME, 256), ...(target === undefined ? {} : { target }) };
  }), 'subgrids');
  return { name: str(source.name, `${path}.name`, FORM_NAME, 64), entity: str(source.entity, `${path}.entity`, LOGICAL_NAME, 256), ...(id === undefined ? {} : { id }), attributes, partyLists, controls, tabs, quickViews, subgrids };
}

/** Cross-checks a form against the selected entities: membership is the form's, correlation is the entity descriptor's. */
function checkForm(form: FormIr, entities: ReadonlyMap<string, EntityIr>, path: string): void {
  const entity = entities.get(form.entity);
  if (entity === undefined) bad(`${path}.entity`, `${form.entity} is not a selected entity`);
  const fields = new Map((entity as EntityIr).attributes.map((attribute) => [attribute.logicalName, attribute]));
  const hostField = (name: string, where: string, owner: ReadonlyMap<string, AttributeIr>) => {
    const attribute = owner.get(name);
    if (attribute === undefined || !HOST_FORM_KINDS.has(attribute.kind)) bad(where, `${name} is not a field a host form can expose`);
  };
  for (const attribute of form.attributes) hostField(attribute.name, `${path}.attributes.${attribute.name}`, fields);
  const names = new Set(form.attributes.map((attribute) => attribute.name));
  for (const list of form.partyLists) {
    if (names.has(list.name) || fields.has(list.name)) bad(`${path}.partyLists.${list.name}`, 'a party list must not repeat an entity field or attribute');
    for (const target of list.targets) if (!entities.has(target)) bad(`${path}.partyLists.${list.name}`, `${target} is not a selected entity`);
    names.add(list.name);
  }
  const controls = new Set(form.controls.map((control) => control.name));
  for (const control of form.controls) if (control.attribute !== undefined && !names.has(control.attribute)) bad(`${path}.controls.${control.name}`, `${control.attribute} is not an attribute of this form`);
  for (const tab of form.tabs) for (const section of tab.sections) for (const control of section.controls) if (!controls.has(control)) bad(`${path}.tabs.${tab.name}.${section.name}`, `${control} is not a control of this form`);
  for (const view of form.quickViews) {
    const target = entities.get(view.entity);
    if (target === undefined) bad(`${path}.quickViews.${view.name}`, `${view.entity} is not a selected entity`);
    const owner = new Map((target as EntityIr).attributes.map((attribute) => [attribute.logicalName, attribute]));
    for (const field of view.fields) hostField(field, `${path}.quickViews.${view.name}.${field}`, owner);
  }
  for (const grid of form.subgrids) if (grid.target !== undefined && !entities.has(grid.target)) bad(`${path}.subgrids.${grid.name}`, `${grid.target} is not a selected entity`);
}

/** Strictly validates an untrusted snapshot object into a typed IR and checks cross references. */
export function validateIr(value: unknown): SchemaIr {
  const root = rec(value, 'ir', ['irVersion', 'selection', 'naming', 'entities', 'targets', 'choices', 'diagnostics', 'forms', 'operations', 'facets', 'labelLanguage']);
  const labelLanguage = opt(root, 'labelLanguage', (entry) => int(entry, 'ir.labelLanguage', 1, 2_147_483_647));
  if (root.irVersion !== IR_VERSION) bad('ir.irVersion', `unsupported IR version (expected ${IR_VERSION})`);
  const selection = rec(root.selection, 'ir.selection', ['entities', 'operations']);
  const selected = arr(selection.entities, 'ir.selection.entities', IR_LIMITS.maxEntities).map((name, index) => str(name, `ir.selection.entities[${index}]`, LOGICAL_NAME, 256));
  sortedUnique(selected, (name) => name, 'ir.selection.entities');
  const selectedOperations = opt(selection, 'operations', (entry) => arr(entry, 'ir.selection.operations', OPERATION_LIMITS.maxOperations).map((name, index) => str(name, `ir.selection.operations[${index}]`, OPERATION_ENTRY_PATTERN, 512)));
  if (selectedOperations !== undefined) sortedUnique(selectedOperations, (name) => name, 'ir.selection.operations');
  const naming = readNaming(root.naming, 'ir.naming');
  const entities = arr(root.entities, 'ir.entities', IR_LIMITS.maxEntities).map((entity, index) => readEntity(entity, `ir.entities[${index}]`));
  sortedUnique(entities, (entity) => entity.logicalName, 'ir.entities');
  const targets = arr(root.targets, 'ir.targets', IR_LIMITS.maxEntities).map((item, index): EntityHeaderIr => {
    const header = rec(item, `ir.targets[${index}]`, ['logicalName', 'entitySetName', 'primaryIdAttribute']);
    return {
      logicalName: str(header.logicalName, `ir.targets[${index}].logicalName`, LOGICAL_NAME, 256),
      entitySetName: str(header.entitySetName, `ir.targets[${index}].entitySetName`, SCHEMA_NAME, 256),
      primaryIdAttribute: str(header.primaryIdAttribute, `ir.targets[${index}].primaryIdAttribute`, LOGICAL_NAME, 256),
    };
  });
  sortedUnique(targets, (target) => target.logicalName, 'ir.targets');
  const choices = arr(root.choices, 'ir.choices', IR_LIMITS.maxChoiceDomains).map((choice, index): ChoiceDomainIr => {
    const domain = rec(choice, `ir.choices[${index}]`, ['id', 'scope', 'custom', 'members']);
    const id = str(domain.id, `ir.choices[${index}].id`, undefined, 256);
    const scope = str(domain.scope, `ir.choices[${index}].scope`);
    if (scope !== 'global' && scope !== 'local') bad(`ir.choices[${index}].scope`, 'unsupported scope');
    if (!(scope === 'global' ? GLOBAL_DOMAIN : LOCAL_DOMAIN).test(id)) bad(`ir.choices[${index}].id`, 'invalid domain id');
    if (domain.custom !== undefined && domain.custom !== true) bad(`ir.choices[${index}].custom`, 'expected true when present');
    if (domain.custom === true && scope !== 'global') bad(`ir.choices[${index}].custom`, 'only a global set can be custom');
    const members = arr(domain.members, `ir.choices[${index}].members`, IR_LIMITS.maxChoiceMembers).map((member, memberIndex): ChoiceMemberIr => {
      const item = rec(member, `ir.choices[${index}].members[${memberIndex}]`, ['value', 'state', 'label', 'displayName']);
      const label = opt(item, 'label', (entry) => str(entry, `ir.choices[${index}].members[${memberIndex}].label`, undefined, IR_LIMITS.maxLabelLength));
      const state = opt(item, 'state', (entry) => int(entry, `ir.choices[${index}].members[${memberIndex}].state`, -2_147_483_648, 2_147_483_647));
      const displayName = optLabel(item, 'displayName', `ir.choices[${index}].members[${memberIndex}]`);
      return { value: int(item.value, `ir.choices[${index}].members[${memberIndex}].value`, -2_147_483_648, 2_147_483_647), ...(state === undefined ? {} : { state }), ...(label === undefined ? {} : { label }), ...(displayName === undefined ? {} : { displayName }) };
    });
    for (let at = 1; at < members.length; at += 1) if ((members[at] as ChoiceMemberIr).value <= (members[at - 1] as ChoiceMemberIr).value) bad(`ir.choices[${index}].members`, 'members must be unique and sorted by value');
    return { id, scope, ...(domain.custom === true ? { custom: true as const } : {}), members };
  });
  sortedUnique(choices, (choice) => choice.id, 'ir.choices');
  const diagnostics = arr(root.diagnostics, 'ir.diagnostics', IR_LIMITS.maxDiagnostics).map((entry, index): DiagnosticIr => {
    const item = rec(entry, `ir.diagnostics[${index}]`, ['entity', 'subject', 'reason']);
    const reason = str(item.reason, `ir.diagnostics[${index}].reason`);
    if (!(DIAGNOSTIC_REASONS as readonly string[]).includes(reason)) bad(`ir.diagnostics[${index}].reason`, 'unsupported reason');
    return { entity: str(item.entity, `ir.diagnostics[${index}].entity`, LOGICAL_NAME, 256), subject: str(item.subject, `ir.diagnostics[${index}].subject`, undefined, 256), reason: reason as DiagnosticReason };
  });
  sortedUnique(diagnostics, diagnosticKey, 'ir.diagnostics');
  const forms = opt(root, 'forms', (entry) => arr(entry, 'ir.forms', IR_FORM_LIMITS.maxForms).map((form, index) => readForm(form, `ir.forms[${index}]`)));
  if (forms !== undefined) sortedUnique(forms, (form) => form.name.toLowerCase(), 'ir.forms');
  const operations = opt(root, 'operations', (entry) => readOperations(entry, 'ir.operations', new Set(entities.map((entity) => entity.logicalName))));
  if ((operations === undefined) !== (selectedOperations === undefined)) bad('ir.operations', 'operations and the operation selection must be present together');
  const facets = opt(root, 'facets', (entry) => readFacets(entry, new Set(entities.map((item) => item.logicalName))));
  const hasLabels = entities.some((entity) => entity.displayName !== undefined || entity.description !== undefined || entity.attributes.some((attribute) => attribute.displayName !== undefined || attribute.description !== undefined))
    || choices.some((choice) => choice.members.some((member) => member.displayName !== undefined));
  if (labelLanguage === undefined && hasLabels) bad('ir.labelLanguage', 'labels require a label language');
  const ir: SchemaIr = { irVersion: IR_VERSION, selection: { entities: selected, ...(selectedOperations === undefined ? {} : { operations: selectedOperations }) }, naming, entities, targets, choices, diagnostics, ...(forms === undefined ? {} : { forms }), ...(operations === undefined ? {} : { operations }), ...(facets === undefined ? {} : { facets }), ...(labelLanguage === undefined ? {} : { labelLanguage }) };
  checkReferences(ir);
  const byName = new Map(entities.map((entity) => [entity.logicalName, entity]));
  for (const [index, form] of (ir.forms ?? []).entries()) checkForm(form, byName, `ir.forms[${index}]`);
  return ir;
}

export const diagnosticKey = (entry: DiagnosticIr): string => `${entry.entity}\u0000${entry.subject}\u0000${entry.reason}`;

function checkReferences(ir: SchemaIr): void {
  const entityNames = new Set(ir.entities.map((entity) => entity.logicalName));
  if (ir.selection.entities.length !== ir.entities.length || ir.selection.entities.some((name, index) => ir.entities[index]?.logicalName !== name)) bad('ir.entities', 'must match the selection exactly');
  const targetNames = new Set(ir.targets.map((target) => target.logicalName));
  for (const name of targetNames) if (entityNames.has(name)) bad('ir.targets', `${name} is selected and must not repeat as a target header`);
  const sets = new Set<string>();
  for (const header of [...ir.entities, ...ir.targets]) {
    if (sets.has(header.entitySetName)) bad('ir.entities', `entity set name ${header.entitySetName} is shared`);
    sets.add(header.entitySetName);
  }
  const domains = new Map(ir.choices.map((choice) => [choice.id, choice]));
  const used = new Set<string>();
  const known = (entity: string): boolean => entityNames.has(entity) || targetNames.has(entity);
  for (const entity of ir.entities) {
    const fields = new Set(entity.attributes.map((attribute) => attribute.logicalName));
    if (fields.has(entity.primaryIdAttribute)) bad(`ir.entities.${entity.logicalName}`, 'the primary id is not a field');
    if (entity.primaryNameAttribute !== undefined && !fields.has(entity.primaryNameAttribute)) bad(`ir.entities.${entity.logicalName}.primaryNameAttribute`, 'must name an emitted attribute');
    for (const attribute of entity.attributes) {
      if (attribute.domain !== undefined) {
        if (!domains.has(attribute.domain)) bad(`ir.entities.${entity.logicalName}.${attribute.logicalName}`, `unknown choice domain ${attribute.domain}`);
        used.add(attribute.domain);
      }
      for (const target of attribute.targets ?? []) if (!known(target.entity)) bad(`ir.entities.${entity.logicalName}.${attribute.logicalName}`, `unknown lookup target ${target.entity}`);
    }
    const state = entity.attributes.find((attribute) => attribute.logicalName === 'statecode' && attribute.kind === 'choice');
    const status = entity.attributes.find((attribute) => attribute.logicalName === 'statuscode' && attribute.kind === 'choice');
    const stateMembers = state?.domain === undefined ? undefined : domains.get(state.domain)?.members;
    const statusMembers = status?.domain === undefined ? undefined : domains.get(status.domain)?.members;
    if (stateMembers !== undefined) for (const member of statusMembers ?? []) {
      if (member.state !== undefined && !stateMembers.some((candidate) => candidate.value === member.state)) bad(`ir.entities.${entity.logicalName}.statuscode`, 'a known status pair names a state outside the state domain');
    }
    for (const relationship of entity.relationships) if (!entityNames.has(relationship.target)) bad(`ir.entities.${entity.logicalName}.${relationship.navigation}`, `relationship target ${relationship.target} is not selected`);
    for (const key of entity.keys) for (const field of key.fields) if (!fields.has(field)) bad(`ir.entities.${entity.logicalName}.keys.${key.logicalName}`, `key member ${field} is not an emitted attribute`);
  }
  for (const target of targetNames) {
    const referenced = ir.entities.some((entity) => entity.attributes.some((attribute) => attribute.targets?.some((item) => item.entity === target)));
    if (!referenced) bad('ir.targets', `${target} is not referenced by any lookup`);
  }
  for (const id of domains.keys()) if (!used.has(id)) bad('ir.choices', `${id} is not used by any attribute`);
  for (const [index, operation] of (ir.operations ?? []).entries()) {
    const referenced = new Set<string>();
    for (const parameter of operation.parameters) referencedEntities(parameter.type, referenced);
    if (operation.result) referencedEntities(operation.result.type, referenced);
    for (const name of referenced) if (!entityNames.has(name)) bad(`ir.operations[${index}]`, `${name} is not a selected entity`);
  }
}

export function serializeSnapshot(ir: SchemaIr): string {
  return canonicalJson({ snapshotVersion: SNAPSHOT_VERSION, ir });
}

export function parseSnapshot(text: string): SchemaIr {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return bad('snapshot', 'not valid JSON'); }
  const root = rec(parsed, 'snapshot', ['snapshotVersion', 'ir']);
  if (root.snapshotVersion !== SNAPSHOT_VERSION) throw fail('state', 'CODEGEN_SNAPSHOT_INCOMPATIBLE', `Snapshot version is not supported by this generator (expected ${SNAPSHOT_VERSION}). Regenerate from live metadata with this version.`);
  return validateIr(root.ir);
}
