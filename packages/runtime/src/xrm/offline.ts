/**
 * `createMobileOffline`: the optional, explicitly selected wrapper over `Xrm.WebApi.offline` (the mobile offline store of the Power Apps mobile
 * client). It is a separate seam from `context.client`: nothing here sends an HTTP request, falls back to the data client, caches a host
 * result, retries, or replays a write. Each method validates its input, makes exactly one host call, and validates the host answer.
 * The host member is read at call time: a missing `Xrm.WebApi.offline` or a missing method is HOST_CAPABILITY_UNAVAILABLE.
 */
import type { Guid } from '../base.js';
import type { EntityDescriptorIn } from '../read/types.js';
import type { Capability } from '../capability.js';
import type { EntityOf } from '../schema/types.js';
import { call, callAsync, isObject, part, read } from './host.js';
import { entityShape } from './descriptor.js';
import { invalidArgument, xrmError } from './errors.js';
import { asGuid, guidOf, isNativeDate, isRecord, safeKey } from './values.js';
import type { XrmContext } from './types.js';
import { registries } from './context.js';

/** The reference the host returns for a created or updated row, or that `delete` returns for the deleted row: the table logical name and the branded id. */
export interface MobileOfflineReference<Entity extends string = string> {
  /** The table logical name; validated to equal the requested table. */
  readonly entityType: Entity;
  /** The row id, validated as a GUID and branded with the table. */
  readonly id: Guid<Entity>;
}

/** One host row. Values are `unknown`: the shape depends on the table, the user's mobile offline profile and the host, and the SDK does not invent it. */
export type MobileOfflineRow = Readonly<Record<string, unknown>>;

/** A page of rows. `nextLink` is the host's own continuation link; pass its query part (from `?`) to `retrieveMultiple` unchanged. */
export interface MobileOfflinePage {
  /** The rows of this page, in host order. */
  readonly entities: readonly MobileOfflineRow[];
  /** The host's continuation link when more rows exist; absent otherwise. */
  readonly nextLink?: string;
}

/**
 * The mobile offline store: `Xrm.WebApi.offline` with validated inputs and answers. Entity parameters are descriptors of the context's schema.
 * It works only for tables that are enabled for mobile offline and present in the current user's mobile offline profile.
 */
export interface MobileOfflineStore<Schema> {
  /**
   * `Xrm.WebApi.offline.isAvailableOffline(logicalName)`: synchronous, as the host documents it.
   * @returns `true` when the table is present in the user's profile and available offline. A missing host member is `HOST_CAPABILITY_UNAVAILABLE` (thrown, never `false`); a non-boolean host answer is `HOST_RESULT_INVALID`.
   */
  isAvailable(entity: EntityDescriptorIn<Schema>): boolean;
  /**
   * `createRecord`. `data` is a plain JSON-compatible object in the Web API body shape (native `Date` values are also accepted, as in the Microsoft samples). It is not typed from the schema: offline field and relationship support depend on the profile.
   * Prototype keys, accessors, non-plain objects, functions and other non-JSON values are `XRM_ARGUMENT_INVALID` before the host is called.
   * @returns The new row's reference. An answer with another `entityType` or an invalid `id` is `HOST_RESULT_INVALID` with outcome `unknown`.
   */
  create<Entity extends EntityDescriptorIn<Schema>>(entity: Entity, data: Readonly<Record<string, unknown>>): Promise<MobileOfflineReference<EntityOf<Entity>>>;
  /**
   * `retrieveRecord`. `options` is empty or starts with `?` and uses only `$select` and `$expand` (offline `$expand` supports only a nested `$select`); anything else is `XRM_ARGUMENT_INVALID` before the host is called.
   */
  retrieve<Entity extends EntityDescriptorIn<Schema>>(entity: Entity, id: Guid<EntityOf<Entity>>, options?: string): Promise<MobileOfflineRow>;
  /**
   * `retrieveMultipleRecords`. `options` is empty or starts with `?`; accepted are `$select`, `$top`, `$filter`, `$expand` (nested `$select` only), `$orderby`, the continuation `$skiptoken` from a `nextLink`, or one `fetchXml=` query (not encoded). Anything else is `XRM_ARGUMENT_INVALID` before the host is called.
   * `maxPageSize` is the documented optional page size: a positive safe integer, else `XRM_ARGUMENT_INVALID`; when omitted it is not passed to the host. Reuse the same value when you continue with a `nextLink`.
   */
  retrieveMultiple<Entity extends EntityDescriptorIn<Schema>>(entity: Entity, options?: string, maxPageSize?: number): Promise<MobileOfflinePage>;
  /** `updateRecord`: the same payload rules as `create`. */
  update<Entity extends EntityDescriptorIn<Schema>>(entity: Entity, id: Guid<EntityOf<Entity>>, data: Readonly<Record<string, unknown>>): Promise<MobileOfflineReference<EntityOf<Entity>>>;
  /**
   * `deleteRecord`: deletes an offline row identified by `entity` and `id`.
   * Calls `Xrm.WebApi.offline.deleteRecord` after validating `entity` (`FORM_DESCRIPTOR_INVALID` / `FORM_SCHEMA_MISMATCH`) and `id` (`XRM_ARGUMENT_INVALID`).
   * @returns The deleted row's reference. An answer with another `entityType` or an invalid `id` is `HOST_RESULT_INVALID` with outcome `unknown`.
   */
  delete<Entity extends EntityDescriptorIn<Schema>>(entity: Entity, id: Guid<EntityOf<Entity>>): Promise<MobileOfflineReference<EntityOf<Entity>>>;
}

