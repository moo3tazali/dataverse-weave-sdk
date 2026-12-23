export { getDuplicateKind, getServerErrorDetails, getTransportErrorCause, type DuplicateKind, type ServerErrorDetails } from './server-error.js';
export type { HttpRequest, HttpResponse, HttpTransport } from './transport.js';
import type { AnyEntityDescriptorShape, ChoiceDomain, LookupFieldKeys, WritableLookupTargets } from './schema/types.js';
export type { BooleanManagedProperty, BooleanManagedPropertyWrite, ChoiceDomain, CreateInput, EmailFacet, EntityRow, FacetTargets, Lookup, ReadFields, ResolvedLookup, RowMeta, Schema, SchemaFacets, UnscopedGuid, UpdateInput } from './schema/types.js';
export { createSchema } from './schema/register.js';
export { dateOnly, instant, wallClock } from './internal/temporal.js';
export type { AggregateBuilder, AggregateRow, ConditionalGetResult, ConditionalReadOptions, ExecutionOptions, FilterBuilder, Page, ExpandedCollection, Predicate, QueryBuilder, QueryDefinition, RecordQueryBuilder, RowOf } from './read/types.js';
export type { FetchPage, FetchXmlModule, FetchXmlQueryOptions } from './fetchxml/types.js';
export type {
  ActivitiesModule, AttachmentInput, AttachmentReceipt, EmailDraftEvidence, EmailExecutionOptions, EmailHandle, EmailInput, EmailModule, EmailPartyTarget, EmailRegarding, EmailRoleTarget, EmailSender, EmailSenderTarget, EmailTemplateTarget, PartyList, SystemUserIdText, SendEmailReceipt, SendFromTemplateInput,
} from './activities/types.js';
export type { FetchResultDecoder, FetchRow } from './fetchxml/result-descriptor.js';

/**
 * A record id (GUID text) branded with the logical name of the table it identifies, for example `Guid<'account'>`.
 * At runtime it is a plain string; the brand only stops the id of one table from being used for another (it is invariant in `Entity`).
 * Create one with `guid`; ids read from rows (`row.id`) are already branded.
 */
export type Guid<Entity extends string> = string & {
  /** Type-only brand carrying the entity logical name. It does not exist at runtime. */
  readonly __guidEntity: Entity;
  /** Type-only brand that makes `Guid` invariant in `Entity`, so `Guid<'account'>` is not assignable to `Guid<string>`. It does not exist at runtime. */
  readonly __guidInvariant: (entity: Entity) => Entity;
};
/**
 * A reference to one record: the logical name of its table together with its branded id.
 * Build it with `ref`. It distributes over unions, so `EntityRef<'account' | 'contact'>` is
 * `EntityRef<'account'> | EntityRef<'contact'>`; this is what a polymorphic lookup (owner, customer, regarding) takes to say which table the id belongs to.
 */
export type EntityRef<Entity extends string> = Entity extends string ? {
  /** Logical name of the table the id belongs to, for example `account`. */
  readonly entity: Entity;
  /** Record id, branded with the same entity. */
  readonly id: Guid<Entity> } : never;
/** Any entity reference (`ref(descriptor, id)` of any entity). `EntityRef<string>` would reject a branded `Guid<"account">` (Guid is invariant in its entity), so this shape is structural. */
export interface AnyEntityRef {
  /** Logical name of the referenced table. */
  readonly entity: string;
  /** Record id as text. This loose shape does not check that it is a GUID. */
  readonly id: string }
/**
 * What the generated metadata established about the kind of table and its concurrency support. Every member is evidence from metadata; an absent profile means the schema does NOT know
 * (hand-written schemas and descriptors generated before the profile existed), which is never treated as a `standard` table.
 */
export interface TableProfile {
  /** `standard` (the certified default), `elastic` (partitioned NoSQL storage: changesets are not atomic, a PATCH without `If-Match` replaces the whole record) or `virtual` (rows come from an external provider). */
  readonly kind: 'standard' | 'elastic' | 'virtual';
  /** Whether Dataverse reports optimistic concurrency (row version / ETag checks) for the table. Absent when the metadata did not say. */
  readonly concurrency?: boolean;
}
/** Identity of one Dataverse table as the generated schema knows it. Every value comes from metadata, never from naming conventions. */
export interface EntityHeader<Entity extends string> {
  /** Table logical name, lower case, for example `account`. */
  readonly logicalName: Entity;
  /** Web API entity set name used in request URLs, for example `accounts`. It is taken from metadata and is not derived from the logical name. */
  readonly entitySetName: string;
  /** Logical name of the primary key column, for example `accountid`. Its value is what rows expose as `id`. */
  readonly primaryIdField: string;
  /** Logical name of the primary name column, absent when the metadata does not establish one. A query with no explicit `select` reads only this column (when it is readable). */
  readonly primaryNameField?: string;
  /** The kind of table and its concurrency support, when the metadata established them. Absent means unknown: features that need a verified table kind (atomic changesets, upsert) refuse an unknown table. */
  readonly profile?: TableProfile;
}
/** Entity header plus the Web API navigation property used for `@odata.bind`; never guessed from the attribute name. */
export interface LookupTarget<Entity extends string> extends EntityHeader<Entity> {
  /** Single-valued navigation property used for `@odata.bind` when writing the lookup. Absent when metadata does not establish it, and then a write fails with `LOOKUP_NAVIGATION_MISSING` instead of guessing. */
  readonly navigation?: string }
/** A lookup column that can reference exactly one table. */
export interface SingleLookupHeader<Target extends string> {
  /** Discriminant: the lookup has exactly one target table. */
  readonly kind: 'single';
  /** The one table the lookup references, with the navigation property used to bind it. */
  readonly target: LookupTarget<Target> }
/** A lookup column that can reference several tables, such as owner, customer or regarding. */
export interface PolymorphicLookupHeader<Target extends string> {
  /** Discriminant: the lookup may reference several tables. */
  readonly kind: 'polymorphic';
  /** Permitted target tables keyed by logical name. A write names the one it means with `ref`. */
  readonly targets: { readonly [Entity in Target]: LookupTarget<Entity> } }
