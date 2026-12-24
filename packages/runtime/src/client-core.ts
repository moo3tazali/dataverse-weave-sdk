import {
  DataverseError,
  type AuthProvider,
  type CallerIdentity,
  type ErrorFeature,
  type HttpTransport,
  type ReadRetryPolicy,
  type SafeErrorDetails,
  type TokenInvalidationContext,
  isDataverseError,
} from './base.js';
import { isTransportFailure } from './base.js';
import { fetchTransport, sessionFetchTransport, type HttpRequest, type HttpResponse } from './transport.js';
import { organizationOrigin, searchServiceUrl, webApiUrl } from './protocol/url.js';
import { callerHeaders, validateCaller } from './protocol/caller.js';
import { userHeaders } from './protocol/headers.js';
import { parseExactJson } from './internal/exact-json.js';
import { getTokenWithDiagnostics } from './internal/auth-diagnostics.js';
import { deliverDiagnostic, type SafeDiagnosticEvent } from './internal/diagnostics.js';
import { validateReadRetryPolicy } from './retry/policy.js';
import { admitSchema } from './schema/register.js';
import type { ReadRequest, ReadResponse, WriteRequest } from './internal/read-context.js';
import { JsonText, MimeText } from './internal/json-body.js';
import { LONG_URL_CHARS, longQueryCapability, type LongQueryCapability, type LongQueryExecutor } from './internal/long-query.js';
import { CLIENT_CONTEXT } from './internal/context-key.js';
import type { OuterRequest, OuterResult, WriteContext } from './internal/read-context.js';
import type { BinaryDownloadResponse, BinaryRequest } from './files/types.js';
import { engineExports, loadEngine } from './internal/lazy.js';
import type { EntityDescriptorIn, EntityHandle, EntityNameOf } from './read/types.js';
import type { SearchModule } from './search/types.js';
import type { SqlModule } from './sql/types.js';
import type { ViewsModule } from './views/types.js';
import type { OperationsModule } from './operations/types.js';
import type { FetchXmlModule } from './fetchxml/types.js';
import type { ActivitiesModule } from './activities/types.js';
import { createEntityHandle } from './read/entity.js';
import type { Capability, CapabilityMethods } from './capability.js';
import type { ReadContext } from './internal/read-context.js';
import { validateExecutionOptions } from './read/execution.js';
import { abortedError, configurationError, diagnosticCorrelation, isAcquisitionFailure, runRequest, type AttemptOptions, type ClientState } from './internal/request.js';

/**
 * Options for creating a client. The generated `createClient` takes exactly these and supplies the schema itself.
 * All of them are validated when the client is created; an invalid value throws a configuration error before any request is made.
 */
