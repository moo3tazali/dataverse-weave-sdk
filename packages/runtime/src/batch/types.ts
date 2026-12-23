/**
 * Public batch types (planning/11, 36 sections 10 and 27). Type-level only. They live apart from the root declaration graph: only
 * `dataverse-weave/batch` consumers instantiate them, so an ordinary entity handle never carries the batch type graph.
 */
import type { ErrorKind, Guid } from '../index.js';
import type { DefaultShape, DescriptorOf, EntitiesOf, NameOf, ExecutionOptions, RegisteredDescriptor } from '../read/types.js';
import type { RelationshipReceipt } from '../relationships/types.js';
import type { CreateInput, FieldsOf, RelationshipDescriptor, UpdateInput, WritableLookupTargets, AnyEntityDescriptorShape } from '../schema/types.js';
import type { CreateId, CreateReceipt, DeleteReceipt, ExactKeys, ReturnProjection, UpdateReceipt } from '../write/types.js';
import type { DuplicateDetectionOptions, NoDuplicateDetectionOptions, Etag } from '../index.js';

/* ---------- report ---------- */
/**
 * Overall verdict of a {@link BatchReport}.
 * `success`: every operation succeeded and every changeset committed. `known-failure`: Dataverse answered authoritatively and at least one
 * operation failed, was rolled back or was not executed, with nothing left unproven. `unknown`: at least one operation or changeset is not
 * proven either way, so it may have been applied; reconcile instead of rerunning.
 */
export type BatchOutcome = 'success' | 'known-failure' | 'unknown';
/**
 * What is proven about one operation of a batch. This per-operation vocabulary is deliberately distinct from the batch-level {@link BatchOutcome}: the batch verdict aggregates many operations and names no single operation's state.
 * `succeeded`: the embedded response was 2xx. `failed`: Dataverse answered this operation with a definite non-2xx status (a 502 or 504 gateway answer to a write is `unknown` instead, because it cannot prove the server did not run it). `rolled-back`: the operation
 * belongs to a changeset that failed as a whole, so none of its effects persisted. `not-executed`: it provably never ran (it follows an
 * authoritative stop, or the whole request was rejected before processing). `unknown`: nothing proves what happened, so it may have run.
 */
export type OperationOutcome = 'succeeded' | 'failed' | 'rolled-back' | 'not-executed' | 'unknown';
/**
 * What is proven about one changeset (group): `committed` (every member succeeded), `rolled-back` (Dataverse reported the whole group failed, or it
 * never ran after an authoritative stop) or `unknown` (the response did not settle it; the group may have committed).
 */
export type GroupOutcome = 'committed' | 'rolled-back' | 'unknown';
/**
 * The staged request type of an operation. `get` exists only at top level of a plan, because Dataverse forbids a GET inside a changeset;
 * `associate` and `disassociate` apply to collection relationships.
 */
export type OperationKind = 'create' | 'update' | 'delete' | 'get' | 'associate' | 'disassociate';

/** Sanitized evidence only: an SDK code and the platform status/code. Never a message, body, URL or identifier. */
export interface SafeOperationError {
  /**
   * SDK error classification of the embedded response, for example `http`, `concurrency` (HTTP 412) or `throttled` (HTTP 429).
   */
  readonly kind: ErrorKind;
  /** Stable SDK error code of the failure, for example `PRECONDITION_FAILED` or `HTTP_REJECTED`. */
  readonly code: string;
  /** HTTP status of the embedded response. */
  readonly status?: number;
  /** Dataverse error code from the response body (for example `0x80040217`); absent when the body carried none. */
  readonly odataCode?: string;
}
/**
 * Receipt carried by a succeeded write or relationship operation of a report. These are the receipts the ordinary create, update, delete,
 * associate and disassociate calls return, with the same fields and meaning.
 */
export type BatchReceipt = CreateReceipt<string> | UpdateReceipt<string> | DeleteReceipt<string> | RelationshipReceipt<string, string, RelationshipDescriptor<string>>;

