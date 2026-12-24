/**
 * Public read/query types. Everything here is type-level or a plain interface: no runtime code, so importing these
 * types adds nothing to a bundle. Performance rules (doc 16): name-keyed registry lookup, a finite depth counter,
 * non-distributive helpers except where a union is the point, shallow mapped types, and one `Simplify` per row.
 */
import type {
  ChoiceWrite, CountResult, DateOnlyString, DecimalString, Etag, Guid, Int64String, RowMeta, UnscopedGuid,
} from '../base.js';
import type { EntityAddress, EntityWrites } from '../write/types.js';
import type {
  AnyEntityGuid, ChoiceKnown, DateValue, EntityOf, FieldReadValue, FieldsOf, ReadableKeys, FilterableKeys, Simplify,
} from '../schema/types.js';

/**
 * Per-call options shared by every read, and (through `MutationOptions`) by every write.
 * Unknown keys are rejected with `EXECUTION_OPTION_INVALID` (kind `configuration`, outcome `not-submitted`), so a misspelled limit is never silently dropped.
 */
export interface ExecutionOptions {
  /**
   * Aborts the call when it fires. A read rejects with kind `cancelled` and code `REQUEST_ABORTED` and nothing on the server has changed.
   * Unlike `timeoutMs`, a signal also covers token acquisition and the waits between retries, so use `AbortSignal.timeout(ms)` for a whole-call budget.
   */
  readonly signal?: AbortSignal;
  /**
   * Deadline in milliseconds for one HTTP attempt, not for the whole call. An integer from 1 to 600000; defaults to the client's `timeoutMs` (30000).
   * Expiry fails with kind `transport`, code `REQUEST_TIMEOUT`, and is never retried.
   */
  readonly timeoutMs?: number;
  /**
   * Maximum size in bytes of one response body; each page is its own request with its own limit. An integer from 1 to 67108864 (64 MiB).
   * Defaults to the client's `limits.maxResponseBytes` (16 MiB unless configured). A larger response fails with `RESPONSE_LIMIT_EXCEEDED`.
   */
  readonly maxResponseBytes?: number;
  /**
   * Whether to request formatted display text, which lands in `row.$meta.formatted`. Defaults to the client's `annotations.formatted` (`true`).
   * Display text is presentation only and never replaces the canonical value. A conditional read (`ifNoneMatch`) requires `false`; aggregates never request it;
   * on a write it affects only a `return` projection.
   */
  readonly formatted?: boolean;
  /**
   * `'safe-read'` repeats the request under the client's bounded read retry policy (by default up to 3 attempts within 120 seconds) after a lost connection,
   * 429, 502, 503 or 504; `'never'` sends exactly one attempt. Reads default to `'safe-read'`. Writes, transfers and batches ignore the read policy
   * (`MutationOptions` accepts only `'never'`).
   */
  readonly retry?: 'safe-read' | 'never';
}
/**
 * Options for a conditional `get`. Supplying `ifNoneMatch` switches the result from a row (or `null`) to a `ConditionalGetResult`.
 */
export interface ConditionalReadOptions extends ExecutionOptions {
  /**
   * ETag of the copy you already hold, taken from `row.$meta.etag`. It must be a server-provided ETag: `*`, `null`, an empty string and values over 512
   * characters are rejected with `ETAG_INVALID`. The read also needs `formatted: false`, no expansion and no lookup column in the projection
   * (`CONDITIONAL_READ_CONFLICT` otherwise), because Dataverse does not answer 304 for those.
   */
  readonly ifNoneMatch?: Etag;
}
/**
 * Result of a `get` that passed `ifNoneMatch`. Discriminate on `kind` so that an unchanged record (HTTP 304) is never mistaken for a row or for a missing record.
 */
export type ConditionalGetResult<Row> =
  | {
      /** The record exists and differs from the supplied ETag; `row` is the fresh copy. */
      readonly kind: 'found';
      /** The record, mapped exactly like an unconditional `get`. */
      readonly row: Row;
    }
  | {
      /** The record is unchanged (HTTP 304): keep using your copy. */
      readonly kind: 'not-modified';
      /** ETag the service echoed with the 304; absent when the response carried none. */
      readonly etag?: Etag;
    }
  | {
      /** No record matches the address: a GUID with no such record (Dataverse error `0x80040217`), or an alternate key with no matching row (`0x80060891`). A missing record is an answer here, not an exception. */
      readonly kind: 'not-found';
    };

/**
 * One page of results from a query, list, aggregate, relationship query or other paged read. Each page is its own HTTP request and is immutable once returned.
 * Never infer completeness from `items.length`: only `hasNext` says whether more exists.
 */
export interface Page<Item> {
  /**
   * Rows of this page in server order. The array is frozen. A page shorter than the requested page size is not necessarily the last one.
   */
  readonly items: readonly Item[];
  /**
   * `true` when the service returned a continuation link, which the SDK has already validated (same origin and resource, carries a skip token). `false` marks the last page.
   */
  readonly hasNext: boolean;
  /**
   * Total-record evidence, present only when the query asked for it (`includeCount()`); absent otherwise. See `CountResult` for what each `certainty` promises.
   * A later page reuses the first page's count when the service does not repeat it. The count is a snapshot and can differ from the rows you iterate.
   */
  readonly count?: CountResult;
  /**
   * Fetches the following page with one request, or resolves `undefined` without any I/O when `hasNext` is `false`.
   *
   * @param options - Per-call options for this request only. The options of the call that produced the page are not carried over, so pass `signal` or `timeoutMs` again if you need them.
   * @returns The next page, or `undefined` when this was the last page.
   * @throws A `mapping` error with code `CONTINUATION_INVALID` when the service handed back a next link on another origin or resource, or without a skip token (not retryable).
   */
  next(options?: ExecutionOptions): Promise<Page<Item> | undefined>;
}
/**
 * How to reach the rest of an expanded collection. Restarting a related source is a fresh query: it repeats the rows already held, so replace `items` with the restarted pages rather than appending.
 */
export type ExpandedPaging<Item> =
  | {
      /** The service returned no link: nothing to follow. This does not prove the collection is complete. */
      readonly kind: 'none';
    }
  | {
      /** The service returned a link to the related collection, without paging information (no skip token). Following it re-reads the collection. The link is checked to name exactly this row's navigation. */
      readonly kind: 'source';
      /**
       * Opens the related collection as a fresh query (not a continuation of the root page).
       * @param options - Per-call options for this request.
       * @returns The first page of the related collection.
       */
      restart(options?: ExecutionOptions): Promise<Page<Item>>;
    }
  | {
      /**
       * The service returned a link that carries a skip token, so it resumes after `items`. The first `next()` returns the next rows of the related
       * collection (not a repeat of `items`), and each further call advances; it resolves `undefined` when none remains.
       */
      readonly kind: 'continuation';
      /**
       * Fetches the next page of the related collection.
       * @param options - Per-call options for this request.
       * @returns The next page, or `undefined` when none remains.
       */
      next(options?: ExecutionOptions): Promise<Page<Item> | undefined>;
    };
/**
 * A collection-valued expansion (`one-to-many` or `many-to-many`) as returned on a row. It is an object, not an array: treat `items` as what Dataverse returned inline, never as the whole related set.
 */
export interface ExpandedCollection<Item> {
  /** Related rows Dataverse returned inline with the parent row. May be a partial view of the relationship. */
  readonly items: readonly Item[];
  /**
   * `'more'`: the service attached a link to the rest. `'unverified'`: no link was returned, which the SDK does not treat as proof that the set is whole.
   * `'complete'` is part of the type but the shipped runtime never produces it, so do not wait for it.
   */
  readonly completeness: 'unverified' | 'complete' | 'more';
  /** How to read beyond `items`; see `ExpandedPaging`. To get the whole set, use `readAll`. */
  readonly paging: ExpandedPaging<Item>;
  /**
   * Reads the whole related collection: a new query of this row's relationship with the expansion's own fields, filter, order and nested expansions, followed to its last page. It does not reuse `items`,
   * so it is right whatever `completeness` says, and a row that moves between pages is returned once.
   * It never returns part of the set: unlike `iterate`, reaching `maxPages` or `maxItems` while more rows remain rejects with `ITERATION_LIMIT_EXCEEDED`, and a failed or cancelled page rejects with that error.
   * The rows are read now, so they can differ from `items` if the data changed. Each call reads again; call it only for the rows that need it, since every call is at least one request.
   * @param options - The options of `iterate`: `signal`, `maxPages`, `maxItems`, and per page `timeoutMs`, `maxResponseBytes` and `retry`.
   * @returns Every related row, in a frozen array.
   */
  readAll(options?: IterateOptions): Promise<readonly Item[]>;
}

/* ---------- registry ---------- */
/**
 * The entity-descriptor map (`entities`) of a schema, or `{}` when it has none. Type-level helper used inside generated client types.
 */