export interface ClientConnectionOptions {
  /** Organization origin, for example `https://example.crm.dynamics.com`. HTTPS only, with no path, query, fragment or credentials, otherwise `CONFIG_INVALID_URL`. Every request, and the final URL of every response, must stay on this origin; a redirect elsewhere is rejected. */
  readonly url: string;
  /** How requests authenticate: a bearer provider (`clientCredentialsAuth` or `fromTokenCredential` from `dataverse-weave/node`, or your own) or `{ kind: 'session' }` for code running on the Dataverse origin. A provider is only given the organization origin. */
  readonly auth: AuthProvider;
  /** Replaces the HTTP transport, mainly for tests (see `createScriptedTransport` in `dataverse-weave/testing`). Default: Fetch with credentials omitted for bearer auth and same-origin credentials for `session`. A transport that does not declare the required capabilities is rejected with `TRANSPORT_CAPABILITY_INVALID`. */
  readonly transport?: HttpTransport;
  /** Extra headers sent with every request, checked once at creation. Invalid names or values fail with `HEADER_INVALID`. Headers the SDK owns (authorization, cookies, the caller and duplicate-detection headers, `If-Match`, `If-None-Match`, `Prefer`, `Accept`, `Content-Type` and the OData version headers) fail with `HEADER_PROTECTED`. */
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  /** Annotation options. `formatted` (default `true`) asks Dataverse for formatted values, exposed as `row.$meta.formatted`; a call can override it with its own `formatted` option. Any other key, or a non-boolean value, fails with `CONFIG_INVALID`. */
  readonly annotations?: Readonly<{ formatted?: boolean }>;
  /**
   * Size limits. `maxResponseBytes` (positive integer, default 16 MiB, that is 16 * 1024 * 1024) caps the decoded response body; a larger body fails with `RESPONSE_LIMIT_EXCEEDED`, and a call may set its own ceiling up to 64 MiB.
   * `maxUrlChars` (positive integer, default and maximum 32,000) caps the request URL in characters; a longer URL fails with `QUERY_URL_TOO_LONG` before sending, unless `longQueryExecutor` lets an oversized read travel in a batch.
   */
  readonly limits?: Readonly<{ maxResponseBytes?: number; maxUrlChars?: number }>;
  /** Read retry policy. Defaults to 3 attempts within 120,000 ms; it can only be tightened, and a value outside the allowed range fails with `RETRY_POLICY_INVALID`. Writes, actions, batches, file transfers and raw requests are never replayed by default; a write opts in only with `replay: 'caller-asserted-idempotent'`, and raw requests are always sent once. */
  readonly retry?: Partial<ReadRetryPolicy>;
  /** Timeout in milliseconds for one HTTP attempt (positive integer, default 30,000). The clock starts before the token is requested and does not include the waits between retries; for a deadline over the whole call, pass an `AbortSignal`. A call can override it with its own `timeoutMs` (at most 600,000). */
  readonly timeoutMs?: number;
  /** Observer for safe diagnostic events (see {@link SafeDiagnosticEvent}): request start and end, retries, local validation failures and token acquisition by the built-in provider. The callback is invoked synchronously and its result is ignored; a thrown error or rejected promise is swallowed so it cannot change a request's result. Events never carry tokens, URLs, bodies or record values. */
  readonly diagnostics?: (event: SafeDiagnosticEvent) => void;
  /** Explicit opt-in for the long-read fallback: the value `createReadBatchExecutor()` returns. Absent: an oversized read fails before sending. */
  readonly longQueryExecutor?: LongQueryExecutor;
}
export type { SafeDiagnosticEvent } from './internal/diagnostics.js';
/**
 * A relative Web API request for `client.raw.request`, the escape hatch for calls the typed API does not cover.
 * The SDK still validates the path, sets the authentication, caller and content headers itself, and enforces the client's limits.
 */
