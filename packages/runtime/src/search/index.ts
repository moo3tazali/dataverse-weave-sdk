/**
 * Dataverse Search engine (all five endpoints). Loaded lazily by the client facade on first use, so importing the
 * core client never retains Search. Wire spellings are isolated in `./wire.ts`; Search never reuses the OData AST,
 * the OData continuation machinery or the caller-impersonation header (the read executor rejects the latter).
 */
import { DataverseError, type CountResult, type ErrorFeature } from '../index.js';
import { parseExactJson } from '../internal/exact-json.js';
import type { ReadContext, ReadResponse } from '../internal/read-context.js';
import { asDescriptor, fieldByWire, keyOfWire, resolveField, type DescriptorView, type FieldView } from '../read/descriptor.js';
import { mappingError, queryError, SAFE_IDENTIFIER } from '../read/errors.js';
import { validateExecutionOptions } from '../read/execution.js';
import { decodeScalar, type MapContext } from '../read/mapping.js';
import type { ExecutionOptions } from '../read/types.js';
import { commonFieldName, createCommonFilter, createEntityFilter, serializeSearchFilter } from './filter.js';
import type { SearchEntityStatus, SearchFacetResult, SearchManyToManySyncStatus, SearchQueryContext, SearchStatistics, SearchStatus } from './types.js';
import {
  EK_FILTER, EK_NAME, EK_SEARCH, EK_SELECT, ENTITY_NAME_FACET, EP_AUTOCOMPLETE, EP_QUERY, EP_STATISTICS, EP_STATUS, EP_SUGGEST, L_BUCKETS_MAX, L_COLUMNS_MAX, L_ENTITIES_MAX, L_FACETS_MAX, L_ITEMS_MAX, L_ORDER_MAX, L_PAYLOAD_MAX, L_SKIP_MAX, L_TEXT_MAX, L_TEXT_MIN, L_TOP_MAX, L_VALUES_MAX, OK_QUERYTYPE, RK_COUNT, RK_ENTITIES, RK_FACETS, RK_FILTER, RK_FUZZY, RK_OPTIONS, RK_ORDERBY, RK_SEARCH, RK_SKIP, RK_TOP, OPTION_KEY, finiteNumberOf, isMetadataKey, isRecord, pick, safeIntegerOf, tokenize, wireEntityScopes,
} from './wire.js';

const FEATURE: ErrorFeature = 'search';
const M2M_TEXT = ['relationshipName', 'relationshipMetadataId', 'searchEntity', 'relatedEntity', 'searchEntityIdAttribute', 'relatedEntityIdAttribute', 'intersectEntity', 'lastSyncedVersion'] as const;
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** Documented default page size of the query endpoint; used only to advance `skip` when the caller omitted `top`. */
const DEFAULT_QUERY_TOP = 50; // unverified, P8
const PROJECTABLE = new Set(['string', 'memo', 'boolean', 'integer', 'double', 'bigint', 'decimal', 'money', 'datetime', 'choice', 'guid']);
const NUMERIC_FACET = new Set(['integer', 'double', 'bigint', 'decimal', 'money']);
const DATE_INTERVALS = new Set(['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute']);
const SORTS = new Set(['count', '-count', 'value', '-value']);

function fail(code: string, message: string, path: readonly string[] = []): never { throw queryError(code, message, path, FEATURE); }
function plain(value: unknown, path: readonly string[], allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail('SEARCH_REQUEST_INVALID', 'Expected an object.', path);
  for (const key of Reflect.ownKeys(value)) if (typeof key !== 'string' || !allowed.includes(key)) return fail('SEARCH_REQUEST_UNKNOWN_KEY', 'The request has an unsupported property.', [...path, String(key)]);
  return value as Record<string, unknown>;
}
function integerIn(value: unknown, min: number, max: number, path: readonly string[]): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return fail('SEARCH_REQUEST_RANGE', `Expected an integer from ${min} to ${max}.`, path);
  return value;
}
function flag(input: Record<string, unknown>, key: string): void { if (input[key] !== undefined && typeof input[key] !== 'boolean') fail('SEARCH_REQUEST_INVALID', 'The flag must be a boolean.', [key]); }
function allDescriptors(context: ReadContext): readonly DescriptorView[] { return Object.values(context.entities).map(asDescriptor); }

/* ---------- request planning ---------- */
interface ScopePlan { readonly descriptor: DescriptorView; readonly select: ReadonlySet<string> | undefined }
interface Planned { readonly scopes: readonly ScopePlan[]; readonly wire: readonly object[] | undefined; readonly descriptors: readonly DescriptorView[] }