export type EntitiesOf<Schema> = Schema extends { readonly entities: infer Entities } ? Entities : {};
/** Union of the logical names of the entities registered in a schema. Type-level helper. */
export type EntityNameOf<Schema> = Extract<keyof EntitiesOf<Schema>, string>;
/**
 * Resolves the registered descriptor for an entity name, or `never` when the name is not registered. Type-level helper met in relationship and expansion types.
 *
 * Resolved by key matching rather than `Name extends keyof Entities ? Entities[Name]`: the latter narrows `Name` to `Name & keyof Entities`, which intersects a literal with every registered name at each use (O(registry) per site).
 */
export type DescriptorOf<Schema, Name> = Name extends string ? (EntitiesOf<Schema> extends { readonly [Key in Name]: infer Descriptor } ? Descriptor : never) : never;
/**
 * Logical name of the entity a descriptor describes (for example `'account'`). Type-level helper used to brand `Guid` and `EntityRef` values.
 */
export type NameOf<Descriptor> = EntityOf<Descriptor>;
/**
 * Union of the descriptors registered in a schema. It is the type of the `descriptor` argument of `defineQuery(schema, descriptor, build)`.
 */
export type EntityDescriptorIn<Schema> = EntitiesOf<Schema>[keyof EntitiesOf<Schema>];
/**
 * Compile-time proof that `Descriptor` is the descriptor registered under its own logical name in `Schema`, resolved from that one name (`unknown` when it is, `never` when it is not).
 * Type-level helper for signatures that take a descriptor and then compute types from it. A constraint of the form `Descriptor extends EntityDescriptorIn<Schema>` makes the compiler
 * relate every registered table whenever it needs the constraint of a type computed from `Descriptor` (the contextual type of a batch input object is one such case), which cost
 * about 1.7 s per edit with 500 tables; this check relates only the one table named by the argument and accepts and rejects exactly the same descriptors.
 */
export type RegisteredDescriptor<Schema, Descriptor> = Descriptor extends { readonly header: { readonly referenceOnly: true } } ? never : Descriptor extends { readonly header: { readonly logicalName: infer Name } }
  ? Name extends keyof EntitiesOf<Schema> ? (Descriptor extends EntitiesOf<Schema>[Name] ? unknown : never) : never
  : never;

/* ---------- selectors ---------- */
/** Shape of a generated field descriptor such as `Account.Fields.name`: it carries only the field's `logicalName`. */
export interface FieldReference<Key extends string> {
  /** Lower-case logical name of the field, as it appears in Dataverse and as the key on a row. */
  readonly logicalName: Key;
}
/**
 * A way to name a field in `select`, `orderBy`, filters and aggregates: its generated literal key (`'name'`) or its generated descriptor (`Account.Fields.name`).
 */
export type Selector<Key extends string> = Key | FieldReference<Key>;
/**
 * Extracts the field name from a selector: a literal key stays itself and a `FieldReference` yields its `logicalName`. Type-level helper behind `SelectionShape`.
 */
export type SelectedKey<Item> = Item extends string ? Item : Item extends { readonly logicalName: infer Name extends string } ? Name : never;
/**
 * Resolves to `true` when `Value` is a union of several literal types and `false` for a single literal. Type-level helper used to refuse non-literal aliases and to make projections partial when a selection is not a fixed tuple.
 */
export type IsUnion<Value, Whole = Value> = Value extends unknown ? ([Whole] extends [Value] ? false : true) : never;
type AnyUnionElement<Keys extends readonly unknown[]> = true extends { [Index in keyof Keys]: IsUnion<SelectedKey<Keys[Index]>> }[number] ? true : false;
/**
 * Read type of one field of an entity: its decoded value, or `null`. `null` means the field was selected but the record holds no value; a field that was not selected is absent from the row type altogether.
 */
export type ValueOf<Descriptor, Key> = Key extends keyof FieldsOf<Descriptor> ? (FieldsOf<Descriptor>[Key] extends { readonly primaryKey: string } ? FieldReadValue<FieldsOf<Descriptor>[Key]> : FieldReadValue<FieldsOf<Descriptor>[Key]> | null) : never;

/**
 * Row shape produced by `select(...)`. Literal tuples infer exactly: every selected key is present and typed `value | null`.
 * Dynamic arrays and union-valued positions yield a partial projection (optional keys), because the compiler cannot know which fields were requested.
 */
export type SelectionShape<Descriptor, Keys extends readonly unknown[]> =
  number extends Keys['length'] ? { readonly [Key in SelectedKey<Keys[number]>]?: ValueOf<Descriptor, Key> }
  : AnyUnionElement<Keys> extends true ? { readonly [Key in SelectedKey<Keys[number]>]?: ValueOf<Descriptor, Key> }
  : { readonly [Key in SelectedKey<Keys[number]>]: ValueOf<Descriptor, Key> };

type PrimaryNameKey<Descriptor> = Descriptor extends { readonly header: { readonly primaryNameField: infer Name extends string } }
  ? (Name extends ReadableKeys<Descriptor> ? Name : never) : never;
/**
 * Default projection when no `select` is made: the primary name field when one exists and is readable, otherwise identity only (`id` and `$meta` are always present).
 */
export type DefaultShape<Descriptor> = { readonly [Key in PrimaryNameKey<Descriptor>]: ValueOf<Descriptor, Key> };
/**
 * Projection of `selectAll()`: every generated readable scalar and lookup field. File and Image columns and relationships are never fields, so they are never included.
 */
export type AllReadableShape<Descriptor> = { readonly [Key in ReadableKeys<Descriptor>]: ValueOf<Descriptor, Key> };

/**
 * Final row type of a read: `id` (a branded `Guid`), the selected fields, expansions keyed by alias, and `$meta` (ETag, formatted text, request id), flattened with a single `Simplify`.
 */
export type RowOf<Descriptor, Shape extends object, Expanded extends object> = Simplify<
  {
    /** Primary key of the record, branded with the entity name. */
    readonly id: Guid<NameOf<Descriptor>>;
  } & Shape & Expanded & {
    /** Metadata returned with the row: ETag, formatted values and request id. */
    readonly $meta: RowMeta<Extract<keyof Shape, string>>;
  }
>;

/* ---------- field categories ---------- */
type KindOf<Field> = Field extends { readonly kind: infer Kind extends string } ? Kind : never;
/**
 * One mapped pass per descriptor: output keys are field kinds and each value is the union of the field keys of that kind.
 * Every category below is then a single indexed access instead of its own walk over all fields.
 */
type FilterKindKeys<Descriptor> = {
  [Key in keyof FieldsOf<Descriptor> as FieldsOf<Descriptor>[Key] extends { readonly filter: true; readonly kind: infer Kind extends string } ? Kind : never]: Key;
};
type ReadKindKeys<Descriptor> = {
  [Key in keyof FieldsOf<Descriptor> as FieldsOf<Descriptor>[Key] extends { readonly read: true; readonly kind: infer Kind extends string } ? Kind : never]: Key;
};
type FilterKeysOfKinds<Descriptor, Kinds extends string> = FilterKindKeys<Descriptor>[Kinds & keyof FilterKindKeys<Descriptor>] & string;
type ReadKeysOfKinds<Descriptor, Kinds extends string> = ReadKindKeys<Descriptor>[Kinds & keyof ReadKindKeys<Descriptor>] & string;
type OrderedKinds = 'string' | 'integer' | 'double' | 'bigint' | 'decimal' | 'money' | 'datetime';
type NumericKinds = 'integer' | 'double' | 'bigint' | 'decimal' | 'money';
type AllFilterKinds = 'string' | 'memo' | 'boolean' | 'integer' | 'double' | 'bigint' | 'decimal' | 'money' | 'datetime' | 'guid' | 'choice' | 'lookup';
/** Names of the fields that may appear in a filter. Type-level helper behind the `FilterBuilder` key parameters. */
export type FilterKey<Descriptor> = FilterableKeys<Descriptor>;
/**
 * Fields usable with `gt`, `ge`, `lt` and `le`: filterable string, integer, double, bigint, decimal, money and datetime fields.
 */
export type OrderedFilterKey<Descriptor> = FilterKeysOfKinds<Descriptor, OrderedKinds>;
/** Fields usable with `between`: the ordered numeric and datetime kinds (strings are excluded). */
export type RangeFilterKey<Descriptor> = FilterKeysOfKinds<Descriptor, Exclude<OrderedKinds, 'string'>>;
/** Fields usable with `contains`, `startsWith` and `endsWith`: filterable string and memo fields. */
export type TextFilterKey<Descriptor> = FilterKeysOfKinds<Descriptor, 'string' | 'memo'>;
/**
 * Fields usable with `in`, `notIn`, `isNull` and `isNotNull`: every filterable kind except boolean (multi-select choices take only `isNull`/`isNotNull` and Dataverse functions).
 */
export type MembershipFilterKey<Descriptor> = FilterKeysOfKinds<Descriptor, Exclude<AllFilterKinds, 'boolean'>>;
/**
 * Fields usable with `eq`, `ne` and `column`: every filterable kind. Multi-select choices are not included; they expose only Dataverse functions.
 */