type Rec = Readonly<Record<string, unknown>>;
const GET_ONLY = ['$select', '$expand'];
const GET_MANY = ['$select', '$top', '$filter', '$expand', '$orderby', '$skiptoken'];
const MAX_QUERY = 262_144;
const MAX_NODES = 100_000;
const MAX_DEPTH = 32;

const label = (method: string) => `mobileOffline.${method}`;
/** A read has no effect on the host store, so a failed read is proved `failed`; every other host outcome keeps the shared classification. */
const asRead = (error: unknown): never => {
  const details = (error as { readonly details?: { readonly code?: string; readonly operation?: string } }).details;
  if (details?.code === 'HOST_OPERATION_FAILED' || details?.code === 'HOST_RESULT_INVALID') throw xrmError(details.code, details.operation, undefined, 'failed');
  throw error;
};
const badAnswer = (method: string, isRead: boolean) => xrmError('HOST_RESULT_INVALID', label(method), undefined, isRead ? 'failed' : 'unknown');

/** The logical name of a descriptor of this context's schema: a malformed descriptor is FORM_DESCRIPTOR_INVALID, a well-formed one from another schema FORM_SCHEMA_MISMATCH. */
function entityName(entities: Rec, descriptor: unknown, method: string): string {
  let name: string;
  try { name = entityShape(descriptor).header.logicalName; } catch { throw xrmError('FORM_DESCRIPTOR_INVALID', label(method)); }
  if (!Object.hasOwn(entities, name) || entities[name] !== descriptor) throw xrmError('FORM_SCHEMA_MISMATCH', label(method));
  return name;
}
function idOf(value: unknown, method: string): string {
  const id = guidOf(value);
  if (id === undefined) throw invalidArgument(label(method));
  return id;
}

/** A deep, bounded copy of a JSON-compatible payload: plain objects and arrays, finite numbers, strings, booleans, null and native Dates. Nothing else reaches the host. */
function payload(value: unknown, method: string): Rec {
  const fail = () => invalidArgument(label(method));
  let nodes = 0;
  const copy = (item: unknown, depth: number): unknown => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number') { if (!Number.isFinite(item)) throw fail(); return item; }
    if (typeof item !== 'object' || ++nodes > MAX_NODES || depth > MAX_DEPTH) throw fail();
    if (isNativeDate(item)) return new Date(item.getTime());
    const proto = Object.getPrototypeOf(item) as unknown;
    const list = Array.isArray(item);
    if (list ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw fail();
    const keys = Reflect.ownKeys(item);
    const out = (list ? [] : {}) as Record<string, unknown>;
    for (const key of keys) {
      if (typeof key !== 'string' || (!list && !safeKey(key)) || (list && key !== 'length' && !/^(?:0|[1-9]\d*)$/.test(key))) throw fail();
      const property = Object.getOwnPropertyDescriptor(item, key)!;
      if ('get' in property || 'set' in property) throw fail();
      if (!property.enumerable) { if (list && key === 'length') continue; throw fail(); }
      Object.defineProperty(out, key, { value: copy(property.value, depth + 1), enumerable: true, writable: true, configurable: true });
    }
    return out;
  };
  if (!isRecord(value) || typeof value === 'function' || isNativeDate(value)) throw fail();
  return copy(value, 0) as Rec;
}

/**
 * Checks an OData query string against the options Microsoft documents as supported offline. Accepts `undefined`, an empty string, or text starting with `?`.
 * A `fetchXml=` query takes the whole remainder as the (unencoded) FetchXML and is the only option then. Returns the text for the host, or undefined.
 */
function query(value: unknown, allowed: readonly string[], method: string, fetchXml = false): string | undefined {
  const fail = () => invalidArgument(label(method));
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > MAX_QUERY || (value !== '' && !value.startsWith('?'))) throw fail();
  const body = value.slice(1);
  if (fetchXml && body.startsWith('fetchXml=')) { if (body.length === 'fetchXml='.length) throw fail(); return value; }
  if (body !== '') {
    for (const segment of body.split('&')) {
      const at = segment.indexOf('=');
      const name = at < 0 ? segment : segment.slice(0, at);
      if (at < 0 || at === segment.length - 1 || !allowed.includes(name)) throw fail();
      if (name === '$expand' && [...segment.slice(at + 1).matchAll(/\$[A-Za-z]+/g)].some((token) => token[0] !== '$select')) throw fail();
    }
  }
  return body === '' ? undefined : value;
}