function planColumns(descriptor: DescriptorView, columns: unknown, path: readonly string[]): string[] | undefined {
  if (columns === undefined) return undefined;
  if (!Array.isArray(columns) || columns.length === 0 || columns.length > L_COLUMNS_MAX) return fail('SEARCH_COLUMNS_INVALID', 'Columns must be a non-empty bounded array.', path);
  const names: string[] = [];
  for (const column of columns) {
    const field: FieldView = resolveField(descriptor, column, 'read', path, FEATURE);
    if (!PROJECTABLE.has(field.kind) || !SAFE_IDENTIFIER.test(field.logicalName)) return fail('SEARCH_COLUMN_UNSUPPORTED', 'The field cannot be a Search column.', [...path, field.logicalName]);
    if (names.includes(field.logicalName)) return fail('SEARCH_COLUMN_DUPLICATE', 'A column is listed twice.', [...path, field.logicalName]);
    names.push(field.logicalName);
  }
  return names;
}

function planEntities(context: ReadContext, entities: unknown): Planned {
  if (entities === undefined) return { scopes: [], wire: undefined, descriptors: [] };
  if (!Array.isArray(entities) || entities.length === 0 || entities.length > L_ENTITIES_MAX) return fail('SEARCH_ENTITIES_INVALID', 'entities must be a non-empty bounded array.', ['entities']);
  const scopes: ScopePlan[] = [];
  const wire: object[] = [];
  const descriptors: DescriptorView[] = [];
  entities.forEach((raw: unknown, index) => {
    const path = ['entities', String(index)];
    const scope = plain(raw, path, ['entity', 'selectColumns', 'searchColumns', 'filter']);
    const target = scope.entity;
    const name = typeof target === 'object' && target !== null ? (target as { readonly header?: { readonly logicalName?: unknown } }).header?.logicalName : undefined;
    if (typeof name !== 'string' || !Object.hasOwn(context.entities, name) || context.entities[name] !== target) return fail('SEARCH_ENTITY_UNKNOWN', 'The scope entity is not a registered descriptor.', path);
    const descriptor = asDescriptor(target);
    if (descriptors.includes(descriptor)) return fail('SEARCH_ENTITY_DUPLICATE', 'An entity is scoped twice.', path);
    const select = planColumns(descriptor, scope.selectColumns, [...path, 'selectColumns']);
    const search = planColumns(descriptor, scope.searchColumns, [...path, 'searchColumns']);
    let filter: string | undefined;
    if (scope.filter !== undefined) {
      if (typeof scope.filter !== 'function') return fail('SEARCH_FILTER_INVALID', 'filter must be a callback.', [...path, 'filter']);
      const built = (scope.filter as (builder: object) => unknown)(createEntityFilter(descriptor, descriptor.header.logicalName));
      filter = serializeSearchFilter(built, descriptor.header.logicalName);
    }
    descriptors.push(descriptor);
    scopes.push({ descriptor, select: select ? new Set(select) : undefined });
    wire.push({
      [EK_NAME]: descriptor.header.logicalName,
      ...(select ? { [EK_SELECT]: select } : {}),
      ...(search ? { [EK_SEARCH]: search } : {}),
      ...(filter === undefined ? {} : { [EK_FILTER]: filter }),
    });
  });
  return { scopes, wire, descriptors };
}

function planText(text: unknown): string {
  if (typeof text !== 'string' || text.length < L_TEXT_MIN || text.length > L_TEXT_MAX || /[\u0000-\u001f\u007f]/.test(text)) return fail('SEARCH_TEXT_INVALID', 'text is required and bounded.', ['text']);
  return text;
}

function planTopFilter(context: ReadContext, planned: Planned, filter: unknown): string | undefined {
  if (filter === undefined) return undefined;
  if (typeof filter !== 'function') return fail('SEARCH_FILTER_INVALID', 'filter must be a callback.', ['filter']);
  const built = (filter as (builder: object) => unknown)(createCommonFilter(planned.descriptors, allDescriptors(context)));
  return serializeSearchFilter(built, 'common');
}

function planOrder(context: ReadContext, planned: Planned, orderBy: unknown): string[] | undefined {
  if (orderBy === undefined) return undefined;
  if (!Array.isArray(orderBy) || orderBy.length === 0 || orderBy.length > L_ORDER_MAX) return fail('SEARCH_ORDER_INVALID', 'orderBy must be a non-empty bounded array.', ['orderBy']);
  const registered = allDescriptors(context);
  return orderBy.map((clause: unknown, index) => {
    const path = ['orderBy', String(index)];
    const item = plain(clause, path, ['field', 'direction']);
    const { name } = commonFieldName(item.field, planned.descriptors, registered, path);
    if (item.direction !== undefined && item.direction !== 'asc' && item.direction !== 'desc') return fail('SEARCH_ORDER_INVALID', 'direction must be asc or desc.', path);
    return `${name} ${item.direction ?? 'asc'}`;
  });
}