interface OperationBase<Entity extends string> {
  /** One-based flattened staging ordinal as a decimal string. Unique within a report; not a server idempotency key. */
  readonly operationId: string;
  /** Zero-based position in plan order; present for every planned operation, including not-executed and unknown ones. */
  readonly index: number;
  /**
   * Id of the changeset the operation belongs to (`'group-1'`, `'group-2'`, ... in plan order); absent for a top-level request.
   */
  readonly groupId?: string;
  /**
   * What was staged: the operation kind and the logical name of its entity (the parent entity for `associate` and `disassociate`). It holds no identifiers,
   * URLs or field values.
   */
  readonly request: { readonly kind: OperationKind; readonly entity: Entity };
}
/**
 * The report entry of one planned operation, discriminated by `outcome`. The variants are: a succeeded operation with a decoded `receipt` (write)
 * or `data` (read), a succeeded operation whose result could not be decoded (`resultStatus: 'unavailable'`, which is never reclassified as
 * failed), `failed`, `rolled-back`, `not-executed` and `unknown`. Check `outcome` before reading variant fields.
 * @example
 * ```ts
 * for (const operation of report.operations) {
 *   if (operation.outcome === 'succeeded' && operation.resultStatus === 'decoded' && 'receipt' in operation) {
 *     console.log(operation.operationId, operation.receipt.kind);
 *   } else if (operation.outcome === 'unknown') {
 *     // It may have been applied: reconcile with your own business keys.
 *   }
 * }
 * ```
 */
export type OperationResult<Entity extends string = string> =
  | (OperationBase<Entity> & {
      /** `succeeded`: the embedded response was 2xx. */
      readonly outcome: 'succeeded';
      /** `decoded`: the response was mapped to a receipt or read result. */
      readonly resultStatus: 'decoded';
      /** HTTP status of the embedded response (for example 200, 201 or 204). */
      readonly status: number;
      /** The same receipt the ordinary write call returns. A created record's id appears only here. */
      readonly receipt: BatchReceipt;
    })
  | (OperationBase<Entity> & {
      /** `succeeded`: the embedded response was 2xx. */
      readonly outcome: 'succeeded';
      /** `decoded`: the response was mapped to a receipt or read result. */
      readonly resultStatus: 'decoded';
      /** HTTP status of the embedded response (for example 200, 201 or 204). */
      readonly status: number;
      /** Result of a staged `get`: the mapped row, or `null` when the record does not exist (status 404, as for an ordinary read). */
      readonly data: unknown;
    })
  | (OperationBase<Entity> & {
      /** `succeeded`: the embedded response was 2xx. */
      readonly outcome: 'succeeded';
      /** `unavailable`: the operation succeeded (a write committed) but the SDK could not map its result; it stays a success. */
      readonly resultStatus: 'unavailable';
      /** HTTP status of the embedded response (for example 200, 201 or 204). */
      readonly status: number;
      /** SDK code of the mapping problem (for example `RESPONSE_JSON_INVALID`). */
      readonly errorCode: string;
    })
  | (OperationBase<Entity> & {
      /** `failed`: Dataverse answered this operation with a non-2xx status. */
      readonly outcome: 'failed';
      /** HTTP status of the failing embedded response. */
      readonly status?: number;
      /** Sanitized evidence of the failure. */
      readonly error: SafeOperationError;
    })
  | (OperationBase<Entity> & {
      /** `rolled-back`: a changeset sibling failed, so none of this group's effects persisted. */
      readonly outcome: 'rolled-back';
      /** The failure that rolled the group back (the same evidence as the failed sibling). */
      readonly cause?: SafeOperationError;
    })
  | (OperationBase<Entity> & {
      /** `not-executed`: the operation provably never ran (it follows an authoritative stop, or the request was rejected before processing). */
      readonly outcome: 'not-executed';
    })
  | (OperationBase<Entity> & {
      /** `unknown`: nothing proves what happened; the operation may have been applied. */
      readonly outcome: 'unknown';
    });
/** The outcome of one changeset in a report. */
export interface GroupResult {
  /** Changeset id, `'group-1'`, `'group-2'`, ... in plan order; matches `groupId` on the operations of that changeset. */
  readonly groupId: string;
  /** Whether the changeset committed, rolled back or is unproven. */
  readonly outcome: GroupOutcome;
}
/**
 * The evidence of one batch run. It is returned when Dataverse answered in a way the SDK can attribute to individual operations; otherwise the
 * call throws a `batch` error that may carry a partial report (see `getBatchReport`). An outer HTTP 200 never proves that inner operations succeeded. The report can hold
 * record identifiers and read data, so keep it out of logs.
 */
