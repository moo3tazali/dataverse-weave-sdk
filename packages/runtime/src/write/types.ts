/**
 * Public mutation types: addresses, options, receipts, payload shapes and record handles. Type-level only (plus plain
 * interfaces), so importing them adds nothing to a bundle. Payload shapes derive from the P2 descriptor flags
 * (`create` / `update` / `required` / `clearable`); they are never `Partial<Row>` or `Record<string, unknown>`.
 */
import type { DuplicateDetectionOptions, EntityRef, Etag, Guid, NoDuplicateDetectionOptions } from '../index.js';
import type { AnyEntityDescriptorShape, BinaryKeysOfKind, CreateInput, CreateKeys, FieldReadValue, FieldsOf, RollupKeys, UpdateInput, UpdateKeys, ReadableKeys, Simplify } from '../schema/types.js';
import type { AllReadableShape, DefaultShape, ExecutionOptions, NameOf, RelationshipKey, RelationshipsOf, RowOf, Selector, SelectionShape } from '../read/types.js';
import type { BinaryDeleteReceipt, BinaryDownload, BinaryUpload, FileInfo, ImageDownloadOptions, ImageInfo, TransferOptions, UploadReceipt } from '../files/types.js';
import type { RelationshipHandleOf } from '../relationships/types.js';

/* ---------- addresses ---------- */
/**
 * A validated alternate-key address built by `byKey`; it identifies a record by a natural key instead of its `Guid`. `Members` carries the key's field names so keyed payloads can exclude them.
 * The runtime rebuilds the key predicate from the generated descriptor on every use, so a forged address object cannot smuggle OData syntax.
 */
export interface AlternateKeyAddress<Entity extends string = string, Members extends string = string> {
  /** Discriminant identifying an alternate-key address. */
  readonly kind: 'alternate-key';
  /** Logical name of the entity the key belongs to. An address is rejected on a handle of another entity (`ADDRESS_INVALID`). */
  readonly entity: Entity;
  /** Name of the generated alternate key (the key of `Account.Keys`, for example `new_externalref_key`). */
  readonly key: string;
  /**
   * The key member values as validated: text as supplied, integers and choice values as numbers, and `guid`, `bigint`, `decimal` and `datetime` members as exact text (GUIDs are lower-cased).
   * Every member of exactly one key is present; a partial key is not an address.
   */
  readonly values: { readonly [Name in Members]: string | number };
}
/**
 * How a write or `get` names one record: its branded `Guid` or an alternate-key address from `byKey`. Both are validated before anything is sent (`ADDRESS_INVALID`).
 */
export type EntityAddress<Entity extends string> = Guid<Entity> | AlternateKeyAddress<Entity>;
type CreateOf<Descriptor> = Descriptor extends AnyEntityDescriptorShape ? CreateInput<Descriptor> : never;
type UpdateOf<Descriptor> = Descriptor extends AnyEntityDescriptorShape ? UpdateInput<Descriptor> : never;
type MembersOf<Address> = Address extends AlternateKeyAddress<string, infer Members> ? Members : never;
type AddressShape<Members extends string> = { readonly [Name in Members]: unknown };

/* ---------- options ---------- */
/**
 * Options shared by every mutation: the execution options plus a version condition and a replay assertion. A mutation is sent once; it never uses the safe-read retry profile.
 * Writes honor `signal`, `timeoutMs`, `maxResponseBytes` and `formatted` (the last only for a `return` projection).
 */
export interface MutationOptions extends ExecutionOptions {
  /**
   * Writes never use the safe-read retry profile; the only accepted value is `'never'`, which restates the default. Use `replay` to opt in to a bounded repeat.
   */
  readonly retry?: 'never';
  /**
   * ETag of the version you expect, from `requireEtag(row)` or `row.$meta.etag`; sent as `If-Match`. If the record changed, Dataverse answers 412 and the SDK raises kind `concurrency`, code `PRECONDITION_FAILED`, outcome `failed`; it is never retried.
   * Without it an update sends `If-Match: *` (an existence guard that cannot create a missing record, not protection against overwriting) and a delete sends no condition.
   * `*`, `null`, empty and over-512-character values are rejected (`ETAG_INVALID`). Accepted by update and delete only; create, upsert and relationship writes take no `ifMatch`.
   */
  readonly ifMatch?: Etag;
  /**
   * Asserts that repeating this exact write is safe. The SDK then repeats it under the bounded read retry policy (by default up to 3 attempts within 120 seconds) after a lost connection, 429, 502, 503 or 504.
   * The assertion is about your data and cannot be verified; an upsert by alternate key is a reasonable candidate, a plain create is not. Once an attempt may have been applied, any later failure is reported with outcome `unknown`.
   */
  readonly replay?: 'caller-asserted-idempotent';
}
/**
 * Selection-only builder passed to a `return` projection callback of `create` and `update`. It offers scalar projection only: expansion, filter and order do not exist on a mutation.
 */