function planFacets(context: ReadContext, planned: Planned, facets: unknown): string[] | undefined {
  if (facets === undefined) return undefined;
  if (!Array.isArray(facets) || facets.length === 0 || facets.length > L_FACETS_MAX) return fail('SEARCH_FACETS_INVALID', 'facets must be a non-empty bounded array.', ['facets']);
  const registered = allDescriptors(context);
  return facets.map((raw: unknown, index) => {
    const path = ['facets', String(index)];
    const facet = plain(raw, path, ['field', 'count', 'sort', 'values', 'interval', 'timeOffset']);
    const forms = (facet.values === undefined ? 0 : 1) + (facet.interval === undefined ? 0 : 1) + (facet.count !== undefined || facet.sort !== undefined ? 1 : 0);
    if (forms > 1) return fail('SEARCH_FACET_FORM', 'A facet takes count/sort, values, or interval/timeOffset.', path);
    const kind = typeof facet.field === 'object' && facet.field !== null ? (facet.field as { readonly kind?: unknown }).kind : undefined;
    if (kind === 'search-entityname-facet') {
      if (facet.values !== undefined || facet.interval !== undefined) return fail('SEARCH_FACET_FORM', 'The entity-name facet takes count/sort only.', path);
      return facetText(ENTITY_NAME_FACET, facet, undefined, path);
    }
    if (kind === 'many-to-one') return facetText(lookupFacetName(facet.field as { readonly referencingAttribute?: unknown }, planned.descriptors, registered, path), facet, undefined, path, true);
    const { name, field } = commonFieldName(facet.field, planned.descriptors, registered, path);
    if (field.kind === 'memo' || !PROJECTABLE.has(field.kind)) return fail('SEARCH_FACET_FIELD_UNSUPPORTED', 'The field kind cannot be faceted.', [...path, name]);
    return facetText(name, facet, field, path);
  });
}

/**
 * A lookup is faceted through its generated many-to-one relationship descriptor (planning/36 section 8.1): the facet is `<table>:<lookup column>`, the form Microsoft documents for lookup facets
 * ("account:primarycontactid,count:100"). The descriptor must belong to a selected table (or, without a selection, to a registered one) and name a readable lookup column of that table.
 */
function lookupFacetName(relationship: { readonly referencingAttribute?: unknown }, selected: readonly DescriptorView[], registered: readonly DescriptorView[], path: readonly string[]): string {
  const ownerIn = (pool: readonly DescriptorView[]): DescriptorView | undefined => pool.find((descriptor) => Object.values(descriptor.relationships).includes(relationship as never));
  const owner = ownerIn(selected.length > 0 ? selected : registered);
  if (!owner) return fail(ownerIn(registered) ? 'SEARCH_FIELD_OUTSIDE_SELECTION' : 'SEARCH_FIELD_FOREIGN', 'The relationship is not part of this search.', path);
  const column = relationship.referencingAttribute as string;
  const field = fieldByWire(owner, column);
  if (field?.kind !== 'lookup' || field.read !== true) return fail('SEARCH_FACET_FIELD_UNSUPPORTED', 'The relationship has no readable lookup.', path);
  return `${owner.header.logicalName}:${column}`;
}

function facetText(name: string, facet: Record<string, unknown>, field: FieldView | undefined, path: readonly string[], lookup = false): string {
  if (lookup && (facet.values !== undefined || facet.interval !== undefined || facet.timeOffset !== undefined)) return fail('SEARCH_FACET_FORM', 'A lookup facet supports count and sort only.', path);
  const parts = [name];
  if (facet.count !== undefined) parts.push(`count:${integerIn(facet.count, 1, 1000, [...path, 'count'])}`);
  if (facet.sort !== undefined) {
    if (typeof facet.sort !== 'string' || !SORTS.has(facet.sort)) return fail('SEARCH_FACET_SORT', 'sort is not supported.', [...path, 'sort']);
    parts.push(`sort:${facet.sort}`);
  }
  if (facet.values !== undefined) {
    const values = facet.values;
    if (!Array.isArray(values) || values.length === 0 || values.length > L_VALUES_MAX) return fail('SEARCH_FACET_VALUES', 'values must be a non-empty bounded array.', [...path, 'values']);
    let previous: number | string | undefined;
    for (const value of values) {
      const ok = typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && /^[0-9A-Za-z:.+-]{1,64}$/.test(value);
      if (!ok || (previous !== undefined && typeof previous === typeof value && (value as number) <= (previous as number))) return fail('SEARCH_FACET_VALUES', 'values must be finite and strictly ascending.', [...path, 'values']);
      previous = value;
    }
    parts.push(`values:${values.map(String).join('|')}`);
  }
  if (facet.interval !== undefined) {
    const interval = facet.interval;
    if (typeof interval === 'number') {
      if (!Number.isFinite(interval) || interval <= 0 || (field && !NUMERIC_FACET.has(field.kind))) return fail('SEARCH_FACET_INTERVAL', 'A numeric interval needs a numeric field.', [...path, 'interval']);
    } else if (typeof interval !== 'string' || !DATE_INTERVALS.has(interval) || field?.kind !== 'datetime') return fail('SEARCH_FACET_INTERVAL', 'A date interval needs a datetime field.', [...path, 'interval']);
    parts.push(`interval:${String(interval)}`);
    if (facet.timeOffset !== undefined) {
      if (field?.kind !== 'datetime' || typeof interval !== 'string' || typeof facet.timeOffset !== 'string' || !/^[+-]\d{2}:\d{2}$/.test(facet.timeOffset)) return fail('SEARCH_FACET_TIME_OFFSET', 'timeOffset needs a date interval (+hh:mm).', [...path, 'timeOffset']);
      parts.push(`timeoffset:${facet.timeOffset}`);
    }
  } else if (facet.timeOffset !== undefined) return fail('SEARCH_FACET_TIME_OFFSET', 'timeOffset needs an interval.', [...path, 'timeOffset']);
  return parts.join(',');
}