export type EqualityFilterKey<Descriptor> = FilterKeysOfKinds<Descriptor, AllFilterKinds | 'managedboolean'>;
/** Fields usable with `orderBy`: readable fields of an orderable kind (memo and multi-select fields cannot be ordered). */
export type SortKey<Descriptor> = ReadKeysOfKinds<Descriptor, Exclude<AllFilterKinds, 'memo'>>;
/** Readable numeric fields (integer, double, bigint, decimal, money): the keys `sum` and `average` accept. */
export type NumericKey<Descriptor> = ReadKeysOfKinds<Descriptor, NumericKinds>;
/** Readable fields `min` and `max` accept: string, numeric and datetime kinds. */
export type AggregateOrderedKey<Descriptor> = ReadKeysOfKinds<Descriptor, OrderedKinds>;
/**
 * Readable fields `groupBy` accepts: string, boolean, integer, bigint, guid, choice and lookup fields. Datetime grouping is not supported by the typed builder.
 */
export type GroupKey<Descriptor> = ReadKeysOfKinds<Descriptor, 'string' | 'boolean' | 'integer' | 'bigint' | 'guid' | 'choice' | 'lookup'>;
type DistributeGuid<Targets> = Targets extends string ? Guid<Targets> : never;
type LookupGuid<Header> = Header extends { readonly kind: 'single'; readonly target: { readonly logicalName: infer Target } } ? DistributeGuid<Target>
  : Header extends { readonly kind: 'polymorphic'; readonly targets: infer Targets } ? DistributeGuid<Extract<keyof Targets, string>> : never;
type ChoiceOperand<Domain> = Domain extends { readonly id: infer Id extends string } ? ChoiceKnown<Domain> | ChoiceWrite<Id> : never;
/**
 * Operand type accepted by a comparison against one generated field: text is a `string`, `integer` and `double` are `number`, `bigint` is an `Int64String`,
 * `decimal` and `money` are a `DecimalString` (exact text, never a `number`), dates follow their behavior, choices take a known value or `ChoiceWrite`, lookups take a `Guid`.
 * Multi-select choices accept no comparison operand; they expose only Dataverse functions.
 */
export type FilterOperandValue<Field> =
  Field extends { readonly kind: 'string' | 'memo' } ? string
  : Field extends { readonly kind: 'boolean' | 'managedboolean' } ? boolean
  : Field extends { readonly kind: 'integer' | 'double' } ? number
  : Field extends { readonly kind: 'bigint' } ? Int64String
  : Field extends { readonly kind: 'decimal' | 'money' } ? DecimalString
  : Field extends { readonly kind: 'guid'; readonly primaryKey: infer Table extends string } ? Guid<Table>
  : Field extends { readonly kind: 'guid' } ? UnscopedGuid | AnyEntityGuid
  : Field extends { readonly kind: 'datetime'; readonly behavior: infer Behavior } ? DateValue<Behavior>
  : Field extends { readonly kind: 'choice'; readonly domain: infer Domain } ? ChoiceOperand<Domain>
  : Field extends { readonly kind: 'lookup'; readonly lookup: infer Header } ? LookupGuid<Header>
  : never;
type OperandOf<Descriptor, Key> = Key extends keyof FieldsOf<Descriptor> ? FilterOperandValue<FieldsOf<Descriptor>[Key]> : never;

/* ---------- aliases and column operands ---------- */
/**
 * A named `@` query parameter returned by `QueryBuilder.parameterAlias`. It can stand in for a value in a `where` comparison, or name the field in `orderBy`, and is valid only in the root query that created it
 * (`ALIAS_FOREIGN_SCOPE` or `ALIAS_NOT_ALLOWED` otherwise). The value is validated against the field it is compared with and sent once as a separate query parameter.
 */
export interface ParameterAlias<Name extends string = string, Value = unknown> {
  /** Discriminant identifying a parameter alias. */
  readonly kind: 'parameter-alias';
  /** The alias name, `@` followed by an identifier (at most 64 characters). */
  readonly name: Name;
  /** Phantom type-only marker carrying the bound value type; it does not exist at runtime. */
  readonly '~readState'?: Value;
}
/**
 * The right-hand side of a comparison that names another column of the same row (from `filter.column(field)`) instead of a literal. Both columns must have a matching category, choice domain and datetime behavior (`FILTER_COLUMN_INCOMPATIBLE`).
 */
export interface ColumnOperand<Value = unknown> {
  /** Discriminant identifying a column operand. */
  readonly kind: 'column-operand';
  /** Logical name of the compared column. */
  readonly field: string;
  /** Phantom type-only marker carrying the operand value type; it does not exist at runtime. */
  readonly '~readState'?: Value;
}
type Operand<Value> = Value | ParameterAlias<string, Value> | ColumnOperand<Value>;

/* ---------- Dataverse query-function catalog types ---------- */
/** Category of field a Dataverse query function applies to: `'datetime'`, `'lookup'`, `'multichoice'` or `'integer'`. */
export type DqfFieldCategory = 'datetime' | 'lookup' | 'multichoice' | 'integer';
/**
 * Kind of value argument a Dataverse query function takes: none, an integer, a `DateOnly` string, a lookup GUID, a `[low, high]` field range, a non-empty list of known choice values, or a `[period, year]` pair.
 */
export type DqfValueKind = 'none' | 'integer' | 'date' | 'lookup-guid' | 'field-range' | 'choice-values' | 'period-year';
/**
 * Type-level specification of a Dataverse query function: which field category it filters and which value kind it takes. Used to derive the `args` type of `filter.dataverse(...)`.
 */
export interface DqfSpec {
  /** Category of field the function applies to. */
  readonly field: DqfFieldCategory;
  /** Kind of value argument the function takes. */
  readonly value: DqfValueKind;
}
/**
 * Descriptor of one Dataverse query function (for example a date window or a user-ownership test) from the catalog exported as `DataverseQueryFunctions` by `dataverse-weave/query`.
 * Pass it to `filter.dataverse(fn, args)`. Only catalog descriptors are accepted: a hand-built object is rejected with `FILTER_FUNCTION_INVALID`, and a field of the wrong category with `FILTER_FUNCTION_FIELD_INVALID`.
 */
export interface DataverseFunction<Name extends string = string, Spec extends DqfSpec = DqfSpec> {
  /** Discriminant identifying a Dataverse function descriptor. */
  readonly kind: 'dataverse-function';
  /** Function name as it appears on the wire after `Microsoft.Dynamics.CRM.`. */
  readonly name: Name;
  /** Category of field the function accepts. */
  readonly field: Spec['field'];
  /** Kind of value argument the function takes (`'none'` for a function that takes only the field). */
  readonly value: Spec['value'];
  /** How the value is sent: `'PropertyValue'` (one value), `'PropertyValues'` (a list or pair) or `'none'`. */
  readonly wire: 'PropertyValue' | 'PropertyValues' | 'none';
}
type DqfFieldKey<Descriptor, Category extends DqfFieldCategory> =
  Category extends 'datetime' ? FilterKeysOfKinds<Descriptor, 'datetime'>
  : Category extends 'lookup' ? FilterKeysOfKinds<Descriptor, 'lookup'>
  : Category extends 'multichoice' ? FilterKeysOfKinds<Descriptor, 'multichoice'>
  : FilterKeysOfKinds<Descriptor, 'integer'>;
type DqfValue<Descriptor, Kind extends DqfValueKind, Key> =
  Kind extends 'integer' ? number
  : Kind extends 'date' ? DateOnlyString
  : Kind extends 'lookup-guid' ? (Key extends keyof FieldsOf<Descriptor> ? FilterOperandValue<FieldsOf<Descriptor>[Key]> : never)
  : Kind extends 'field-range' ? (Key extends keyof FieldsOf<Descriptor> ? readonly [FilterOperandValue<FieldsOf<Descriptor>[Key]>, FilterOperandValue<FieldsOf<Descriptor>[Key]>] : never)
  : Kind extends 'choice-values' ? (Key extends keyof FieldsOf<Descriptor> ? FieldsOf<Descriptor>[Key] extends { readonly domain: infer Domain } ? readonly [ChoiceKnown<Domain>, ...ChoiceKnown<Domain>[]] : never : never)
  : Kind extends 'period-year' ? readonly [period: number, year: number]
  : never;
/**
 * Argument object of `filter.dataverse(fn, args)`: the `field` to test and, unless the function takes no value, the `value` of the kind the function declares.
 */
export type DqfArguments<Descriptor, Spec extends DqfSpec, Key extends string> =
  Spec['value'] extends 'none' ? { readonly field: Selector<Key> }
  : { readonly field: Selector<Key>; readonly value: DqfValue<Descriptor, Spec['value'], Key> };

/* ---------- predicates and filter builder ---------- */
/**
 * An opaque boolean expression produced by a `FilterBuilder`, bound to one entity. Combine predicates with `and`, `or` and `not`; a predicate from another entity's builder is rejected with `FILTER_PREDICATE_FOREIGN`.
 */