export interface RawRequest<Decoded = unknown> {
  /** HTTP method. `GET` and `HEAD` must not carry a `body` (`RAW_BODY_INVALID`). */
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT' | 'HEAD';
  /** Path relative to the Web API root `/api/data/v9.2/`, for example `accounts` or `WhoAmI`. It must not start with `/`, contain `?`, `#` or backslashes, or climb out of the root with `.` or `..` segments (also when encoded), otherwise `CONFIG_INVALID_URL`. Put query-string parameters in `query`. A final segment of `$batch` (also percent-encoded, in any letter case) is refused before sending (`RAW_BATCH_UNSUPPORTED`); use `dataverse-weave/batch`. For a non-GET/HEAD request, a 408, 502 or 504 response means the outcome is `unknown`, because the server may have processed it; the request is never replayed. */
  readonly path: string;
  /** Query-string parameters such as `$select`, serialized and encoded by the SDK. `null` and `undefined` values are skipped and non-finite numbers are rejected. The full URL must stay within `limits.maxUrlChars`. */
  readonly query?: Readonly<Record<string, string | number | boolean | null | undefined>>;
  /** Request body, serialized with `JSON.stringify` and sent as `application/json`. A value that cannot be serialized fails with `RAW_BODY_INVALID`. */
  readonly body?: unknown;
  /** Extra headers for this call, under the same rules as `defaultHeaders`. Use `ifMatch` and `ifNoneMatch` for conditional headers: they are protected here. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Aborts the call. Before the request is sent the outcome is `not-submitted`; afterwards it is `unknown`, because the server may already have processed the request. */
  readonly signal?: AbortSignal;
  /** Value of the `If-Match` header, for example an ETag taken from a row. Any non-empty, header-safe text is sent as given, including `*`; unlike the typed API, a raw request does not reject the wildcard. */
  readonly ifMatch?: string;
  /** Value of the `If-None-Match` header (non-empty, header-safe). Only 2xx responses resolve, so a `304` rejects as an HTTP error. */
  readonly ifNoneMatch?: string;
  /** Converts the response into the value returned as `body` of the result. It runs only for a 2xx response, after the request was sent, and an error it throws propagates unchanged: it is not wrapped in a `DataverseError`. */
  readonly decode?: (response: RawResponse<unknown>) => Decoded;
}
/** A successful (2xx) response to a raw request. Any other status rejects with a `DataverseError` instead of resolving. */
export interface RawResponse<Value = unknown> {
  /** HTTP status code, always in the 2xx range. */
  readonly status: number;
  /** Response headers with lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  /** The exact response body text, an empty string when there is no body. Use it when the original JSON digits matter. */
  readonly text: string;
  /** The parsed JSON body, or `undefined` when the body is empty; with a `decode` function, whatever it returned. JSON numbers are not converted to JavaScript numbers: they are kept as exact lossless number objects so large integers and decimals keep every digit. A non-JSON 2xx body fails with `RESPONSE_JSON_INVALID`. */
  readonly body: Value;
}
/** A raw request with no decoder; the result's `body` is the parsed JSON. */
export type RawRequestWithoutDecoder = Omit<RawRequest<never>, 'decode'> & { readonly decode?: never };
/** The escape hatch for validated relative Web API requests. Prefer the typed API; use this for a call it does not cover. */
export interface RawModule {
  /**
   * Sends one validated request and resolves with the decoded response.
   * The request is sent exactly once and never retried, because its safety is unknown; a client bound with `withCaller` sends the caller header. Only 2xx statuses resolve.
   *
   * @param request - The request, including a `decode` function that converts the response.
   * @returns The response with `body` set to the decoder's result.
   * @throws `DataverseError` of kind `configuration` (outcome `not-submitted`) for an invalid method, path, header, query, body or conditional header, `HEADER_PROTECTED` for an SDK-owned header and `RAW_BATCH_UNSUPPORTED` for a batch payload.
   * @throws `DataverseError` of kind `http`, `concurrency` or `throttled` for a non-2xx status (outcome `failed`); of kind `transport` with outcome `unknown` or `succeeded` when no usable response arrived or it exceeded the size limit. A user abort rejects with kind `cancelled` (`REQUEST_ABORTED`). A per-attempt or lifetime timeout rejects with kind `transport` and code `REQUEST_TIMEOUT`: outcome `not-submitted` before dispatch, `unknown` after.
   */
  request<Decoded>(request: RawRequest<Decoded> & { readonly decode: (response: RawResponse<unknown>) => Decoded }): Promise<RawResponse<Decoded>>;
  /**
   * Sends one validated request and resolves with the parsed response.
   * The request is sent exactly once and never retried; only 2xx statuses resolve. See the decoder overload for the failure modes.
   *
   * @param request - The request to send.
   * @returns The response; `body` is the parsed JSON (numbers kept exact) or `undefined` for an empty body.
   * @throws `DataverseError` for any failure; see the decoder overload.
   */
  request(request: RawRequestWithoutDecoder): Promise<RawResponse<unknown>>;
}
/**
 * A client bound to one organization and one schema. It is frozen, and `withCaller` returns a new client instead of changing this one.
 * Feature engines (Search, SQL, views, FetchXML, activities, operations) load on first use, so a client that only reads with `entity` does not carry them.
 */