export interface BatchReport<Schema = unknown> {
  /** Overall verdict: `success`, `known-failure` or `unknown`. Only `success` means every operation succeeded. */
  readonly outcome: BatchOutcome;
  /**
   * One entry per planned operation in plan order (`index` is its position); never omits an operation, even a not-executed or unknown one.
   */
  readonly operations: readonly OperationResult<Extract<keyof EntitiesOf<Schema>, string> | string>[];
  /** One entry per changeset in plan order; empty when the plan has no changeset. */
  readonly groups: readonly GroupResult[];
}

/* ---------- staging handles ---------- */
/** Result of staging a create. It is not a Guid, a row or a promise; its only use is `tx.ref(handle)`. */
export interface CreateHandle<Entity extends string, Scope> {
  /** Discriminant of a create handle. */
  readonly kind: 'create-handle';
  /** Logical name of the entity the staged create targets. */
  readonly entity: Entity;
  /** Type-only brand scoping the handle to one changeset; it does not exist at runtime. */
  readonly __scope: (scope: Scope) => Scope;
}
/**
 * A reference to an earlier create of the same changeset, returned by `tx.ref(handle)`. It is not a Guid or an EntityRef. Inside that changeset it is accepted
 * as a lookup value, as the target of `update`, as the parent or (for `associate`) the target of a relationship operation, and nowhere else.
 */
export interface StagedRef<Entity extends string, Scope> {
  /** Discriminant of a staged reference. */
  readonly kind: 'staged-ref';
  /**
   * Logical name of the entity of the earlier create; it must match the update descriptor or be a permitted target of the lookup that receives the reference.
   */
  readonly entity: Entity;
  /** Type-only brand scoping the reference to one changeset; it does not exist at runtime. */
  readonly __scope: (scope: Scope) => Scope;
}
/** Opaque result of staging any other operation. */
export interface OperationHandle {
  /** Discriminant of an operation handle. */
  readonly kind: 'operation-handle';
  /** Type-only brand that keeps the handle opaque; it does not exist at runtime. */
  readonly __operation: true;
}

/* ---------- options ---------- */
/**
 * Options of a staged create: `duplicateDetection: 'prevent'` asks Dataverse to run duplicate detection (a match fails the operation with code `DUPLICATE_DETECTED`).
 * There is no `ifMatch`, because a new record has no version to check. A staged `create` also takes `id`, typed to its entity: it is validated when staged
 * (`ADDRESS_INVALID`), the response must identify that record (`MUTATION_IDENTITY_INVALID`), and later operations of the changeset may still reference the create with `ref`.
 */
export interface BatchCreateOptions extends DuplicateDetectionOptions {
  /** Never accepted on create. */
  readonly ifMatch?: never;
}
/**
 * Options of a staged update: `ifMatch` for a version check and `duplicateDetection: 'prevent'`. Duplicate detection applies to updates by Guid only; batches accept
 * no alternate-key addresses.
 */
export interface BatchUpdateOptions extends DuplicateDetectionOptions {
  /**
   * Server ETag the record must still have (for example `requireEtag(row)`); a changed record fails the operation with kind `concurrency` (HTTP 412).
   * Without it the SDK sends `If-Match: *`, which only prevents creating a missing record. `*` and `null` are rejected (`ETAG_INVALID`).
   */
  readonly ifMatch?: Etag;
}
/** Options of a staged delete: only `ifMatch`; duplicate detection does not apply to deletes. */
export interface BatchDeleteOptions extends NoDuplicateDetectionOptions {
  /**
   * Server ETag the record must still have; a changed record fails the operation with kind `concurrency` (HTTP 412).
   * Without it the delete is unconditional. `*` and `null` are rejected (`ETAG_INVALID`).
   */
  readonly ifMatch?: Etag;
}
/**
 * Execution options of `atomic`: `signal`, `timeoutMs` and `maxResponseBytes`. They govern the single outer `$batch` request, not each operation.
 * `timeoutMs` is an integer from 1 to 600,000 (client default 30,000 ms); `maxResponseBytes` is 1 byte to 64 MiB (client default 16 MiB) and also bounds parsing of the multipart response.
 * `formatted` and `retry` are rejected (`BATCH_OPTION_INVALID`): a batch is never retried or replayed.
 */
