/**
 * Record relationship types (planning/36 section 7). Cardinality selects the handle: a many-to-one navigation is single-valued
 * (`get` / `set`), a one-to-many or many-to-many navigation is a collection (`query` / `associate` / `disassociate`). The target entity
 * comes from the generated relationship descriptor, never from the caller; no method that is invalid for the cardinality exists.
 * Type-level only: importing these adds nothing to a bundle.
 */
import type { EntityRef, Guid, NoDuplicateDetectionOptions } from '../index.js';
import type { DefaultShape, DescriptorOf, NameOf, PlainReadOptions, QueryBuilder, RecordQueryBuilder, RowOf, ExecutionOptions, Page, TargetDescriptorOfRelationship } from '../read/types.js';
import type { FieldsOf, RelationshipDescriptor } from '../schema/types.js';
import type { MutationOptions } from '../write/types.js';

/**
 * Options of relationship writes (`set`, `associate`, `disassociate`): the execution options (`signal`, `timeoutMs`, `maxResponseBytes`) and `replay`. Writes never use the safe-read profile, take no version condition and no duplicate-detection option.
 * Every relationship write is a single `$ref` request and is never repeated unless `replay: 'caller-asserted-idempotent'` is passed; a lost response leaves the outcome `unknown`, and then the link may exist.
 */
export type RelationshipWriteOptions = Omit<MutationOptions, 'ifMatch'> & NoDuplicateDetectionOptions & {
  /** Not accepted: relationship writes carry no version condition. */
  readonly ifMatch?: never;
};

/**
 * Receipt of a relationship write. It confirms only the observed success response: the parent, the generated relationship descriptor you used, and the target when one was involved.
 */
export interface RelationshipReceipt<Parent extends string, Target extends string, Rel extends RelationshipDescriptor<string> = RelationshipDescriptor<Target>> {
  /** Which write ran: `'set'` (single-valued link set or cleared), `'associated'` or `'disassociated'`. */
  readonly kind: 'set' | 'associated' | 'disassociated';
  /** Reference to the record that owns the relationship. */
  readonly parent: EntityRef<Parent>;
  /** The generated relationship descriptor the write used. */
  readonly relationship: Rel;
  /** Reference to the linked (or unlinked) record. Omitted only for a single-valued clear (`set(null)`). */
  readonly target?: EntityRef<Target>;
  /** HTTP status of the success response (204 or 200). */
  readonly status: number;
}

type TargetNameOfRel<Rel> = Rel extends { readonly target: { readonly logicalName: infer Target extends string } } ? Target : never;
/** `set(null)` exists only for an ordinary single-target lookup the metadata certifies as clearable (planning/43 section 6). */
type NullIfClearable<Descriptor, Rel> = Rel extends { readonly kind: 'many-to-one'; readonly referencingAttribute: infer Attribute extends string }
  ? (Attribute extends keyof FieldsOf<Descriptor> ? (FieldsOf<Descriptor>[Attribute] extends { readonly clearable: true; readonly lookup: { readonly kind: 'single' } } ? null : never) : never)
  : never;

/**
 * Identity members shared by both relationship handle kinds: which record and which navigation property the handle is bound to.
 */
export interface RelationshipIdentity<Descriptor, Cardinality extends 'single' | 'collection'> {
  /** Discriminant identifying a relationship handle. */
  readonly kind: 'relationship';
  /** `'single'` for a many-to-one navigation, `'collection'` for one-to-many and many-to-many. It decides which methods exist. */
  readonly cardinality: Cardinality;
  /** Logical name of the parent entity. */
  readonly entity: NameOf<Descriptor>;
  /** Identifier of the parent record, lower-cased. */
  readonly id: Guid<NameOf<Descriptor>>;
  /** The generated Web API navigation property. */
  readonly navigation: string;
}

/**
 * Handle for a single-valued (many-to-one) relationship of one record: `get` reads the related row and `set` links or clears it. The target entity comes from the generated descriptor, never from the caller.
 */