export interface DataverseClient<Schema = unknown, Caps extends readonly Capability[] = []> {
  /** Escape hatch for validated relative Web API requests. Each call is sent once and never retried. */
  readonly raw: RawModule;
  /** Dataverse Search: ranked text search across tables (`query`, `suggest`, `autocomplete`, `status`, `statistics`). A client bound with `withCaller` rejects it with `CALLER_CONTEXT_UNSUPPORTED` before anything is sent. */
  readonly search: SearchModule<Schema>;
  /** Read-only SQL through the Web API `sql` query option (not the TDS endpoint): a schema-aware `query` builder and checked `raw` text with a decoder. */
  readonly sql: SqlModule<Schema>;
  /** Saved views: `system` views (`savedquery`) and `user` views (`userquery`), each with `list`, `get` and `execute`; execution rows are decoded by a function you supply. */
  readonly views: ViewsModule<Schema>;
  /** One generated method per Dataverse action, function or custom API in the schema, named by the key of its generated descriptor; empty when the schema declares none. Actions and custom APIs are never retried. */
  readonly operations: OperationsModule<Schema>;
  /** Authored FetchXML: you supply the XML and a decoder for the rows, and the SDK validates the XML and pages with the server's paging cookie. Nothing is inferred from the XML. */
  readonly fetchXml: FetchXmlModule<Schema>;
  /** Activity workflows. Email is the only one: create an email with typed party roles, attach files and send it. */
  readonly activities: ActivitiesModule<Schema>;
  /**
   * Returns a new client that runs eligible requests on behalf of another user. The original client is unchanged and keeps running as the authenticated principal; the new client shares its token cache.
   * A second `withCaller` replaces the caller instead of merging. The authenticated principal needs the privilege to act on behalf of another user. Search does not support a caller.
   *
   * @param caller - Exactly one of `entraObjectId` or `systemUserId`.
   * @returns A new client bound to `caller`.
   * @throws `DataverseError` of kind `configuration` with code `CALLER_IDENTITY_INVALID` (outcome `not-submitted`) when `caller` is not exactly one well-formed identity.
   */
  withCaller(caller: CallerIdentity): DataverseClient<Schema, Caps>;
  /** A table that is in the schema only as a lookup target has no handle; the return type says why. */
  entity<Reference extends ReferenceOnly>(descriptor: Reference): KeepsHandle<Reference> extends true ? EntityHandle<Schema, Reference> & CapabilityMethods<Caps, Schema, Reference> : LookupReferenceHasNoHandle;
  /**
   * Returns the typed handle for one table (read, query, create, update, delete, upsert, files and relationships), given its generated descriptor. The handle for a table is created once per client.
   *
   * @param descriptor - A descriptor that is registered in this client's schema, for example the generated `Account`.
   * @returns The handle for that table.
   * @throws `DataverseError` of kind `query` with code `ENTITY_UNKNOWN` when the table is not in the schema, or `ENTITY_DESCRIPTOR_MISMATCH` when the descriptor is not the registered one (outcome `not-submitted`).
   */
  entity<Descriptor extends EntityDescriptorIn<Schema>>(descriptor: Descriptor): EntityHandle<Schema, Descriptor> & CapabilityMethods<Caps, Schema, Descriptor>;
  /** The same rule for a logical name. */
  entity<Name extends EntityNameOf<Schema>>(name: Name & (EntitiesOfSchema<Schema>[Name] extends ReferenceOnly ? unknown : never)): KeepsHandle<EntitiesOfSchema<Schema>[Name]> extends true ? EntityHandle<Schema, EntitiesOfSchema<Schema>[Name]> & CapabilityMethods<Caps, Schema, EntitiesOfSchema<Schema>[Name]> : LookupReferenceHasNoHandle;
  /**
   * Returns the typed handle for one table, given its logical name.
   *
   * @param name - Logical name of a table in this client's schema, for example `account`.
   * @returns The handle for that table.
   * @throws `DataverseError` of kind `query` with code `ENTITY_UNKNOWN` when the name is not in the schema (outcome `not-submitted`).
   */
  entity<Name extends EntityNameOf<Schema>>(name: Name): EntityHandle<Schema, EntitiesOfSchema<Schema>[Name]> & CapabilityMethods<Caps, Schema, EntitiesOfSchema<Schema>[Name]>;
}
type ReferenceOnly = { readonly header: { readonly referenceOnly: true } };
/** Shown by the compiler where a method of a reference table is used. */
type LookupReferenceHasNoHandle = 'This table is in the schema only as a lookup target. Select it as an entity to read or write it.';
/**
 * Decides again on the final type. `any`, `never` and a table type that is generic over the schema all match the `ReferenceOnly` constraint without proving a
 * lookup-only table, so such a call keeps the normal handle.
 */
type KeepsHandle<Type> = 0 extends 1 & Type ? true : [Type] extends [never] ? true : [Type] extends [ReferenceOnly] ? false : true;
type EntitiesOfSchema<Schema> = Schema extends { readonly entities: infer Entities } ? Entities : {};