export type BatchExecutionOptions = Pick<ExecutionOptions, 'signal' | 'timeoutMs' | 'maxResponseBytes'>;
/** Execution options of `execute`: the {@link BatchExecutionOptions} options plus `continueOnError`. */
export interface PlanExecutionOptions extends BatchExecutionOptions {
  /**
   * Default `false`: the first failing top-level request stops processing and later requests are reported `not-executed`. `true` sends
   * `Prefer: odata.continue-on-error` so later requests still run. It never weakens a changeset, which stays all-or-nothing.
   */
  readonly continueOnError?: boolean;
}

/* ---------- payload shapes ---------- */
type StagedFor<Field, Scope> = Field extends { readonly kind: 'lookup'; readonly lookup: infer Header } ? StagedRef<WritableLookupTargets<Header>, Scope> : never;
/** Lookup fields additionally accept a staged reference of a permitted target; every other value is the ordinary write value. */
type WithStaged<Descriptor, Base, Scope> = { readonly [Key in keyof Base]: Base[Key] | (Key extends keyof FieldsOf<Descriptor> ? StagedFor<FieldsOf<Descriptor>[Key], Scope> : never) };
type CreateOf<Descriptor> = Descriptor extends AnyEntityDescriptorShape ? CreateInput<Descriptor> : never;
type UpdateOf<Descriptor> = Descriptor extends AnyEntityDescriptorShape ? UpdateInput<Descriptor> : never;
type RelationshipsOf<Descriptor> = Descriptor extends { readonly relationships: infer Relationships } ? Relationships : never;
/** A collection (one-to-many or many-to-many) relationship of the descriptor; a single-valued navigation is staged as a lookup field instead. */
type CollectionRelationshipOf<Descriptor> = { [Key in keyof RelationshipsOf<Descriptor>]: RelationshipsOf<Descriptor>[Key] extends { readonly kind: 'many-to-one' } ? never : RelationshipsOf<Descriptor>[Key] }[keyof RelationshipsOf<Descriptor>];
type TargetNameOfRel<Rel> = Rel extends { readonly target: { readonly logicalName: infer Target extends string } } ? Target : never;
type EntityRefOf<Entity extends string> = { readonly entity: Entity; readonly id: Guid<Entity> };
/** A relationship endpoint: a record by its `ref(entity, id)`, or an earlier create of the same changeset by `tx.ref(handle)`. */
type EndpointOf<Entity extends string, Scope> = EntityRefOf<Entity> | StagedRef<Entity, Scope>;
type NameKeys<Schema> = Extract<keyof EntitiesOf<Schema>, string>;

