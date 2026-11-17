/** Historical Revision 3 mechanism probes; superseded public spelling and projection contracts are tested by revision4-freeze.ts. Do not implement from this file. */
import type { EntityRef, Guid } from './index.js';

export type SchemaEntityName<Schema> = Extract<keyof Schema, string>;

export interface SearchEntityResult<Entity extends string, Row> {
  readonly entity: Entity;
  readonly id: Guid<Entity>;
  readonly row: Readonly<Row>;
  readonly score?: number;
  readonly highlights?: Readonly<Record<string, readonly string[]>>;
}

export type SearchResult<Schema, Entity extends SchemaEntityName<Schema>> =
  Entity extends SchemaEntityName<Schema>
    ? SearchEntityResult<Entity, Schema[Entity]>
    : never;

export interface SearchQueryOptions<Schema, Entity extends SchemaEntityName<Schema>> {
  readonly text: string;
  readonly entities: readonly Entity[];
  readonly top?: number;
  readonly skip?: number;
  readonly count?: boolean;
}

export interface SearchPage<Schema, Entity extends SchemaEntityName<Schema>> {
  readonly items: readonly SearchResult<Schema, Entity>[];
  readonly count: number | -1;
}

export interface SearchClient<Schema> {
  query<const Entity extends SchemaEntityName<Schema>>(
    options: SearchQueryOptions<Schema, Entity>,
  ): Promise<SearchPage<Schema, Entity>>;
}

export interface SqlColumn<Value, Entity extends string, Field extends string> {
  readonly entity: Entity;
  readonly field: Field;
  readonly valueType?: Value;
}

export interface SqlAggregate<Value, Alias extends string> {
  readonly alias: Alias;
  readonly valueType?: Value;
}

export interface SqlProjection<Fields extends object> {
  readonly fields: Fields;
}

export type NumericColumn<Row> = {
  [Field in keyof Row]-?: NonNullable<Row[Field]> extends number ? Field : never;
}[keyof Row] & string;

export interface SqlQueryBuilder<Entity extends string, Row extends object, Projection extends object = {}, Joined extends object = {}> {
  column<Field extends Extract<keyof Row, string>>(
    field: Field,
  ): SqlColumn<Row[Field], Entity, Field>;
  columnFrom<Table extends Extract<keyof Joined, string>, Field extends Extract<keyof Joined[Table], string>>(
    table: Table,
    field: Field,
  ): SqlColumn<Joined[Table][Field], Table, Field>;
  select<Alias extends string, Value>(
    alias: Alias & (Alias extends keyof Projection ? never : Alias),
    column: SqlColumn<Value, Entity | Extract<keyof Joined, string>, string> | SqlAggregate<Value, Alias>,
  ): SqlQueryBuilder<Entity, Row, Projection & Record<Alias, Value>, Joined>;
  sum<Field extends NumericColumn<Row>, const Alias extends string>(
    field: Field,
    alias: Alias & (Alias extends keyof Projection ? never : Alias),
  ): SqlQueryBuilder<Entity, Row, Projection & Record<Alias, Row[Field]>, Joined>;
  where<Value>(column: SqlColumn<Value, Entity, string>, operator: '=' | '<>' | '>' | '>=' | '<' | '<=', value: Value): this;
  join<Target extends string, TargetRow extends object, Alias extends string>(
    relationship: SqlJoinDescriptor<Entity, Target>,
    target: SqlTableDescriptor<NoInfer<Target>, TargetRow>,
    alias: Alias & (Alias extends keyof Joined ? never : Alias),
  ): SqlQueryBuilder<Entity, Row, Projection, Joined & Record<Alias, TargetRow>>;
}

export interface SqlJoinDescriptor<Source extends string, Target extends string> {
  readonly source: Source;
  readonly target: Target;
  readonly sourceField: string;
  readonly targetField: string;
}

export interface SqlTableDescriptor<Entity extends string, Row extends object> {
  readonly entity: Entity;
  readonly fields: Row;
}

export interface SqlClient {
  query<Entity extends string, Row extends object, Projection extends object, Joined extends object = {}>(
    table: SqlTableDescriptor<Entity, Row>,
    build: (query: SqlQueryBuilder<Entity, Row>) => SqlQueryBuilder<Entity, Row, Projection, Joined>,
  ): Promise<readonly Projection[]>;
  raw<Result>(text: string, decode: (value: unknown) => Result): Promise<readonly Result[]>;
}

export interface SystemViewDescriptor<Entity extends string, Projection extends object> {
  readonly kind: 'system-view';
  readonly id: Guid<'savedquery'>;
  readonly entity: Entity;
  readonly projection: Projection;
}

export interface UserViewDescriptor<Entity extends string> {
  readonly kind: 'user-view';
  readonly id: Guid<'userquery'>;
  readonly entity: Entity;
  readonly projection: 'dynamic';
}

export type ExistingView<Entity extends string, Projection extends object> =
  | SystemViewDescriptor<Entity, Projection>
  | UserViewDescriptor<Entity>;

export type ViewRow<View> = View extends SystemViewDescriptor<string, infer Projection>
  ? Projection
  : View extends UserViewDescriptor<infer Entity>
    ? { readonly entity: Entity; readonly id: Guid<Entity>; readonly values: Readonly<Record<string, unknown>> }
    : never;

export type PartyRole = 'from' | 'to' | 'cc' | 'bcc' | 'regarding';
/** Role-specific party targets are supplied from generated activity/schema metadata. */
export type ActivityParty<Role extends PartyRole, AllowedTarget extends string> = Role extends PartyRole ? EntityRef<AllowedTarget> : never;

export type FileFieldNames<Fields> = {
  [Field in keyof Fields]-?: Fields[Field] extends { readonly kind: 'file' } ? Field : never;
}[keyof Fields] & string;

export type ImageFieldNames<Fields> = {
  [Field in keyof Fields]-?: Fields[Field] extends { readonly kind: 'image'; readonly canStoreFullImage: boolean } ? Field : never;
}[keyof Fields] & string;

export interface FileColumnClient {
  upload(input: unknown, options?: { readonly signal?: AbortSignal; readonly fileName?: string }): Promise<void>;
  download(options?: { readonly signal?: AbortSignal }): Promise<unknown>;
  delete(): Promise<void>;
}

export interface ImageColumnClient {
  upload(input: unknown, options?: { readonly signal?: AbortSignal }): Promise<void>;
  download(options: { readonly size: 'thumbnail'; readonly signal?: AbortSignal }): Promise<unknown>;
  download(options: { readonly size: 'full'; readonly signal?: AbortSignal }): Promise<unknown>;
  delete(): Promise<void>;
}

export interface RecordBinaryClient<Fields> {
  file<Field extends FileFieldNames<Fields>>(field: Field): FileColumnClient;
  image<Field extends ImageFieldNames<Fields>>(field: Field): ImageColumnClient;
}