function planOptions(options: unknown, allowed: Readonly<Record<string, readonly string[] | 'boolean'>>, path: readonly string[]): Record<string, unknown> | undefined {
  if (options === undefined) return undefined;
  const record = plain(options, path, Object.keys(allowed));
  const wire: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    const rule = allowed[key] as readonly string[] | 'boolean';
    const value = record[key];
    const valid = rule === 'boolean' ? typeof value === 'boolean' : typeof value === 'string' && rule.includes(value);
    if (!valid) return fail('SEARCH_OPTION_INVALID', 'An option value is not supported.', [...path, key]);
    wire[(OPTION_KEY as Readonly<Record<string, string>>)[key] as string] = value;
  }
  return Object.keys(wire).length === 0 ? undefined : wire;
}

/* ---------- request execution ---------- */
async function call(context: ReadContext, endpoint: string, body: Record<string, unknown> | undefined, execution: ExecutionOptions | undefined): Promise<ReadResponse> {
  return context.execute({ profile: 'search', method: body ? 'POST' : 'GET', url: context.searchUrl(endpoint), ...(body ? { body } : {}), ...(execution ? { options: execution } : {}), feature: FEATURE });
}
/**
 * The Search payload. Microsoft documents every Search endpoint as `{ "@odata.context": ..., "response": "<escaped JSON>" }` (learn.microsoft.com .../search/query, suggest, autocomplete, statistics-status); the
 * escaped text is parsed here with exact number tokens inside the same size bound. A body that is already the payload object (a service root that unwraps it) is accepted too. A non-null `Error` member is
 * the service reporting a failure inside a 200 answer: it becomes a stable `SEARCH_SERVICE_ERROR` that never echoes the service's message.
 */
function bodyOf(response: ReadResponse): Readonly<Record<string, unknown>> {
  const envelope = response.body;
  if (!isRecord(envelope)) return invalid(response, 'SEARCH_RESPONSE_INVALID', 'The Search response is not an object.');
  let payload: unknown = envelope;
  if (Object.hasOwn(envelope, 'response')) {
    const text = envelope.response;
    try { payload = parseExactJson(text as string, { maxSourceBytes: L_PAYLOAD_MAX }); } catch { payload = undefined; }
  }
  if (!isRecord(payload)) return invalid(response, 'SEARCH_RESPONSE_INVALID', 'The Search payload is not an object.');
  const error = pick(payload, 'error');
  if (error !== undefined && error !== null) {
    const code = isRecord(error) ? pick(error, 'code') : undefined;
    throw new DataverseError('Dataverse Search reported an error.', { kind: 'http', feature: FEATURE, code: 'SEARCH_SERVICE_ERROR', outcome: 'failed', status: response.status, ...(typeof code === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(code) ? { odataCode: code } : {}) });
  }
  return payload;
}

/* ---------- result mapping ---------- */
function mapContextOf(response: ReadResponse): MapContext { return { status: response.status, feature: FEATURE, ...(response.requestId === undefined ? {} : { requestId: response.requestId }) }; }
function invalid(response: ReadResponse, code: string, message: string, path?: readonly string[]): never { throw mappingError(code, message, response.status, path, FEATURE); }

function mapValues(raw: Readonly<Record<string, unknown>>, descriptor: DescriptorView | undefined, select: ReadonlySet<string> | undefined, ctx: MapContext, path: readonly string[]): Record<string, unknown> {
  const values: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const wire of Object.keys(raw)) {
    if (isMetadataKey(wire) || wire === '__proto__') continue; // `@search.*` markers and `column@OData...` annotations are not column values
    if (descriptor) {
      // The response names columns by logical (wire) name; the value is stored under the owning property KEY.
      const key = keyOfWire(descriptor, wire);
      const field = key === undefined ? undefined : descriptor.fields[key] as FieldView;
      if (key === undefined || !field || field.read !== true || !PROJECTABLE.has(field.kind) || (select !== undefined && !select.has(field.logicalName))) continue;
      values[key] = decodeScalar(field, raw[wire], ctx, [...path, key]);
    } else values[wire] = tokenize(raw[wire]);
  }
  return Object.freeze(values);
}