export interface ReturnBuilder<Descriptor, Shape extends object> {
  /** Phantom type-only marker carrying the projected shape; it does not exist at runtime. */
  readonly '~writeReturn'?: Shape;
  /**
   * Chooses the fields to read back in the representation; replaces the default projection (the primary name field).
   * @param fields - Readable fields by key or generated descriptor.
   * @returns The builder with the selection applied.
   */
  select<const Keys extends readonly Selector<ReadableKeys<Descriptor>>[]>(...fields: Keys): ReturnBuilder<Descriptor, SelectionShape<Descriptor, Keys>>;
  /**
   * Reads back every generated readable scalar and lookup field.
   * @returns The builder with all readable fields selected.
   */
  selectAll(): ReturnBuilder<Descriptor, AllReadableShape<Descriptor>>;
}
/**
 * Callback form of the `return` option: it selects the scalar fields to read back with `Prefer: return=representation`. When present, the write resolves to the projected row instead of a receipt. No expansion exists on mutations.
 */
export type ReturnProjection<Descriptor, Shape extends object> = (query: ReturnBuilder<Descriptor, DefaultShape<Descriptor>>) => ReturnBuilder<Descriptor, Shape>;

type NoReturn = {
  /** Not available here: this operation resolves to a receipt only; `return` projections exist on `create` and `update`. */
  readonly return?: never;
};
type WithReturn<Descriptor, Shape extends object> = { readonly return: ReturnProjection<Descriptor, Shape> };
/**
 * Options of `create`: the mutation options without `ifMatch` (a create has no version to check), plus `duplicateDetection: 'prevent'` to ask Dataverse to run duplicate detection (a match fails with `DUPLICATE_DETECTED`). A `return` projection is accepted by the overload that returns a row.
 * `create` also takes `id`, typed to its entity, which this type leaves out because it does not know the entity.
 */
export type CreateOptions = Omit<MutationOptions, 'ifMatch'> & DuplicateDetectionOptions;
/** The identifier option of a create. It is apart from `CreateOptions` so that a variable of that type still fits every entity. */
export type CreateId<Entity extends string> = {
  /**
   * Caller-assigned identifier of the new record (a GUID, lower-cased before sending). Omitted, Dataverse assigns it.
   * It is validated before sending (`ADDRESS_INVALID`), and the identifier the response returns must match it (`MUTATION_IDENTITY_INVALID`).
   */
  readonly id?: Guid<Entity>;
};
/**
 * Options of `update` by `Guid`: the mutation options plus `duplicateDetection: 'prevent'`. Without `ifMatch` the update sends `If-Match: *` so it cannot create a missing record. A `return` projection is accepted by the overload that returns a row.
 */
export type GuidUpdateOptions = MutationOptions & DuplicateDetectionOptions;
/**
 * Options of `update` by alternate key: the mutation options; `duplicateDetection` is not supported on a keyed update (`DUPLICATE_DETECTION_UNSUPPORTED`). A `return` projection is accepted by the overload that returns a row.
 */
export type KeyedUpdateOptions = MutationOptions & NoDuplicateDetectionOptions;
/**
 * Options of `delete`: the mutation options, including `ifMatch` for a guarded delete. Duplicate detection and `return` do not apply (a delete resolves to a receipt).
 */
export type DeleteOptions = MutationOptions & NoDuplicateDetectionOptions & NoReturn;
/**
 * Options of `upsert`: the mutation options without `ifMatch` (the mode owns the conditions) and without duplicate detection or `return`. `mode` selects which branch may run.
 */
export type UpsertOptions<Mode extends UpsertMode> = Omit<MutationOptions, 'ifMatch'> & NoDuplicateDetectionOptions & NoReturn & {
  /** Not accepted: an upsert owns its conditions through `mode` (`MUTATION_CONDITION_CONFLICT`). Use `update(key, patch, { ifMatch })` for a version check. */
  readonly ifMatch?: never;
  /** Which branch may run; `'upsert'` when omitted. See `UpsertMode`. */
  readonly mode?: Mode;
};
/**
 * Which branch of an upsert may run. `'upsert'` (the default) sends no condition and the server creates or updates. `'create-only'` by alternate key is a POST that carries the key values and fails if the record exists.
 * `'update-only'` sends `If-Match: *` and fails if the record does not exist. No mode reads first.
 */
export type UpsertMode = 'upsert' | 'create-only' | 'update-only';

/* ---------- receipts ---------- */
/**
 * Receipt of a `create` without a `return` projection. It confirms only the observed success response: the identity comes from Dataverse's entity-id header and nothing is read back. A missing ETag stays absent.
 */
