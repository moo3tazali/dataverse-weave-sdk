/**
 * Descriptor ABI v1: the minimal runtime projection of generated metadata.
 * The full normalized IR lives only in the codegen package; nothing here is
 * fetched at startup. These types are structural so generated `as const`
 * literals infer exactly and hand-authored schemas stay possible.
 */
import type {
  ChoiceValue,
  ChoiceWrite,
  DateOnlyString,
  DecimalString,
  EntityHeader,
  EntityRef,
  Etag,
  Guid,
  InstantString,
  Int64String,
  PolymorphicLookupHeader,
  SingleLookupHeader,
  UnknownChoice,
  WallClockString,
} from '../index.js';

/**
 * A GUID with no entity brand: the value of a plain `guid` column, or the id of a lookup whose target table could not be established (see `UnresolvedLookup`).
 * It is a plain string at runtime. A write to a `guid` column also accepts a branded `Guid`.
 */
export type UnscopedGuid = string & {
  /** Type-only brand. It does not exist at runtime. */
  readonly __unscopedGuid: 'unscopedGuid' };

/**
 * A `Guid` of any table, for a plain guid column that takes the id of a record whatever its table. Every `Guid<Entity>` is assignable to it; a plain string and an {@link UnscopedGuid} are not,
 * and it is not assignable to `Guid<'account'>` (`Guid` itself is invariant in its entity, and this type omits the invariance brand). It is a plain string at runtime.
 */
export type AnyEntityGuid = string & {
  /** Type-only brand carrying an entity logical name, any one. It does not exist at runtime. */
  readonly __guidEntity: string };

/** Identity and known numeric membership of one choice domain. Labels are never retained. */
export interface ChoiceDomain<Id extends string = string, Values extends number = number> {
  /** Domain id: `global:<name>` for an option set shared by several tables, or `local:<entity>.<attribute>` for one column's option set. */
  readonly id: Id;
  /** `global` when several tables share the option set, `local` when it belongs to a single column. */
  readonly scope: 'global' | 'local';
  /** The known numeric members. Labels are not kept; a number outside this list reads back as an `UnknownChoice`. */
  readonly values: readonly Values[];
  /** Status domains only: known status values mapped to their proved state (from `StatusOptionMetadata.State`). A partial map checks known pairs only; missing keys remain unknown and delegate to Dataverse. */
  readonly states?: { readonly [Status in number]: number };
}

/** Capability flags are present only when true, which keeps generated literals compact. */
export interface FieldFlags {
  /** The field can be selected in a read. */
  readonly read?: true;
  /** The field may be supplied when creating a row. */
  readonly create?: true;
  /** The field may be supplied when updating a row. */
  readonly update?: true;
  /** Create must supply the value: platform SystemRequired with no server default. */
  readonly required?: true;
  /** Null is a permitted write value (clear). Never set for polymorphic lookups. */
  readonly clearable?: true;
  /** The field may be used in a filter. */
  readonly filter?: true;
  /** A calculated rollup column: `record.calculateRollup(field)` may recalculate it (planning/36 section 7.1). Only a readable field can be one. */
  readonly rollup?: true;
}

interface FieldCommon extends FieldFlags {
  /** Column logical name (the wire name), lower case. The property key that names this field in `fields` may differ. */
  readonly logicalName: string;
}

/** A text column: single-line `string` or multi-line `memo`. */
export interface StringFieldDescriptor extends FieldCommon {
  /** Whether the column is single-line (`string`) or multi-line (`memo`) text. */
  readonly kind: 'string' | 'memo';
  /** Maximum length in characters from metadata; a longer value is rejected before sending (`PAYLOAD_VALUE_INVALID`). */
  readonly maxLength?: number }
/** A two-option (Yes/No) column. */
export interface BooleanFieldDescriptor extends FieldCommon {
  /** Discriminant for a boolean column. */
  readonly kind: 'boolean' }