/** The staging surface of one changeset. There is no `get` (Dataverse forbids a GET inside a changeset) and no nested changeset or batch. */
export interface ChangesetBuilder<Schema, Scope> {
  /**
   * Stages a create and returns a handle (not a Guid, row or promise); pass it to `ref` to point a later lookup or `update` of this same changeset at the new record.
   * A lookup field also accepts a staged reference (sent as a Content-ID reference that Dataverse resolves inside the changeset). The new Guid exists only in the
   * receipt of a committed changeset's report. Validation happens at staging, so invalid input throws from this call (`kind: 'query'` or `batch`, `outcome: 'not-submitted'`) rather than when the batch runs.
   * @param descriptor - Generated descriptor of a schema entity (`ENTITY_UNKNOWN`, `ENTITY_DESCRIPTOR_MISMATCH` otherwise).
   * @param input - Field values; keys the entity does not allow are rejected.
   * @param options - `duplicateDetection: 'prevent'`.
   * @returns A handle usable only with `ref` of this changeset.
   * @throws `BATCH_BUILDER_CLOSED` after the callback returned, `BATCH_TOO_MANY_OPERATIONS` beyond 1,000 operations, `BATCH_REF_FOREIGN` or `BATCH_REF_FORWARD` for a bad staged reference.
   */
  create<Descriptor extends AnyEntityDescriptorShape, Input extends WithStaged<Descriptor, CreateOf<Descriptor>, Scope>>(descriptor: Descriptor & RegisteredDescriptor<Schema, Descriptor>, input: Input & ExactKeys<Input, WithStaged<Descriptor, CreateOf<Descriptor>, Scope>>, options?: BatchCreateOptions & CreateId<NameOf<Descriptor>>): CreateHandle<NameOf<Descriptor>, Scope>;
  /**
   * Stages an update (PATCH) of one record by Guid; alternate-key addresses are not accepted (`ADDRESS_INVALID`). Unless `ifMatch` is given the SDK sends
   * `If-Match: *`, so the update cannot create a missing record. A lookup in the patch may be a staged reference to an earlier create of this changeset.
   * @param descriptor - Generated descriptor of a schema entity.
   * @param id - Guid of the record to update.
   * @param patch - Fields to change; keys the entity does not allow are rejected.
   * @param options - `ifMatch` version check and `duplicateDetection: 'prevent'`.
   * @returns An opaque handle; the outcome is in the report.
   */
  update<Descriptor extends AnyEntityDescriptorShape, Patch extends WithStaged<Descriptor, UpdateOf<Descriptor>, Scope>>(descriptor: Descriptor & RegisteredDescriptor<Schema, Descriptor>, id: Guid<NameOf<Descriptor>>, patch: Patch & ExactKeys<Patch, WithStaged<Descriptor, UpdateOf<Descriptor>, Scope>>, options?: BatchUpdateOptions): OperationHandle;
  /**
   * Stages an update (PATCH) targeting an earlier create of this same changeset via its staged reference (`PATCH $N` with `If-Match: *`).
   * The referenced record's actual Guid is not known during staging and appears in the committed update receipt once the changeset succeeds.
   * Explicit `ifMatch` and `duplicateDetection` options are not supported on staged-reference updates.
   * @param descriptor - Generated descriptor of the same entity as the referenced create (`BATCH_REF_ENTITY_MISMATCH` otherwise).
   * @param target - Staged reference returned by `tx.ref(handle)` for an earlier create of this same changeset.
   * @param patch - Fields to change; keys the entity does not allow are rejected. Lookup fields may also take staged references.
   * @returns An opaque handle; the outcome and resolved address are in the report.
   */
  update<Descriptor extends AnyEntityDescriptorShape, Patch extends WithStaged<Descriptor, UpdateOf<Descriptor>, Scope>>(descriptor: Descriptor & RegisteredDescriptor<Schema, Descriptor>, target: StagedRef<NameOf<Descriptor>, Scope>, patch: Patch & ExactKeys<Patch, WithStaged<Descriptor, UpdateOf<Descriptor>, Scope>>): OperationHandle;
  /**
   * Stages a delete of one record by Guid. The delete is unconditional unless `ifMatch` is given.
   * @param descriptor - Generated descriptor of a schema entity.
   * @param id - Guid of the record to delete.
   * @param options - `ifMatch` version check.
   * @returns An opaque handle; the outcome is in the report.
   */
  delete<Descriptor extends AnyEntityDescriptorShape>(descriptor: Descriptor & RegisteredDescriptor<Schema, Descriptor>, id: Guid<NameOf<Descriptor>>, options?: BatchDeleteOptions): OperationHandle;
  /**
   * Stages an association of `target` with `parent` through a collection (one-to-many or many-to-many) relationship. A single-valued navigation is not
   * associated here: set its lookup in a create or update (`RELATIONSHIP_CARDINALITY_INVALID`). It accepts no options.
   * Either endpoint may be a staged create of this changeset (`tx.ref(handle)`), in any combination; the Content-ID reference is sent as the
   * request's URL (staged parent) or as its `@odata.id` (staged target), and the parent's or target's Guid is in the receipt once the changeset commits.
   * @param parent - `ref(entity, id)` of the parent record, or `tx.ref(handle)` of an earlier create (`BATCH_RELATIONSHIP_PARENT_INVALID` for a value that names no registered entity).
   * @param relationship - Generated relationship descriptor of the parent entity (`RELATIONSHIP_UNKNOWN` otherwise).
   * @param target - `ref(entity, id)` of the related record, or `tx.ref(handle)` of an earlier create of the relationship's target entity.
   * @returns An opaque handle; the outcome is in the report.
   * @throws `BATCH_REF_FOREIGN`, `BATCH_REF_INVALID`, `BATCH_REF_ENTITY_MISMATCH` or `BATCH_BUILDER_CLOSED` for a bad staged endpoint (see `tx.ref`), `RELATIONSHIP_TARGET_INVALID` for a non-reference target.
   */
  associate<const Parent extends NameKeys<Schema>, const Rel extends CollectionRelationshipOf<DescriptorOf<Schema, Parent>>>(parent: EndpointOf<Parent, Scope>, relationship: Rel, target: EndpointOf<TargetNameOfRel<Rel>, Scope>): OperationHandle;
  /**
   * Stages removal of the association between `parent` and `target` through a collection relationship; the records themselves are not deleted.
   * It accepts no options. The parent may be a staged create of this changeset. The target must be a `ref(entity, id)`: a staged create cannot be
   * disassociated inside the changeset (`BATCH_REF_UNSUPPORTED`), because its reference would have to sit in a navigation key. Disassociate it after the commit instead.
   * @param parent - `ref(entity, id)` of the parent record, or `tx.ref(handle)` of an earlier create of this changeset.
   * @param relationship - Generated collection relationship descriptor of the parent entity.
   * @param target - `ref(entity, id)` of the related record (a staged create is a compile error and `BATCH_REF_UNSUPPORTED` at runtime).
   * @returns An opaque handle; the outcome is in the report.
   */
  disassociate<const Parent extends NameKeys<Schema>, const Rel extends CollectionRelationshipOf<DescriptorOf<Schema, Parent>>>(parent: EndpointOf<Parent, Scope>, relationship: Rel, target: EntityRefOf<TargetNameOfRel<Rel>>): OperationHandle;
  /**
   * Returns a staged reference to an earlier create of this same changeset, for use as a lookup value, as the target of a later `update`, or as an endpoint of a
   * later `associate` in it. The reference is not a Guid or an `EntityRef`, and it is revoked when the callback returns.
   * @param handle - The handle returned by `create` in this changeset (`BATCH_REF_INVALID` for anything else, `BATCH_REF_FOREIGN` for another changeset).
   * @returns A reference accepted only as a permitted lookup value, `update` target, or relationship endpoint inside this changeset.
   */
  ref<Entity extends string>(handle: CreateHandle<Entity, Scope>): StagedRef<Entity, Scope>;
}
/** The builder `BatchClient.atomic` passes to its callback; it is exactly a {@link ChangesetBuilder}. */
export type AtomicTransaction<Schema, Scope> = ChangesetBuilder<Schema, Scope>;