/** Either lookup shape. Check `kind` (`single` or `polymorphic`) to narrow it. */
export type LookupFieldHeader<Target extends string> = SingleLookupHeader<Target> | PolymorphicLookupHeader<Target>;
/**
 * The value type a write accepts for a lookup with this header: a `Guid` of the target for a single-target lookup, an {@link EntityRef} for a polymorphic one.
 * A polymorphic target whose generated header has no `navigation` can be read but not written, so it is not accepted.
 * Both include `null`, but generated field types accept `null` only for lookups the schema marks as clearable (polymorphic lookups never are).
 */
export type LookupWrite<Header> = Header extends SingleLookupHeader<infer Target>
  ? Guid<Target> | null
  : Header extends { readonly kind: 'polymorphic' } ? EntityRef<WritableLookupTargets<Header>> | null : never;
/**
 * The shape of one generated entity descriptor: the table header, its column, relationship and key descriptors, and optional File and Image columns.
 * Applications normally use the generated constants (`Account`) rather than naming this type.
 */
export interface EntityDescriptor<Entity extends string, FieldMap extends object, RelationshipMap extends object = {}, KeyMap extends object = {}, Binary extends object = {}> {
  /** Table identity: logical name, entity set name and the primary id and name columns. */
  readonly header: EntityHeader<Entity>;
  /** Column descriptors keyed by logical name. Capability flags (`read`, `create`, `update`, `filter`, `required`, `clearable`) decide what the typed API allows. */
  readonly fields: FieldMap;
  /** Relationship descriptors keyed by Web API navigation property name. */
  readonly relationships: RelationshipMap;
  /** Alternate key descriptors keyed by key name. Each lists the columns that together identify a row. */
  readonly keys: KeyMap;
  /** File and Image columns (never scalar fields). Present only when the entity has such columns. */
  readonly binary?: Binary;
  /** Generated aliases of `fields` / `relationships` / `keys`: `Account.Fields.name === Account.fields.name`. */
  readonly Fields?: FieldMap;
  /** Generated alias of `relationships`: `Account.Relationships.x` is the same entry as `Account.relationships.x`. */
  readonly Relationships?: RelationshipMap;
  /** Generated alias of `keys`: `Account.Keys.new_externalref_key` is the same entry as `Account.keys.new_externalref_key`. */
  readonly Keys?: KeyMap;
}
type AnyEntityDescriptor = AnyEntityDescriptorShape;
/**
 * Maps a registry of descriptors to itself, but only keeps an entry whose registry key equals the logical name in its own header; any other entry becomes `never`.
 * It is how `createSchema` makes a mislabelled registry a compile-time error.
 */
export type RegisteredDescriptors<Descriptors extends Record<string, AnyEntityDescriptor>> = {
  readonly [RegisteredName in keyof Descriptors]: Descriptors[RegisteredName] extends { readonly header: EntityHeader<infer LogicalName> }
    ? RegisteredName extends LogicalName ? Descriptors[RegisteredName] : never
    : never;
};
/** The write type of lookup field `Field` of entity `Entity` in a descriptor registry, that is the {@link LookupWrite} of that field's lookup header. */
export type LookupWriteFromRegistry<
  Descriptors extends Record<string, AnyEntityDescriptor>,
  Entity extends keyof Descriptors,
  Field extends LookupFieldKeys<Descriptors[Entity]>,
> = LookupWrite<LookupHeaderOf<Descriptors[Entity]['fields'][Field & keyof Descriptors[Entity]['fields']]>>;
type LookupHeaderOf<Field> = Field extends { readonly lookup: infer Header } ? Header : never;
/**
 * A known numeric choice (option set) value branded with its domain id, so a number from one option set does not fit another.
 * At runtime it is the plain number. Take values from the generated constants (`AccountIndustry.Accounting`) or from `choiceValue`.
 */
export type ChoiceValue<Domain extends string, Value extends number = number> = Value & {
  /** Type-only brand carrying the choice domain id. It does not exist at runtime. */
  readonly __choiceDomain: Domain;
  /** Type-only brand that keeps `ChoiceValue` invariant in `Domain`. It does not exist at runtime. */
  readonly __choiceInvariant: (domain: Domain) => Domain;
};
/**
 * READ-ONLY evidence of a numeric choice value the generated metadata does not know. The domain brand is
 * type-only: a runtime value is exactly `{ kind: 'unknown-choice', value }` and carries no domain string.
 * It is never accepted as a write value; use `choiceValue(domain, n, { allowUnknown: true })` to opt in.
 */
export type UnknownChoice<Domain extends string> = {
  /** Discriminant for a choice number the generated metadata does not list. */
  readonly kind: 'unknown-choice';
  /** The number Dataverse returned, kept exactly as received. */
  readonly value: number;
  /** Type-only brand tying the value to its choice domain. It does not exist at runtime. */
  readonly __unknownChoiceDomain: (domain: Domain) => Domain;
};
/** Explicit, domain-bound write of a numeric value that generated metadata does not know. */
export type ChoiceWrite<Domain extends string> = {
  /** Discriminant for an explicit write of a number the generated metadata does not list. */
  readonly kind: 'choice-write';
  /** Choice domain id this write is bound to, so the number cannot be sent to another option set's column. */
  readonly domain: Domain;
  /** The number to write. Dataverse still validates it. */
  readonly value: number;
};
/**
 * Exact decimal text for Money and Decimal columns, for example `'1250.25'`.
 * A plain string at runtime, branded so a JavaScript `number` never fits; create one with {@link decimal} or {@link money}. Read values are the response text, never rounded.
 */
export type DecimalString = string & {
  /** Type-only brand. It does not exist at runtime. */
  readonly __decimal: 'decimal' };