/** A Dataverse `BooleanManagedProperty` complex value as read from the Web API. */
export interface BooleanManagedProperty {
  /** The boolean setting of the managed property (`Value` on the wire). */
  readonly value: boolean;
  /** Whether the managed property value can be changed (`CanBeChanged` on the wire). */
  readonly canBeChanged: boolean;
  /** Logical name of the managed property (`ManagedPropertyLogicalName` on the wire), or `null` when absent. */
  readonly managedPropertyLogicalName: string | null;
}
/** Supported write shape for a Dataverse `BooleanManagedProperty` column. */
export interface BooleanManagedPropertyWrite {
  /** The boolean setting to write (`Value` on the wire). */
  readonly value: boolean;
  /** Optional: whether the managed property value can be changed (`CanBeChanged` on the wire). */
  readonly canBeChanged?: boolean;
  /** Optional: logical name of the managed property (`ManagedPropertyLogicalName` on the wire). */
  readonly managedPropertyLogicalName?: string;
}
/** A boolean-backed Dataverse managed property (`BooleanManagedProperty`) column. */
export interface ManagedBooleanFieldDescriptor extends FieldCommon {
  /** Discriminant for a boolean managed property column. */
  readonly kind: 'managedboolean' }
/** A whole-number or binary floating-point column, read and written as a JavaScript `number`. */
export interface NumberFieldDescriptor extends FieldCommon {
  /** `integer` for whole numbers, `double` for binary floating point. */
  readonly kind: 'integer' | 'double';
  /** Smallest value the column accepts, from metadata, when narrower than the type's own range; a smaller value is rejected before sending (`PAYLOAD_VALUE_INVALID`). Absent means Dataverse decides. */
  readonly min?: number;
  /** Largest value the column accepts, from metadata, when narrower than the type's own range. */
  readonly max?: number }
/** A 64-bit integer (BigInt) column, read and written as `Int64String` so no digits are lost. */
export interface Int64FieldDescriptor extends FieldCommon {
  /** Discriminant for a 64-bit integer column. */
  readonly kind: 'bigint';
  /** Smallest accepted value as exact integer text, when narrower than the Int64 range. */
  readonly min?: string;
  /** Largest accepted value as exact integer text, when narrower than the Int64 range. */
  readonly max?: string }
/** A Decimal or Money column, read and written as `DecimalString` so no digits are lost. */
export interface DecimalFieldDescriptor extends FieldCommon {
  /** `decimal` for Decimal columns, `money` for currency columns; both share one value type. */
  readonly kind: 'decimal' | 'money';
  /** Maximum number of fractional digits from metadata; a value with more is rejected before sending (`PAYLOAD_PRECISION_EXCEEDED`). Present for Decimal columns and for Money columns whose precision source is the column itself. */
  readonly precision?: number;
  /** Money columns only: where the scale comes from. `attribute` uses `precision`; `organization` (pricing precision) and `currency` (the record's currency) are known only at run time, so no scale is checked locally and none is invented. */
  readonly precisionSource?: 'attribute' | 'organization' | 'currency';
  /** Smallest accepted value as exact decimal text, from metadata; a smaller value is rejected before sending (`PAYLOAD_VALUE_INVALID`). */
  readonly min?: string;
  /** Largest accepted value as exact decimal text, from metadata. */
  readonly max?: string }
/** A date-time column. Its `behavior` decides the value type, not the shape of the text. */
export interface DateTimeFieldDescriptor extends FieldCommon {
  /** Discriminant for a date-time column. */
  readonly kind: 'datetime';
  /** Column behavior: `UserLocal` is an instant (`InstantString`), `DateOnly` a calendar date (`DateOnlyString`), `TimeZoneIndependent` zone-less wall-clock components (`WallClockString`). */
  readonly behavior: 'UserLocal' | 'DateOnly' | 'TimeZoneIndependent' }
/** A plain unique-identifier column (not a lookup), read as `UnscopedGuid`; the primary key of a table is one that carries `primaryKey`. */
export interface GuidFieldDescriptor extends FieldCommon {
  /** Discriminant for a unique-identifier column. */
  readonly kind: 'guid';
  /** Marks the table's own primary key (named by `header.primaryIdField`) with the logical name of its table. It is read-only and filterable, reads as the exact `Guid<Table>` and is never `null`. */
  readonly primaryKey?: string }
/** A single-select or multi-select choice (option set) column. */
export interface ChoiceFieldDescriptor extends FieldCommon {
  /** `choice` takes one value; `multichoice` takes a non-empty array of distinct values. */
  readonly kind: 'choice' | 'multichoice';
  /** The option set the column draws from. */
  readonly domain: ChoiceDomain }