function createClientState(options: ClientConnectionOptions & { readonly schema: unknown; readonly capabilities?: readonly Capability[] }, caller?: CallerIdentity): ClientState {
  if (!options || typeof options !== 'object' || !options.auth || (options.auth.kind !== 'bearer' && options.auth.kind !== 'session')) throw configurationError('CONFIG_INVALID');
  const schema = admitSchema(options.schema);
  const origin = organizationOrigin(options.url);
  const maxResponseBytes = options.limits?.maxResponseBytes ?? 16 * 1024 * 1024;
  const maxUrlChars = options.limits?.maxUrlChars ?? 32_000;
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1) throw configurationError('CONFIG_INVALID');
  if (!Number.isSafeInteger(maxUrlChars) || maxUrlChars < 1 || maxUrlChars > 32_000) throw configurationError('CONFIG_INVALID');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw configurationError('CONFIG_INVALID');
  const formattedAnnotations = validateAnnotations(options.annotations);
  let retryPolicy: ReturnType<typeof validateReadRetryPolicy>;
  try { retryPolicy = validateReadRetryPolicy(options.retry); }
  catch { throw configurationError('RETRY_POLICY_INVALID'); }
  const headers = Object.freeze(userHeaders(options.defaultHeaders));
  const transport = options.transport ?? (options.auth.kind === 'session' ? sessionFetchTransport : fetchTransport);
  const capabilities = transport?.capabilities;
  if (typeof transport.send !== 'function' || !capabilities || capabilities.rawText !== true || capabilities.abort !== true || capabilities.headers !== true || capabilities.redirects !== 'reject') throw configurationError('TRANSPORT_CAPABILITY_INVALID');
  const longQuery = options.longQueryExecutor === undefined ? undefined : longQueryCapability(options.longQueryExecutor);
  if (options.longQueryExecutor !== undefined && !longQuery) throw configurationError('LONG_QUERY_EXECUTOR_INVALID');
  const installed: readonly Capability[] = options.capabilities ?? [];
  // Capabilities are frozen values a subpath creates: a name, and the function that makes the methods of one table. Each name may be installed once.
  if (!Array.isArray(installed) || installed.some((capability) => typeof capability?.entityMethods !== 'function' || typeof capability?.name !== 'string' || !Object.isFrozen(capability))) throw configurationError('CONFIG_INVALID');
  return Object.freeze({ schema, origin, auth: options.auth, transport, defaultHeaders: headers, maxResponseBytes, maxUrlChars, timeoutMs, formattedAnnotations, retryPolicy, isTransportFailure, ...(options.diagnostics ? { diagnostics: options.diagnostics } : {}), ...(caller ? { caller } : {}), ...(longQuery ? { longQuery } : {}), capabilities: Object.freeze([...installed]) });
}

function validateAnnotations(annotations: ClientConnectionOptions['annotations']): boolean {
  if (annotations === undefined) return true;
  if (!annotations || typeof annotations !== 'object' || Array.isArray(annotations)) throw configurationError('CONFIG_INVALID');
  const keys = Reflect.ownKeys(annotations);
  if (keys.some((key) => key !== 'formatted') || (annotations.formatted !== undefined && typeof annotations.formatted !== 'boolean')) throw configurationError('CONFIG_INVALID');
  return annotations.formatted ?? true;
}

/** Name of an optional client module; it is also the property the module takes on the client. */
export type ClientEngineName = 'search' | 'sql' | 'views' | 'fetchXml' | 'activities' | 'operations';

/** An engine for `createCoreClient`. Use the exported constants, for example `searchEngine`; a hand-made object is refused when the client is created. */
export interface ClientEngine<Name extends ClientEngineName = ClientEngineName> {
  /** The property the engine installs on the client. */
  readonly name: Name;
}

// Only a tuple member that is exactly one engine proves that engine is installed; a widened array or a conditional element proves nothing.
type Installed<Engines extends readonly ClientEngine[], Key extends ClientEngineName> =
  Engines extends readonly [infer First, ...infer Rest extends readonly ClientEngine[]]
    ? [First] extends [ClientEngine<Key>] ? Key : Installed<Rest, Key>
    : never;

/**
 * A client with reads and writes (`entity`), `raw`, `withCaller` and only the engines passed to `createCoreClient`.
 * Each installed module behaves exactly like the same module of {@link DataverseClient}; a module that was not installed is absent from the type and from the object.
 */
export type CoreClient<Schema = unknown, Engines extends readonly ClientEngine[] = [], Caps extends readonly Capability[] = []> =
  Pick<DataverseClient<Schema, Caps>, 'entity' | 'raw' | { [Key in ClientEngineName]: Installed<Engines, Key> }[ClientEngineName]> & {
    /** Returns a new client with the same engines that runs eligible requests on behalf of another user. See {@link DataverseClient.withCaller}. */
    withCaller(caller: CallerIdentity): CoreClient<Schema, Engines, Caps>;
  };

/** Resolves to the module that implements an engine. */
export type EngineLoader = () => Promise<object>;
/** Registered, so an engine from the ESM build is accepted by a client of the CommonJS build and the other way round. */
const LOADER = Symbol.for('dataverse-weave.client-engine.v1');
export function defineEngine<Name extends ClientEngineName>(name: Name, load: EngineLoader): ClientEngine<Name> {
  return Object.freeze({ name, [LOADER]: load });
}

