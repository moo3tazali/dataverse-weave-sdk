/**
 * Public read-only SQL types (doc 36 §8.2, §25). Sources carry their descriptor, caller alias and join optionality;
 * columns carry value, non-null proof, operand and kind, so predicates, aggregates and the result row infer exactly.
 * The phantom `~sql` members are REQUIRED in the declarations (no value ever has them at run time). This is hardening: an optional phantom member is the one way a structurally forged object could satisfy a column
 * shape under TypeScript's default optional-property semantics. The operand phantom is invariant: explicit unknown or wider holders cannot erase correlation. Its four generic parameters are unchanged; exact generic helpers, genuine union operands, nullable reads and branded categories remain supported. Previously unsafe explicit widening now fails to compile.
 */
import type { Guid, UnscopedGuid } from '../index.js';
import type {
  EntityDescriptorIn, ExecutionOptions, FilterOperandValue, NameOf, Page, PrimaryIdOf, Selector, TargetDescriptorOfRelationship, ValueOf,
} from '../read/types.js';
import type { FieldsOf, Flagged } from '../schema/types.js';

type ValidAlias<Alias extends string> = string extends Alias ? never : Alias;

export interface SqlSource<Descriptor, Alias extends string, Optional extends boolean> {
  readonly kind: 'sql-source';
  readonly '~sql': readonly [Descriptor, Alias, Optional];
}
/** `NonNull` is a proof: only a root or inner-joined primary id carries `true`. */
export interface SqlColumn<Value, NonNull extends boolean = boolean, Operand = never, Category extends string = string> {
  readonly kind: 'sql-column';
  readonly '~sql': readonly [Value, NonNull, (operand: Operand) => Operand, Category];
}
export interface SqlAggregate<Value> {
  readonly kind: 'sql-aggregate';
  readonly '~sql': Value;
}
/** Any column whatever its value, proof, operand or kind. The operand phantom is invariant, so this structural shape stands in for every `SqlColumn` without fixing one. */
export interface SqlAnyColumn { readonly kind: 'sql-column'; readonly '~sql': readonly [unknown, boolean, unknown, string] }
export type SqlExpression = SqlAnyColumn | SqlAggregate<unknown>;
export interface SqlPredicate { readonly kind: 'sql-predicate' }

/** Columns the SQL subset supports: readable fields except multi-select choices and managed properties. */
type SqlFieldKey<Descriptor> = {
  [Key in Extract<keyof FieldsOf<Descriptor>, string>]: FieldsOf<Descriptor>[Key] extends { readonly read: true; readonly kind: infer Kind } ? (Kind extends 'multichoice' | 'managedboolean' ? never : Key) : never;
}[Extract<keyof FieldsOf<Descriptor>, string>];
export type SqlColumnKey<Descriptor> = SqlFieldKey<Descriptor> | PrimaryIdOf<Descriptor>;
type KindOfKey<Descriptor, Key> = Key extends keyof FieldsOf<Descriptor> ? (FieldsOf<Descriptor>[Key] extends { readonly kind: infer Kind extends string } ? Kind : never) : 'guid';
type SqlValue<Descriptor, Key, Optional extends boolean> =
  Key extends PrimaryIdOf<Descriptor> ? Guid<NameOf<Descriptor>> | (Optional extends true ? null : never)
  : Key extends keyof FieldsOf<Descriptor>
    ? (FieldsOf<Descriptor>[Key] extends { readonly kind: 'lookup' } ? UnscopedGuid | null : ValueOf<Descriptor, Key>)
    : never;
type SqlOperand<Descriptor, Key> = Key extends PrimaryIdOf<Descriptor> ? Guid<NameOf<Descriptor>> | UnscopedGuid
  : Key extends keyof FieldsOf<Descriptor> ? FilterOperandValue<FieldsOf<Descriptor>[Key]> : never;
type NonNullProof<Descriptor, Key, Optional extends boolean> = Key extends PrimaryIdOf<Descriptor> ? (Optional extends true ? false : true) : false;

type OrderedKind = 'string' | 'integer' | 'double' | 'bigint' | 'decimal' | 'money' | 'datetime';
type NumericKind = 'integer' | 'double' | 'bigint' | 'decimal' | 'money';
type SumValue<Kind> = Kind extends 'decimal' | 'money' ? import('../index.js').DecimalString | null : Kind extends 'bigint' ? import('../index.js').Int64String | null : number | null;
type AverageValue<Kind> = Kind extends 'decimal' | 'money' | 'integer' | 'bigint' ? import('../index.js').DecimalString | null : number | null;
type RelationshipsOf<Descriptor> = Descriptor extends { readonly relationships: infer Relationships } ? Relationships : never;
/** A generated relationship descriptor of the source (many-to-many is rejected before any request). */
type JoinRelationship<Descriptor> = RelationshipsOf<Descriptor>[keyof RelationshipsOf<Descriptor>] & { readonly kind: 'many-to-one' | 'one-to-many' | 'many-to-many'; readonly target: { readonly logicalName: string } };