/** A lookup column. A write goes through the navigation property named in the lookup header, never through the attribute name. */
export interface LookupFieldDescriptor<Header extends SingleLookupHeader<string> | PolymorphicLookupHeader<string> = SingleLookupHeader<string> | PolymorphicLookupHeader<string>> extends FieldCommon {
  /** Discriminant for a lookup column. */
  readonly kind: 'lookup';
  /** Target table(s) of the lookup: a single-target or polymorphic header. */
  readonly lookup: Header;
}
/** Any column descriptor; `kind` tells them apart. */
export type FieldDescriptor =
  | StringFieldDescriptor | BooleanFieldDescriptor | ManagedBooleanFieldDescriptor | NumberFieldDescriptor | Int64FieldDescriptor | DecimalFieldDescriptor
  | DateTimeFieldDescriptor | GuidFieldDescriptor | ChoiceFieldDescriptor | LookupFieldDescriptor;

/** Relationships are keyed by Web API navigation property name and carry only shallow target headers. */
export interface RelationshipDescriptor<Target extends string = string> {
  /** Cardinality from this table's point of view. */
  readonly kind: 'many-to-one' | 'one-to-many' | 'many-to-many';
  /** Relationship schema name from metadata. */
  readonly schemaName: string;
  /** Shallow header of the related table. */
  readonly target: EntityHeader<Target>;
  /** Lookup attribute for one-to-many and many-to-one. */
  readonly referencingAttribute?: string;
  /** Intersect entity for many-to-many. */
  readonly intersectEntity?: string;
}

/** One alternate key: the columns that together identify a row. */
export interface KeyDescriptor {
  /** Property keys (members of the entity's `fields`) of the key's columns. */
  readonly fields: readonly string[] }

/**
 * File and Image columns are never scalar fields: a create or update payload cannot carry them. The descriptor only
 * identifies them so `record(id).file(...)` / `.image(...)` can bind a generated column (transfers belong to P5).
 */
export interface BinaryColumnDescriptor {
  /** Whether the column holds a File or an Image. */
  readonly kind: 'file' | 'image';
  /** Column logical name, lower case. */
  readonly logicalName: string;
  /** The column can be downloaded. */
  readonly read?: true;
  /** A transfer may target the column when the row is created. */
  readonly create?: true;
  /** A transfer may replace the column's content on an existing row. */
  readonly update?: true;
  /** Image columns only: whether the column can store the full-size image besides the thumbnail (`CanStoreFullImage`). Absent means unknown, which is not `false`. */
  readonly full?: boolean;
  /** Image columns only: this is the table's primary image column. */
  readonly primary?: true;
}

/** SDK-owned evidence about a row, kept apart from its field values under `$meta`. */
export interface RowMeta<Selected extends string = string> {
  /** The row's version (ETag) as read, for `requireEtag` and `ifMatch`. Absent when the response carried none. */
  readonly etag?: Etag;
  /** Presentation text Dataverse supplied for selected fields, keyed by field name. Only fields that came with a formatted value appear; the object is always present but empty when formatted values are off. Never use it as identity. */
  readonly formatted: { readonly [Key in Selected]?: string };
  /** Transport evidence: `requestId` is the correlation id of the response, when it carried a valid one. */
  readonly annotations: { readonly requestId?: string };
}

/** A lookup whose target table is known: `{ kind: 'resolved', entity, id }`. It carries no display name; formatted text, when requested, is in `row.$meta.formatted`. */
export interface ResolvedLookupShape<Target extends string> {
  /** Discriminant: the target table is known. */
  readonly kind: 'resolved';
  /** Logical name of the target table. */
  readonly entity: Target;
  /** Id of the referenced row, branded with the target table. */
  readonly id: Guid<Target>;
  /** Single-valued navigation property of the lookup, when the schema knows it. */
  readonly navigation?: string }
/** The value of a lookup column whose target table is known. It distributes over a union of targets, so a polymorphic lookup yields one shape per target. */
export type ResolvedLookup<Target extends string> = Target extends string ? ResolvedLookupShape<Target> : never;
/** A polymorphic lookup whose target table could not be established from the response: it carries the id and the tables the lookup may reference. */
export interface UnresolvedLookup<Targets extends string> {
  /** Discriminant: the target table is not established. */
  readonly kind: 'unresolved';
  /** Id of the referenced row. It is not tied to a table, so it cannot be used as the id of a specific entity. */
  readonly id: UnscopedGuid;
  /** The tables the lookup may reference, from the generated metadata. */
  readonly permittedTargets: readonly Targets[] }