/** Alias of {@link DecimalString}, kept for existing code. Money and Decimal columns share one type because the currency belongs to the record, not to the value; prefer `DecimalString`. */
export type Money = DecimalString; // Historical probe alias; canonical public type is DecimalString.
/**
 * Exact text of a signed 64-bit integer (BigInt column), for example `'9223372036854775807'`.
 * A plain string at runtime, branded so a `number` that cannot hold the value never fits; create one with {@link int64}.
 */
export type Int64String = string & {
  /** Type-only brand. It does not exist at runtime. */
  readonly __int64: 'int64' };
/** A calendar date as `YYYY-MM-DD`, with no time and no zone, for DateOnly columns. Create one with {@link dateOnly}. */
export type DateOnlyString = string & {
  /** Type-only brand. It does not exist at runtime. */
  readonly __dateOnly: 'dateOnly' };
/** An absolute point in time as ISO 8601 text with `Z` or a numeric offset, for UserLocal date-time columns. Create one with {@link instant}. */
export type InstantString = string & {
  /** Type-only brand. It does not exist at runtime. */
  readonly __instant: 'instant' };
/** Local date and time components without any zone, `YYYY-MM-DDTHH:mm:ss[.fraction]`, for TimeZoneIndependent columns. It reads the same for every user and is not an instant. Create one with {@link wallClock}. */
export type WallClockString = string & {
  /** Type-only brand. It does not exist at runtime. */
  readonly __wallClock: 'wallClock' };
/**
 * An entity version (ETag) taken from `row.$meta.etag`, used as `ifMatch` to make an update or delete fail when the row has changed.
 * Treat it as opaque: never parse, compare or build one. Obtain it with `requireEtag`.
 */
export type Etag = string & {
  /** Type-only brand. It does not exist at runtime. */
  readonly __etag: 'etag' };
/**
 * What is known about whether the server applied a request. `not-submitted`: nothing was sent. `unknown`: the request was sent but no authoritative answer came back, so it may or may not have been applied.
 * `succeeded`: the server accepted it. `failed`: the server rejected it. After `unknown`, reconcile before repeating a write. Same four values as {@link ErrorOutcome}.
 */
export type Outcome = 'not-submitted' | 'unknown' | 'succeeded' | 'failed';
/**
 * The result of a row count. `exact`: `value` is the real count. `capped`: Dataverse stopped counting at its documented limit (5,000), `value` is a lower bound and `limit` says where counting stopped.
 * `unknown`: the service did not say whether the value is exact; `value` may be present, with a `reason`. Report a capped or unknown count as partial, never as a total.
 */
export type CountResult =
  | {
      /** Discriminant: `value` is the real total. */
      readonly certainty: 'exact';
      /** The exact count. */
      readonly value: number }
  | {
      /** Discriminant: Dataverse stopped counting at its limit, so `value` is a lower bound. */
      readonly certainty: 'capped';
      /** Lower bound on the count: Dataverse stopped counting here. */
      readonly value: number;
      /** The counting limit Dataverse applied, in rows. */
      readonly limit: number }
  | {
      /** Discriminant: the service did not say whether `value` is exact. */
      readonly certainty: 'unknown';
      /** A count the service returned without proof that it is exact. Absent when no count was provided. */
      readonly value?: number;
      /** Why certainty is missing: the response carried no limit metadata, no count was provided, or the feature does not support counts. */
      readonly reason: 'limit-metadata-missing' | 'not-provided' | 'unsupported' };
export type {
  AlternateKeyAddress, CreateOnlyPayload, CreateOptions, CreateReceipt, DeleteOptions, DeleteReceipt, EntityAddress, FileHandle, GuidUpdateOptions,
  ImageHandle, KeyedPayload, KeyedUpdateOptions, MutationOptions, RecordHandle, ReturnBuilder, ReturnProjection, UpdateOnlyPayload, UpdateReceipt,
  RollupResult, UpsertInput, UpsertMode, UpsertOptions, UpsertReceipt,
} from './write/types.js';
export type { CollectionRelationshipHandle, RelationshipHandleOf, RelationshipIdentity, RelationshipReceipt, RelationshipWriteOptions, SingleRelationshipHandle } from './relationships/types.js';
export type { RelationshipDescriptor, SchemaDefinition } from './schema/types.js';
export type {
  AutocompleteResult, DynamicSearchDocument, DynamicSearchHit, SearchAutocompleteRequest, SearchAutocompleteRequestAnyEntity, SearchDocument, SearchHit, SearchModule, SearchPage, SearchQueryRequest, SearchQueryRequestAnyEntity, SearchScopeInput, SearchStatistics, SearchStatus, SearchSuggestRequest, SearchSuggestRequestAnyEntity, SuggestResult,
} from './search/types.js';
export type { SqlBuilder, SqlBuilderRow, SqlModule, SqlQueryOptions, SqlRawOptions } from './sql/types.js';
export type { EntityHandle, IterateOptions, ListOptions, PlainReadOptions } from './read/types.js';
export type { OperationMethod, OperationsModule, OperationsOf } from './operations/types.js';
export type { SystemViews, UserViews, ViewsModule } from './views/types.js';
export type {
  BinaryDeleteReceipt, BinaryDownload, BinaryHttpRequest, BinaryHttpResponse, BinarySource, BinaryTransport, BinaryUpload, ByteReadable, ByteReader,
  FileInfo, ImageDownloadOptions, ImageInfo, TransferOptions, UploadReceipt,
} from './files/types.js';
export type { LongQueryExecutor } from './internal/long-query.js';
/**
 * The redacted head of a response that arrived but whose body could not be read, as a transport reports it inside a {@link TransportFailure}.
 * It holds only what the SDK may safely read: no body and no credentials.
 */
export interface SafeResponseHead {
  /** HTTP status code, an integer from 100 to 599. */
  readonly status: number;
  /** URL the response came from after redirects. It must be an `http` or `https` URL without credentials or fragment, and the SDK requires it to stay on the organization origin. */
  readonly finalUrl: string;
  /** Response headers. Names must be valid header tokens and values must not contain CR, LF or NUL. The built-in transport keeps only `content-type`, `retry-after`, `req_id` and `x-ms-service-request-id`, each cut to 256 characters. */
  readonly headers: Readonly<Record<string, string>> }