export interface SingleRelationshipHandle<Schema, Descriptor, Rel extends RelationshipDescriptor<string>> extends RelationshipIdentity<Descriptor, 'single'> {
  /**
   * Reads the related row with the default projection.
   * @param options - Per-call execution options (no `ifNoneMatch`).
   * @returns The related row, or `null` when the navigation is empty. A missing parent record is an error (404), not `null`.
   * @throws A `query` error with code `RELATIONSHIP_TARGET_UNREGISTERED` when the target entity is not in the registered schema.
   */
  get(options?: PlainReadOptions): Promise<RowOf<TargetDescriptorOfRelationship<Schema, Rel>, DefaultShape<TargetDescriptorOfRelationship<Schema, Rel>>, {}> | null>;
  /**
   * Reads the related row with a projection.
   * @param build - Projection callback (`select`, `selectAll`, `expand`).
   * @param options - Per-call execution options (no `ifNoneMatch`).
   * @returns The related row, or `null` when the navigation is empty.
   */
  get<Shape extends object, Expanded extends object>(
    build: (query: RecordQueryBuilder<Schema, TargetDescriptorOfRelationship<Schema, Rel>, DefaultShape<TargetDescriptorOfRelationship<Schema, Rel>>, {}>) => RecordQueryBuilder<Schema, TargetDescriptorOfRelationship<Schema, Rel>, Shape, Expanded>,
    options?: PlainReadOptions,
  ): Promise<RowOf<TargetDescriptorOfRelationship<Schema, Rel>, Shape, Expanded> | null>;
  /**
   * Links the record to a target (HTTP `PUT` of a `$ref`), or clears the link with `null`. `null` exists only for an ordinary single-target lookup the metadata certifies as clearable; owner, customer and other polymorphic lookups cannot be cleared this way.
   * @param target - `ref(target, id)` of exactly the entity the relationship targets, or `null` to clear.
   * @param options - `signal`, `timeoutMs`, `maxResponseBytes` and `replay`.
   * @returns A `RelationshipReceipt` (`kind: 'set'`; `target` omitted when clearing).
   * @throws A `query` error with code `RELATIONSHIP_TARGET_INVALID` (not a `ref`), `RELATIONSHIP_TARGET_MISMATCH` (other entity) or `RELATIONSHIP_CLEAR_UNSUPPORTED` before anything is sent.
   */
  set(target: EntityRef<TargetNameOfRel<Rel>> | NullIfClearable<Descriptor, Rel>, options?: RelationshipWriteOptions): Promise<RelationshipReceipt<NameOf<Descriptor>, TargetNameOfRel<Rel>, Rel>>;
}

/**
 * Handle for a collection relationship (one-to-many or many-to-many) of one record: `query` reads related rows, `associate` and `disassociate` add and remove links. Unlinking always targets the `$ref`, so it never deletes the related row.
 */
export interface CollectionRelationshipHandle<Schema, Descriptor, Rel extends RelationshipDescriptor<string>> extends RelationshipIdentity<Descriptor, 'collection'> {
  /**
   * Runs the typed query builder over the related entity, scoped to this record's navigation. The page may hold only the first part of the collection, so check `hasNext`; continuations may only target this record's navigation resource.
   * @param build - Receives a `QueryBuilder` over the related entity and returns the builder to execute.
   * @param options - Per-call execution options.
   * @returns The first page of related rows.
   * @throws A `query` error with code `RELATIONSHIP_TARGET_UNREGISTERED` when the target entity is not in the registered schema.
   */
  query<Shape extends object, Expanded extends object>(
    build: (query: QueryBuilder<Schema, TargetDescriptorOfRelationship<Schema, Rel>>) => QueryBuilder<Schema, TargetDescriptorOfRelationship<Schema, Rel>, Shape, Expanded>,
    options?: ExecutionOptions,
  ): Promise<Page<RowOf<TargetDescriptorOfRelationship<Schema, Rel>, Shape, Expanded>>>;
  /**
   * Adds a link to a target record (HTTP `POST` of a `$ref`). Sent once; never repeated unless `replay` is asserted.
   * @param target - `ref(target, id)` of exactly the entity the relationship targets.
   * @param options - `signal`, `timeoutMs`, `maxResponseBytes` and `replay`.
   * @returns A `RelationshipReceipt` (`kind: 'associated'`).
   * @throws A `query` error with code `RELATIONSHIP_TARGET_INVALID` or `RELATIONSHIP_TARGET_MISMATCH` before anything is sent.
   */
  associate(target: EntityRef<TargetNameOfRel<Rel>>, options?: RelationshipWriteOptions): Promise<RelationshipReceipt<NameOf<Descriptor>, TargetNameOfRel<Rel>, Rel>>;
  /**
   * Removes the link to a target record (HTTP `DELETE` of its `$ref`); the related record itself is not deleted.
   * @param target - `ref(target, id)` of the linked record.
   * @param options - `signal`, `timeoutMs`, `maxResponseBytes` and `replay`.
   * @returns A `RelationshipReceipt` (`kind: 'disassociated'`).
   * @throws A `query` error with code `RELATIONSHIP_TARGET_INVALID` or `RELATIONSHIP_TARGET_MISMATCH` before anything is sent.
   */
  disassociate(target: EntityRef<TargetNameOfRel<Rel>>, options?: RelationshipWriteOptions): Promise<RelationshipReceipt<NameOf<Descriptor>, TargetNameOfRel<Rel>, Rel>>;
}

/**
 * Picks the handle type for a relationship by cardinality: a many-to-one relationship gives a `SingleRelationshipHandle`, any other a `CollectionRelationshipHandle`. Type-level helper met as the return type of `record.relationship(...)`.
 */
export type RelationshipHandleOf<Schema, Descriptor, Rel> = Rel extends RelationshipDescriptor<string>
  ? Rel extends { readonly kind: 'many-to-one' } ? SingleRelationshipHandle<Schema, Descriptor, Rel> : CollectionRelationshipHandle<Schema, Descriptor, Rel>
  : never;
export type { DescriptorOf };
