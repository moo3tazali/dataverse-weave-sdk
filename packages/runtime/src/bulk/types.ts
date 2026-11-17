/**
 * Public bulk types. Type-level only. Bulk calls execute through the batch engine and return its report, so `BulkReport` is the batch report plus the mode
 * the call ran in.
 */
import type { CreateReceipt, DeleteReceipt, Etag, Guid, UpdateReceipt } from '../index.js';
import type { FilterBuilder, ExecutionOptions } from '../read/types.js';
import type { BatchOutcome } from '../batch/types.js';
import type { AnyEntityDescriptorShape, CreateInput, UpdateInput } from '../schema/types.js';

/** Execution options a bulk call accepts. Each batch the call sends honors them. */
export type BulkExecutionOptions = Pick<ExecutionOptions, 'signal' | 'timeoutMs' | 'maxResponseBytes'>;

/** Atomic bulk call: all operations run in one changeset, so either all of them commit or none does. The default mode. */
export interface AtomicBulkOptions extends BulkExecutionOptions {
  /** Omit or set to `'atomic'`. */
  readonly mode?: 'atomic';
  /** `'prevent'` asks Dataverse to run duplicate detection on every create and on every update by identifier, as a single call does. */
  readonly duplicateDetection?: 'prevent';
  /** An atomic call takes no chunk acknowledgement; the runtime rejects one, and so does this type. */
  readonly acknowledge?: undefined;
  /** An atomic call takes no chunk size; the runtime rejects one, and so does this type. */
  readonly chunkSize?: undefined;
}
/**
 * Best-effort bulk call: the operations are sent in ordered chunks of non-changeset `$batch` requests. Each operation succeeds or fails on its own, so a failed
 * operation does not roll back the others; the chunks are not atomic together. The `acknowledge` value states that trade-off explicitly.
 */
export interface BestEffortBulkOptions extends BulkExecutionOptions {
  /** Must be `'bestEffort'`. */
  readonly mode: 'bestEffort';
  /** Must be `'chunks-are-not-atomic'`: the call is not atomic as a whole. */
  readonly acknowledge: 'chunks-are-not-atomic';
  /** Operations per `$batch` request, an integer from 1 to 1000. Defaults to 100. */
  readonly chunkSize?: number;
  /** `'prevent'` asks Dataverse to run duplicate detection on every create and on every update by identifier, as a single call does. */
  readonly duplicateDetection?: 'prevent';
}
/** Options of `createMany` and `updateMany`. */
export type BulkOptions = AtomicBulkOptions | BestEffortBulkOptions;
/** Options of `deleteMany`: the bulk options without duplicate detection, which a delete does not support. */
export type BulkDeleteOptions = Omit<AtomicBulkOptions, 'duplicateDetection'> | Omit<BestEffortBulkOptions, 'duplicateDetection'>;

/** Atomic `deleteWhere`: all deletes run in one changeset after the discovery read. */
export interface AtomicDeleteWhereOptions extends BulkExecutionOptions {
  /** Omit or set to `'atomic'`. */
  readonly mode?: 'atomic';
  /**
   * Acknowledges that the matching records are discovered by a separate read, so the set can change between discovery and delete. The delete itself is
   * conditional on each record's ETag.
   */
  readonly acknowledge: 'non-atomic-discovery';
  /** Largest number of records the delete may remove, an integer from 1 to 1000. When more records match, the call throws before any delete is sent. */
  readonly maxRecords: number;
  /** An atomic call takes no chunk acknowledgement; the runtime rejects one, and so does this type. */
  readonly acknowledgeChunks?: undefined;
  /** An atomic call takes no chunk size; the runtime rejects one, and so does this type. */
  readonly chunkSize?: undefined;
}
/** Best-effort `deleteWhere`: the discovered deletes are sent in ordered, non-atomic chunks. */
export interface BestEffortDeleteWhereOptions extends BulkExecutionOptions {
  /** Must be `'bestEffort'`. */
  readonly mode: 'bestEffort';
  /** Acknowledges that the matching records are discovered by a separate read, as for the atomic mode. */
  readonly acknowledge: 'non-atomic-discovery';
  /** Largest number of records the delete may remove, an integer from 1 to 1000. When more records match, the call throws before any delete is sent. */
  readonly maxRecords: number;
  /** Must be `'chunks-are-not-atomic'`: the deletes are not atomic as a whole. */
  readonly acknowledgeChunks: 'chunks-are-not-atomic';
  /** Operations per `$batch` request, an integer from 1 to 1000. Defaults to 100. */
  readonly chunkSize?: number;
}
/** Options of `deleteWhere`. */
export type DeleteWhereOptions = AtomicDeleteWhereOptions | BestEffortDeleteWhereOptions;

/**
 * What is proven about one operation of a bulk call. `unknown` means it may have been applied. The vocabulary matches the batch per-operation outcome; the bulk report verdict
 * ({@link BulkReport.outcome}) is the aggregate, with the batch-level naming `success`, `known-failure` and `unknown`.
 */
export type BulkOperationOutcome = 'succeeded' | 'failed' | 'rolled-back' | 'not-executed' | 'unknown';