/**
 * The shape a custom {@link HttpTransport} may reject with to tell the SDK how far a request got. Any other rejection is normalized to a `transport` error with code `TRANSPORT_FAILURE` and outcome `unknown`.
 * Recognize one with {@link isTransportFailure}.
 */
export interface TransportFailure {
  /** Discriminant that marks the object as a transport failure. */
  readonly kind: 'transport-failure';
  /** Where the failure happened: `before-send` (nothing left the process, reported as outcome `not-submitted`), `after-send` or `body`. When absent, the declared `outcome` decides. */
  readonly phase?: 'before-send' | 'after-send' | 'body';
  /** Head of a response that was received. A 2xx head means the server accepted the request but the body was unreadable (outcome `succeeded`); any other status is reported as the ordinary HTTP error. */
  readonly responseHead?: SafeResponseHead;
  /** What the transport asserts about the request. Used only when no response head is present and `phase` is not `before-send`. */
  readonly outcome: Outcome }

const GUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
interface DescriptorLike<Entity extends string> { readonly header: { readonly logicalName: Entity } }
function descriptorEntity(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const name = (value as { readonly header?: { readonly logicalName?: unknown } }).header?.logicalName;
  return typeof name === 'string' ? name : undefined;
}

/**
 * Validates GUID text and brands it with the entity of a generated descriptor, for example `guid(Account, raw)`. This is the normal path for ids that arrive as plain strings.
 * The text is returned unchanged (its case is kept) and is not checked against the server.
 *
 * @example
 * ```ts
 * const accountId = guid(Account, '00000000-0000-0000-0000-000000000001'); // Guid<'account'>
 * ```
 * @param descriptor - A generated entity descriptor; only `header.logicalName` is read.
 * @param value - GUID text in the 8-4-4-4-12 hexadecimal form, in either letter case. Braces and missing hyphens are rejected.
 * @returns The same string, typed as `Guid<Entity>`.
 * @throws TypeError when `value` is not GUID text or `descriptor` has no `header.logicalName`.
 */
export function guid<Entity extends string>(descriptor: DescriptorLike<Entity>, value: string): Guid<Entity>;
/**
 * Validates GUID text and brands it with an explicit entity name, for hand-authored schemas or tables without a descriptor, for example `guid<'systemuser'>(raw)`.
 * The type argument is not checked against anything at runtime.
 *
 * @param value - GUID text in the 8-4-4-4-12 hexadecimal form.
 * @returns The same string, typed as `Guid<Entity>`.
 * @throws TypeError when `value` is not GUID text.
 */
export function guid<Entity extends string>(value: string): Guid<Entity>;
export function guid(first: unknown, second?: unknown): string {
  const value = typeof first === 'string' ? first : second;
  if (typeof value !== 'string' || !GUID_PATTERN.test(value) || (typeof first !== 'string' && descriptorEntity(first) === undefined)) throw new TypeError('Invalid GUID');
  return value;
}

/**
 * Builds a reference to one record from a generated descriptor and its branded id, for example `ref(Account, accountId)`.
 * Use it where a lookup can point at several tables (owner, customer, regarding): the reference keeps the target table together with the id.
 *
 * @param descriptor - A generated entity descriptor; only `header.logicalName` is read.
 * @param id - Record id branded for the same entity; see `guid`.
 * @returns A frozen `{ entity, id }` reference. The id is not validated again.
 * @throws TypeError when `descriptor` has no `header.logicalName`.
 */
export function ref<Entity extends string>(descriptor: DescriptorLike<Entity>, id: Guid<NoInfer<Entity>>): EntityRef<Entity>;
/**
 * Builds a reference from an entity logical name and its branded id, for example `ref('systemuser', userId)`.
 *
 * @param entity - Entity logical name. It is not checked against a schema here; the write that receives the reference checks it against the lookup's permitted targets.
 * @param id - Record id branded for the same entity; see `guid`.
 * @returns A frozen `{ entity, id }` reference.
 * @throws TypeError when `entity` is neither a string nor a descriptor with `header.logicalName`.
 */
export function ref<Entity extends string>(entity: Entity, id: Guid<NoInfer<Entity>>): EntityRef<Entity>;
export function ref(entity: unknown, id: unknown): unknown {
  const name = typeof entity === 'string' ? entity : descriptorEntity(entity);
  if (name === undefined) throw new TypeError('Invalid entity reference target');
  return Object.freeze({ entity: name, id });
}

/**
 * Brands a number as a known value of a choice domain after checking it against the list of known values. Generated constants (`AccountIndustry.Accounting`) are the normal way to get a `ChoiceValue`; use this for hand-authored schemas.
 *
 * @param domain - Choice domain id, for example `global:new_sharedcategory` or `local:account.industrycode`.
 * @param value - The number to brand; must be a safe integer.
 * @param allowedValues - The numbers the domain is known to contain.
 * @returns The same number, typed as `ChoiceValue<Domain>`.
 * @throws TypeError when `value` is not a safe integer.
 * @throws RangeError when `value` is not in `allowedValues`.
 */
export function choiceValue<Domain extends string, const Values extends readonly number[]>(domain: Domain, value: Values[number], allowedValues: Values): ChoiceValue<Domain>;
/**
 * Creates an explicit write of a number the generated metadata does not list. Dataverse still validates it, and the result is accepted only where the type allows a `ChoiceWrite`.
 *
 * @param domain - Choice domain id the number belongs to.
 * @param value - The number to write; must be a safe integer.
 * @param options - Pass `{ allowUnknown: true }` to opt in; the opt-in is deliberate and explicit.
 * @returns A frozen `{ kind: 'choice-write', domain, value }` object.
 * @throws TypeError when `value` is not a safe integer.
 */