/** Status and statistics wrap their members in a lowercase `value` object: { "value": { "status": ..., ... } }. */
const valueOf = (payload: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => { const value = pick(payload, 'value'); return isRecord(value) ? value : payload; };
/** A frozen object of the members that are present: absent evidence stays absent, never null or empty. */
const present = <Shape extends object>(members: Record<string, unknown>): Shape => Object.freeze(Object.fromEntries(Object.entries(members).filter(([, member]) => member !== undefined))) as Shape;

const NO_ATTRIBUTES: Readonly<Record<string, unknown>> = Object.freeze({});
function mapHit(raw: unknown, scopes: ReadonlyMap<string, ScopePlan> | undefined, response: ReadResponse, index: number): object {
  const path = ['value', String(index)];
  if (!isRecord(raw)) return invalid(response, 'SEARCH_HIT_INVALID', 'A search hit is not an object.', path);
  // Documented hit: { Id, EntityName, ObjectTypeCode, Attributes: { "@search.objecttypecode": n, column: value, ... }, Highlights, Score }. Column values live in Attributes. The documentation's own example gives a
  // top-level ObjectTypeCode that disagrees with Attributes["@search.objecttypecode"], so the attribute marker is preferred and the top-level value is only the fallback.
  const attributes = pick(raw, 'attributes');
  if (attributes !== undefined && attributes !== null && !isRecord(attributes)) return invalid(response, 'SEARCH_HIT_INVALID', 'A search hit is malformed.', path);
  const record = isRecord(attributes) ? attributes : NO_ATTRIBUTES;
  const id = pick(raw, 'id');
  const entity = pick(raw, 'entityname');
  const code = safeIntegerOf(pick(record, 'objecttypecode')) ?? safeIntegerOf(pick(raw, 'objecttypecode'));
  if (typeof id !== 'string' || !GUID.test(id) || typeof entity !== 'string' || !SAFE_IDENTIFIER.test(entity) || code === undefined) return invalid(response, 'SEARCH_HIT_INVALID', 'A search hit lacks a valid identity.', path);
  let descriptor: DescriptorView | undefined;
  let select: ReadonlySet<string> | undefined;
  if (scopes) {
    const scope = scopes.get(entity);
    if (!scope) return invalid(response, 'SEARCH_ENTITY_UNEXPECTED', 'The service returned an unrequested entity.', path);
    descriptor = scope.descriptor; select = scope.select;
  }
  const score = pick(raw, 'score');
  const parsedScore = finiteNumberOf(score);
  if (parsedScore === undefined && score !== undefined && score !== null) return invalid(response, 'SEARCH_HIT_INVALID', 'A search hit is malformed.', path);
  const highlights = mapHighlights(pick(raw, 'highlights'), response, path);
  return present({ entity, id: id.toLowerCase(), objectTypeCode: code, score: parsedScore, highlights, values: mapValues(record, descriptor, select, mapContextOf(response), path) });
}

function mapHighlights(value: unknown, response: ReadResponse, path: readonly string[]): Readonly<Record<string, readonly string[]>> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) return invalid(response, 'SEARCH_HIT_INVALID', 'A search hit is malformed.', path);
  const out: Record<string, readonly string[]> = Object.create(null) as Record<string, readonly string[]>;
  for (const key of Object.keys(value).slice(0, 200)) {
    const list = value[key];
    if (!Array.isArray(list) || list.length > 100 || list.some((item) => typeof item !== 'string')) return invalid(response, 'SEARCH_HIT_INVALID', 'A search hit is malformed.', path);
    if (key !== '__proto__') out[key] = Object.freeze([...(list as string[])]);
  }
  return Object.freeze(out);
}

function mapQueryContext(value: unknown): SearchQueryContext | undefined {
  if (!isRecord(value)) return undefined;
  const strings = (v: unknown): readonly string[] | undefined => (Array.isArray(v) && v.length <= 100 && v.every((item) => typeof item === 'string') ? Object.freeze([...(v as string[])]) : undefined);
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.length <= L_TEXT_MAX * 2 ? v : undefined);
  const context = present<SearchQueryContext>({ originalQuery: text(pick(value, 'originalquery')), alteredQuery: text(pick(value, 'alteredquery')), reasons: strings(pick(value, 'reason')), spellSuggestions: strings(pick(value, 'spellsuggestions')) });
  return Object.keys(context).length === 0 ? undefined : context;
}