export interface CreateReceipt<Entity extends string> {
  /** Discriminant identifying a create receipt. */
  readonly kind: 'created';
  /**
   * Identifier of the new record, taken from the entity-id header (a missing header is a `MISSING_ENTITY_ID` mapping error, never a guess).
   */
  readonly id: Guid<Entity>;
  /**
   * Entity reference `{ entity, id }` to the new record, ready to pass to lookup writes and relationship calls. It is server-assigned identity built from the entity-id header.
   * It is deliberately not named `address`: the `address` of the update, delete and upsert receipts echoes what the caller passed (a `Guid` or an alternate key), while `ref` reports what the server created.
   */
  readonly ref: EntityRef<Entity>;
  /** HTTP status of the success response (204 or 201). */
  readonly status: number;
  /**
   * ETag of the new record when the response carried one; absent otherwise. It is never invented, so use `requireEtag` or read the row when you need it.
   */
  readonly etag?: Etag;
}
/**
 * Receipt of an `update` without a `return` projection. It confirms only the observed success response; no record is read back.
 */
export interface UpdateReceipt<Entity extends string> {
  /** Discriminant identifying an update receipt. */
  readonly kind: 'updated';
  /** The address the update was sent to: the `Guid` or the alternate-key address you passed. */
  readonly address: EntityAddress<Entity>;
  /** HTTP status of the success response (204 or 200). */
  readonly status: number;
  /** ETag after the update when the response carried one; absent otherwise (never invented). */
  readonly etag?: Etag;
}
/** Receipt of a `delete`: it confirms the observed success response only. */
export interface DeleteReceipt<Entity extends string> {
  /** Discriminant identifying a delete receipt. */
  readonly kind: 'deleted';
  /** The address the delete was sent to: the `Guid` or the alternate-key address you passed. */
  readonly address: EntityAddress<Entity>;
  /** HTTP status of the success response (204 or 200). */
  readonly status: number;
}
/**
 * Receipt of an `upsert`. It reports only what the response proves: the record's `id` and whether it was created are present only when the response says so; nothing is read back.
 */
export interface UpsertReceipt<Entity extends string> {
  /** Discriminant identifying an upsert receipt. */
  readonly kind: 'upserted';
  /** The alternate-key address the upsert was sent to (upsert only accepts `byKey` addresses; a bare `Guid` is rejected). */
  readonly address: AlternateKeyAddress<Entity>;
  /**
   * Identifier of the record, present only when the response names it (a key-addressed response need not reveal the `Guid`); never invented.
   */
  readonly id?: Guid<Entity>;
  /** HTTP status of the success response: 201 (created), 204 (a keyed create-only POST, which always creates), or 200 or 204 from a PATCH (which do not say which branch ran). */
  readonly status: number;
  /**
   * `'created'` for HTTP 201 and for a keyed create-only (a POST, which can only create). A 200 or 204 from a PATCH never proves which branch ran, so it is `'unknown'`; read the record when you must know. `'updated'` is reserved for authoritative evidence that current responses do not provide.
   */
  readonly operation: 'created' | 'updated' | 'unknown';
  /** ETag of the record when the response carried one; absent otherwise (never invented). */
  readonly etag?: Etag;
}

/* ---------- payload shapes ---------- */
/**
 * Type-level guard that rejects statically known extra properties of a variable passed as a payload (each extra key becomes `never`). JavaScript callers are covered by runtime validation (`PAYLOAD_FIELD_UNKNOWN`).
 */
export type ExactKeys<Input, Allowed> = { readonly [Key in Exclude<keyof Input, keyof Allowed>]: never };
type RequiredKeys<Value> = { [Key in keyof Value]-?: {} extends Pick<Value, Key> ? never : Key }[keyof Value];

/**
 * Payload for an operation addressed by alternate key: the payload type without the key's member fields, which must not also appear in the body (`ALTERNATE_KEY_PAYLOAD_MEMBER`).
 * Every address member is excluded, even when equal or explicitly `undefined`.
 */
export type KeyedPayload<Payload, Address> = Omit<Payload, keyof Address> & { readonly [Key in keyof Address]?: never };
/**
 * Payload of an ordinary `upsert`: the fields that are valid on both the create and the update branch, minus the key. Every create-required non-key field must also be update-valid or the shape is `never`
 * (choose an explicit `mode`; `UPSERT_BRANCH_INVALID` at runtime). An empty body is valid when nothing is required.
 */
export type UpsertInput<Create, Update, Address> = [Exclude<RequiredKeys<Create>, keyof Address | keyof Update>] extends [never]
  ? Simplify<Omit<Pick<Create & Update, keyof Create & keyof Update>, keyof Address> & { readonly [Key in keyof Address]?: never }>
  : never;
/** Payload of an `upsert` with `mode: 'create-only'`: create-valid fields without the key members. */
export type CreateOnlyPayload<Create, Address> = KeyedPayload<Create, Address>;
/**
 * Payload of an `upsert` with `mode: 'update-only'`: update-valid fields without the key members. At least one field is required (`PAYLOAD_EMPTY`).
 */
export type UpdateOnlyPayload<Update, Address> = KeyedPayload<Update, Address>;