/** What a lookup column reads as when it is not null: resolved (the table is known) or unresolved (a polymorphic target that could not be established). */
export type Lookup<Targets extends string> = ResolvedLookup<Targets> | UnresolvedLookup<Targets>;

/** The structural minimum of an entity descriptor. Generated descriptors and hand-authored ones both satisfy it. */
export type AnyEntityDescriptorShape = {
  /** Table identity. */
  readonly header: EntityHeader<string>;
  /** Field descriptors keyed by property key. Each carries its column `logicalName`, which is the wire name. */
  readonly fields: object;
  /** Relationship descriptors keyed by navigation property name. */
  readonly relationships: object;
  /** Alternate key descriptors keyed by key name. */
  readonly keys: object;
  /** Optional: descriptors generated before File/Image handles existed have none. */
  readonly binary?: object;
};

/** The value type of a date-time column by behavior: `DateOnly` is `DateOnlyString`, `TimeZoneIndependent` is `WallClockString`, anything else (`UserLocal`) is `InstantString`. */
export type DateValue<Behavior> = Behavior extends 'DateOnly' ? DateOnlyString : Behavior extends 'TimeZoneIndependent' ? WallClockString : InstantString;
/** The branded value type of the known members of a choice domain. */
export type ChoiceKnown<Domain> = Domain extends ChoiceDomain<infer Id, infer Values> ? ChoiceValue<Id, Values> : never;
type ChoiceUnknown<Domain> = Domain extends ChoiceDomain<infer Id, number> ? UnknownChoice<Id> : never;
type ChoiceExplicitWrite<Domain> = Domain extends ChoiceDomain<infer Id, number> ? ChoiceWrite<Id> : never;
/** The union of target table names of a lookup header. */
export type LookupTargets<Header> = Header extends SingleLookupHeader<infer Target> ? Target : Header extends PolymorphicLookupHeader<infer Target> ? Target : never;
/**
 * The targets a lookup can be written to. A generated polymorphic target without a `navigation` can be read but not bound (the write would fail with
 * `LOOKUP_NAVIGATION_MISSING`), so it is left out; a header that only says `navigation?` keeps every target.
 */
export type WritableLookupTargets<Header> = Header extends { readonly kind: 'polymorphic'; readonly targets: infer Targets }
  ? { [Entity in keyof Targets & string]: 'navigation' extends keyof Targets[Entity] ? Entity : never }[keyof Targets & string]
  : LookupTargets<Header>;

/** Kinds whose value type does not depend on the rest of the field literal are resolved with no per-field instantiation. */
interface StaticValueMap {
  readonly string: string;
  readonly memo: string;
  readonly boolean: boolean;
  readonly managedboolean: BooleanManagedProperty;
  readonly integer: number;
  readonly double: number;
  readonly bigint: Int64String;
  readonly decimal: DecimalString;
  readonly money: DecimalString;
  readonly guid: UnscopedGuid;
}
interface StaticWriteMap extends Omit<StaticValueMap, 'guid' | 'managedboolean'> {
  readonly guid: UnscopedGuid | AnyEntityGuid;
  readonly managedboolean: BooleanManagedPropertyWrite;
}

type ReadDynamic<Field> =
  Field extends { readonly kind: 'datetime'; readonly behavior: infer Behavior } ? DateValue<Behavior>
  : Field extends { readonly kind: 'choice'; readonly domain: infer Domain } ? ChoiceKnown<Domain> | ChoiceUnknown<Domain>
  : Field extends { readonly kind: 'multichoice'; readonly domain: infer Domain } ? readonly (ChoiceKnown<Domain> | ChoiceUnknown<Domain>)[]
  : Field extends { readonly kind: 'lookup'; readonly lookup: infer Header } ? (Header extends SingleLookupHeader<infer Target> ? ResolvedLookup<Target> : Lookup<LookupTargets<Header>>)
  : never;
/** Writes accept a known `ChoiceValue` or an explicit `ChoiceWrite`; a read-only `UnknownChoice` is never a write value. */
type WriteDynamic<Field> =
  Field extends { readonly kind: 'lookup'; readonly lookup: infer Header } ? (Header extends SingleLookupHeader<infer Target> ? Guid<Target> : EntityRef<WritableLookupTargets<Header>>)
  : Field extends { readonly kind: 'choice'; readonly domain: infer Domain } ? ChoiceKnown<Domain> | ChoiceExplicitWrite<Domain>
  : Field extends { readonly kind: 'multichoice'; readonly domain: infer Domain } ? readonly (ChoiceKnown<Domain> | ChoiceExplicitWrite<Domain>)[]
  : ReadDynamic<Field>;