export interface Predicate<Entity extends string = string> {
  /** Discriminant identifying a predicate. */
  readonly kind: 'predicate';
  /** Phantom type-only marker carrying the entity name; it does not exist at runtime. */
  readonly '~readState'?: Entity;
}
type Selecting<Key extends string> = Selector<Key>;
/**
 * Typed filter builder passed to `where` callbacks. Each method names fields by generated key or descriptor and returns a `Predicate`; the key parameters only accept fields whose category supports the operator.
 * Values are validated and serialized by the SDK, never concatenated by the caller. A `null` or `undefined` value is rejected (`FILTER_NULL_VALUE`): test for null with `isNull`/`isNotNull`.
 * A filter may contain at most 1000 predicate nodes (`FILTER_TOO_COMPLEX`).
 */
export interface FilterBuilder<Schema, Descriptor> {
  /**
   * Equality test (`eq`). Accepts every filterable kind except multi-select choices.
   * @param field - Field to test.
   * @param value - Value to compare with, a `ParameterAlias`, or a `ColumnOperand` from `column`. Exact kinds apply: `decimal`/`money` take a `DecimalString`, `bigint` an `Int64String`.
   * @returns A predicate for use in `where`, `and`, `or` or `not`.
   */
  eq<Key extends EqualityFilterKey<Descriptor>>(field: Selecting<Key>, value: Operand<OperandOf<Descriptor, Key>>): Predicate<NameOf<Descriptor>>;
  /**
   * Inequality test (`ne`). Null handling is the server's: test explicitly with `isNull` (combined through `or`) when null rows matter.
   * @param field - Field to test.
   * @param value - Value to compare with, a `ParameterAlias`, or a `ColumnOperand`.
   * @returns A predicate.
   */
  ne<Key extends EqualityFilterKey<Descriptor>>(field: Selecting<Key>, value: Operand<OperandOf<Descriptor, Key>>): Predicate<NameOf<Descriptor>>;
  /**
   * Greater-than test (`gt`) on an ordered field (string, numeric or datetime).
   * @param field - Field to test.
   * @param value - Value to compare with, a `ParameterAlias`, or a `ColumnOperand`.
   * @returns A predicate.
   */
  gt<Key extends OrderedFilterKey<Descriptor>>(field: Selecting<Key>, value: Operand<OperandOf<Descriptor, Key>>): Predicate<NameOf<Descriptor>>;
  /**
   * Greater-than-or-equal test (`ge`) on an ordered field.
   * @param field - Field to test.
   * @param value - Value to compare with, a `ParameterAlias`, or a `ColumnOperand`.
   * @returns A predicate.
   */
  ge<Key extends OrderedFilterKey<Descriptor>>(field: Selecting<Key>, value: Operand<OperandOf<Descriptor, Key>>): Predicate<NameOf<Descriptor>>;
  /**
   * Less-than test (`lt`) on an ordered field.
   * @param field - Field to test.
   * @param value - Value to compare with, a `ParameterAlias`, or a `ColumnOperand`.
   * @returns A predicate.
   */
  lt<Key extends OrderedFilterKey<Descriptor>>(field: Selecting<Key>, value: Operand<OperandOf<Descriptor, Key>>): Predicate<NameOf<Descriptor>>;
  /**
   * Less-than-or-equal test (`le`) on an ordered field.
   * @param field - Field to test.
   * @param value - Value to compare with, a `ParameterAlias`, or a `ColumnOperand`.
   * @returns A predicate.
   */
  le<Key extends OrderedFilterKey<Descriptor>>(field: Selecting<Key>, value: Operand<OperandOf<Descriptor, Key>>): Predicate<NameOf<Descriptor>>;
  /**
   * Matches rows where the field has no value (`eq null`). This is the only way to test for null; a `null` operand elsewhere is rejected.
   * @param field - Field to test; multi-select choices are accepted here.
   * @returns A predicate.
   */
  isNull(field: Selecting<MembershipFilterKey<Descriptor> | FilterKeysOfKinds<Descriptor, 'multichoice'>>): Predicate<NameOf<Descriptor>>;
  /**
   * Matches rows where the field has a value (`ne null`).
   * @param field - Field to test; multi-select choices are accepted here.
   * @returns A predicate.
   */
  isNotNull(field: Selecting<MembershipFilterKey<Descriptor> | FilterKeysOfKinds<Descriptor, 'multichoice'>>): Predicate<NameOf<Descriptor>>;
  /**
   * Matches text fields containing `text` (the OData `contains` function). Works on string and memo fields.
   * @param field - Text field to test.
   * @param text - Substring to look for (at most 4000 characters), or a `ParameterAlias`.
   * @returns A predicate.
   */
  contains<Key extends TextFilterKey<Descriptor>>(field: Selecting<Key>, text: Operand<string>): Predicate<NameOf<Descriptor>>;
  /**
   * Matches text fields that begin with `text` (OData `startswith`).
   * @param field - Text field to test.
   * @param text - Prefix (at most 4000 characters), or a `ParameterAlias`.
   * @returns A predicate.
   */
  startsWith<Key extends TextFilterKey<Descriptor>>(field: Selecting<Key>, text: Operand<string>): Predicate<NameOf<Descriptor>>;
  /**
   * Matches text fields that end with `text` (OData `endswith`).
   * @param field - Text field to test.
   * @param text - Suffix (at most 4000 characters), or a `ParameterAlias`.
   * @returns A predicate.
   */
  endsWith<Key extends TextFilterKey<Descriptor>>(field: Selecting<Key>, text: Operand<string>): Predicate<NameOf<Descriptor>>;
  /**
   * Matches rows whose field equals any listed value (the Dataverse `In` function).
   * @param field - Field to test; every filterable kind except boolean.
   * @param values - One to 2000 values (`FILTER_LIST_EMPTY` / `FILTER_LIST_TOO_LONG`); `null` entries are rejected. Aliases and column operands are not accepted in a list.
   * @returns A predicate. It cannot be used inside `any` or `all` (`FILTER_LAMBDA_UNSUPPORTED`).
   */
  in<Key extends MembershipFilterKey<Descriptor>>(field: Selecting<Key>, values: readonly [OperandOf<Descriptor, Key>, ...OperandOf<Descriptor, Key>[]]): Predicate<NameOf<Descriptor>>;
  /**
   * Matches rows whose field equals none of the listed values (the Dataverse `NotIn` function).
   * @param field - Field to test.
   * @param values - One to 2000 values; `null` entries are rejected.
   * @returns A predicate. It cannot be used inside `any` or `all`.
   */
  notIn<Key extends MembershipFilterKey<Descriptor>>(field: Selecting<Key>, values: readonly [OperandOf<Descriptor, Key>, ...OperandOf<Descriptor, Key>[]]): Predicate<NameOf<Descriptor>>;
  /**
   * Matches rows whose field lies in the range `low` to `high` (the Dataverse `Between` function) on a numeric or datetime field.
   * @param field - Numeric or datetime field to test.
   * @param low - Lower bound.
   * @param high - Upper bound.
   * @returns A predicate. It cannot be used inside `any` or `all`.
   */
  between<Key extends RangeFilterKey<Descriptor>>(field: Selecting<Key>, low: OperandOf<Descriptor, Key>, high: OperandOf<Descriptor, Key>): Predicate<NameOf<Descriptor>>;
  /**
   * Logical AND of one or more predicates of the same entity. A single predicate is returned unchanged.
   * @param predicates - At least one predicate (`FILTER_LIST_EMPTY` otherwise).
   * @returns A predicate.
   */
  and(...predicates: readonly [Predicate<NameOf<Descriptor>>, ...Predicate<NameOf<Descriptor>>[]]): Predicate<NameOf<Descriptor>>;
  /**
   * Logical OR of one or more predicates of the same entity. A single predicate is returned unchanged.
   * @param predicates - At least one predicate.
   * @returns A predicate.
   */
  or(...predicates: readonly [Predicate<NameOf<Descriptor>>, ...Predicate<NameOf<Descriptor>>[]]): Predicate<NameOf<Descriptor>>;
  /**
   * Negates a predicate.
   * @param predicate - Predicate of the same entity.
   * @returns A predicate.
   */
  not(predicate: Predicate<NameOf<Descriptor>>): Predicate<NameOf<Descriptor>>;
  /**
   * Names another column of the same row so it can be the right-hand side of `eq`, `ne`, `gt`, `ge`, `lt` or `le` (a column-to-column comparison). Categories, choice domains and datetime behaviors must match.
   * @param field - The column to compare against.
   * @returns A `ColumnOperand` to pass as the comparison value.
   */
  column<Key extends EqualityFilterKey<Descriptor>>(field: Selecting<Key>): ColumnOperand<OperandOf<Descriptor, Key>>;
  /**
   * Matches rows with at least one related row satisfying the predicate (an OData lambda over a collection relationship). Nesting is limited to 3 levels.
   * @param relationship - Key of a one-to-many or many-to-many relationship (many-to-one is a type error and `FILTER_LAMBDA_UNSUPPORTED` at runtime).
   * @param build - Receives a builder over the related entity and returns its predicate. `in`, `between` and Dataverse functions are not supported inside it.
   * @returns A predicate on the parent entity.
   */
  any<Relationship extends CollectionRelationshipKey<Descriptor>>(relationship: Relationship, build: (child: FilterBuilder<Schema, TargetDescriptor<Schema, Descriptor, Relationship>>) => Predicate<TargetNameOf<Descriptor, Relationship>>): Predicate<NameOf<Descriptor>>;
  /**
   * Matches rows whose related rows all satisfy the predicate (an OData lambda). Same limits as `any`.
   * @param relationship - Key of a one-to-many or many-to-many relationship.
   * @param build - Receives a builder over the related entity and returns its predicate.
   * @returns A predicate on the parent entity.
   */
  all<Relationship extends CollectionRelationshipKey<Descriptor>>(relationship: Relationship, build: (child: FilterBuilder<Schema, TargetDescriptor<Schema, Descriptor, Relationship>>) => Predicate<TargetNameOf<Descriptor, Relationship>>): Predicate<NameOf<Descriptor>>;
  /**
   * Applies a Dataverse query function from the typed catalog (date windows, user and business-unit tests, hierarchy tests, multi-select containment).
   * There is no raw function-string path; availability of a function in a given environment is decided by the server.
   * @param descriptor - A descriptor from `DataverseQueryFunctions` (`dataverse-weave/query`).
   * @param args - The `field` to test and, when the function takes one, its `value` (`FILTER_FUNCTION_VALUE_INVALID` when it is malformed).
   * @returns A predicate. It cannot be used inside `any` or `all`.
   */
  dataverse<Spec extends DqfSpec, Key extends DqfFieldKey<Descriptor, Spec['field']>>(descriptor: DataverseFunction<string, Spec>, args: DqfArguments<Descriptor, Spec, Key>): Predicate<NameOf<Descriptor>>;
}