export function choiceValue<Domain extends string>(domain: Domain, value: number, options: { readonly allowUnknown: true }): ChoiceWrite<Domain>;
/**
 * Same as the string-domain form, taking a generated `ChoiceDomain` object (for example `AccountIndustryDomain`); the write is bound to its `id`.
 *
 * @param domain - A generated choice domain; its `id` is used.
 * @param value - The number to write; must be a safe integer.
 * @param options - Pass `{ allowUnknown: true }` to opt in.
 * @returns A frozen `{ kind: 'choice-write', domain, value }` object.
 * @throws TypeError when `value` is not a safe integer.
 */
export function choiceValue<Domain extends string, Values extends number>(domain: ChoiceDomain<Domain, Values>, value: number, options: { readonly allowUnknown: true }): ChoiceWrite<Domain>;
export function choiceValue<Domain extends string>(domain: Domain | ChoiceDomain<Domain, number>, value: number, allowedValuesOrUnknown: readonly number[] | { readonly allowUnknown: true }): ChoiceValue<Domain> | ChoiceWrite<Domain> {
  if (!Number.isSafeInteger(value)) throw new TypeError('Choice value must be a safe integer');
  const id = typeof domain === 'string' ? domain : domain.id;
  if ('allowUnknown' in allowedValuesOrUnknown) return Object.freeze({ kind: 'choice-write', domain: id as Domain, value });
  if (!allowedValuesOrUnknown.includes(value)) throw new RangeError(`Choice value is not registered for domain ${id}`);
  return value as ChoiceValue<Domain>;
}

/**
 * Returns the plain number of a choice value, whether it is a known `ChoiceValue` or a read-only `UnknownChoice`.
 *
 * @param value - A choice read from a row.
 * @returns The choice number.
 */
export function choiceNumber<Domain extends string>(value: ChoiceValue<Domain> | UnknownChoice<Domain>): number {
  return typeof value === 'number' ? value : value.value;
}

const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;

/**
 * Validates exact decimal text and brands it as a {@link DecimalString}. The text is sent as an unquoted JSON number, so the digits written are the digits Dataverse parses.
 * Accepted: an optional minus sign, an integer part without leading zeros, and an optional fraction (`'0'`, `'-12.50'`). Rejected: `+`, exponents, a leading or trailing `.`, spaces and leading zeros. The scale is not limited here.
 *
 * @param value - Decimal text.
 * @returns The same string, typed as `DecimalString`.
 * @throws TypeError when `value` is not valid decimal text.
 */
export function decimal(value: string): DecimalString {
  if (!DECIMAL.test(value)) throw new TypeError('Invalid decimal text');
  return value as DecimalString;
}

/**
 * Validates exact decimal text for a Money column; identical to {@link decimal} (Money and Decimal columns share one type).
 *
 * @param value - Decimal text, for example `'1250.25'`.
 * @returns The same string, typed as `Money`.
 * @throws TypeError when `value` is not valid decimal text.
 */
export function money(value: string): Money {
  return decimal(value) as Money;
}

/**
 * Validates the text of a signed 64-bit integer and brands it as an {@link Int64String}. Digits only, with an optional minus sign and no leading zeros.
 *
 * @param value - Integer text between -9223372036854775808 and 9223372036854775807.
 * @returns The same string, typed as `Int64String`.
 * @throws TypeError when `value` is not integer text.
 * @throws RangeError when the integer is outside the signed 64-bit range.
 */
export function int64(value: string): Int64String {
  if (!/^-?(?:0|[1-9]\d*)$/.test(value)) throw new TypeError('Invalid Int64 text');
  const integer = BigInt(value);
  if (integer < INT64_MIN || integer > INT64_MAX) throw new RangeError('Int64 out of range');
  return value as Int64String;
}

/**
 * Normalizes a decimal: trailing fraction zeros are dropped (`'10.500'` becomes `'10.5'`) and negative zero becomes `'0'`. Pure text work; nothing is rounded.
 *
 * @param value - A validated decimal.
 * @returns The canonical text of the same value.
 */
export function decimalText(value: DecimalString): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole = '0', fraction = ''] = unsigned.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  const normalizedWhole = whole.replace(/^0+(?=\d)/, '');
  const body = trimmed ? `${normalizedWhole}.${trimmed}` : normalizedWhole;
  return body === '0' ? '0' : negative ? `-${body}` : body;
}

function decimalParts(value: string): { sign: bigint; digits: bigint; scale: number } {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole = '0', fraction = ''] = unsigned.split('.');
  return { sign: negative ? -1n : 1n, digits: BigInt(`${whole}${fraction}` || '0'), scale: fraction.length };
}

/**
 * Compares two decimals exactly, independent of scale (`'1.0'` equals `'1'`), with no floating-point conversion.
 *
 * @param left - First decimal.
 * @param right - Second decimal.
 * @returns -1 when `left` is smaller, 1 when it is larger, 0 when the values are equal.
 */
export function decimalCompare(left: DecimalString, right: DecimalString): -1 | 0 | 1 {
  const a = decimalParts(left);
  const b = decimalParts(right);
  const scale = Math.max(a.scale, b.scale);
  const leftValue = a.sign * a.digits * 10n ** BigInt(scale - a.scale);
  const rightValue = b.sign * b.digits * 10n ** BigInt(scale - b.scale);
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

function exactBinary64(value: number): { numerator: bigint; denominator: bigint } {
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, value);
  const raw = bits.getBigUint64(0);
  const exponent = Number((raw >> 52n) & 0x7ffn);
  const fraction = raw & ((1n << 52n) - 1n);
  const significand = exponent === 0 ? fraction : fraction | (1n << 52n);
  const power = (exponent === 0 ? -1022 : exponent - 1023) - 52;
  const signed = raw >> 63n ? -significand : significand;
  return power >= 0 ? { numerator: signed << BigInt(power), denominator: 1n } : { numerator: signed, denominator: 1n << BigInt(-power) };
}