type Kind<Field> = Field extends { readonly kind: infer FieldKind extends string } ? FieldKind : never;
/** The type a field reads as, before the `null` that every selected value may also be. */
export type FieldReadValue<Field> = Kind<Field> extends keyof StaticValueMap ? (Kind<Field> extends 'guid' ? GuidRead<Field> : StaticValueMap[Kind<Field>]) : ReadDynamic<Field>;
/** A plain guid column reads as `UnscopedGuid`; the table's own primary key (marked `primaryKey`) reads as the exact `Guid<Table>`. */
type GuidRead<Field> = Field extends { readonly primaryKey: infer Table extends string } ? Guid<Table> : UnscopedGuid;
/** The type a write accepts for a field: its exact value type, plus `null` when the field is clearable. */
export type FieldWriteValue<Field> = (Kind<Field> extends keyof StaticWriteMap ? StaticWriteMap[Kind<Field>] : WriteDynamic<Field>) | (Field extends { readonly clearable: true } ? null : never);

/** The `fields` map of a descriptor. */
export type FieldsOf<Descriptor> = Descriptor extends { readonly fields: infer Fields } ? Fields : never;
/** The logical name of the entity a descriptor describes. */
export type EntityOf<Descriptor> = Descriptor extends { readonly header: EntityHeader<infer Entity> } ? Entity : never;
/** The names of the fields that carry a given capability flag. */
export type Flagged<Fields, Flag extends keyof FieldFlags> = { [Key in keyof Fields]-?: Fields[Key] extends { readonly [Name in Flag]: true } ? Key : never }[keyof Fields] & string;
/** Flattens an intersection into one readable object type. */
export type Simplify<Value> = { [Key in keyof Value]: Value[Key] } & {};

/** Names of the fields that can be read. */
export type ReadableKeys<Descriptor> = Flagged<FieldsOf<Descriptor>, 'read'>;
/** Names of the fields that can be used in a filter. */
export type FilterableKeys<Descriptor> = Flagged<FieldsOf<Descriptor>, 'filter'>;
/** Names of the calculated rollup fields that `calculateRollup` may recalculate. */
export type RollupKeys<Descriptor> = Flagged<FieldsOf<Descriptor>, 'rollup'>;

/** Generated scalar and lookup reads. Every selected value is nullable: UI requiredness is not a read invariant. */
export type ReadFields<Descriptor extends AnyEntityDescriptorShape> = {
  readonly [Key in ReadableKeys<Descriptor>]: FieldReadValue<FieldsOf<Descriptor>[Key]> | null;
};
/** The full row type of an entity: its branded `id`, every readable field (each nullable) and `$meta`. A query that selects fields yields a narrower row. */
export type EntityRow<Descriptor extends AnyEntityDescriptorShape> = Simplify<
  {
  /** Record id, lower case. */
  readonly id: Guid<EntityOf<Descriptor>> } & ReadFields<Descriptor> & {
  /** SDK-owned evidence about the row: ETag, formatted values and request id. */
  readonly $meta: RowMeta<ReadableKeys<Descriptor>> }
>;

/** Names of the fields that may be supplied on create. */
export type CreateKeys<Descriptor> = Flagged<FieldsOf<Descriptor>, 'create'>;
/** Names of the fields that may be supplied on update. */
export type UpdateKeys<Descriptor> = Flagged<FieldsOf<Descriptor>, 'update'>;
/** Names of the creatable fields that must be supplied: the platform requires them and no server default exists. */
export type RequiredCreateKeys<Descriptor> = Extract<CreateKeys<Descriptor>, Flagged<FieldsOf<Descriptor>, 'required'>>;
/**
 * The payload type of `create` for an entity: required creatable fields must be present, other creatable fields are optional. Values use the exact types (`DecimalString`, `Guid`, `ChoiceValue`).
 * Read-only fields and File or Image columns are not part of it. A property set to `undefined` counts as absent.
 */