type AddressCreateValid<Descriptor, Members extends string> = [Exclude<Members, CreateKeys<Descriptor>>] extends [never] ? true : false;
type KeyedUpsert<Descriptor, Members extends string, Mode extends UpsertMode> = AddressCreateValid<Descriptor, Members> extends true
  ? Mode extends 'upsert' ? UpsertInput<CreateOf<Descriptor>, UpdateOf<Descriptor>, AddressShape<Members>> : CreateOnlyPayload<CreateOf<Descriptor>, AddressShape<Members>>
  : never;

/* ---------- record handles ---------- */
/**
 * One generated File column of one record, from `record(id).file(field)`. Streaming and the chunked transfer protocol stay inside the handle; no whole-file buffer is ever required.
 * Transfers accept `signal`, `timeoutMs` and `maxResponseBytes` only, are never retried and never replayed, and their errors carry `feature: 'file'`.
 */
export interface FileHandle<Entity extends string, Field extends string> {
  /** Discriminant identifying a File handle. */
  readonly kind: 'file';
  /** Logical name of the entity the record belongs to. */
  readonly entity: Entity;
  /** Identifier of the record that holds the column. */
  readonly id: Guid<Entity>;
  /** Logical name of the File column. */
  readonly field: Field;
  /**
   * Reads the column's file metadata (it uses the platform's download-initialization action, so no content is transferred).
   * Only values the platform returned are present (`name`, `sizeBytes`); an unknown value is absent, never zero.
   * @param options - Transfer options (`signal`, `timeoutMs`, `maxResponseBytes`).
   * @returns The metadata, or `null` when Dataverse reports no such content (error `0x80040217`).
   */
  getInfo(options?: TransferOptions): Promise<FileInfo | null>;
  /**
   * Starts a download and resolves once the first range has been validated; the bytes arrive through `chunks`, which you consume at your own pace (backpressure; stopping early cancels the transfer).
   * The file is fetched in ranged requests of at most 4 MiB. The total is bounded by `maxResponseBytes`, which defaults to the client's limit (16 MiB unless configured) and may be raised per call up to 10 GiB, so a larger file needs an explicit value.
   * Errors surface from the iterator as well as from this call: `RESPONSE_LIMIT_EXCEEDED`, `BINARY_DOWNLOAD_TRUNCATED`, `BINARY_DOWNLOAD_OVERRUN`, `BINARY_CONTENT_RANGE_INVALID`. Do not treat a partially written destination as complete.
   * @param options - Transfer options (`signal`, `timeoutMs`, `maxResponseBytes`).
   * @returns The partial `info` the platform supplied and the `chunks` iterable; `noContent: true` with empty `chunks` when the platform answered `204 No Content`.
   * @throws A `configuration` error with code `BINARY_TRANSPORT_UNAVAILABLE` when the transport has no binary capability, or an `http` error (a missing record is a 404 error here, not `null`).
   */
  download(options?: TransferOptions): Promise<BinaryDownload>;
  /**
   * Uploads content in 4 MiB blocks (initialize, upload blocks, commit), reading the source as it goes. The name must be 1 to 255 characters with no path separator, control character or surrounding whitespace; the optional content type a plain `type/subtype`; the content at least one byte.
   * Nothing is ever replayed. Validation, a bad source or an abort before the first request is `not-submitted`. After initialization, an ambiguous failure (including a cancelled signal or a source that fails halfway) is `unknown`, and `details.operation` names the step (`initialize`, `upload-block` or `commit`);
   * a clean HTTP rejection stays `failed`. No cleanup is attempted: a possibly committed or previous file is never deleted, so inspect with `getInfo` before retrying.
   * Locally opened input is released even if initialization fails. Reader cancellation/unlock or iterator return is bounded; cleanup failure never replaces the original result or proves server rollback.
   * @param input - `name`, optional `contentType` and `data` (a `Uint8Array`, an async iterable of `Uint8Array` or a reader-style stream).
   * @param options - Transfer options; `maxResponseBytes` bounds each JSON response of an upload step.
   * @returns A receipt with only what the commit response returned.
   * @throws A `query` error with code `BINARY_UPLOAD_INVALID`, `BINARY_NAME_INVALID`, `BINARY_CONTENT_TYPE_INVALID`, `BINARY_SOURCE_INVALID`, `BINARY_SOURCE_FAILED`, `BINARY_SOURCE_EMPTY` or `BINARY_SOURCE_TOO_LARGE` (over 50000 blocks), or a `mapping` error `BINARY_SIZE_MISMATCH` when the committed size differs from the bytes sent.
   */
  upload(input: BinaryUpload, options?: TransferOptions): Promise<UploadReceipt<Entity, Field>>;
  /**
   * Removes the file from the column. It does not delete the record and is never replayed.
   * @param options - Transfer options.
   * @returns A receipt naming the parent record and the column (not an entity-delete receipt).
   */
  delete(options?: TransferOptions): Promise<BinaryDeleteReceipt<Entity, Field>>;
}
/**
 * One generated Image column of one record, from `record(id).image(field)`. It follows the same transfer rules as `FileHandle` (errors carry `feature: 'image'`).
 * `size: "full"` is requested only on explicit demand; the platform's answer is authoritative.
 */