function row(value: unknown, method: string): MobileOfflineRow {
  if (!isRecord(value) || typeof value === 'function') throw badAnswer(method, true);
  try { return Object.freeze(Object.fromEntries(Object.entries(value))); } catch { throw badAnswer(method, true); }
}

function reference(result: unknown, name: string, method: string): MobileOfflineReference {
  const entityType = read(result, 'entityType', label(method));
  const id = guidOf(read(result, 'id', label(method)));
  if (entityType !== name || id === undefined) throw badAnswer(method, false);
  return Object.freeze({ entityType: name, id: asGuid<string>(id) });
}

/**
 * Creates the mobile offline store for one XRM context. Selection is explicit: importing it or calling it changes nothing on `context.client`, registers nothing and calls no host member.
 * Only the context's own `native` host is used; the host member `Xrm.WebApi.offline` is read at each call.
 *
 * @example
 * ```ts
 * const offline = createMobileOffline(xrm);
 * if (offline.isAvailable(Account)) {
 *   const ref = await offline.create(Account, { name: 'Example' });
 *   const row = await offline.retrieve(Account, ref.id, '?$select=name');
 * }
 * ```
 * @param context - A context from `createXrmContext` or `createCoreXrmContext`.
 * @returns The frozen store.
 * @throws DataverseError `XRM_ARGUMENT_INVALID` when `context` is not an XRM context object.
 */
export function createMobileOffline<Schema, const Caps extends readonly Capability[] = []>(context: Omit<XrmContext<Schema, Caps>, 'client'>): MobileOfflineStore<Schema> {
  let host: unknown;
  try { host = isObject(context) ? Reflect.get(context, 'native') : undefined; } catch { /* rejected below */ }
  const entities = isObject(context) ? registries.get(context) : undefined;
  if (!isObject(host) || entities === undefined) throw invalidArgument('createMobileOffline');
  const offline = () => part(part(host, 'WebApi'), 'offline');
  const run = async (member: string, isRead: boolean, ...args: readonly unknown[]): Promise<unknown> => {
    try { return await callAsync<unknown>(undefined, offline(), member, ...args); }
    catch (error) { if (isRead) asRead(error); throw error; }
  };
  return Object.freeze({
    isAvailable(entity: unknown): boolean {
      const name = entityName(entities, entity, 'isAvailable');
      let answer: unknown;
      try { answer = call(offline(), 'isAvailableOffline', name); } catch (error) { return asRead(error); }
      if (typeof answer !== 'boolean') throw badAnswer('isAvailable', true);
      return answer;
    },
    async create(entity: unknown, data: unknown) {
      const name = entityName(entities, entity, 'create');
      return reference(await run('createRecord', false, name, payload(data, 'create')), name, 'create');
    },
    async retrieve(entity: unknown, id: unknown, options?: unknown) {
      const name = entityName(entities, entity, 'retrieve');
      const text = query(options, GET_ONLY, 'retrieve');
      return row(await run('retrieveRecord', true, name, idOf(id, 'retrieve'), ...(text === undefined ? [] : [text])), 'retrieve');
    },
    async retrieveMultiple(entity: unknown, options?: unknown, maxPageSize?: unknown) {
      const name = entityName(entities, entity, 'retrieveMultiple');
      const text = query(options, GET_MANY, 'retrieveMultiple', true);
      if (maxPageSize !== undefined && !(typeof maxPageSize === 'number' && Number.isSafeInteger(maxPageSize) && maxPageSize > 0)) throw invalidArgument(label('retrieveMultiple'));
      /* The documented call is (logicalName, options, maxPageSize): the arguments are positional, so a page size without options passes `undefined` for the options. */
      const result = await run('retrieveMultipleRecords', true, name, ...(maxPageSize !== undefined ? [text, maxPageSize] : text === undefined ? [] : [text]));
      if (!isObject(result)) throw badAnswer('retrieveMultiple', true);
      const rows = read(result, 'entities', label('retrieveMultiple'));
      const next = read(result, 'nextLink', label('retrieveMultiple'));
      if (!Array.isArray(rows) || (next !== undefined && (typeof next !== 'string' || next === ''))) throw badAnswer('retrieveMultiple', true);
      return Object.freeze({ entities: Object.freeze(rows.map((item) => row(item, 'retrieveMultiple'))), ...(next === undefined ? {} : { nextLink: next }) });
    },
    async update(entity: unknown, id: unknown, data: unknown) {
      const name = entityName(entities, entity, 'update');
      return reference(await run('updateRecord', false, name, idOf(id, 'update'), payload(data, 'update')), name, 'update');
    },
    async delete(entity: unknown, id: unknown) {
      const name = entityName(entities, entity, 'delete');
      return reference(await run('deleteRecord', false, name, idOf(id, 'delete')), name, 'delete');
    },
  }) as unknown as MobileOfflineStore<Schema>;
}