/* ---------- relationships and expansion ---------- */
/** The generated relationship map of an entity descriptor, or `never` when it has none. Type-level helper. */
export type RelationshipsOf<Descriptor> = Descriptor extends { readonly relationships: infer Relationships } ? Relationships : never;
/** Navigation keys of the relationships an entity can expand or filter through (the keys of `Account.Relationships`). */
export type RelationshipKey<Descriptor> = Extract<keyof RelationshipsOf<Descriptor>, string>;
type RelationshipKind<Descriptor, Key> = Key extends keyof RelationshipsOf<Descriptor> ? (RelationshipsOf<Descriptor>[Key] extends { readonly kind: infer Kind } ? Kind : never) : never;
/**
 * Keys of the collection-valued relationships (one-to-many and many-to-many) of an entity: the keys `any` and `all` accept. Many-to-one navigations are excluded.
 */
export type CollectionRelationshipKey<Descriptor> = { [Key in RelationshipKey<Descriptor>]: RelationshipKind<Descriptor, Key> extends 'many-to-one' ? never : Key }[RelationshipKey<Descriptor>];
/**
 * Logical name of the entity a relationship navigates to, or `never` when the relationship has no known target. Type-level helper.
 */
export type TargetNameOf<Descriptor, Key> = Key extends keyof RelationshipsOf<Descriptor> ? (RelationshipsOf<Descriptor>[Key] extends { readonly target: { readonly logicalName: infer Target extends string } } ? Target : never) : never;
/**
 * Target entity descriptor of a generated relationship descriptor value, resolved through the schema registry (used where the relationship is passed as a value rather than by key).
 * It is `never` when the target is not registered.
 */
export type TargetDescriptorOfRelationship<Schema, Relationship> = Relationship extends { readonly target: { readonly logicalName: infer Target extends string } } ? DescriptorOf<Schema, Target> : never;
/**
 * Descriptor of the entity a relationship key navigates to, resolved through the schema registry; `never` when the target is not registered. Type-level helper behind `expand` and `any`/`all`.
 */
export type TargetDescriptor<Schema, Descriptor, Key> = DescriptorOf<Schema, TargetNameOf<Descriptor, Key>>;
interface DepthSuccessor { 0: 1; 1: 2; 2: 3; 3: 4; 4: 5 }
/**
 * Successor of an expansion depth counter (0 to 4 map to 1 to 5; 5 maps to `never`). Depth 5 is the deepest allowed expansion: at that level the relationship parameter collapses to `never`, so a sixth level is a compile error.
 */
export type NextDepth<Depth extends number> = Depth extends keyof DepthSuccessor ? DepthSuccessor[Depth] : never;
/** A relationship whose target is not in the registered schema cannot be expanded: its rows could not be typed or resolved. */
type RegisteredGate<Schema, Descriptor, Relationship> = [TargetDescriptor<Schema, Descriptor, Relationship>] extends [never] ? never : Relationship;
type DepthGate<Depth extends number, Value> = [NextDepth<Depth>] extends [never] ? never : Value;
type AliasOk<Alias extends string, Shape, Expanded> = string extends Alias ? never : IsUnion<Alias> extends true ? never : Alias extends keyof Shape | keyof Expanded | 'id' | '$meta' ? never : Alias;
/** Options of `expand`. */
export interface ExpandOptions<Alias extends string> {
  /**
   * Property name for the expansion on the row (default: the relationship key). It must be a safe identifier of at most 128 characters and must not collide with a selected field, another
   * alias, `id` or `$meta` (`EXPAND_ALIAS_INVALID`, `EXPAND_ALIAS_DUPLICATE`, `EXPAND_ALIAS_CONFLICT`).
   */
  readonly as?: Alias;
}
/**
 * Cardinality of an expansion: a single-valued child accepts `select` and `expand` only; a collection child also filters and orders.
 */
export type ChildKind = 'single' | 'many';
type ChildKindOf<Descriptor, Key> = RelationshipKind<Descriptor, Key> extends 'many-to-one' ? 'single' : 'many';
type ManyOnly<Kind extends ChildKind> = Kind extends 'many' ? unknown : never;
type ExpandedValue<Descriptor, Key, Row> = RelationshipKind<Descriptor, Key> extends 'many-to-one' ? Row | null : ExpandedCollection<Row>;

/* ---------- builders ---------- */
/** Options of `orderBy`. */
export interface OrderOptions {
  /** Sort direction; `'asc'` when omitted. */
  readonly direction?: 'asc' | 'desc';
}
/**
 * Typed, immutable query builder passed to `query`, `iterate` and `defineQuery` callbacks. Every method returns a new builder; the callback must return the builder it ends with (`QUERY_BUILDER_INVALID`).
 * Nothing is sent until the call that received the callback executes. The row type narrows as `select` and `expand` are applied.
 */