const VIEW_METHODS = ['list', 'get', 'execute'] as const;
/** Builds the client module of one engine. Methods load the engine when they are called. */
const MODULES: Readonly<Record<ClientEngineName, (context: WriteContext, load: EngineLoader, operations: Readonly<Record<string, unknown>>) => object>> = {
  search: (context, load) => engineModule(context, 'search', ['query', 'suggest', 'autocomplete', 'status', 'statistics'], load),
  sql: (context, load) => engineModule(context, 'sql', ['query', 'raw'], load),
  views: (context, load) => Object.freeze({ system: engineModule(context, 'system', VIEW_METHODS, load), user: engineModule(context, 'user', VIEW_METHODS, load) }),
  fetchXml: (context, load) => engineModule(context, 'fetchXml', ['query'], load),
  activities: (context, load) => Object.freeze({ email: engineModule(context, 'email', ['create', 'draft', 'draftEvidence', 'sendFromTemplate'], load) }),
  operations: (context, load, operations) => lazyModule(Object.keys(operations), load, (engine, key, args) => engine.invoke!(context, operations[key], args)),
};

/**
 * Creates a client that carries only the engines you pass. Reads, writes, record handles, `raw` and `withCaller` are always present and behave exactly like the ones of `createDataverseClient`.
 * Use it for a single-file browser build or whenever the bundle must not contain unused engines.
 *
 * @example
 * ```ts
 * const client = createCoreClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' }, schema, engines: [searchEngine] });
 * ```
 * @param options - The options of `createDataverseClient` plus `engines`, a list of engine constants. Omit `engines` for reads and writes only.
 * @returns A frozen client with exactly the installed modules.
 * @throws `DataverseError` of kind `configuration` (outcome `not-submitted`): the same codes as `createDataverseClient`, and `CONFIG_INVALID` for an unknown or repeated engine.
 */
export function createCoreClient<Schema, const Engines extends readonly ClientEngine[] = [], const Caps extends readonly Capability[] = []>(
  options: ClientConnectionOptions & { readonly schema: Schema; readonly engines?: Engines; readonly capabilities?: Caps },
): CoreClient<Schema, Engines, Caps> {
  return createClient(options, options?.engines ?? []) as unknown as CoreClient<Schema, Engines, Caps>;
}

/** Validates the options and the engines, and assembles the client. */
export function createClient(options: Parameters<typeof createClientState>[0], engines: readonly ClientEngine[]): object {
  const state = createClientState(options);
  const installed = new Map<ClientEngineName, EngineLoader>();
  if (!Array.isArray(engines)) throw configurationError('CONFIG_INVALID');
  for (const engine of engines as readonly (ClientEngine & { readonly [LOADER]?: unknown })[]) {
    const load = engine?.[LOADER];
    if (typeof load !== 'function' || !Object.hasOwn(MODULES, engine.name) || installed.has(engine.name)) throw configurationError('CONFIG_INVALID');
    installed.set(engine.name, load as EngineLoader);
  }
  return createClientFacade(state, installed);
}

function isReference(value: unknown): boolean {
  return (value as { header?: { referenceOnly?: unknown } } | undefined)?.header?.referenceOnly === true;
}

function createClientFacade(state: ClientState, engines: ReadonlyMap<ClientEngineName, EngineLoader>): object {
  const operations = (state.schema as { readonly operations?: Readonly<Record<string, unknown>> }).operations ?? {};
  const context = createReadContext(state);
  const handles = new Map<string, unknown>();
  const entity = (target: unknown): unknown => {
    // Handle creation is also the capability collision check, so an installed capability is validated against every table at client creation.
    const name = typeof target === 'string' ? target : (target as { readonly header?: { readonly logicalName?: unknown } } | null)?.header?.logicalName;
    const entities = context.entities;
    if (typeof name !== 'string' || !Object.hasOwn(entities, name)) throw new DataverseError('The entity is not part of the registered schema.', { kind: 'query', feature: 'odata', code: 'ENTITY_UNKNOWN', outcome: 'not-submitted' });
    const registered = entities[name];
    if (isReference(registered)) throw new DataverseError('The table is in the schema only as a lookup target.', { kind: 'query', feature: 'odata', code: 'ENTITY_UNKNOWN', outcome: 'not-submitted' });
    if (typeof target !== 'string' && target !== registered) throw new DataverseError('The descriptor is not the registered descriptor of this schema.', { kind: 'query', feature: 'odata', code: 'ENTITY_DESCRIPTOR_MISMATCH', outcome: 'not-submitted' });
    let handle = handles.get(name);
    if (handle === undefined) { handle = createEntityHandle(context, registered, state.capabilities); handles.set(name, handle); }
    return handle;
  };
  const facade = {
    raw: Object.freeze({ request: bindRawRequest(state) }),
    ...Object.fromEntries(Array.from(engines, ([name, load]) => [name, MODULES[name](context, load, operations)])),
    entity,
    withCaller(caller: CallerIdentity) {
      const validated = validateCaller(caller);
      return createClientFacade(Object.freeze({ ...state, caller: validated }), engines);
    },
  };
  // Validate installed capabilities against every table now: a method collision fails here, not on first use of a table.
  if (state.capabilities.length > 0) Object.keys(context.entities).filter(name => !isReference(context.entities[name])).forEach(entity);
  // The optional engines (batch) reach the client only through this non-enumerable, package-private capability: it carries no token or provider.
  Object.defineProperty(facade, CLIENT_CONTEXT, { value: context });
  return Object.freeze(facade);
}