/**
 * Converts a decimal to a JavaScript `number`. By default the conversion must be exact: use it for display only after deciding that precision loss is acceptable.
 *
 * @param value - A validated decimal.
 * @param allowLoss - Exactly `true` returns the nearest binary64 value even if digits are lost. Default `false`; any other value is treated as `false`, so a value that binary64 cannot represent exactly is rejected.
 * @returns The number.
 * @throws RangeError when the value is not finite as a number, or when it cannot be represented exactly and `allowLoss` is not `true`.
 */
export function decimalToNumber(value: DecimalString, allowLoss = false): number {
  // Only the boolean `true` permits loss; any other value (including a truthy string or object that a typed caller cannot pass) keeps the conversion exact.
  const converted = Number(value);
  if (!Number.isFinite(converted)) throw new RangeError('Decimal is not finite as a number');
  if (allowLoss !== true) {
    const decimalValue = decimalParts(value);
    const binaryValue = exactBinary64(converted);
    const left = decimalValue.sign * decimalValue.digits * binaryValue.denominator;
    const right = binaryValue.numerator * 10n ** BigInt(decimalValue.scale);
    if (left !== right) throw new RangeError('Decimal cannot be represented exactly as binary64');
  }
  return converted;
}

/**
 * Takes the version evidence of a row read with its ETag, for `ifMatch`. It never reads, refreshes or invents anything: a row without an ETag fails locally, before any request.
 * Mutation options validate the value again, and a wildcard `*` is never a version.
 *
 * @example
 * ```ts
 * const row = await accounts.get(accountId, (q) => q.select('name'));
 * if (row !== null) await accounts.update(accountId, { name: 'Renamed' }, { ifMatch: requireEtag(row) });
 * ```
 * @param row - A row whose `$meta.etag` is set.
 * @returns The row's ETag.
 * @throws TypeError when the row carries no ETag.
 */
export function requireEtag(row: { readonly $meta: { readonly etag?: Etag } }): Etag;
/**
 * Checks an ETag held as text (for example one stored from `row.$meta.etag`) and returns it branded.
 *
 * @param etag - ETag text. `null`, `undefined`, an empty string and `*` are rejected.
 * @returns The same string, typed as `Etag`.
 * @throws TypeError when no usable server-provided ETag is given.
 */
export function requireEtag(etag: string | null | undefined): Etag;
export function requireEtag(source: unknown): Etag {
  const value = typeof source === 'object' && source !== null ? (source as { readonly $meta?: { readonly etag?: unknown } }).$meta?.etag : source;
  if (typeof value !== 'string' || value === '' || value === '*') throw new TypeError('A server-provided ETag is required');
  return value as Etag;
}

/**
 * Type guard for the {@link TransportFailure} shape a custom transport may reject with. It checks the discriminant, the outcome and phase values and that any response head is safe (status 100 to 599, an http(s) URL without credentials, header-safe strings). It never throws.
 *
 * @param value - Any value, typically a caught rejection.
 * @returns `true` when `value` is a well-formed transport failure.
 */
export function isTransportFailure(value: unknown): value is TransportFailure {
  if (typeof value !== 'object' || value === null || !('kind' in value) || !('outcome' in value)) return false;
  const candidate = value as { kind?: unknown; outcome?: unknown; phase?: unknown; responseHead?: unknown };
  const validOutcome = candidate.outcome === 'not-submitted' || candidate.outcome === 'unknown' || candidate.outcome === 'succeeded' || candidate.outcome === 'failed';
  const validPhase = candidate.phase === undefined || candidate.phase === 'before-send' || candidate.phase === 'after-send' || candidate.phase === 'body';
  return candidate.kind === 'transport-failure' && validOutcome && validPhase && (candidate.responseHead === undefined || isSafeResponseHead(candidate.responseHead));
}

function isSafeResponseHead(value: unknown): value is SafeResponseHead {
  if (typeof value !== 'object' || value === null) return false;
  const head = value as { readonly status?: unknown; readonly finalUrl?: unknown; readonly headers?: unknown };
  if (!Number.isSafeInteger(head.status) || Number(head.status) < 100 || Number(head.status) > 599 || typeof head.finalUrl !== 'string' || !head.headers || typeof head.headers !== 'object' || Array.isArray(head.headers)) return false;
  try {
    const url = new URL(head.finalUrl);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) return false;
  } catch { return false; }
  return Object.entries(head.headers as Record<string, unknown>).every(([name, entry]) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && typeof entry === 'string' && !/[\r\n\0]/.test(entry));
}

/** What the SDK tells a bearer provider about the token it needs. It deliberately carries no URL, body or impersonated user. */
export interface TokenRequestContext {
  /** Validated organization origin, for example `https://example.crm.dynamics.com`: scheme and host only, no trailing path. */
  readonly origin: string;
  /** What the request is for: `read`, `write`, or `unknown` for raw requests. Informational. */
  readonly intent: 'read' | 'write' | 'unknown';
  /** Aborts when the caller's signal fires or the per-attempt `timeoutMs` elapses. Honor it to stop waiting for a token early. */
  readonly signal?: AbortSignal;
}
/** Passed to a provider's `invalidate` hook when Dataverse answered 401 to a token the provider supplied. */
export interface TokenInvalidationContext {
  /** Organization origin the rejected token was used for. */
  readonly origin: string;
  /** The token Dataverse rejected. It is sensitive: never log it. */
  readonly rejectedToken: string;
  /** Always `'unauthorized'`: the service answered HTTP 401. */
  readonly reason: 'unauthorized';
}
/**
 * A bearer-token provider. Before every request attempt the SDK asks it for a token for the organization origin and sends `Authorization: Bearer <token>`.
 * The built-in providers live in `dataverse-weave/node`; a browser app supplies its own backed by its sign-in library.
 */