/** Top-level plan staging: independent requests and explicit changesets. Staged references exist only inside a changeset. */
export interface PlanBuilder<Schema> {
  /**
   * Stages an independent create. At top level a created record's Guid cannot be referenced by later operations (use a changeset and `ref`); it appears in the
   * report receipt. Validation happens at staging, so invalid input throws from this call (`kind: 'query'` or `batch`, `outcome: 'not-submitted'`) rather than when the batch runs.
   * @param descriptor - Generated descriptor of a schema entity.
   * @param input - Field values; keys the entity does not allow are rejected.
   * @param options - `duplicateDetection: 'prevent'`.
   * @returns An opaque handle; the outcome is in the report.
   * @throws `BATCH_BUILDER_CLOSED` after the callback returned, `BATCH_BUILDER_BUSY` while a changeset is being staged, `BATCH_TOO_MANY_OPERATIONS` beyond 1,000 operations.
   */
  create<Descriptor extends AnyEntityDescriptorShape, Input extends CreateOf<Descriptor>>(descriptor: Descriptor & RegisteredDescriptor<Schema, Descriptor>, input: Input & ExactKeys<Input, CreateOf<Descriptor>>, options?: BatchCreateOptions & CreateId<NameOf<Descriptor>>): OperationHandle;
  /**
   * Stages an independent update by Guid (no alternate keys). Unless `ifMatch` is given the SDK sends `If-Match: *`, so it cannot create a missing record.
   * @param descriptor - Generated descriptor of a schema entity.
   * @param id - Guid of the record to update.
   * @param patch - Fields to change.
   * @param options - `ifMatch` version check and `duplicateDetection: 'prevent'`.
   * @returns An opaque handle; the outcome is in the report.
   */
  update<Descriptor extends AnyEntityDescriptorShape, Patch extends UpdateOf<Descriptor>>(descriptor: Descriptor & RegisteredDescriptor<Schema, Descriptor>, id: Guid<NameOf<Descriptor>>, patch: Patch & ExactKeys<Patch, UpdateOf<Descriptor>>, options?: BatchUpdateOptions): OperationHandle;
  /**
   * Stages an independent delete by Guid, unconditional unless `ifMatch` is given.
   * @param descriptor - Generated descriptor of a schema entity.
   * @param id - Guid of the record to delete.
   * @param options - `ifMatch` version check.
   * @returns An opaque handle; the outcome is in the report.
   */
  delete<Descriptor extends AnyEntityDescriptorShape>(descriptor: Descriptor & RegisteredDescriptor<Schema, Descriptor>, id: Guid<NameOf<Descriptor>>, options?: BatchDeleteOptions): OperationHandle;
  /**
   * Stages an independent association through a collection relationship (see the changeset `associate`).
   * @param parent - `ref(entity, id)` of the parent record.
   * @param relationship - Generated collection relationship descriptor of the parent entity.
   * @param target - `ref(entity, id)` of the related record.
   * @returns An opaque handle; the outcome is in the report.
   */
  associate<const Parent extends NameKeys<Schema>, const Rel extends CollectionRelationshipOf<DescriptorOf<Schema, Parent>>>(parent: EntityRefOf<Parent>, relationship: Rel, target: EntityRefOf<TargetNameOfRel<Rel>>): OperationHandle;
  /**
   * Stages an independent removal of an association through a collection relationship; the records themselves are kept.
   * @param parent - `ref(entity, id)` of the parent record.
   * @param relationship - Generated collection relationship descriptor of the parent entity.
   * @param target - `ref(entity, id)` of the related record.
   * @returns An opaque handle; the outcome is in the report.
   */
  disassociate<const Parent extends NameKeys<Schema>, const Rel extends CollectionRelationshipOf<DescriptorOf<Schema, Parent>>>(parent: EntityRefOf<Parent>, relationship: Rel, target: EntityRefOf<TargetNameOfRel<Rel>>): OperationHandle;
  /**
   * Stages one record read: scalar projection only (no expansion). The mapped row is available only in the report (`data`), never while staging; a missing record
   * is a succeeded operation with `data: null`. Reads are allowed at top level only, because Dataverse forbids a GET inside a changeset (`BATCH_GET_IN_CHANGESET`).
   * @param descriptor - Generated descriptor of a schema entity.
   * @param id - Guid of the record to read.
   * @param build - Optional projection callback, for example `(q) => q.select('name')`; defaults to the entity's default shape.
   * @returns An opaque handle; the row is in the report.
   */
  get<Descriptor extends AnyEntityDescriptorShape, Shape extends object = DefaultShape<Descriptor>>(
    descriptor: Descriptor & RegisteredDescriptor<Schema, Descriptor>,
    id: Guid<NameOf<Descriptor>>,
    build?: ReturnProjection<Descriptor, Shape>,
  ): OperationHandle;
  /**
   * Stages an explicit all-or-nothing section inside the plan, with the same staging, staged-reference and no-GET rules as `atomic`. Dataverse commits it as
   * a unit or rolls all of it back. It cannot be nested or empty.
   * @param build - Synchronous callback that receives the changeset builder `tx`; it must return `undefined`.
   * @throws `BATCH_CHANGESET_EMPTY` when nothing was staged, `BATCH_BUILDER_BUSY` when nested, `BATCH_BUILDER_RETURN_INVALID` when the callback returns a value.
   */
  changeset(build: <Scope>(tx: ChangesetBuilder<Schema, Scope>) => undefined): void;
}