export interface ImageHandle<Entity extends string, Field extends string> {
  /** Discriminant identifying an Image handle. */
  readonly kind: 'image';
  /** Logical name of the entity the record belongs to. */
  readonly entity: Entity;
  /** Identifier of the record that holds the column. */
  readonly id: Guid<Entity>;
  /** Logical name of the Image column. */
  readonly field: Field;
  /**
   * Reads the image metadata without transferring the content. Only values the platform returned are present; an unknown value is absent, never zero.
   * @param options - Transfer options.
   * @returns The metadata, or `null` when neither a full-size image nor a thumbnail exists. A stored full-size image is described by the download initialization (`size: 'full'`); when that reports nothing, the thumbnail is probed with a one-byte ranged request and described (`size: 'thumbnail'`), so a thumbnail-only image is never reported as absent. The thumbnail probe needs a binary-capable transport (`BINARY_TRANSPORT_UNAVAILABLE` otherwise).
   */
  getInfo(options?: TransferOptions): Promise<ImageInfo | null>;
  /**
   * Starts an image download, with the same ranged, bounded, never-retried behavior as a file download.
   * @param options - Transfer options plus `size`: `'thumbnail'` (the platform default) or `'full'` (`IMAGE_SIZE_INVALID` otherwise). `'full'` is refused locally (`IMAGE_FULL_UNAVAILABLE`, nothing sent) when the generated metadata says the column does not store full-size images; when that fact is unknown or true the request is sent and the server decides.
   * @returns The partial `info` the platform supplied and the `chunks` iterable; `noContent: true` with empty `chunks` when the platform answered `204 No Content` (not an empty file, and not a missing record, which is an HTTP 404 error).
   */
  download(options?: ImageDownloadOptions): Promise<BinaryDownload>;
  /**
   * Uploads image content with the same block protocol and error semantics as `FileHandle.upload`.
   * @param input - `name`, optional `contentType` and `data`.
   * @param options - Transfer options.
   * @returns A receipt with only what the commit response returned.
   */
  upload(input: BinaryUpload, options?: TransferOptions): Promise<UploadReceipt<Entity, Field>>;
  /**
   * Removes the image from the column. It does not delete the record and is never replayed.
   * @param options - Transfer options.
   * @returns A receipt naming the parent record and the column.
   */
  delete(options?: TransferOptions): Promise<BinaryDeleteReceipt<Entity, Field>>;
}
type BinarySelector<Key extends string> = Key | { readonly logicalName: Key };
/** The requested rollup field's identity and calculated value; never a fabricated full row. */
export interface RollupResult<Descriptor, Field extends string> {
  /** Identifier of the record the rollup was calculated for (verified against the response). */
  readonly id: Guid<NameOf<Descriptor>>;
  /** Logical name of the rollup field. */
  readonly field: Field;
  /**
   * The freshly calculated value in the field's read type (exact text for `decimal` and `money`), or `null` when the platform returned no value.
   */
  readonly value: (Field extends keyof FieldsOf<Descriptor> ? FieldReadValue<FieldsOf<Descriptor>[Field]> : never) | null;
}
type RelationshipValue<Descriptor> = RelationshipsOf<Descriptor>[keyof RelationshipsOf<Descriptor>];
/**
 * Identity and capability binding of one record to the client that created it, from `entity.record(id)`. It carries no version evidence: it is not an ETag and does not prove the record exists.
 * Handle methods load their engines on first use, so addressing a record costs nothing extra.
 */