export interface QueryBuilder<Schema, Descriptor, Shape extends object = DefaultShape<Descriptor>, Expanded extends object = {}> {
  /** Phantom type-only marker carrying the row shape; it does not exist at runtime. */
  readonly '~readState'?: readonly [Shape, Expanded];
  /**
   * Chooses the fields to read; replaces any previous selection. Without `select` only the primary name field (when readable) is read. `id` and `$meta` are always present.
   * @param fields - Fields by key or generated descriptor, duplicates ignored (at most 1000, `QUERY_TOO_COMPLEX`). A literal tuple gives an exact row type; a dynamic array gives optional keys.
   * @returns A builder whose row type has the selected fields, each `value | null`.
   */
  select<const Keys extends readonly Selector<ReadableKeys<Descriptor>>[]>(...fields: Keys): QueryBuilder<Schema, Descriptor, SelectionShape<Descriptor, Keys>, Expanded>;
  /**
   * Selects every generated readable scalar and lookup field. File and Image columns and relationships are never selected. Prefer an explicit `select` for large tables: it sends and receives fewer bytes.
   * @returns A builder whose row type has all readable fields.
   */
  selectAll(): QueryBuilder<Schema, Descriptor, AllReadableShape<Descriptor>, Expanded>;
  /**
   * Sets the row filter; a later call replaces the previous filter rather than adding to it, so combine conditions with `and` inside one callback.
   * @param build - Receives a `FilterBuilder` and returns the predicate (`FILTER_BUILDER_INVALID` when it is not a function).
   * @returns The builder with the filter applied.
   */
  where(build: (filter: FilterBuilder<Schema, Descriptor>) => Predicate<NameOf<Descriptor>>): QueryBuilder<Schema, Descriptor, Shape, Expanded>;
  /**
   * Appends a sort term; terms apply in the order added (at most 16, `QUERY_TOO_COMPLEX`) and a field may be ordered once (`ORDER_DUPLICATE`). Multi-select and memo fields cannot be ordered.
   * @param field - Field to sort by.
   * @param options - `{ direction: 'asc' | 'desc' }`; ascending when omitted.
   * @returns The builder with the sort term added.
   */
  orderBy<Key extends SortKey<Descriptor>>(field: Selector<Key>, options?: OrderOptions): QueryBuilder<Schema, Descriptor, Shape, Expanded>;
  /**
   * Appends a sort term whose field is named by a `ParameterAlias`, sent as `$orderby=@alias`.
   * @param alias - A parameter alias created by this builder's `parameterAlias`, bound to a sortable field name.
   * @param options - `{ direction: 'asc' | 'desc' }`; ascending when omitted.
   * @returns The builder with the sort term added.
   */
  orderBy(alias: ParameterAlias, options?: OrderOptions): QueryBuilder<Schema, Descriptor, Shape, Expanded>;
  /**
   * Reads related records in the same request, nested on each row under `options.as` (default: the relationship key). A many-to-one expansion is the child row or `null`; a collection expansion is an `ExpandedCollection`.
   * Limits: depth 5 (`EXPAND_DEPTH_EXCEEDED`), 15 expansions per request (`EXPAND_TOO_MANY`), one expansion per navigation per level, no many-to-many or collection ordering in a query with nested expansion. The related entity must be in the registered schema.
   * @param relationship - Navigation key of the relationship.
   * @param build - Receives a child builder (select, nested expand and, for collections, filter and order) and returns it.
   * @param options - `{ as }` to choose the property name.
   * @returns The builder with the expansion added to the row type.
   */
  expand<Relationship extends RelationshipKey<Descriptor>, ChildShape extends object, ChildExpanded extends object, const Alias extends string = Relationship>(
    relationship: RegisteredGate<Schema, Descriptor, Relationship>,
    build: (child: ChildQueryBuilder<Schema, TargetDescriptor<Schema, Descriptor, Relationship>, DefaultShape<TargetDescriptor<Schema, Descriptor, Relationship>>, {}, 1, ChildKindOf<Descriptor, Relationship>>) => ChildQueryBuilder<Schema, TargetDescriptor<Schema, Descriptor, Relationship>, ChildShape, ChildExpanded, number, ChildKind>,
    options?: ExpandOptions<Alias & AliasOk<Alias, Shape, Expanded>>,
  ): QueryBuilder<Schema, NoInfer<Descriptor>, NoInfer<Shape>, NoInfer<Expanded> & { readonly [Key in Alias]: ExpandedValue<Descriptor, Relationship, RowOf<TargetDescriptor<Schema, Descriptor, Relationship>, ChildShape, ChildExpanded>> }>;
  /**
   * Caps the whole result at `count` rows, in a single response. Mutually exclusive with `pageSize` (`QUERY_TOP_PAGESIZE_CONFLICT`).
   * @param count - Integer from 1 to 5000 (`QUERY_TOP_INVALID`).
   * @returns The builder with the cap applied.
   */
  top(count: number): QueryBuilder<Schema, Descriptor, Shape, Expanded>;
  /**
   * Sets the rows per page (the `odata.maxpagesize` preference) and expects you to follow the pages with `next()`. Without it the service chooses its default page size. Mutually exclusive with `top`.
   * @param size - Integer from 1 to 5000 (`QUERY_PAGESIZE_INVALID`).
   * @returns The builder with the page size applied.
   */
  pageSize(size: number): QueryBuilder<Schema, Descriptor, Shape, Expanded>;
  /**
   * Asks Dataverse for a total-record count in the same request; it arrives as `page.count` with a `certainty`, because Dataverse caps counts.
   * @returns The builder with the count requested.
   */
  includeCount(): QueryBuilder<Schema, Descriptor, Shape, Expanded>;
  /**
   * Creates a named `@` parameter that you can use in place of a value in `where` or as the field in `orderBy`. The value is validated when it is used and sent once as a query parameter.
   * Usable only in the root query of this builder (`ALIAS_NOT_ALLOWED` inside expansions, `ALIAS_FOREIGN_SCOPE` across queries); a name can be created once (`ALIAS_DUPLICATE`).
   * @param name - `@` followed by an identifier, at most 64 characters (`ALIAS_NAME_INVALID`).
   * @param value - The value to bind: a field value of the compared field's type, or a field name for `orderBy`.
   * @returns A `ParameterAlias` token.
   */
  parameterAlias<const Name extends `@${string}`, Value>(name: Name, value: Value): ParameterAlias<Name, Value>;
}
/**
 * Builder for a nested expansion. It supports projection, filter, order and further navigation only; paging, count and top are root concerns. A single-valued child (`Kind` is `'single'`) accepts `select` and `expand` only.
 */
export interface ChildQueryBuilder<Schema, Descriptor, Shape extends object, Expanded extends object, Depth extends number, Kind extends ChildKind = 'many'> {
  /** Phantom type-only marker carrying the child row shape, depth and kind; it does not exist at runtime. */
  readonly '~readState'?: readonly [Shape, Expanded, Depth, Kind];
  /**
   * Chooses the fields of the related row; replaces any previous selection (default: the target's primary name field).
   * @param fields - Fields of the related entity by key or generated descriptor.
   * @returns The child builder with the selection applied.
   */
  select<const Keys extends readonly Selector<ReadableKeys<Descriptor>>[]>(...fields: Keys): ChildQueryBuilder<Schema, Descriptor, SelectionShape<Descriptor, Keys>, Expanded, Depth, Kind>;
  /**
   * Selects every readable scalar and lookup field of the related entity.
   * @returns The child builder with all readable fields selected.
   */
  selectAll(): ChildQueryBuilder<Schema, Descriptor, AllReadableShape<Descriptor>, Expanded, Depth, Kind>;
  /**
   * Filters the related rows of a collection expansion. Not available for a single-valued child. Parameter aliases are not allowed inside expansions.
   * @param build - Receives a `FilterBuilder` over the related entity and returns its predicate.
   * @returns The child builder with the filter applied.
   */
  where(this: ManyOnly<Kind>, build: (filter: FilterBuilder<Schema, Descriptor>) => Predicate<NameOf<Descriptor>>): ChildQueryBuilder<Schema, Descriptor, Shape, Expanded, Depth, Kind>;
  /**
   * Orders the related rows of a collection expansion. Not available for a single-valued child, and rejected when the query also has nested expansion (`EXPAND_NESTED_COLLECTION_OPTIONS`).
   * @param field - Field of the related entity to sort by.
   * @param options - `{ direction: 'asc' | 'desc' }`; ascending when omitted.
   * @returns The child builder with the sort term added.
   */
  orderBy<Key extends SortKey<Descriptor>>(this: ManyOnly<Kind>, field: Selector<Key>, options?: OrderOptions): ChildQueryBuilder<Schema, Descriptor, Shape, Expanded, Depth, Kind>;
  /**
   * Expands a relationship of the related entity, one level deeper (at most depth 5 in total).
   * @param relationship - Navigation key of the relationship on the related entity.
   * @param build - Receives the nested child builder and returns it.
   * @param options - `{ as }` to choose the property name.
   * @returns The child builder with the nested expansion added.
   */
  expand<Relationship extends RelationshipKey<Descriptor>, ChildShape extends object, ChildExpanded extends object, const Alias extends string = Relationship>(
    relationship: DepthGate<Depth, RegisteredGate<Schema, Descriptor, Relationship>>,
    build: (child: ChildQueryBuilder<Schema, TargetDescriptor<Schema, Descriptor, Relationship>, DefaultShape<TargetDescriptor<Schema, Descriptor, Relationship>>, {}, NextDepth<Depth>, ChildKindOf<Descriptor, Relationship>>) => ChildQueryBuilder<Schema, TargetDescriptor<Schema, Descriptor, Relationship>, ChildShape, ChildExpanded, number, ChildKind>,
    options?: ExpandOptions<Alias & AliasOk<Alias, Shape, Expanded>>,
  ): ChildQueryBuilder<Schema, NoInfer<Descriptor>, NoInfer<Shape>, NoInfer<Expanded> & { readonly [Key in Alias]: ExpandedValue<Descriptor, Relationship, RowOf<TargetDescriptor<Schema, Descriptor, Relationship>, ChildShape, ChildExpanded>> }, Depth, Kind>;
}
/**
 * Builder for `get` with a projection callback: it retrieves one record, so it offers projection and navigation only (no filter, order, paging or count).
 */