/* A module holds its engine through a loader, so this file never names an engine itself. */
type AnyArgs = readonly unknown[];
type Engine = Readonly<Record<string, (...args: AnyArgs) => unknown>>;
/** A frozen module of lazy methods. `call` runs one method on the engine once it has loaded; `fromEntries` keeps even a `__proto__` key an own data property. */
const lazyModule = (keys: readonly string[], load: () => Promise<object>, call: (engine: Engine, key: string, args: AnyArgs) => unknown): object =>
  Object.freeze(Object.fromEntries(keys.map((key) => [key, async (...args: AnyArgs) => call(engineExports(await load()) as Engine, key, args)])));
/** Engine export `<prefix><Key>` receives the client context first. */
const engineModule = (context: ReadContext, prefix: string, keys: readonly string[], load: () => Promise<object>): object =>
  lazyModule(keys, load, (engine, key, args) => engine[prefix + key[0]!.toUpperCase() + key.slice(1)]!(context, ...args));

function createReadContext(state: ClientState): WriteContext {
  const schema = state.schema as { readonly entities?: Readonly<Record<string, unknown>>; readonly fingerprint?: unknown } | null;
  const entities = schema && typeof schema === 'object' && schema.entities ? schema.entities : Object.freeze({});
  return Object.freeze({
    origin: state.origin,
    maxUrlChars: state.longQuery ? LONG_URL_CHARS : state.maxUrlChars,
    maxResponseBytes: state.maxResponseBytes,
    innerHeaders: callerHeaders(state.caller, 'web-api'),
    formatted: state.formattedAnnotations,
    entities,
    schemaFingerprint: typeof schema?.fingerprint === 'string' ? schema.fingerprint : undefined,
    schemaFacets: (schema as { readonly facets?: unknown } | null)?.facets,
    webApiUrl(path: string, query?: string, feature: ErrorFeature = 'odata'): URL {
      const url = webApiUrl(state.origin, 'v9.2', path, query);
      if (url.href.length > ((feature === 'odata' || feature === 'fetchxml') && state.longQuery ? LONG_URL_CHARS : state.maxUrlChars)) throw new DataverseError('Request URL exceeds the configured limit.', { kind: 'query', feature, code: 'QUERY_URL_TOO_LONG', outcome: 'not-submitted' });
      return url;
    },
    searchUrl: (endpoint: string) => searchServiceUrl(state.origin, endpoint),
    execute: (request: ReadRequest) => executeRead(state, request),
    dispatchWrite: (request: WriteRequest) => dispatchWrite(state, request),
    sendOuter: async (request: OuterRequest): Promise<OuterResult> => (await loadEngine(() => import('./internal/send-outer.js'))).sendOuter(state, request),
    sendBinary: async (request: BinaryRequest): Promise<BinaryDownloadResponse> => (await loadEngine(() => import('./files/dispatch.js'))).sendBinary(state, request),
    retryPolicy: state.retryPolicy,
    diagnostics: state.diagnostics,
    reportValidation: (error: DataverseError) => reportRefusal(state, error),
  });
}

function bindRawRequest(state: ClientState): RawModule['request'] {
  function request<Decoded>(input: RawRequest<Decoded> & { readonly decode: (response: RawResponse<unknown>) => Decoded }): Promise<RawResponse<Decoded>>;
  function request(input: RawRequestWithoutDecoder): Promise<RawResponse<unknown>>;
  async function request(input: RawRequest): Promise<RawResponse<unknown>> { return (await loadEngine(() => import('./internal/raw.js'))).executeRaw(state, input); }
  return request;
}