export interface RecordHandle<Descriptor, Schema = unknown> {
  /** Discriminant identifying a record handle. */
  readonly kind: 'record';
  /** Logical name of the entity. */
  readonly entity: NameOf<Descriptor>;
  /** Identifier of the record, lower-cased. */
  readonly id: Guid<NameOf<Descriptor>>;
  /**
   * Selects a File column of this record.
   * @param field - Generated File column key or descriptor; only File columns compile.
   * @returns A handle for the column.
   * @throws A `query` error with code `BINARY_COLUMN_UNKNOWN` (not a File column) or `BINARY_COLUMN_FOREIGN` (descriptor of another entity).
   */
  file<Key extends BinaryKeysOfKind<Descriptor, 'file'>>(field: BinarySelector<Key>): FileHandle<NameOf<Descriptor>, Key>;
  /**
   * Selects an Image column of this record.
   * @param field - Generated Image column key or descriptor; only Image columns compile.
   * @returns A handle for the column.
   * @throws A `query` error with code `BINARY_COLUMN_UNKNOWN` or `BINARY_COLUMN_FOREIGN`.
   */
  image<Key extends BinaryKeysOfKind<Descriptor, 'image'>>(field: BinarySelector<Key>): ImageHandle<NameOf<Descriptor>, Key>;
  /**
   * Selects a relationship of this record by its generated descriptor. Cardinality selects the methods the handle has: a many-to-one navigation is single-valued (`get` and `set`), a one-to-many or many-to-many navigation is a collection (`query`, `associate`, `disassociate`).
   * @param relationship - A value from `Entity.Relationships`.
   * @returns A single-valued or collection relationship handle.
   * @throws A `query` error with code `RELATIONSHIP_UNKNOWN` when the relationship does not belong to this entity.
   */
  relationship<const Rel extends RelationshipValue<Descriptor>>(relationship: Rel): RelationshipHandleOf<Schema, Descriptor, Rel>;
  /**
   * Selects a relationship of this record by its navigation key.
   * @param key - Navigation key, a key of `Entity.Relationships`.
   * @returns A single-valued or collection relationship handle.
   * @throws A `query` error with code `RELATIONSHIP_UNKNOWN`.
   */
  relationship<const Key extends RelationshipKey<Descriptor>>(key: Key): RelationshipHandleOf<Schema, Descriptor, RelationshipsOf<Descriptor>[Key]>;
  /**
   * Recalculates one generated rollup field through the official `CalculateRollupField` function. Although it is an HTTP GET, it changes server state, so it is sent once and never retried.
   * @param field - Generated rollup field key or descriptor.
   * @param options - Per-call execution options.
   * @returns The record identity and the calculated value of that field only.
   * @throws A `query` error with code `ROLLUP_FIELD_UNKNOWN`, `ROLLUP_FIELD_FOREIGN` or `ROLLUP_FIELD_INVALID` (not a rollup field) before anything is sent.
   */
  calculateRollup<const Key extends RollupKeys<Descriptor>>(field: BinarySelector<Key>, options?: ExecutionOptions): Promise<RollupResult<Descriptor, Key>>;
}

/* ---------- entity handle write surface ---------- */
type KeyMembers<Descriptor, Key> = Key extends { readonly fields: readonly (infer Member extends string)[] } ? Member : never;
type KeyOf<Descriptor> = Descriptor extends { readonly keys: infer Keys } ? Keys[keyof Keys] : never;
type KeyValues<Descriptor, Key> = { readonly [Member in KeyMembers<Descriptor, Key>]: Member extends keyof FieldsOf<Descriptor> ? KeyMemberValue<FieldsOf<Descriptor>[Member]> : never };
/** Every generated key as its exact value shape; a values-only `byKey` must match one of them completely. */
type KeyShapes<Descriptor> = KeyOf<Descriptor> extends infer Key ? (Key extends unknown ? KeyValues<Descriptor, Key> : never) : never;
type ShapeMatches<Values, Shape> = Shape extends unknown ? ([keyof Values] extends [keyof Shape] ? ([Values] extends [Shape] ? true : false) : false) : false;
type KeyGuard<Values, Shapes> = true extends ShapeMatches<Values, Shapes> ? unknown : never;
type KeyMemberValue<Field> = Field extends { readonly kind: 'string' } ? string
  : Field extends { readonly kind: 'integer' } ? number
  : Field extends { readonly kind: 'bigint' | 'decimal' | 'guid' } ? string
  : Field extends { readonly kind: 'datetime' } ? string
  : Field extends { readonly kind: 'choice' } ? number
  : never;

/**
 * The write and addressing surface of an entity handle: `create`, `update`, `delete`, `upsert`, `byKey` and `record`.
 * Each call sends exactly one request (there is no hidden read), validates the payload against the generated descriptor first (kind `query`, outcome `not-submitted`), and is never retried unless `replay: 'caller-asserted-idempotent'` is passed.
 * After a lost response, a 408 timeout, or a 502/504 the outcome is `unknown`: reconcile by reading before writing again. In a payload, an explicit `undefined` is the same as an absent key, and `null` clears a field only where the descriptor says it is clearable (`PAYLOAD_NULL_NOT_ALLOWED`).
 */