/** The result of one operation of a bulk call, in the order the items were given. */
export interface BulkOperationResult {
  /** Zero-based position of the item in the call. */
  readonly index: number;
  /** What is proven about this operation. */
  readonly outcome: BulkOperationOutcome;
  /** HTTP status of the operation's response, when one was received. */
  readonly status?: number;
  /** Receipt of a succeeded create, update or delete; a created record's identifier is on it. */
  readonly receipt?: CreateReceipt<string> | UpdateReceipt<string> | DeleteReceipt<string>;
  /** Stable SDK error code of a failed operation, for example `PRECONDITION_FAILED`. */
  readonly errorCode?: string;
}

/**
 * Report of a bulk call. `outcome` is `success` only when every operation succeeded; `unknown` means at least one operation may have been applied, so
 * reconcile instead of rerunning. `mode` is the mode the call ran in.
 */
export interface BulkReport {
  /** The mode the call ran in. */
  readonly mode: 'atomic' | 'bestEffort';
  /** Overall verdict: `success`, `known-failure` or `unknown`. */
  readonly outcome: BatchOutcome;
  /** One entry per item, in the order given. */
  readonly operations: readonly BulkOperationResult[];
}
/**
 * Report of `deleteWhere`: the bulk report plus the discovery result. `discovered` lists the identifiers the discovery read matched, in read order, and
 * `matched` is its length. Zero matches send no delete and report `success`.
 */
export type BulkDeleteWhereReport = BulkReport & {
  /** The number of records the discovery read matched; equal to `discovered.length`. */
  readonly matched: number;
  /** The identifiers the discovery read matched, in read order. */
  readonly discovered: readonly Guid<string>[];
};

/** One update of `updateMany`. `ifMatch` makes the update conditional on that version; without it the update is an existence guard (`If-Match: *`). */
export interface BulkUpdate<Descriptor> {
  /** Identifier of the record to update. */
  readonly id: Guid<Descriptor extends { readonly header: { readonly logicalName: infer Name extends string } } ? Name : never>;
  /** Update-valid patch of the record. */
  readonly patch: Descriptor extends AnyEntityDescriptorShape ? UpdateInput<Descriptor> : never;
  /** ETag the update is conditional on. */
  readonly ifMatch?: Etag;
}
/** One delete of `deleteMany`. `ifMatch` makes the delete conditional on that version. */
export interface BulkDelete<Descriptor> {
  /** Identifier of the record to delete. */
  readonly id: Guid<Descriptor extends { readonly header: { readonly logicalName: infer Name extends string } } ? Name : never>;
  /** ETag the delete is conditional on. */
  readonly ifMatch?: Etag;
}

/**
 * Bulk convenience writes on an entity handle. Each call stages its operations through the batch engine (never a native bulk API) and reports the
 * outcome of every operation. A call with more than 1000 items, an empty list or a duplicate identifier is rejected before anything is sent.
 */
export interface EntityBulkWrites<Descriptor, Schema = unknown> {
  /**
   * Creates many records.
   * @param inputs - Create-valid rows, at most 1000.
   * @param options - Atomic (default) or best-effort options.
   * @returns The `BulkReport` of the call: `outcome` is `success` only when every create succeeded, and each created record's identifier is on its operation's receipt.
   */
  createMany(inputs: readonly (Descriptor extends AnyEntityDescriptorShape ? CreateInput<Descriptor> : never)[], options?: BulkOptions): Promise<BulkReport>;
  /**
   * Updates many records by identifier.
   * @param items - Identifier, update-valid patch and optional ETag per record, at most 1000 with unique identifiers.
   * @param options - Atomic (default) or best-effort options.
   * @returns The `BulkReport` of the call: `outcome` is `success` only when every update succeeded; `unknown` means an update may have been applied.
   */
  updateMany(items: readonly BulkUpdate<Descriptor>[], options?: BulkOptions): Promise<BulkReport>;
  /**
   * Deletes many records by identifier.
   * @param items - Identifier and optional ETag per record, at most 1000 with unique identifiers.
   * @param options - Atomic (default) or best-effort options; duplicate detection is not offered for a delete.
   * @returns The `BulkReport` of the call: `outcome` is `success` only when every delete succeeded; `unknown` means a delete may have been applied.
   */
  deleteMany(items: readonly BulkDelete<Descriptor>[], options?: BulkDeleteOptions): Promise<BulkReport>;
  /**
   * Deletes the records a filter matches. The filter is read first; when more than `maxRecords` records match, the call throws with code
   * `BULK_SCOPE_EXCEEDED` and sends no delete. Each delete is conditional on the ETag read during discovery.
   * @param where - Filter callback; a filter is required, and a delete without one is not offered.
   * @param options - Requires `acknowledge: 'non-atomic-discovery'` and `maxRecords`, an integer from 1 to 1000. A best-effort call also requires `mode: 'bestEffort'`, `acknowledgeChunks: 'chunks-are-not-atomic'` and may set `chunkSize` (default 100).
   * @returns The `BulkDeleteWhereReport`: the bulk report plus `matched` and the `discovered` identifiers.
   * @throws `DataverseError` with code `BULK_OPTION_INVALID` when `options` lacks a required acknowledgement or `maxRecords` is outside 1 to 1000, before any read is sent.
   * @throws `DataverseError` with code `BULK_SCOPE_EXCEEDED` when more than `maxRecords` records match; nothing is deleted.
   * @throws `DataverseError` with code `BULK_ETAG_MISSING` when a discovered record carries no ETag, so its delete cannot be made conditional.
   */
  deleteWhere(where: (filter: FilterBuilder<Schema, Descriptor>) => unknown, options: DeleteWhereOptions): Promise<BulkDeleteWhereReport>;
}