/** Emits the safe `validation` diagnostic of a call refused before dispatch. */
const reportRefusal = (state: ClientState, { details }: DataverseError): void => deliverDiagnostic(state.diagnostics, { type: 'validation', errorKind: details.kind, errorCode: details.code });

function admittedOptions(state: ClientState, raw: unknown): ReturnType<typeof validateExecutionOptions> {
  try { return validateExecutionOptions(raw); }
  catch (error) {
    if (isDataverseError(error)) reportRefusal(state, error);
    throw error;
  }
}

/** The client state with the limits of one call. */
const limitedBy = (state: ClientState, options: ReturnType<typeof validateExecutionOptions>): ClientState =>
  Object.freeze({ ...state, timeoutMs: options.timeoutMs ?? state.timeoutMs, maxResponseBytes: options.maxResponseBytes ?? state.maxResponseBytes });

function readResponse(raw: RawResponse): ReadResponse {
  const requestId = diagnosticCorrelation(raw.headers.req_id, 'requestId').requestId ?? diagnosticCorrelation(raw.headers['x-ms-service-request-id'], 'serviceRequestId').serviceRequestId;
  return Object.freeze({ status: raw.status, headers: raw.headers, body: raw.body, ...(requestId === undefined ? {} : { requestId }) });
}

async function executeRead(state: ClientState, request: ReadRequest): Promise<ReadResponse> {
  const options = admittedOptions(state, request.options);
  if (request.profile === 'search' && state.caller) {
    const error = new DataverseError('Caller context is unsupported for Dataverse Search.', { kind: 'configuration', feature: 'search', code: 'CALLER_CONTEXT_UNSUPPORTED', outcome: 'not-submitted' });
    reportRefusal(state, error);
    throw error;
  }
  if (options.signal?.aborted) throw abortedError();
  const effective = limitedBy(state, options);
  const policy = options.retry === 'never' ? Object.freeze({ ...state.retryPolicy, maxAttempts: 1 }) : state.retryPolicy;
  const input: RawRequest = { method: request.method, path: '', ...(request.body === undefined ? {} : { body: request.body }), ...(options.signal ? { signal: options.signal } : {}) };
  const startedAt = performance.now();
  for (let attempt = 1; ; attempt += 1) {
    try {
      const attempt: AttemptOptions = { intent: 'read', profile: request.profile, feature: request.feature, ...(request.passStatuses ? { passStatuses: request.passStatuses } : {}) };
      return readResponse(await (request.url.href.length > state.maxUrlChars ? longRead(effective, request, input, attempt) : runRequest(effective, input, request.url, request.headers ?? {}, attempt)));
    } catch (error) {
      if (!isDataverseError(error) || isAcquisitionFailure(error)) throw error;
      const { delayAfterFailure, pause } = await loadEngine(() => import('./retry/delay.js'));
      const delay = delayAfterFailure(error, 'read', attempt, startedAt, policy, state.diagnostics);
      if (delay === undefined) throw error;
      await pause(delay, options.signal, 'not-submitted');
    }
  }
}

/** An oversized typed read runs as one GET inside a batch, and only when the application configured the executor. */
async function longRead(state: ClientState, request: ReadRequest, input: RawRequest, attempt: AttemptOptions): Promise<RawResponse> {
  if (!state.longQuery || (request.feature !== 'odata' && request.feature !== 'fetchxml') || request.method !== 'GET') throw new DataverseError('Request URL exceeds the configured limit.', { kind: 'query', feature: request.feature, code: 'QUERY_URL_TOO_LONG', outcome: 'not-submitted' });
  return (await loadEngine(() => import('./internal/long-read.js'))).runLongRead(state, state.longQuery, request, input, attempt);
}

/** One dispatched attempt of a semantic mutation. Replay, duplicate mapping and outcome rules live in the lazily loaded write engine. */
async function dispatchWrite(state: ClientState, request: WriteRequest): Promise<ReadResponse> {
  const options = admittedOptions(state, request.options);
  if (options.signal?.aborted) throw abortedError();
  const input: RawRequest = {
    method: request.method, path: '',
    ...(request.bodyText === undefined ? {} : { body: new JsonText(request.bodyText) }),
    ...(request.ifMatch === undefined ? {} : { ifMatch: request.ifMatch }),
    ...(request.ifNoneMatch === undefined ? {} : { ifNoneMatch: request.ifNoneMatch }),
    ...(options.signal ? { signal: options.signal } : {}),
  };
  return readResponse(await runRequest(limitedBy(state, options), input, request.url, request.headers ?? {}, { intent: 'write', profile: 'web-api', feature: request.feature }));
}