export interface RecordQueryBuilder<Schema, Descriptor, Shape extends object, Expanded extends object> {
  /** Phantom type-only marker carrying the row shape; it does not exist at runtime. */
  readonly '~readState'?: readonly [Shape, Expanded];
  /**
   * Chooses the fields to read; without `select` only the primary name field (when readable) is read. `id` and `$meta` are always present.
   * @param fields - Fields by key or generated descriptor.
   * @returns The builder with the selection applied.
   */
  select<const Keys extends readonly Selector<ReadableKeys<Descriptor>>[]>(...fields: Keys): RecordQueryBuilder<Schema, Descriptor, SelectionShape<Descriptor, Keys>, Expanded>;
  /**
   * Selects every generated readable scalar and lookup field.
   * @returns The builder with all readable fields selected.
   */
  selectAll(): RecordQueryBuilder<Schema, Descriptor, AllReadableShape<Descriptor>, Expanded>;
  /**
   * Reads a related record or collection with the record. A conditional read (`ifNoneMatch`) cannot also expand (`CONDITIONAL_READ_CONFLICT`).
   * @param relationship - Navigation key of the relationship.
   * @param build - Receives a child builder and returns it.
   * @param options - `{ as }` to choose the property name.
   * @returns The builder with the expansion added to the row type.
   */
  expand<Relationship extends RelationshipKey<Descriptor>, ChildShape extends object, ChildExpanded extends object, const Alias extends string = Relationship>(
    relationship: RegisteredGate<Schema, Descriptor, Relationship>,
    build: (child: ChildQueryBuilder<Schema, TargetDescriptor<Schema, Descriptor, Relationship>, DefaultShape<TargetDescriptor<Schema, Descriptor, Relationship>>, {}, 1, ChildKindOf<Descriptor, Relationship>>) => ChildQueryBuilder<Schema, TargetDescriptor<Schema, Descriptor, Relationship>, ChildShape, ChildExpanded, number, ChildKind>,
    options?: ExpandOptions<Alias & AliasOk<Alias, Shape, Expanded>>,
  ): RecordQueryBuilder<Schema, NoInfer<Descriptor>, NoInfer<Shape>, NoInfer<Expanded> & { readonly [Key in Alias]: ExpandedValue<Descriptor, Relationship, RowOf<TargetDescriptor<Schema, Descriptor, Relationship>, ChildShape, ChildExpanded>> }>;
}

/**
 * Immutable, entity-correlated reusable query plan created by `defineQuery`; pass it to `query` or `iterate` of the same entity (`DEFINITION_ENTITY_MISMATCH` otherwise).
 * Its compiled plan is private and never exposed.
 */
export interface QueryDefinition<Entity extends string = string, Shape extends object = object, Expanded extends object = {}> {
  /** Discriminant identifying a query definition. */
  readonly kind: 'query-definition';
  /** Logical name of the entity the definition was built for. */
  readonly entity: Entity;
  /** Phantom type-only marker carrying the row shape; it does not exist at runtime and must not be read or set. */
  readonly '~readState'?: readonly [Shape, Expanded];
}

/* ---------- aggregates ---------- */
/** Logical name of the entity's primary-key field; the only field `count(field, alias)` accepts. Type-level helper. */
export type PrimaryIdOf<Descriptor> = Descriptor extends { readonly header: { readonly primaryIdField: infer Id extends string } } ? Id : never;
type AggregateKeyValue<Descriptor, Key> = ValueOf<Descriptor, Key>;
type SumValue<Field> = Field extends { readonly kind: 'decimal' | 'money' } ? DecimalString | null
  : Field extends { readonly kind: 'bigint' } ? Int64String | null : number | null;
type AverageValue<Field> = Field extends { readonly kind: 'decimal' | 'money' | 'integer' | 'bigint' } ? DecimalString | null : number | null;
type FieldOfKey<Descriptor, Key> = Key extends keyof FieldsOf<Descriptor> ? FieldsOf<Descriptor>[Key] : never;
type AggregateAliasOk<Alias extends string, Groups extends string, Measures> = string extends Alias ? never : IsUnion<Alias> extends true ? never : Alias extends Groups | keyof Measures | 'id' | '$meta' ? never : Alias;
/**
 * Builder for server-side aggregation passed to `aggregate`: optional `groupBy` keys plus named measures. It has no `where`; use FetchXML or SQL for a filtered aggregate.
 * At least one group key or measure is required (`AGGREGATE_EMPTY`); up to 16 group keys and 32 measures; aliases must be unique and must not collide with a group key, `id` or `$meta`.
 */
export interface AggregateBuilder<Descriptor, Groups extends string = never, Measures extends object = {}> {
  /** Phantom type-only marker carrying the group keys and measures; it does not exist at runtime. */
  readonly '~readState'?: readonly [Groups, Measures];
  /**
   * Adds a group key; the result has one row per distinct value. Datetime fields cannot be group keys.
   * @param field - Field to group by (string, boolean, integer, bigint, guid, choice or lookup).
   * @returns The builder with the group key added; the key keeps its source column's read type.
   */
  groupBy<Key extends GroupKey<Descriptor>>(field: Selector<Key>): AggregateBuilder<Descriptor, Groups | Key, Measures>;
  /**
   * Adds a sum measure. Sums of `decimal` and `money` stay exact as a `DecimalString`; `bigint` sums are an `Int64String`; others are a `number`. The value is `null` when there is nothing to sum.
   * @param field - Numeric field to sum.
   * @param alias - Name of the result property (a safe identifier of at most 128 characters).
   * @returns The builder with the measure added.
   */
  sum<Key extends NumericKey<Descriptor>, const Alias extends string>(field: Selector<Key>, alias: AggregateAliasOk<Alias, Groups, Measures>): AggregateBuilder<Descriptor, Groups, Measures & { readonly [Name in Alias]: SumValue<FieldOfKey<Descriptor, Key>> }>;
  /**
   * Adds an average measure. The result is a `DecimalString` for `decimal`, `money`, `integer` and `bigint` fields and a `number` for `double`; `null` when there is nothing to average.
   * @param field - Numeric field to average.
   * @param alias - Name of the result property.
   * @returns The builder with the measure added.
   */
  average<Key extends NumericKey<Descriptor>, const Alias extends string>(field: Selector<Key>, alias: AggregateAliasOk<Alias, Groups, Measures>): AggregateBuilder<Descriptor, Groups, Measures & { readonly [Name in Alias]: AverageValue<FieldOfKey<Descriptor, Key>> }>;
  /**
   * Adds a minimum measure; the result keeps the source column's read type, or `null`.
   * @param field - String, numeric or datetime field.
   * @param alias - Name of the result property.
   * @returns The builder with the measure added.
   */
  min<Key extends AggregateOrderedKey<Descriptor>, const Alias extends string>(field: Selector<Key>, alias: AggregateAliasOk<Alias, Groups, Measures>): AggregateBuilder<Descriptor, Groups, Measures & { readonly [Name in Alias]: ValueOf<Descriptor, Key> }>;
  /**
   * Adds a maximum measure; the result keeps the source column's read type, or `null`.
   * @param field - String, numeric or datetime field.
   * @param alias - Name of the result property.
   * @returns The builder with the measure added.
   */
  max<Key extends AggregateOrderedKey<Descriptor>, const Alias extends string>(field: Selector<Key>, alias: AggregateAliasOk<Alias, Groups, Measures>): AggregateBuilder<Descriptor, Groups, Measures & { readonly [Name in Alias]: ValueOf<Descriptor, Key> }>;
  /**
   * Adds a row-count measure counting every row in the group, as a `number`.
   * @param alias - Name of the result property.
   * @returns The builder with the measure added.
   */
  count<const Alias extends string>(alias: AggregateAliasOk<Alias, Groups, Measures>): AggregateBuilder<Descriptor, Groups, Measures & { readonly [Name in Alias]: number }>;
  /**
   * Adds a count of rows where the primary-key field is not null (any other field is rejected with `AGGREGATE_COUNT_FIELD_INVALID`), as a `number`.
   * @param primaryIdField - The entity's primary-key field name.
   * @param alias - Name of the result property.
   * @returns The builder with the measure added.
   */
  count<const Alias extends string>(primaryIdField: PrimaryIdOf<Descriptor>, alias: AggregateAliasOk<Alias, Groups, Measures>): AggregateBuilder<Descriptor, Groups, Measures & { readonly [Name in Alias]: number }>;
}
/**
 * Row type of an aggregate result: the group keys (each with its source column's read type) plus the named measures. Aggregate rows have no `id` and no `$meta`.
 */
export type AggregateRow<Descriptor, Groups extends string, Measures extends object> = Simplify<{ readonly [Key in Groups]: AggregateKeyValue<Descriptor, Key> } & Measures>;

/* ---------- entity handle ---------- */
/**
 * Options of an unconditional `get`: the shared execution options with `ifNoneMatch` excluded, because supplying it selects the discriminated conditional result.
 */
export type PlainReadOptions = ExecutionOptions & {
  /** Never supplied to an unconditional read: passing `ifNoneMatch` selects the conditional `get` overload and its discriminated result instead. */
  readonly ifNoneMatch?: never;
};
/**
 * Options of `iterate`. An explicit `maxPages` or `maxItems` ends the loop quietly at the bound (treat the result as a prefix); without them the default ceilings of 1000 pages and 1000000 items apply and crossing one throws `ITERATION_LIMIT_EXCEEDED`.
 */