function mapFacets(value: unknown, response: ReadResponse): Readonly<Record<string, readonly SearchFacetResult[]>> {
  const out: Record<string, readonly SearchFacetResult[]> = Object.create(null) as Record<string, readonly SearchFacetResult[]>;
  if (value === undefined || value === null) return Object.freeze(out);
  if (!isRecord(value)) return invalid(response, 'SEARCH_FACET_INVALID', 'The facets are malformed.');
  for (const key of Object.keys(value).slice(0, L_FACETS_MAX * 2)) {
    const buckets = value[key];
    if (!Array.isArray(buckets) || buckets.length > L_BUCKETS_MAX || key === '__proto__') return invalid(response, 'SEARCH_FACET_INVALID', 'The facets are malformed.', [key]);
    out[key] = Object.freeze(buckets.map((bucket: unknown, index): SearchFacetResult => {
      if (!isRecord(bucket)) return invalid(response, 'SEARCH_FACET_INVALID', 'The facets are malformed.', [key, String(index)]);
      const count = safeIntegerOf(pick(bucket, 'count'));
      if (count === undefined || count < 0) return invalid(response, 'SEARCH_FACET_INVALID', 'The facets are malformed.', [key, String(index)]);
      const rawType = pick(bucket, 'type');
      const typeStr = typeof rawType === 'string' ? rawType.toLowerCase() : (typeof rawType === 'number' || (typeof rawType === 'object' && rawType !== null) ? String(rawType).toLowerCase() : undefined);
      const from = pick(bucket, 'from'); const to = pick(bucket, 'to');
      if (typeStr === 'range' || typeStr === '1' || (typeStr === undefined && (from !== undefined || to !== undefined))) {
        return present({ type: 'range', count, from: tokenize(from), to: tokenize(to) });
      }
      if (typeStr !== undefined && typeStr !== 'value' && typeStr !== '0') return invalid(response, 'SEARCH_FACET_INVALID', 'The facets are malformed.', [key, String(index)]);
      return present({ type: 'value', count, value: tokenize(pick(bucket, 'value')), optionalValue: tokenize(pick(bucket, 'optionalvalue')) });
    }));
  }
  return Object.freeze(out);
}

function mapSearchCount(body: Readonly<Record<string, unknown>>, requested: boolean): CountResult {
  if (!requested) return { certainty: 'unknown', reason: 'not-provided' };
  const total = safeIntegerOf(pick(body, 'count'));
  // The platform's -1 sentinel and a missing count both mean "not known", never zero.
  if (total === undefined || total < 0) return { certainty: 'unknown', reason: 'not-provided' };
  return { certainty: 'exact', value: total };
}

/* ---------- public entry points ---------- */
export async function searchQuery(context: ReadContext, request: unknown, execution?: unknown): Promise<unknown> {
  const options = validateExecutionOptions(execution);
  const input = plain(request, [], ['text', 'count', 'entities', 'facets', 'filter', 'options', 'orderBy', 'skip', 'top']);
  const text = planText(input.text);
  flag(input, 'count');
  const skip = input.skip === undefined ? undefined : integerIn(input.skip, 0, L_SKIP_MAX, ['skip']);
  const top = input.top === undefined ? undefined : integerIn(input.top, 1, L_TOP_MAX, ['top']);
  const planned = planEntities(context, input.entities);
  const queryOptions = planOptions(input.options, { queryType: ['simple', 'lucene'], bestEffortSearchEnabled: 'boolean', groupRanking: 'boolean', searchMode: ['all', 'any'] }, ['options']);
  const filter = planTopFilter(context, planned, input.filter);
  const facets = planFacets(context, planned, input.facets);
  const order = planOrder(context, planned, input.orderBy);
  if (order && queryOptions?.[OK_QUERYTYPE] !== 'lucene' && text !== '*') fail('SEARCH_ORDER_REQUIRES_LUCENE', 'orderBy needs a Lucene or wildcard query.', ['orderBy']);
  const scopes = planned.wire ? new Map(planned.scopes.map((scope) => [scope.descriptor.header.logicalName, scope])) : undefined;
  const requestCount = input.count === true;
  const effectiveTop = top ?? DEFAULT_QUERY_TOP;
  const send = async (nextSkip: number | undefined, nextTop: number | undefined, signalOptions: ExecutionOptions | undefined): Promise<ReadResponse> => call(context, EP_QUERY, {
    [RK_SEARCH]: text,
    ...(requestCount ? { [RK_COUNT]: true } : {}),
    ...(planned.wire ? { [RK_ENTITIES]: wireEntityScopes(planned.wire) } : {}),
    ...(facets ? { [RK_FACETS]: JSON.stringify(facets) } : {}),
    ...(filter === undefined ? {} : { [RK_FILTER]: filter }),
    ...(queryOptions ? { [RK_OPTIONS]: JSON.stringify(queryOptions) } : {}),
    ...(order ? { [RK_ORDERBY]: JSON.stringify(order) } : {}),
    ...(nextSkip === undefined ? {} : { [RK_SKIP]: nextSkip }),
    ...(nextTop === undefined ? {} : { [RK_TOP]: nextTop }),
  }, signalOptions);
  const build = (response: ReadResponse, startSkip: number): unknown => {
    const body = bodyOf(response);
    const value = pick(body, 'value');
    if (!Array.isArray(value) || value.length > L_ITEMS_MAX) return invalid(response, 'SEARCH_RESPONSE_INVALID', 'The Search response has no result list.');
    const items = Object.freeze(value.map((raw, index) => mapHit(raw, scopes, response, index)));
    const count = mapSearchCount(body, requestCount);
    const nextSkip = startSkip + effectiveTop;
    // A full effective page, or an exact count above the consumed window, makes another request possible.
    const more = count.certainty === 'exact' ? startSkip + items.length < count.value : items.length >= effectiveTop;
    const queryContext = mapQueryContext(pick(body, 'querycontext'));
    return Object.freeze({
      items, hasNext: more, count, facets: mapFacets(pick(body, 'facets'), response),
      ...(queryContext === undefined ? {} : { queryContext }),
      next: async (nextOptions?: ExecutionOptions): Promise<unknown> => {
        if (!more) return undefined;
        const validated = validateExecutionOptions(nextOptions);
        if (nextSkip > L_SKIP_MAX) throw queryError('SEARCH_SKIP_LIMIT', 'Search cannot page beyond the skip limit.', ['skip'], FEATURE);
        return build(await send(nextSkip, effectiveTop, validated), nextSkip);
      },
    });
  };
  return build(await send(skip, top, options), skip ?? 0);
}