export interface EntityWrites<Descriptor, Schema = unknown> {
  /**
   * Creates a record and resolves to a receipt.
   * @param input - Create-valid fields only; every create-required field must be present. Money and decimals are exact text, lookups take a `Guid` (or `ref(target, id)` for polymorphic lookups), choices take generated values.
   * @param options - Mutation options without `ifMatch`; `duplicateDetection: 'prevent'` asks Dataverse to check duplicates.
   * @returns A `CreateReceipt` with the new record's id and reference.
   * @throws A `query` error (`PAYLOAD_INVALID`, `PAYLOAD_FIELD_UNKNOWN`, `PAYLOAD_FIELD_READONLY`, `PAYLOAD_FIELD_BINARY`, `PAYLOAD_REQUIRED_MISSING`, `PAYLOAD_VALUE_INVALID`, `PAYLOAD_NULL_NOT_ALLOWED`) before sending; an `http` error with code `DUPLICATE_DETECTED` when duplicate detection matched; a `mapping` error `MISSING_ENTITY_ID` when the response does not identify the record.
   */
  create<Input extends CreateOf<Descriptor>>(input: Input & ExactKeys<Input, CreateOf<Descriptor>>, options?: CreateOptions & CreateId<NameOf<Descriptor>> & NoReturn): Promise<CreateReceipt<NameOf<Descriptor>>>;
  /**
   * Creates a record and reads it back in the same request (`Prefer: return=representation`).
   * @param input - Create-valid fields only.
   * @param options - Mutation options with a required `return` projection callback (scalar fields only).
   * @returns The projected row (`id`, the selected fields and `$meta`).
   */
  create<Input extends CreateOf<Descriptor>, Shape extends object>(input: Input & ExactKeys<Input, CreateOf<Descriptor>>, options: CreateOptions & CreateId<NameOf<Descriptor>> & WithReturn<Descriptor, Shape>): Promise<RowOf<Descriptor, Shape, {}>>;
  /**
   * Updates the listed fields of a record by identifier. Fields you omit (or set to `undefined`) are not sent. Without `ifMatch` the request carries `If-Match: *`, so it fails rather than creating a missing record.
   * @param address - Identifier of the record.
   * @param patch - Update-valid fields; at least one must be present (`PAYLOAD_EMPTY`).
   * @param options - Mutation options; pass `ifMatch: requireEtag(row)` for a version check (a stale version fails with `concurrency` / `PRECONDITION_FAILED`, never retried).
   * @returns An `UpdateReceipt`.
   * @throws An `http` error (typically 404 for a missing record) or a `query` payload error before sending.
   * @example
   * ```ts
   * const row = await accounts.get(accountId, (q) => q.select('name'));
   * if (row !== null) await accounts.update(accountId, { name: 'Revised' }, { ifMatch: requireEtag(row) });
   * ```
   */
  update<Patch extends UpdateOf<Descriptor>>(address: Guid<NameOf<Descriptor>>, patch: Patch & ExactKeys<Patch, UpdateOf<Descriptor>>, options?: GuidUpdateOptions & NoReturn): Promise<UpdateReceipt<NameOf<Descriptor>>>;
  /**
   * Updates a record by identifier and reads it back in the same request.
   * @param address - Identifier of the record.
   * @param patch - Update-valid fields.
   * @param options - Mutation options with a required `return` projection callback.
   * @returns The projected row after the update.
   */
  update<Patch extends UpdateOf<Descriptor>, Shape extends object>(address: Guid<NameOf<Descriptor>>, patch: Patch & ExactKeys<Patch, UpdateOf<Descriptor>>, options: GuidUpdateOptions & WithReturn<Descriptor, Shape>): Promise<RowOf<Descriptor, Shape, {}>>;
  /**
   * Updates a record addressed by alternate key. The key's member fields cannot also appear in the patch (`ALTERNATE_KEY_PAYLOAD_MEMBER`). Duplicate detection is not available here.
   * @param address - An address from `byKey`.
   * @param patch - Update-valid fields other than the key members.
   * @param options - Mutation options; `ifMatch` gives a version-checked update by key.
   * @returns An `UpdateReceipt` carrying the key address.
   */
  update<Address extends AlternateKeyAddress<NameOf<Descriptor>>, Patch extends KeyedPayload<UpdateOf<Descriptor>, AddressShape<MembersOf<Address>>>>(address: Address, patch: Patch & ExactKeys<Patch, KeyedPayload<UpdateOf<Descriptor>, AddressShape<MembersOf<Address>>>>, options?: KeyedUpdateOptions & NoReturn): Promise<UpdateReceipt<NameOf<Descriptor>>>;
  /**
   * Updates a record addressed by alternate key and reads it back in the same request.
   * @param address - An address from `byKey`.
   * @param patch - Update-valid fields other than the key members.
   * @param options - Mutation options with a required `return` projection callback.
   * @returns The projected row after the update.
   */
  update<Address extends AlternateKeyAddress<NameOf<Descriptor>>, Patch extends KeyedPayload<UpdateOf<Descriptor>, AddressShape<MembersOf<Address>>>, Shape extends object>(address: Address, patch: Patch & ExactKeys<Patch, KeyedPayload<UpdateOf<Descriptor>, AddressShape<MembersOf<Address>>>>, options: KeyedUpdateOptions & WithReturn<Descriptor, Shape>): Promise<RowOf<Descriptor, Shape, {}>>;
  /**
   * Deletes a record by identifier or alternate key. It does not read first.
   * @param address - Identifier or alternate-key address.
   * @param options - Mutation options; `ifMatch` makes the delete conditional on a version.
   * @returns A `DeleteReceipt`. A rejected or lost request is not repeated unless `replay` was asserted.
   */
  delete(address: EntityAddress<NameOf<Descriptor>>, options?: DeleteOptions): Promise<DeleteReceipt<NameOf<Descriptor>>>;
  /**
   * Creates or updates a record through an alternate key, letting the server decide, with no condition. The body is limited to fields valid on both branches; a create-required field that is not update-valid makes the shape `never`, so choose an explicit mode.
   * @param address - An alternate-key address from `byKey` (a `Guid` is rejected with `KEY_ADDRESS_REQUIRED`).
   * @param input - Fields valid on both branches, without the key members.
   * @param options - Mutation options without `ifMatch`; `replay: 'caller-asserted-idempotent'` is a reasonable assertion for an upsert by key.
   * @returns An `UpsertReceipt`; `operation` is `'created'` only for HTTP 201, otherwise `'unknown'`.
   * @example
   * ```ts
   * const key = accounts.byKey({ new_externalref: 'SYN-001' });
   * const receipt = await accounts.upsert(key, { name: 'Example Account' });
   * // receipt.operation is 'created' only for HTTP 201; a 200 or 204 reports 'unknown'.
   * ```
   */
  upsert<Address extends AlternateKeyAddress<NameOf<Descriptor>>, Input extends KeyedUpsert<Descriptor, MembersOf<Address>, 'upsert'>>(address: Address, input: Input & ExactKeys<Input, KeyedUpsert<Descriptor, MembersOf<Address>, 'upsert'>>, options?: UpsertOptions<'upsert'>): Promise<UpsertReceipt<NameOf<Descriptor>>>;
  /**
   * Creates a record through an alternate key and fails if it already exists. Sent as a POST to the entity set with the key values in the body; Dataverse enforces key uniqueness and refuses a duplicate with 412 (`PRECONDITION_FAILED`, outcome `failed`). No read happens first.
   * @param address - An alternate-key address whose members are create-valid.
   * @param input - Create-valid fields without the key members; create-required fields must be present.
   * @param options - `mode: 'create-only'` plus the other mutation options.
   * @returns An `UpsertReceipt` whose `operation` is `'created'`.
   */
  upsert<Address extends AlternateKeyAddress<NameOf<Descriptor>>, Input extends KeyedUpsert<Descriptor, MembersOf<Address>, 'create-only'>>(address: Address, input: Input & ExactKeys<Input, KeyedUpsert<Descriptor, MembersOf<Address>, 'create-only'>>, options: UpsertOptions<'create-only'> & { readonly mode: 'create-only' }): Promise<UpsertReceipt<NameOf<Descriptor>>>;
  /**
   * Updates a record through an alternate key and fails if it does not exist (`If-Match: *`).
   * @param address - An alternate-key address.
   * @param input - Update-valid fields without the key members; at least one is required.
   * @param options - `mode: 'update-only'` plus the other mutation options.
   * @returns An `UpsertReceipt`.
   */
  upsert<Address extends AlternateKeyAddress<NameOf<Descriptor>>, Input extends UpdateOnlyPayload<UpdateOf<Descriptor>, AddressShape<MembersOf<Address>>>>(address: Address, input: Input & ExactKeys<Input, UpdateOnlyPayload<UpdateOf<Descriptor>, AddressShape<MembersOf<Address>>>>, options: UpsertOptions<'update-only'> & { readonly mode: 'update-only' }): Promise<UpsertReceipt<NameOf<Descriptor>>>;
  /**
   * Builds a validated alternate-key address from a generated key descriptor. Every member of the key is required and validated once; no key syntax is ever written by hand.
   * String members must be non-empty and free of characters Dataverse does not support in keys.
   * @param key - A key descriptor such as `Account.Keys.new_externalref_key`.
   * @param values - A value for every member of that key.
   * @returns An `AlternateKeyAddress` for `get`, `update`, `delete` and `upsert`.
   * @throws A `query` error with code `KEY_DESCRIPTOR_FOREIGN`, `KEY_MEMBER_UNKNOWN`, `KEY_MEMBER_MISSING`, `KEY_VALUE_INVALID`, `KEY_VALUE_CHARACTER_UNSUPPORTED` or `KEY_MEMBER_UNSUPPORTED`.
   */
  byKey<Key extends KeyOf<Descriptor>, Values extends KeyValues<Descriptor, Key>>(key: Key, values: Values & ExactKeys<Values, KeyValues<Descriptor, Key>>): AlternateKeyAddress<NameOf<Descriptor>, KeyMembers<Descriptor, Key>>;
  /**
   * Builds an address from values alone; the member names must match exactly one generated key, otherwise pass the key descriptor.
   * @param values - A value for every member of one generated key.
   * @returns An `AlternateKeyAddress`.
   * @throws A `query` error with code `KEY_UNKNOWN` (no key matches), `KEY_AMBIGUOUS` (several keys match) or the value errors of the descriptor overload.
   */
  byKey<Values extends KeyShapes<Descriptor>>(values: Values & KeyGuard<Values, KeyShapes<Descriptor>>): AlternateKeyAddress<NameOf<Descriptor>, Extract<keyof Values, string>>;
  /**
   * Binds a record identifier to this client, giving access to File, Image, relationship and rollup operations. It sends nothing and does not check that the record exists.
   * @param id - A `Guid` of this entity.
   * @returns A `RecordHandle`.
   * @throws A `query` error with code `ADDRESS_INVALID` when `id` is not an identifier.
   */
  record(id: Guid<NameOf<Descriptor>>): RecordHandle<Descriptor, Schema>;
}
export type { UpdateKeys };