export interface BearerAuthProvider {
  /** Discriminant for a bearer-token provider. */
  readonly kind: 'bearer';
  /**
   * Returns the raw access token without the `Bearer ` prefix: 1 to 65,536 printable ASCII characters, no whitespace. It is called before each HTTP attempt, including retries, so cache inside the provider.
   * Resolving `null`, an empty string or an unusable token fails the call with `AUTH_TOKEN_UNAVAILABLE` (kind `auth`, outcome `not-submitted`). Reject with a {@link DataverseError} of kind `auth` to report a token failure; any other thrown value is normalized to `AUTH_TOKEN_UNAVAILABLE` (kind `auth`, outcome `not-submitted` because nothing was sent yet; the thrown message is never copied into the error). A token failure is never replayed by the SDK's HTTP retry.
   */
  getToken(context: TokenRequestContext): Promise<string | null>;
  /** Optional hook called after Dataverse answers 401 to a token this provider supplied, so it can drop the cached token. It is called synchronously; its result is ignored and an error it throws is swallowed. The request that received the 401 is never replayed. */
  invalidate?(context: TokenInvalidationContext): undefined;
}
/** How a client authenticates: a {@link BearerAuthProvider}, or the browser session of the Dataverse origin. */
export type AuthProvider = BearerAuthProvider | {
  /** Discriminant for session authentication: no token is requested and the default transport sends same-origin credentials. Only for code running on the Dataverse origin. */
  readonly kind: 'session' };
/** A Microsoft Entra object id (GUID text) branded so an arbitrary string cannot be used as a caller identity. Create one with {@link entraObjectId}. */
export type EntraObjectId = string & {
  /** Type-only brand. It does not exist at runtime. */
  readonly __entraObjectId: 'entra-object-id' };
const ENTRA_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/**
 * Validates the shape of a Microsoft Entra object id for `withCaller`. No directory lookup and no network call is made.
 *
 * @param raw - GUID text in the 8-4-4-4-12 hexadecimal form.
 * @returns The same string, typed as `EntraObjectId` (its case is kept).
 * @throws TypeError when `raw` is not GUID text.
 */
export function entraObjectId(raw: string): EntraObjectId {
  if (!ENTRA_ID.test(raw)) throw new TypeError('Invalid Entra object identifier');
  return raw as EntraObjectId;
}
/**
 * The user to act as with `client.withCaller(...)`: exactly one of an Entra object id (canonical) or a Dataverse `systemuser` id.
 * The authenticated principal needs the privilege to act on behalf of another user, and effective permissions are the intersection of both users' privileges.
 */
export type CallerIdentity =
  | {
      /** The caller's Microsoft Entra object id; sent as the `CallerObjectId` header. */
      readonly entraObjectId: EntraObjectId;
      /** Forbidden together with `entraObjectId`: a caller has exactly one identity. */
      readonly systemUserId?: never }
  | {
      /** The caller's Dataverse `systemuser` id; sent as the `MSCRMCallerID` header. */
      readonly systemUserId: Guid<'systemuser'>;
      /** Forbidden together with `systemUserId`: a caller has exactly one identity. */
      readonly entraObjectId?: never };
/** Options mixin for operations that support Dataverse duplicate detection (create, and update by `Guid`). */
export interface DuplicateDetectionOptions {
  /** `'prevent'` asks Dataverse to apply your duplicate detection rules before saving (the SDK sends `MSCRM.SuppressDuplicateDetection: false`). Omit it to get the platform default. It is a rule check, not a uniqueness guarantee. */
  readonly duplicateDetection?: 'prevent' }
/** Options mixin for operations where duplicate detection is not available (for example delete, upsert and relationship writes). */
export interface NoDuplicateDetectionOptions {
  /** Not available here: typed as `never` so the option is rejected at compile time. */
  readonly duplicateDetection?: never }
/**
 * Bounds on how often the SDK repeats a request that is safe to repeat (typed reads, and writes only with an explicit replay assertion).
 * It repeats after a lost connection (`TRANSPORT_FAILURE`) or a 429, 502, 503 or 504, waiting the server's `Retry-After` or an exponential backoff with jitter. The values are SDK defaults, not Microsoft recommendations, and can only be tightened.
 */
export interface ReadRetryPolicy {
  /** Total attempts including the first, an integer from 1 to 3. Default 3. */
  readonly maxAttempts: number;
  /** Budget in milliseconds across all attempts and waits, an integer from 1 to 120,000. Default 120,000. A `Retry-After` longer than the remaining budget stops retrying and raises the `throttled` error. */
  readonly totalDeadlineMs: number;
}
export { createDataverseClient } from './client.js';
export type { ClientConnectionOptions, DataverseClient, RawModule, RawRequest, RawResponse, SafeDiagnosticEvent } from './client.js';
export type { Capability } from './capability.js';

/** The SDK feature area that raised an error, when it is specific to one. Client-wide failures (configuration, auth, transport) may carry no feature. */
export type ErrorFeature = 'odata' | 'search' | 'sql' | 'view' | 'fetchxml' | 'operation' | 'file' | 'image' | 'activity' | 'batch' | 'xrm' | 'raw';
/**
 * The closed set of error families. `configuration`: an invalid client option, URL, header or execution option, or a feature unsupported for this client. `auth`: no token could be obtained (a Dataverse 401 is `http`).
 * `query`: a query, filter, projection, key or payload failed local validation. `http`: Dataverse answered with an error status other than 412 and 429. `concurrency`: 412, the ETag no longer matches or the record already exists; `getDuplicateKind` tells them apart.
 * `throttled`: 429. `transport`: no usable response (connection lost, timeout, oversized response, redirect off the organization origin). `mapping`: the call worked but the response could not be mapped to a truthful result.
 * `batch`: a batch envelope could not be correlated with its operations. `cancelled`: the caller's `AbortSignal` fired.
 */
export type ErrorKind = 'configuration' | 'auth' | 'query' | 'http' | 'concurrency' | 'throttled' | 'transport' | 'mapping' | 'batch' | 'cancelled';
/**
 * What is known about the server after a failure. `not-submitted`: nothing was sent, so nothing can be duplicated. `failed`: Dataverse answered and rejected the request. `succeeded`: Dataverse accepted the request but the SDK could not use the response.
 * `unknown`: the request may or may not have been processed; reconcile before repeating a write.
 */