export async function searchSuggest(context: ReadContext, request: unknown, execution?: unknown): Promise<unknown> {
  const options = validateExecutionOptions(execution);
  const input = plain(request, [], ['text', 'entities', 'filter', 'fuzzy', 'options', 'orderBy', 'top']);
  const text = planText(input.text);
  flag(input, 'fuzzy');
  const top = input.top === undefined ? undefined : integerIn(input.top, 1, L_TOP_MAX, ['top']);
  const planned = planEntities(context, input.entities);
  const suggestOptions = planOptions(input.options, { advancedSuggestEnabled: 'boolean' }, ['options']);
  const filter = planTopFilter(context, planned, input.filter);
  const order = planOrder(context, planned, input.orderBy);
  const scopes = planned.wire ? new Map(planned.scopes.map((scope) => [scope.descriptor.header.logicalName, scope])) : undefined;
  const response = await call(context, EP_SUGGEST, {
    [RK_SEARCH]: text,
    ...(planned.wire ? { [RK_ENTITIES]: wireEntityScopes(planned.wire) } : {}),
    ...(filter === undefined ? {} : { [RK_FILTER]: filter }),
    ...(input.fuzzy === undefined ? {} : { [RK_FUZZY]: input.fuzzy }),
    ...(suggestOptions ? { [RK_OPTIONS]: JSON.stringify(suggestOptions) } : {}),
    ...(order ? { [RK_ORDERBY]: JSON.stringify(order) } : {}),
    ...(top === undefined ? {} : { [RK_TOP]: top }),
  }, options);
  const body = bodyOf(response);
  const value = pick(body, 'value');
  if (!Array.isArray(value) || value.length > L_ITEMS_MAX) return invalid(response, 'SEARCH_RESPONSE_INVALID', 'The suggest response has no result list.');
  const items = value.map((raw, index) => {
    const path = ['value', String(index)];
    if (!isRecord(raw)) return invalid(response, 'SEARCH_HIT_INVALID', 'A suggestion is not an object.', path);
    const suggestion = pick(raw, 'text');
    if (typeof suggestion !== 'string' || suggestion.length > L_TEXT_MAX * 2) return invalid(response, 'SEARCH_HIT_INVALID', 'A suggestion has no text.', path);
    const document = pick(raw, 'document');
    if (document !== undefined && !isRecord(document)) return invalid(response, 'SEARCH_HIT_INVALID', 'A suggestion document is not an object.', path);
    const record = (document ?? {}) as Readonly<Record<string, unknown>>;
    const entity = pick(record, 'entityname');
    const scope = scopes ? (typeof entity === 'string' ? scopes.get(entity) : (planned.scopes.length === 1 ? planned.scopes[0] : undefined)) : undefined;
    if (scopes && !scope) return invalid(response, 'SEARCH_ENTITY_UNEXPECTED', 'The service returned an unrequested entity.', path);
    const values = mapValues(record, scope?.descriptor, scope?.select, mapContextOf(response), path);
    return Object.freeze({
      text: suggestion,
      document: Object.freeze(scope ? { ...values, entity: scope.descriptor.header.logicalName } : { ...(typeof entity === 'string' ? { entity } : {}), values }),
    });
  });
  const queryContext = mapQueryContext(pick(body, 'querycontext'));
  return Object.freeze({ items: Object.freeze(items), ...(queryContext === undefined ? {} : { queryContext }) });
}