export interface IterateOptions {
  /** Aborts the iteration with kind `cancelled` (code `REQUEST_ABORTED`) at the next row or page boundary; rows already yielded remain valid. It is also passed to each page request. */
  readonly signal?: AbortSignal;
  /** Maximum number of pages to fetch, a positive integer (`ITERATE_OPTIONS_INVALID` otherwise). Reaching it ends the loop without error. The default ceiling when unset is 1000 and it throws instead. */
  readonly maxPages?: number;
  /** Maximum number of rows to yield, a positive integer. Reaching it ends the loop without error and without fetching another page. The default ceiling when unset is 1000000 and it throws instead. */
  readonly maxItems?: number;
  /** Deadline in milliseconds for each page's HTTP attempt, as `ExecutionOptions.timeoutMs`: an integer from 1 to 600000, applied to the first page and to every later page. */
  readonly timeoutMs?: number;
  /** Maximum size in bytes of each page's response body, as `ExecutionOptions.maxResponseBytes`: an integer from 1 to 67108864. */
  readonly maxResponseBytes?: number;
  /** Retry policy of each page read, as `ExecutionOptions.retry`: `safe-read` (the default for reads) or `never`. Pages are reads, so `safe-read` is always a valid choice. */
  readonly retry?: 'safe-read' | 'never';
}
/** Options of `list`: the shared execution options plus an optional field selection. */
export interface ListOptions<Keys extends readonly unknown[]> extends ExecutionOptions {
  /** Fields to read, by key or generated descriptor; the row type follows a literal tuple. Without it only the primary name field is read. */
  readonly select?: Keys;
}
/**
 * Typed access to one entity from `client.entity(descriptor)`: reads (`list`, `query`, `aggregate`, `get`, `iterate`, `count`) and, through `EntityWrites`, writes and addressing.
 * Every read is validated before it is sent (kind `query`, outcome `not-submitted`) and is retried under the read policy unless `retry: 'never'`.
 */
export interface EntityHandle<Schema, Descriptor> extends EntityWrites<Descriptor, Schema> {
  /**
   * Reads the first page of rows with the default projection.
   * @param options - Per-call execution options.
   * @returns The first page; follow `hasNext` and `next()` for more.
   */
  list(options?: ExecutionOptions): Promise<Page<RowOf<Descriptor, DefaultShape<Descriptor>, {}>>>;
  /**
   * Reads the first page of rows with the selected fields.
   * @param options - Execution options plus the required `select` tuple.
   * @returns The first page, typed by the selection.
   */
  list<const Keys extends readonly Selector<ReadableKeys<Descriptor>>[]>(options: ListOptions<Keys> & { readonly select: Keys }): Promise<Page<RowOf<Descriptor, SelectionShape<Descriptor, Keys>, {}>>>;
  /**
   * Runs a typed query built by the callback.
   * @param build - Receives a `QueryBuilder` and returns the builder to execute.
   * @param options - Per-call execution options.
   * @returns The first page of rows.
   */
  query<Shape extends object, Expanded extends object>(build: (query: QueryBuilder<Schema, Descriptor>) => QueryBuilder<Schema, Descriptor, Shape, Expanded>, options?: ExecutionOptions): Promise<Page<RowOf<Descriptor, Shape, Expanded>>>;
  /**
   * Runs a reusable query created by `defineQuery`.
   * @param definition - A definition for this entity (`DEFINITION_ENTITY_MISMATCH` otherwise).
   * @param options - Per-call execution options.
   * @returns The first page of rows.
   */
  query<Shape extends object, Expanded extends object>(definition: QueryDefinition<NameOf<Descriptor>, Shape, Expanded>, options?: ExecutionOptions): Promise<Page<RowOf<Descriptor, Shape, Expanded>>>;
  /**
   * Computes server-side aggregates (counts, sums, averages, extremes), optionally grouped. Aggregate rows have no `id` or `$meta`; a grouped result may itself be paged, so check `hasNext`.
   * @param build - Receives an `AggregateBuilder` and returns it.
   * @param options - Per-call execution options (`formatted` has no effect).
   * @returns A page of aggregate rows.
   */
  aggregate<Groups extends string, Measures extends object>(build: (aggregate: AggregateBuilder<Descriptor>) => AggregateBuilder<Descriptor, Groups, Measures>, options?: ExecutionOptions): Promise<Page<AggregateRow<Descriptor, Groups, Measures>>>;
  /**
   * Conditional read of one record with the default projection: re-fetches only if the record changed since `ifNoneMatch`.
   * @param address - A `Guid` or an alternate-key address from `byKey`.
   * @param options - Must include `ifNoneMatch` and `formatted: false`.
   * @returns `found`, `not-modified` or `not-found`.
   * @throws A `query` error with code `CONDITIONAL_READ_CONFLICT` or `ETAG_INVALID` before anything is sent.
   * @example
   * ```ts
   * const result = await accounts.get(accountId, { ifNoneMatch: known, formatted: false });
   * if (result.kind === 'found') render(result.row); // 'not-modified': keep your copy
   * ```
   */
  get(address: EntityAddress<NameOf<Descriptor>>, options: ConditionalReadOptions & { readonly ifNoneMatch: Etag }): Promise<ConditionalGetResult<RowOf<Descriptor, DefaultShape<Descriptor>, {}>>>;
  /**
   * Reads one record with the default projection.
   * @param address - A `Guid` or an alternate-key address from `byKey`.
   * @param options - Per-call execution options (no `ifNoneMatch`).
   * @returns The row, or `null` when no such record exists: a GUID with no record (Dataverse error `0x80040217`), or an alternate-key address that matches no row (`0x80060891`). Other failures still throw, including a missing parent, a key that is not defined or is ambiguous, a duplicate match, and authorization or validation errors.
   */
  get(address: EntityAddress<NameOf<Descriptor>>, options?: PlainReadOptions): Promise<RowOf<Descriptor, DefaultShape<Descriptor>, {}> | null>;
  /**
   * Conditional read of one record with a projection. A conditional read cannot expand or select lookup columns.
   * @param address - A `Guid` or an alternate-key address.
   * @param build - Projection callback (`select`, `selectAll`, `expand`).
   * @param options - Must include `ifNoneMatch` and `formatted: false`.
   * @returns `found`, `not-modified` or `not-found`.
   */
  get<Shape extends object, Expanded extends object>(address: EntityAddress<NameOf<Descriptor>>, build: (query: RecordQueryBuilder<Schema, Descriptor, DefaultShape<Descriptor>, {}>) => RecordQueryBuilder<Schema, Descriptor, Shape, Expanded>, options: ConditionalReadOptions & { readonly ifNoneMatch: Etag }): Promise<ConditionalGetResult<RowOf<Descriptor, Shape, Expanded>>>;
  /**
   * Reads one record with a projection.
   * @param address - A `Guid` or an alternate-key address.
   * @param build - Projection callback (`select`, `selectAll`, `expand`).
   * @param options - Per-call execution options (no `ifNoneMatch`).
   * @returns The row, or `null` when no such record exists: a GUID with no record (`0x80040217`), or an alternate-key address that matches no row (`0x80060891`). Other failures still throw.
   */
  get<Shape extends object, Expanded extends object>(address: EntityAddress<NameOf<Descriptor>>, build: (query: RecordQueryBuilder<Schema, Descriptor, DefaultShape<Descriptor>, {}>) => RecordQueryBuilder<Schema, Descriptor, Shape, Expanded>, options?: PlainReadOptions): Promise<RowOf<Descriptor, Shape, Expanded> | null>;
  /**
   * Yields every row of a query across pages, fetching the next page only when the loop asks for it (no prefetch). Failures surface as rejections from the iterator, never as synchronous throws.
   * Bounded by `maxPages`/`maxItems`; stopping early with `break` stops fetching.
   * @param build - Receives a `QueryBuilder` and returns the builder to execute.
   * @param options - `signal`, `maxPages` and `maxItems`.
   * @returns An async iterable of rows.
   */
  iterate<Shape extends object, Expanded extends object>(build: (query: QueryBuilder<Schema, Descriptor>) => QueryBuilder<Schema, Descriptor, Shape, Expanded>, options?: IterateOptions): AsyncIterable<RowOf<Descriptor, Shape, Expanded>>;
  /**
   * Yields every row of a reusable query across pages; see the callback overload for the bounds.
   * @param definition - A definition created for this entity.
   * @param options - `signal`, `maxPages` and `maxItems`.
   * @returns An async iterable of rows.
   */
  iterate<Shape extends object, Expanded extends object>(definition: QueryDefinition<NameOf<Descriptor>, Shape, Expanded>, options?: IterateOptions): AsyncIterable<RowOf<Descriptor, Shape, Expanded>>;
  /**
   * Counts rows with a single request (a `top(1)` query that asks for the count). The result carries a `certainty` because Dataverse caps counts; a `capped` value is a lower bound.
   * @param where - Optional filter callback.
   * @param options - Per-call execution options.
   * @returns A `CountResult`.
   */
  count(where?: (filter: FilterBuilder<Schema, Descriptor>) => Predicate<NameOf<Descriptor>>, options?: ExecutionOptions): Promise<CountResult>;
}
