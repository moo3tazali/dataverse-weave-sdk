import { fail } from '../errors.js';
import { canonicalDecimal } from '../util/decimal.js';

/** Bounds applied to every metadata response before any value reaches normalization. */
export const METADATA_LIMITS = Object.freeze({
  maxRequests: 50_000,
  maxPagesPerQuery: 20,
  maxEntityHeaders: 20_000,
  maxAttributesPerEntity: 5_000,
  maxRelationshipsPerEntity: 5_000,
  maxKeysPerEntity: 256,
  maxOptionsPerSet: 10_000,
  maxLabelsPerOption: 200,
  maxStringLength: 4_096,
  maxResponseBytes: 64 * 1024 * 1024,
});

export interface RawLabel { readonly languageCode: number; readonly label: string }
export interface RawOption { readonly value: number; readonly labels: readonly RawLabel[]; /** Status options: the state the status belongs to (`StatusOptionMetadata.State`). */ readonly state?: number }
export interface RawOptionSet { readonly name?: string; readonly isGlobal: boolean; readonly isCustom: boolean; readonly options: readonly RawOption[] }

export interface RawAttribute {
  readonly logicalName: string;
  /** `SchemaName` (case preserved): the source of the generated property key. */
  readonly schemaName: string;
  /** `IsCustomAttribute`: only a custom column's publisher prefix may be stripped. */
  readonly custom: boolean;
  readonly attributeType: string;
  readonly typeName?: string;
  readonly validForRead: boolean;
  readonly validForCreate: boolean;
  readonly validForUpdate: boolean;
  readonly validForAdvancedFind: boolean;
  /** `IsValidODataAttribute`: whether the column is exposed as a property in the OData Web API. Absent on older or partial responses. */
  readonly validForOData?: boolean;
  readonly requiredLevel: string;
  readonly attributeOf?: string;
  readonly sourceType: number;
  readonly isPrimaryId: boolean;
  readonly isLogical: boolean;
  readonly maxLength?: number;
  readonly precision?: number;
  readonly precisionSource?: number;
  readonly dateTimeBehavior?: string;
  readonly targets?: readonly string[];
  readonly optionSet?: RawOptionSet;
  /** Canonical decimal text of `MinValue` / `MaxValue` for Integer, BigInt, Double, Decimal and Money columns. */
  readonly min?: string;
  readonly max?: string;
  /** Image columns: `CanStoreFullImage` and `IsPrimaryImage`. */
  readonly canStoreFullImage?: boolean;
  readonly isPrimaryImage?: boolean;
  /** ManagedProperty columns: `ValueAttributeTypeCode` from `ManagedPropertyAttributeMetadata`. */
  readonly managedPropertyValueType?: string;
  /** `DisplayName` and `Description` in the requested label language. Present only when labels were requested and the response carried a usable label. */
  readonly displayName?: string;
  readonly description?: string;
}

export interface RawRelationship {
  readonly schemaName: string;
  readonly referencedEntity: string;
  readonly referencingEntity: string;
  readonly referencingAttribute?: string;
  readonly referencedNavigation?: string;
  readonly referencingNavigation?: string;
}
export interface RawManyToMany {
  readonly schemaName: string;
  readonly entity1: string;
  readonly entity2: string;
  readonly navigation1?: string;
  readonly navigation2?: string;
  readonly intersectEntity: string;
}
export interface RawKey { readonly logicalName: string; readonly schemaName: string; readonly attributes: readonly string[]; readonly active: boolean }

/** Table-level facts. Every member is optional: an absent member means the response did not carry it. */
export interface RawTable {
  /** `EntityMetadata.TableType` (documented values `Standard` and `Elastic`). */
  readonly type?: string;
  /** Whether `DataProviderId` is non-null (a virtual table); absent when the property was not returned. */
  readonly provider?: boolean;
  /** `IsOptimisticConcurrencyEnabled`. */
  readonly concurrency?: boolean;
}

export interface RawEntity {
  readonly logicalName: string;
  /** `SchemaName` (case preserved): the entity's name in the environment. */
  readonly schemaName: string;
  /** `IsCustomEntity`: only a custom table's publisher prefix may be stripped. */
  readonly custom: boolean;
  readonly table: RawTable;
  readonly entitySetName: string;
  readonly primaryIdAttribute: string;
  readonly primaryNameAttribute?: string;
  /** `DisplayName` and `Description` in the requested label language; see RawAttribute. */
  readonly displayName?: string;
  readonly description?: string;
  readonly attributes: readonly RawAttribute[];
  readonly manyToOne: readonly RawRelationship[];
  readonly oneToMany: readonly RawRelationship[];
  readonly manyToMany: readonly RawManyToMany[];
  readonly keys: readonly RawKey[];
}
export interface RawHeader { readonly logicalName: string; readonly entitySetName: string; readonly primaryIdAttribute: string }
/** Relationship rows of tables that are not selected but whose navigation names a facet needs. */
export interface RawFacetSources { readonly activityPartyRelationships?: readonly RawRelationship[] }
/** `publisherPrefixes` is present exactly when the naming mode is `strip`: the publisher table is read only then. */
export interface RawMetadata { readonly headers: readonly RawHeader[]; readonly entities: readonly RawEntity[]; readonly facetSources?: RawFacetSources; readonly publisherPrefixes?: readonly string[] }