/** An immutable, client-bound plan. It has no public operation list or HTTP constructor. */
export interface BatchPlan<Schema> {
  /** Discriminant of a batch plan. */
  readonly kind: 'batch-plan';
  /** Type-only brand tying the plan to its schema; it does not exist at runtime. */
  readonly __plan: (schema: Schema) => Schema;
}

/**
 * The batch entry point returned by `createBatch(client)`. It is bound to that one client (including one derived with `withCaller`): every embedded request carries
 * the client's caller header and the outer request carries authentication only. A batch is never retried automatically.
 */
export interface BatchClient<Schema> {
  /**
   * Stages exactly one changeset synchronously, then sends it as one all-or-nothing `$batch` request. Operations are handles, never promises or committed rows.
   * It resolves with a report whenever Dataverse answered authoritatively: `success` (committed), or `known-failure` (the changeset rolled back as a whole: the failed member is
   * `failed`, its siblings `rolled-back`). It rejects with a `batch` error and `outcome: 'unknown'` when the response was lost, truncated or could not be matched to your
   * operations; then `getBatchReport(error)` holds the best evidence, the changeset may have committed and it must not be rerun. A changeset is never split.
   * @param build - Synchronous staging callback that receives the changeset builder `tx` and must return `undefined`; the builder is revoked when it returns.
   * @param options - `signal`, `timeoutMs` and `maxResponseBytes` for the outer request.
   * @returns The report of the single changeset.
   * @throws `DataverseError` with `outcome: 'not-submitted'` before anything is sent (`BATCH_BUILDER_INVALID`, `BATCH_BUILDER_RETURN_INVALID`, `BATCH_EMPTY`, `BATCH_CHANGESET_EMPTY`, `BATCH_TOO_MANY_OPERATIONS` above 1,000 operations, `BATCH_TOO_LARGE` above 16 MiB, `BATCH_OPTION_INVALID`, `BATCH_REF_*`, or a `query` validation code of a staged payload), or kind `batch` with `outcome: 'unknown'` when the answer cannot be attributed (`BATCH_RESPONSE_MISSING`, `BATCH_CHANGESET_INCOMPLETE`, `BATCH_RESPONSE_INCONSISTENT`, `BATCH_CONTENT_ID_*`, `BATCH_MIME_*`).
   */
  atomic(build: <Scope>(tx: AtomicTransaction<Schema, Scope>) => undefined, options?: BatchExecutionOptions): Promise<BatchReport<Schema>>;
  /**
   * Composes ordered top-level requests, reads and explicit changesets without sending anything. Each operation is validated and serialized as it is staged.
   * @param build - Synchronous staging callback that receives the plan builder and must return `undefined`.
   * @returns An immutable plan bound to this batch client.
   * @throws `DataverseError` (`outcome: 'not-submitted'`) with a `BATCH_*` or `query` validation code when staging fails, for example `BATCH_EMPTY` for a plan with no operation.
   */
  plan(build: (plan: PlanBuilder<Schema>) => undefined): BatchPlan<Schema>;
  /**
   * Sends a plan as one `$batch` request. Top-level requests are processed in order; without `continueOnError` a failure stops the rest, which are reported `not-executed`,
   * and a changeset stays all-or-nothing either way. Reports and `unknown` handling are as for `atomic`: an `unknown` result is not safe to rerun. Executing the same plan twice sends its
   * writes twice. Aborting through `signal` before the request leaves reports every operation `not-executed` on the thrown error; after it left, the operations are `unknown`.
   * @param plan - A plan built by this batch client's `plan` (`BATCH_PLAN_INVALID` for anything else, `BATCH_PLAN_FOREIGN` for another client's plan).
   * @param options - `signal`, `timeoutMs`, `maxResponseBytes` and `continueOnError`.
   * @returns The report with one entry per planned operation, in plan order.
   * @throws `DataverseError`: as for `atomic`, plus `BATCH_PLAN_INVALID` and `BATCH_PLAN_FOREIGN`.
   */
  execute(plan: BatchPlan<Schema>, options?: PlanExecutionOptions): Promise<BatchReport<Schema>>;
}