export type SqlRowOf<Selection> = { readonly [Alias in keyof Selection]: Selection[Alias] extends SqlColumn<infer Value, boolean, infer _Operand, string> ? Value : Selection[Alias] extends SqlAggregate<infer Value> ? Value : never };
export interface SqlOrderOptions { readonly direction?: 'asc' | 'desc' }

/** Entry point of the typed SQL builder: starts a source from a registered entity. */
export interface SqlBuilder<Schema, Row extends object = {}> {
  /** Phantom brand carrying the row type; it has no runtime value. */
  readonly '~sql': Row;
  /** Starts a source from a registered entity, read under the caller alias `as`. */
  from<Descriptor extends EntityDescriptorIn<Schema>, const Alias extends string>(entity: Descriptor, options: { readonly as: ValidAlias<Alias> }): SqlSource<Descriptor, Alias, false>;
  /** Joins a related table by an inner join; rows without a match are dropped. */
  innerJoin<Descriptor, SourceAlias extends string, Optional extends boolean, Relationship extends JoinRelationship<Descriptor>, const Alias extends string>(
    source: SqlSource<Descriptor, SourceAlias, Optional>, relationship: Relationship, options: { readonly as: ValidAlias<Alias> },
  ): SqlSource<TargetDescriptorOfRelationship<Schema, Relationship>, Alias, Optional>;
  /** Joins a related table by a left join; the joined columns become optional. */
  leftJoin<Descriptor, SourceAlias extends string, Optional extends boolean, Relationship extends JoinRelationship<Descriptor>, const Alias extends string>(
    source: SqlSource<Descriptor, SourceAlias, Optional>, relationship: Relationship, options: { readonly as: ValidAlias<Alias> },
  ): SqlSource<TargetDescriptorOfRelationship<Schema, Relationship>, Alias, true>;
  /** Selects one readable column or the primary id of a source as a typed column. */
  column<Descriptor, SourceAlias extends string, Optional extends boolean, Key extends SqlColumnKey<Descriptor>>(
    source: SqlSource<Descriptor, SourceAlias, Optional>, field: Selector<Key>,
  ): SqlColumn<SqlValue<Descriptor, Key, Optional>, NonNullProof<Descriptor, Key, Optional>, SqlOperand<Descriptor, Key>, KindOfKey<Descriptor, Key>>;

  /** Counts all rows. */
  count(): SqlAggregate<number>;
  /** Counts the rows where the column is not null. */
  count<Operand>(column: SqlColumn<unknown, true, Operand, string>): SqlAggregate<number>;
  /** Sums a numeric column. */
  sum<Value, Operand, Kind extends NumericKind>(column: SqlColumn<Value, boolean, Operand, Kind>): SqlAggregate<SumValue<Kind>>;
  /** Averages a numeric column. */
  average<Value, Operand, Kind extends NumericKind>(column: SqlColumn<Value, boolean, Operand, Kind>): SqlAggregate<AverageValue<Kind>>;
  /** Takes the minimum of an ordered column. */
  min<Value, Operand, Kind extends OrderedKind>(column: SqlColumn<Value, boolean, Operand, Kind>): SqlAggregate<Value | null>;
  /** Takes the maximum of an ordered column. */
  max<Value, Operand, Kind extends OrderedKind>(column: SqlColumn<Value, boolean, Operand, Kind>): SqlAggregate<Value | null>;