function bad(path: string, reason: string): never {
  throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Metadata response is invalid at ${path}: ${reason}.`);
}

type Rec = Record<string, unknown>;
export const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

export function recOf(value: unknown, path: string): Rec {
  if (!isRec(value)) return bad(path, 'expected an object');
  return value;
}
export function listOf(value: unknown, path: string, max: number): readonly unknown[] {
  if (!Array.isArray(value) || value.length > max) return bad(path, 'expected a bounded array');
  return value;
}
/** Type and shape only: the rejected text itself is never echoed into a diagnostic. */
function describeType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value === 'object' ? 'an object' : typeof value;
}
function describeShape(value: string): string {
  const traits = [
    /[A-Z]/.test(value) ? 'contains uppercase letters' : undefined,
    /^[0-9]/.test(value) ? 'starts with a digit' : undefined,
    /[^A-Za-z0-9_]/.test(value) ? 'contains characters other than letters, digits and underscore' : undefined,
  ].filter((trait): trait is string => trait !== undefined);
  return `length ${value.length}${traits.length === 0 ? '' : `; ${traits.join('; ')}`}`;
}
/** The first reason a string fails its type, bounds or format, or undefined when it passes. */
function stringProblem(value: unknown, pattern?: RegExp): string | undefined {
  if (typeof value !== 'string') return `expected a string but found ${describeType(value)}`;
  if (value.length === 0) return 'expected a non-empty string';
  if (value.length > METADATA_LIMITS.maxStringLength) return `string length ${value.length} exceeds the limit`;
  if (pattern && !pattern.test(value)) return `string does not match the required format (${describeShape(value)})`;
  return undefined;
}
export function strOf(value: unknown, path: string, pattern?: RegExp): string {
  const problem = stringProblem(value, pattern);
  if (problem !== undefined || typeof value !== 'string') return bad(path, problem ?? 'invalid string');
  return value;
}
/** Enum-like labels and presence flags only: a refused attribute reports its kind, never its name. */
function describeAttribute(source: Rec): string {
  const label = (value: unknown): string => (typeof value === 'string' && /^[A-Za-z]{1,64}$/.test(value) ? value : 'non-standard');
  const typeName = isRec(source.AttributeTypeName) ? source.AttributeTypeName.Value : undefined;
  return [
    `AttributeType=${label(source.AttributeType)}`,
    `AttributeTypeName=${typeName === undefined || typeName === null ? 'absent' : label(typeName)}`,
    `IsValidForRead=${source.IsValidForRead === true}`,
    `IsValidForCreate=${source.IsValidForCreate === true}`,
    `IsValidForUpdate=${source.IsValidForUpdate === true}`,
    `AttributeOf=${source.AttributeOf === undefined || source.AttributeOf === null ? 'absent' : 'present'}`,
    `IsLogical=${source.IsLogical === true}`,
    `IsPrimaryId=${source.IsPrimaryId === true}`,
  ].join(' ');
}
/** A refused LogicalName also reports the attribute's kind so the cause can be classified without the name. */
function attributeName(source: Rec, path: string): string {
  const problem = stringProblem(source.LogicalName, LOGICAL);
  if (problem === undefined && typeof source.LogicalName === 'string') return source.LogicalName;
  return bad(`${path}.LogicalName`, `${problem ?? 'invalid string'}; attribute ${describeAttribute(source)}`);
}
export function optStr(value: unknown, path: string, pattern?: RegExp): string | undefined {
  return value === undefined || value === null ? undefined : strOf(value, path, pattern);
}
export function boolOf(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') return bad(path, 'expected a boolean');
  return value;
}
export function optInt(value: unknown, path: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return bad(path, 'expected an integer');
  return value;
}
/**
 * A numeric bound as canonical decimal text. Accepts the shapes a bound can arrive in: a JSON number that is exactly representable, a decimal string (the `IEEE754Compatible` form), or
 * the `{ exactNumber: <source token> }` wrapper that the metadata source substitutes for `MinValue`/`MaxValue` so digits beyond a double's precision are not lost.
 */
export function boundOf(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  const token = isRec(value) && Object.keys(value).length === 1 ? value.exactNumber : value;
  let text: string | undefined;
  if (typeof token === 'string') text = canonicalDecimal(token);
  else if (typeof token === 'number' && Number.isFinite(token) && (!Number.isInteger(token) || Number.isSafeInteger(token))) text = canonicalDecimal(String(token));
  if (text === undefined) return bad(path, 'expected an exactly representable numeric bound');
  return text;
}

export function optBool(value: unknown, path: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  return boolOf(value, path);
}

/** Managed properties arrive as `{ Value: <x> }`. */
export function managed(value: unknown, path: string): unknown {
  return recOf(value, path).Value;
}

export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Publisher prefix policy of generated names: `strip` removes a custom component's publisher prefix, `preserve` keeps the SchemaName as it is. */
export type NamingMode = 'strip' | 'preserve';
export const LOGICAL = /^[a-z_][a-z0-9_]*$/;
/** A publisher customization prefix: two to eight lowercase letters or digits, starting with a letter. */
export const PUBLISHER_PREFIX = /^[a-z][a-z0-9]{1,7}$/;

/** Longest display label accepted from the wire; a longer one counts as missing. Matches the IR's display limit. */
export const DISPLAY_LABEL_LIMIT = 1_024;

/**
 * The label in one language from a `Label` object (`{ LocalizedLabels: [{ Label, LanguageCode }] }`), trimmed; undefined when the language has no usable entry.
 * Lenient on purpose: a malformed, blank or over-long label is missing, never an error, so a bad label cannot fail a generation.
 * Only `LocalizedLabels` is read. `UserLocalizedLabel` depends on the calling user and is never used. When several entries match, the smallest text wins so the result does not depend on order.
 */
export function localizedLabel(value: unknown, languageCode: number): string | undefined {
  if (!isRec(value) || !Array.isArray(value.LocalizedLabels)) return undefined;
  const candidates = value.LocalizedLabels
    .filter((entry): entry is Rec => isRec(entry) && entry.LanguageCode === languageCode && typeof entry.Label === 'string')
    .map((entry) => (entry.Label as string).trim())
    .filter((text) => text.length > 0 && text.length <= DISPLAY_LABEL_LIMIT);
  candidates.sort();
  return candidates[0];
}

export function parseOptionSet(value: unknown, path: string): RawOptionSet {
  const set = recOf(value, path);
  const name = optStr(set.Name, `${path}.Name`);
  const options = listOf(set.Options, `${path}.Options`, METADATA_LIMITS.maxOptionsPerSet).map((entry, index) => {
    const option = recOf(entry, `${path}.Options[${index}]`);
    const optionValue = optInt(option.Value, `${path}.Options[${index}].Value`);
    if (optionValue === undefined || optionValue < -2_147_483_648 || optionValue > 2_147_483_647) return bad(`${path}.Options[${index}].Value`, 'expected an int32');
    const label = option.Label === null || option.Label === undefined ? [] : listOf(recOf(option.Label, `${path}.Options[${index}].Label`).LocalizedLabels, `${path}.Options[${index}].Label.LocalizedLabels`, METADATA_LIMITS.maxLabelsPerOption);
    const state = optInt(option.State, `${path}.Options[${index}].State`);
    return {
      value: optionValue,
      ...(state === undefined ? {} : { state }),
      labels: label.map((item, labelIndex) => {
        const localized = recOf(item, `${path}.Options[${index}].Label.LocalizedLabels[${labelIndex}]`);
        const code = optInt(localized.LanguageCode, `${path}.Options[${index}].LanguageCode`);
        const text = localized.Label === null || localized.Label === undefined ? '' : typeof localized.Label === 'string' && localized.Label.length <= 512 ? localized.Label : bad(`${path}.Options[${index}].Label`, 'label is not a bounded string');
        return { languageCode: code ?? 0, label: text };
      }),
    };
  });
  return { ...(name === undefined ? {} : { name }), isGlobal: set.IsGlobal === true, isCustom: set.IsCustomOptionSet === true, options };
}

/** `labelLanguage` is passed only when labels were requested; without it the parsed attribute carries no label fields. */
export function parseAttribute(value: unknown, path: string, labelLanguage?: number): RawAttribute {
  const source = recOf(value, path);
  const typeName = source.AttributeTypeName === null || source.AttributeTypeName === undefined ? undefined : optStr(managed(source.AttributeTypeName, `${path}.AttributeTypeName`), `${path}.AttributeTypeName.Value`);
  const attributeOf = optStr(source.AttributeOf, `${path}.AttributeOf`);
  const sourceType = optInt(source.SourceType, `${path}.SourceType`) ?? 0;
  const logicalName = attributeName(source, path);
  const schemaName = optStr(source.SchemaName, `${path}.SchemaName`, NAME);
  if (schemaName === undefined || typeof source.IsCustomAttribute !== 'boolean') throw fail('metadata', 'CODEGEN_METADATA_INCOMPLETE', `Attribute ${logicalName} does not report its SchemaName or IsCustomAttribute; the environment response is incomplete.`);
  const validForOData = optBool(source.IsValidODataAttribute, `${path}.IsValidODataAttribute`);
  return {
    logicalName,
    schemaName,
    custom: source.IsCustomAttribute,
    attributeType: strOf(source.AttributeType, `${path}.AttributeType`),
    ...(typeName === undefined ? {} : { typeName }),
    validForRead: boolOf(source.IsValidForRead, `${path}.IsValidForRead`),
    validForCreate: boolOf(source.IsValidForCreate, `${path}.IsValidForCreate`),
    validForUpdate: boolOf(source.IsValidForUpdate, `${path}.IsValidForUpdate`),
    validForAdvancedFind: managed(source.IsValidForAdvancedFind, `${path}.IsValidForAdvancedFind`) === true,
    ...(validForOData === undefined ? {} : { validForOData }),
    requiredLevel: strOf(managed(source.RequiredLevel, `${path}.RequiredLevel`), `${path}.RequiredLevel.Value`),
    ...(attributeOf === undefined ? {} : { attributeOf }),
    sourceType,
    isPrimaryId: source.IsPrimaryId === true,
    isLogical: source.IsLogical === true,
    ...labelFields(source, labelLanguage),
  };
}

/** The display label fields of one definition, when a language was requested and the response carried a usable label. */
export function labelFields(source: Rec, labelLanguage: number | undefined): { displayName?: string; description?: string } {
  if (labelLanguage === undefined) return {};
  const displayName = localizedLabel(source.DisplayName, labelLanguage);
  const description = localizedLabel(source.Description, labelLanguage);
  return { ...(displayName === undefined ? {} : { displayName }), ...(description === undefined ? {} : { description }) };
}

export function parseRelationship(value: unknown, path: string): RawRelationship {
  const source = recOf(value, path);
  const referencingAttribute = optStr(source.ReferencingAttribute, `${path}.ReferencingAttribute`, LOGICAL);
  const referencedNavigation = optStr(source.ReferencedEntityNavigationPropertyName, `${path}.ReferencedEntityNavigationPropertyName`, NAME);
  const referencingNavigation = optStr(source.ReferencingEntityNavigationPropertyName, `${path}.ReferencingEntityNavigationPropertyName`, NAME);
  return {
    schemaName: strOf(source.SchemaName, `${path}.SchemaName`, NAME),
    referencedEntity: strOf(source.ReferencedEntity, `${path}.ReferencedEntity`, LOGICAL),
    referencingEntity: strOf(source.ReferencingEntity, `${path}.ReferencingEntity`, LOGICAL),
    ...(referencingAttribute === undefined ? {} : { referencingAttribute }),
    ...(referencedNavigation === undefined ? {} : { referencedNavigation }),
    ...(referencingNavigation === undefined ? {} : { referencingNavigation }),
  };
}

export function parseManyToMany(value: unknown, path: string): RawManyToMany {
  const source = recOf(value, path);
  const navigation1 = optStr(source.Entity1NavigationPropertyName, `${path}.Entity1NavigationPropertyName`, NAME);
  const navigation2 = optStr(source.Entity2NavigationPropertyName, `${path}.Entity2NavigationPropertyName`, NAME);
  return {
    schemaName: strOf(source.SchemaName, `${path}.SchemaName`, NAME),
    entity1: strOf(source.Entity1LogicalName, `${path}.Entity1LogicalName`, LOGICAL),
    entity2: strOf(source.Entity2LogicalName, `${path}.Entity2LogicalName`, LOGICAL),
    ...(navigation1 === undefined ? {} : { navigation1 }),
    ...(navigation2 === undefined ? {} : { navigation2 }),
    intersectEntity: strOf(source.IntersectEntityName, `${path}.IntersectEntityName`, LOGICAL),
  };
}

export function parseKey(value: unknown, path: string): RawKey {
  const source = recOf(value, path);
  return {
    logicalName: strOf(source.LogicalName, `${path}.LogicalName`, LOGICAL),
    schemaName: strOf(source.SchemaName, `${path}.SchemaName`, NAME),
    attributes: listOf(source.KeyAttributes, `${path}.KeyAttributes`, 16).map((entry, index) => strOf(entry, `${path}.KeyAttributes[${index}]`, LOGICAL)),
    active: source.EntityKeyIndexStatus === 'Active',
  };
}