export type CreateInput<Descriptor extends AnyEntityDescriptorShape> = Simplify<
  { readonly [Key in RequiredCreateKeys<Descriptor>]: FieldWriteValue<FieldsOf<Descriptor>[Key]> }
  & { readonly [Key in Exclude<CreateKeys<Descriptor>, RequiredCreateKeys<Descriptor>>]?: FieldWriteValue<FieldsOf<Descriptor>[Key]> }
>;
/** The payload type of an update for an entity: every updatable field is optional, `null` clears a clearable field and `undefined` leaves a field out. An update with no field to change fails with `PAYLOAD_EMPTY` before sending. */
export type UpdateInput<Descriptor extends AnyEntityDescriptorShape> = {
  readonly [Key in UpdateKeys<Descriptor>]?: FieldWriteValue<FieldsOf<Descriptor>[Key]> | undefined;
};

/** The File and Image column map of a descriptor, empty when it has none. */
export type BinaryOf<Descriptor> = Descriptor extends { readonly binary: infer Binary } ? Binary : {};
/** Logical names of the generated File (or Image) columns. */
export type BinaryKeysOfKind<Descriptor, Kind extends 'file' | 'image'> = { [Key in keyof BinaryOf<Descriptor>]-?: BinaryOf<Descriptor>[Key] extends { readonly kind: Kind } ? Key : never }[keyof BinaryOf<Descriptor>] & string;

/** Names of the lookup fields of a descriptor. */
export type LookupFieldKeys<Descriptor> = { [Key in keyof FieldsOf<Descriptor>]-?: FieldsOf<Descriptor>[Key] extends { readonly kind: 'lookup' } ? Key : never }[keyof FieldsOf<Descriptor>];

/** Tables a lookup or party list may reference, each mapped to the single-valued navigation property used to bind it (`@odata.bind`). Both come from metadata, never from naming conventions. */
export interface FacetTargets { readonly [Entity: string]: string }
/**
 * What the metadata established about the email activity: the tables an email may be regarding and the tables each party role may reference. The sets are environment facts
 * (they differ between organizations), restricted to the tables the schema contains. Absent facet means unknown, which is never treated as "any table".
 */
export interface EmailFacet {
  /** Facet format version. A runtime that does not know a version refuses the schema (`SCHEMA_FACET_UNSUPPORTED`). */
  readonly version: 1;
  /** Tables the `regardingobjectid` lookup of an email may reference. */
  readonly regarding: FacetTargets;
  /** Tables each party column of an email may reference. A role the metadata did not establish is absent. */
  readonly parties: { readonly from?: FacetTargets; readonly to?: FacetTargets; readonly cc?: FacetTargets; readonly bcc?: FacetTargets };
}
/** Optional, versioned capability facts that are not properties of one table. Every facet is optional; a missing facet means "not established". */
export interface SchemaFacets {
  /** Facts about activity tables. */
  readonly activities?: { readonly email?: EmailFacet };
}

/** The input of `createSchema`: the plain object a generated schema module declares. */
export interface SchemaDefinition<Entities extends object, Operations extends object = {}, Facets extends SchemaFacets = {}> {
  /** Descriptor ABI version. Only `1` is supported; anything else fails with `SCHEMA_ABI_UNSUPPORTED`. */
  readonly abi: 1;
  /** Generation fingerprint, `sha256:<64 lowercase hex>`. */
  readonly fingerprint: string;
  /** Entity descriptors keyed by logical name. Each key must equal the descriptor's own `header.logicalName`. */
  readonly entities: Entities;
  /** Generated (or hand-authored) operation descriptors, keyed by the method name `client.operations` exposes. Optional: absent means none. */
  readonly operations?: Operations;
  /** Optional capability facts shared by several tables (see {@link SchemaFacets}); absent means none were established. */
  readonly facets?: Facets;
}
/** A sealed, deeply frozen schema as `createSchema` returns it and a client accepts it. It is read-only evidence of the generated metadata. */
export interface Schema<Entities extends object, Operations extends object = {}, Facets extends SchemaFacets = {}> {
  /** Descriptor ABI version, always `1`. */
  readonly abi: 1;
  /** Generation fingerprint, `sha256:` followed by 64 lower-case hex digits. */
  readonly fingerprint: string;
  /** Entity descriptors keyed by logical name. */
  readonly entities: Entities;
  /** Operation descriptors keyed by the method name `client.operations` exposes; an empty object when the schema has none. */
  readonly operations: Operations;
  /** Capability facts keyed by area; an empty object when the schema has none. */
  readonly facets: Facets;
}