  /** Compares a column for equality with a value. */
  eq<Operand>(column: SqlColumn<unknown, boolean, Operand, string>, value: NoInfer<Operand>): SqlPredicate;
  /** Compares a column for inequality with a value. */
  ne<Operand>(column: SqlColumn<unknown, boolean, Operand, string>, value: NoInfer<Operand>): SqlPredicate;
  /** Tests a column is greater than a value. */
  gt<Operand, Kind extends OrderedKind>(column: SqlColumn<unknown, boolean, Operand, Kind>, value: NoInfer<Operand>): SqlPredicate;
  /** Tests a column is greater than or equal to a value. */
  ge<Operand, Kind extends OrderedKind>(column: SqlColumn<unknown, boolean, Operand, Kind>, value: NoInfer<Operand>): SqlPredicate;
  /** Tests a column is less than a value. */
  lt<Operand, Kind extends OrderedKind>(column: SqlColumn<unknown, boolean, Operand, Kind>, value: NoInfer<Operand>): SqlPredicate;
  /** Tests a column is less than or equal to a value. */
  le<Operand, Kind extends OrderedKind>(column: SqlColumn<unknown, boolean, Operand, Kind>, value: NoInfer<Operand>): SqlPredicate;
  /** Matches a text column against a LIKE pattern. */
  like(column: SqlColumn<unknown, boolean, string, 'string' | 'memo'>, pattern: string): SqlPredicate;
  /** Tests a column is one of the listed values. */
  in<Operand>(column: SqlColumn<unknown, boolean, Operand, string>, values: readonly [NoInfer<Operand>, ...NoInfer<Operand>[]]): SqlPredicate;
  /** Tests a column is none of the listed values. */
  notIn<Operand>(column: SqlColumn<unknown, boolean, Operand, string>, values: readonly [NoInfer<Operand>, ...NoInfer<Operand>[]]): SqlPredicate;
  /** Tests a column lies between two values, inclusive. */
  between<Operand, Kind extends OrderedKind>(column: SqlColumn<unknown, boolean, Operand, Kind>, low: NoInfer<Operand>, high: NoInfer<Operand>): SqlPredicate;
  /** Tests a column is null. */
  isNull(column: SqlAnyColumn): SqlPredicate;
  /** Tests a column is not null. */
  isNotNull(column: SqlAnyColumn): SqlPredicate;
  /** Combines predicates with logical AND. */
  and(...predicates: readonly [SqlPredicate, ...SqlPredicate[]]): SqlPredicate;
  /** Combines predicates with logical OR. */
  or(...predicates: readonly [SqlPredicate, ...SqlPredicate[]]): SqlPredicate;
  /** Negates a predicate. */
  not(predicate: SqlPredicate): SqlPredicate;

  /** Adds a predicate to the query. */
  where(predicate: SqlPredicate): SqlBuilder<Schema, Row>;
  /** Chooses the output columns by alias; the result row is typed by the selection. */
  select<const Selection extends Readonly<Record<string, SqlExpression>>>(selection: Selection): SqlBuilder<Schema, SqlRowOf<Selection>>;
  /** Groups the rows by the listed columns. */
  groupBy(...columns: readonly [SqlAnyColumn, ...SqlAnyColumn[]]): SqlBuilder<Schema, Row>;
  /** Removes duplicate rows from the result. */
  distinct(): SqlBuilder<Schema, Row>;
  /** Orders the result by a selected alias. */
  orderBy(alias: Extract<keyof Row, string>, options?: SqlOrderOptions): SqlBuilder<Schema, Row>;
}
/** The callback result is any builder; its row type is read from the phantom brand so inference stays cheap. */
export type SqlBuilderLike = { readonly '~sql': object };
/** The row type of a builder, read from its phantom brand. */
export type SqlBuilderRow<Builder> = Builder extends { readonly '~sql': infer Row } ? Row : never;

/** Options for a typed SQL query. */
export interface SqlQueryOptions extends ExecutionOptions {
  /** Number of rows requested per page. */
  readonly pageSize?: number;
}
/** Options for the raw SQL escape hatch: the root entity and a row decoder. */
export interface SqlRawOptions<Schema, Decoded> extends SqlQueryOptions {
  /** The root entity: selects the Web API entity-set endpoint without guessing from SQL text. */
  readonly entity: EntityDescriptorIn<Schema>;
  /** Maps each returned raw row to the caller's decoded type. */
  readonly decode: (row: Readonly<Record<string, unknown>>) => Decoded;
}
/** The lazy `client.sql` module: a typed Dataverse SQL `query` built from source handles, and a `raw` escape hatch that returns the decoded text result. */
export interface SqlModule<Schema> {
  /** Runs the typed SQL built by `build` and resolves one page of rows typed by the selection. */
  query<Builder extends SqlBuilderLike>(build: (query: SqlBuilder<Schema>) => Builder, options?: SqlQueryOptions): Promise<Page<SqlBuilderRow<Builder>>>;
  /** Runs SQL text against the entity set of `options.entity` and maps each returned row with `options.decode`. */
  raw<Decoded>(text: string, options: SqlRawOptions<Schema, Decoded>): Promise<Page<Decoded>>;
}
export type { Flagged };