export async function searchAutocomplete(context: ReadContext, request: unknown, execution?: unknown): Promise<unknown> {
  const options = validateExecutionOptions(execution);
  const input = plain(request, [], ['text', 'entities', 'filter', 'fuzzy']);
  const text = planText(input.text);
  flag(input, 'fuzzy');
  const planned = planEntities(context, input.entities);
  const filter = planTopFilter(context, planned, input.filter);
  const response = await call(context, EP_AUTOCOMPLETE, {
    [RK_SEARCH]: text,
    ...(planned.wire ? { [RK_ENTITIES]: wireEntityScopes(planned.wire) } : {}),
    ...(filter === undefined ? {} : { [RK_FILTER]: filter }),
    ...(input.fuzzy === undefined ? {} : { [RK_FUZZY]: input.fuzzy }),
  }, options);
  const body = bodyOf(response);
  const value = pick(body, 'value');
  if (value !== null && value !== undefined && (typeof value !== 'string' || value.length > L_TEXT_MAX * 2)) return invalid(response, 'SEARCH_RESPONSE_INVALID', 'The autocomplete result is not text.');
  const queryContext = mapQueryContext(pick(body, 'querycontext'));
  return Object.freeze({ text: typeof value === 'string' ? value : null, ...(queryContext === undefined ? {} : { queryContext }) });
}

export async function searchStatus(context: ReadContext, execution?: unknown): Promise<SearchStatus> {
  const response = await call(context, EP_STATUS, undefined, validateExecutionOptions(execution));
  const body = valueOf(bodyOf(response));
  const bad = (...path: string[]): never => invalid(response, 'SEARCH_RESPONSE_INVALID', 'The status response is malformed.', path);
  const text = (record: Readonly<Record<string, unknown>>, key: string): string | undefined => {
    const value = pick(record, key);
    return value === undefined || value === null ? undefined : typeof value === 'string' && value.length <= 200 ? value : bad(key);
  };
  // The documentation types the object type code as a string but shows a number, so both are read exactly.
  const code = (record: Readonly<Record<string, unknown>>, key: string): number | undefined => {
    const value = pick(record, key);
    return value === undefined || value === null ? undefined : (typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : safeIntegerOf(value)) ?? bad(key);
  };
  // A documented list (`entitystatusresults`, `manytomanyrelationshipsyncstatus`): absent or null is not reported, an empty list stays empty.
  const list = <Item>(key: string, map: (raw: Readonly<Record<string, unknown>>) => Item): readonly Item[] | undefined => {
    const raw = pick(body, key);
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw) || raw.length > 5_000) return bad(key);
    return Object.freeze(raw.map((item: unknown, index) => isRecord(item) ? map(item) : bad(key, String(index))));
  };
  const entities = list('entitystatusresults', (raw) => {
    const indexed = pick(raw, 'searchableindexedfieldinfomap');
    return present<SearchEntityStatus>({
      entityLogicalName: text(raw, 'entitylogicalname') ?? bad('entitylogicalname'), objectTypeCode: code(raw, 'objecttypecode'), primaryNameField: text(raw, 'primarynamefield'), entityStatus: text(raw, 'entitystatus'),
      lastDataSyncTimestamp: text(raw, 'lastdatasynctimestamp'), lastPrincipalObjectAccessSyncTimestamp: text(raw, 'lastprincipalobjectaccesssynctimestamp'), indexedFields: isRecord(indexed) ? tokenize(indexed) : undefined,
    });
  });
  const manyToMany = list('manytomanyrelationshipsyncstatus', (raw) => {
    const texts = Object.fromEntries(M2M_TEXT.map((key) => [key, text(raw, key)]));
    const id = texts.relationshipMetadataId;
    return id === undefined || GUID.test(id) ? present<SearchManyToManySyncStatus>({ ...texts, searchEntityObjectTypeCode: code(raw, 'searchEntityObjectTypeCode') }) : bad('relationshipMetadataId');
  });
  return present({ provisionState: text(body, 'status'), entities, manyToManySyncStatus: manyToMany, lockBoxStatus: text(body, 'lockboxstatus'), cmkStatus: text(body, 'cmkstatus') });
}

export async function searchStatistics(context: ReadContext, execution?: unknown): Promise<SearchStatistics> {
  const response = await call(context, EP_STATISTICS, undefined, validateExecutionOptions(execution));
  const body = valueOf(bodyOf(response));
  const bytes = safeIntegerOf(pick(body, 'storagesizeinbytes'));
  const megabytes = finiteNumberOf(pick(body, 'storagesizeinmb'));
  const documents = safeIntegerOf(pick(body, 'documentcount'));
  if (bytes === undefined || megabytes === undefined || documents === undefined || bytes < 0 || megabytes < 0 || documents < 0) return invalid(response, 'SEARCH_RESPONSE_INVALID', 'The statistics response is incomplete.');
  return Object.freeze({ storageSizeInBytes: bytes, storageSizeInMb: megabytes, documentCount: documents });
}