export type ErrorOutcome = 'not-submitted' | 'failed' | 'succeeded' | 'unknown';
/** The closed set of fields carried by every {@link DataverseError}. Every field is safe to log: none can hold a token, URL, request body, record value or server message text. */
export interface SafeErrorDetails {
  /** The error family. Branch on this, then on `code`. */
  readonly kind: ErrorKind;
  /** The SDK feature that raised the error, when specific to one. */
  readonly feature?: ErrorFeature;
  /** Stable machine-readable code in upper snake case, for example `PRECONDITION_FAILED`. Codes are part of the public contract; the message is not. */
  readonly code: string;
  /** What is known about the server: see {@link ErrorOutcome}. Check it before deciding whether a write may be repeated. */
  readonly outcome: ErrorOutcome;
  /** HTTP status Dataverse answered, present when a response head was seen. */
  readonly status?: number;
  /** The error code from the Dataverse error body (for example `0x80060882`), kept only when it has a safe form. Server message text is excluded from these safe details; explicit evidence is available separately through getServerErrorDetails. */
  readonly odataCode?: string;
  /** Milliseconds the service or token endpoint asked the caller to wait, converted from `Retry-After` (seconds or an HTTP date). */
  readonly retryAfterMs?: number;
  /** Correlation ids the service returned, keyed by header name (`req_id`, `x-ms-service-request-id`). Keep them: Microsoft support asks for them. */
  readonly requestIds?: Readonly<Record<string, string>>;
  /** Names the step that failed: `email.create`, `email.attach`, `email.send` or `email.sendFromTemplate` for activities, `initialize`, `upload-block` or `commit` for file uploads, or the operation of the XRM host. Absent for other errors. */
  readonly operation?: string;
  /** Where the problem is, as path segments such as a field name, an expansion alias or a row position. It names places only and never holds values. */
  readonly fieldPath?: readonly string[];
  /** OAuth error code from the identity provider when a token request was rejected, limited to a small allow-list such as `invalid_client`. */
  readonly authErrorCode?: string;
  /** Numeric error codes from the identity provider's token response (at most eight non-negative integers). */
  readonly authErrorNumbers?: readonly number[];
}
const ERROR_MARKER: unique symbol = Symbol.for('dataverse-weave.error') as never;
/**
 * The one error class the SDK rejects with. It carries a closed set of safe fields in `details`; branch on `details.kind`, `details.code` and `details.outcome`, never on `message`.
 * Recognize it with {@link isDataverseError}, which also works across copies of the package. `JSON.stringify(error)` serializes only the name, the SDK-written message and `details`.
 */
export class DataverseError extends Error {
  /** The error's safe evidence. The object and its nested arrays and maps are frozen. */
  readonly details: SafeErrorDetails;
  /**
   * Creates an error. `details` is copied and frozen.
   *
   * @param message - A message written by the SDK for people; it never contains server text.
   * @param details - The safe evidence to attach.
   */
  constructor(message: string, details: SafeErrorDetails) {
    super(message);
    // The brand that {@link isDataverseError} checks (the symbol `Symbol.for('dataverse-weave.error')`), so errors from another copy of the package are still recognized. It is defined here and
    // deliberately not declared as a class member: a unique-symbol member in the declaration would make the ESM and CommonJS declaration graphs' `DataverseError` types unrelated.
    Object.defineProperty(this, ERROR_MARKER, { value: true, enumerable: true, writable: true, configurable: true });
    this.name = 'DataverseError';
    this.details = Object.freeze({
      ...details,
      ...(details.requestIds ? { requestIds: Object.freeze({ ...details.requestIds }) } : {}),
      ...(details.authErrorNumbers ? { authErrorNumbers: Object.freeze([...details.authErrorNumbers]) } : {}),
      ...(details.fieldPath ? { fieldPath: Object.freeze([...details.fieldPath]) } : {}),
    });
  }
  /** Serializes the name, message and `details` only; no cause, stack or request evidence. Batch evidence is retrieved separately with `getBatchReport`. */
  toJSON(): { readonly name: string; readonly message: string; readonly details: SafeErrorDetails } {
    return { name: this.name, message: this.message, details: this.details };
  }
}
/**
 * Type guard for SDK errors. It checks a brand and the shape of `details` rather than using `instanceof`, so an error thrown by another copy of the package (for example ESM and CommonJS builds loaded together) is recognized too.
 *
 * @example
 * ```ts
 * try {
 *   await accounts.update(accountId, { name: 'Renamed' }, { ifMatch: requireEtag(row) });
 * } catch (error) {
 *   if (isDataverseError(error, 'concurrency')) return 'changed-by-someone-else';
 *   throw error;
 * }
 * ```
 * @param value - Any value, typically a caught error.
 * @param kind - When given, only an error of this family matches.
 * @returns `true` when `value` is a `DataverseError` (of `kind`, if given).
 */
export function isDataverseError(value: unknown, kind?: ErrorKind): value is DataverseError {
  if (typeof value !== 'object' || value === null || !(ERROR_MARKER in value)) return false;
  const candidate = value as { readonly [ERROR_MARKER]?: unknown; readonly details?: SafeErrorDetails };
  const details: unknown = candidate.details;
  if (candidate[ERROR_MARKER] !== true || typeof details !== 'object' || details === null) return false;
  const fields = details as Record<string, unknown>;
  const validKind = ['configuration', 'auth', 'query', 'http', 'concurrency', 'throttled', 'transport', 'mapping', 'batch', 'cancelled'].includes(String(fields.kind));
  const validOutcome = ['not-submitted', 'failed', 'succeeded', 'unknown'].includes(String(fields.outcome));
  return validKind && validOutcome && typeof fields.code === 'string' && (kind === undefined || fields.kind === kind);
}
