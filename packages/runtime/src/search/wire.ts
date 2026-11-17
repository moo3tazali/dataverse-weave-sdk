import { isPlainRecord } from '../internal/plain-record.js';
/**
 * Every Dataverse Search wire spelling lives in this file and nowhere else (doc 36 §26). The Microsoft reference
 * is internally inconsistent in places and endpoint parity is LATER RUNTIME VALIDATION REQUIRED, so spellings are
 * constants a P8 review can flip without touching validation or mapping logic. Request spellings are the documented
 * ones; response parsing is deliberately tolerant of the casing variants Microsoft documents (`@search.x`, `x`, `X`).
 */
import { LosslessNumber } from 'lossless-json';

// Every spelling is its own primitive constant: a bundler inlines a primitive across modules, but not a property read of an object, so this keeps the engine small while the spellings stay in this one file.
export const EP_QUERY = 'query', EP_SUGGEST = 'suggest', EP_AUTOCOMPLETE = 'autocomplete', EP_STATUS = 'status', EP_STATISTICS = 'statistics';
export const SEARCH_ENDPOINT = /* @__PURE__ */ Object.freeze({ query: EP_QUERY, suggest: EP_SUGGEST, autocomplete: EP_AUTOCOMPLETE, status: EP_STATUS, statistics: EP_STATISTICS });

/** Request property spellings. `groupranking` is the documented option-table key; the example key `grouprankingenabled` is never sent. */
export const RK_SEARCH = 'search', RK_COUNT = 'count', RK_ENTITIES = 'entities', RK_FACETS = 'facets', RK_FILTER = 'filter', RK_OPTIONS = 'options', RK_ORDERBY = 'orderby', RK_SKIP = 'skip', RK_TOP = 'top', RK_FUZZY = 'fuzzy';
export const REQUEST_KEY = /* @__PURE__ */ Object.freeze({ search: RK_SEARCH, count: RK_COUNT, entities: RK_ENTITIES, facets: RK_FACETS, filter: RK_FILTER, options: RK_OPTIONS, orderBy: RK_ORDERBY, skip: RK_SKIP, top: RK_TOP, fuzzy: RK_FUZZY });
export const OK_QUERYTYPE = 'querytype';
export const OPTION_KEY = /* @__PURE__ */ Object.freeze({
  queryType: OK_QUERYTYPE, bestEffortSearchEnabled: 'besteffortsearchenabled', groupRanking: 'groupranking', searchMode: 'searchmode', advancedSuggestEnabled: 'advancedsuggestenabled',
});
export const EK_NAME = 'name', EK_SELECT = 'selectColumns', EK_SEARCH = 'searchColumns', EK_FILTER = 'filter';
export const ENTITY_KEY = /* @__PURE__ */ Object.freeze({ name: EK_NAME, selectColumns: EK_SELECT, searchColumns: EK_SEARCH, filter: EK_FILTER });
export const ENTITY_NAME_FACET = 'entityname';

/** Documented bounds. Values marked `unverified` are the contract's best reading and are re-checked in P8. */
export const L_TEXT_MIN = 1, L_TEXT_MAX = 1000 /* unverified */, L_TOP_MAX = 100, L_SKIP_MAX = 100_000 /* unverified */, L_ENTITIES_MAX = 50, L_COLUMNS_MAX = 200, L_FACETS_MAX = 20, L_ORDER_MAX = 8, L_VALUES_MAX = 100;
export const L_ITEMS_MAX = 1_000, L_BUCKETS_MAX = 1_000, L_PAYLOAD_MAX = 16 * 1024 * 1024;
export const LIMITS = /* @__PURE__ */ Object.freeze({
  textMin: L_TEXT_MIN, textMax: L_TEXT_MAX,
  topMax: L_TOP_MAX, topDefaultSuggest: 5 /* platform-owned, not sent */, skipMax: L_SKIP_MAX,
  entitiesMax: L_ENTITIES_MAX, columnsMax: L_COLUMNS_MAX, facetsMax: L_FACETS_MAX, orderMax: L_ORDER_MAX, valuesMax: L_VALUES_MAX,
  responseItemsMax: L_ITEMS_MAX, facetBucketsMax: L_BUCKETS_MAX, payloadMaxBytes: L_PAYLOAD_MAX,
});

export function wireEntityScopes(scopes: readonly object[]): string { return JSON.stringify(scopes); }

type Raw = Readonly<Record<string, unknown>>;
export const isRecord = isPlainRecord;

/** Case-insensitive property read over the documented spellings; `@search.` prefixed names are tried too. */
export function pick(record: Raw, ...names: readonly string[]): unknown {
  for (const name of names) {
    for (const candidate of [name, `@search.${name}`, name.charAt(0).toUpperCase() + name.slice(1)]) if (Object.hasOwn(record, candidate)) return record[candidate];
  }
  const lower = names.map((name) => name.toLowerCase());
  for (const key of Object.keys(record)) {
    const normal = key.toLowerCase().replace(/^@search\./, '');
    if (lower.includes(normal)) return record[key];
  }
  return undefined;
}

/** `@search.*` result markers and `column@OData...` annotations are metadata, never column values. */
export function isMetadataKey(key: string): boolean { return key.includes('@'); }

export function numberTokenOf(value: unknown): string | undefined { return value instanceof LosslessNumber ? value.toString() : undefined; }
export function safeIntegerOf(value: unknown): number | undefined {
  const token = numberTokenOf(value);
  if (token === undefined || !/^-?\d+$/.test(token)) return undefined;
  const parsed = Number(token);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}
/** A double (score, megabytes): any finite JSON number token, converted to the nearest binary64 value. */
export function finiteNumberOf(value: unknown): number | undefined {
  const token = numberTokenOf(value);
  if (token === undefined) return undefined;
  const parsed = Number(token);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Converts exact-parsed JSON to a plain structure in which numbers are their exact source text. Bounded and cycle-free by construction. */
export function tokenize(value: unknown, depth = 0): unknown {
  if (depth > 12) return undefined;
  if (value instanceof LosslessNumber) return value.toString();
  if (Array.isArray(value)) return Object.freeze(value.slice(0, 1_000).map((item) => tokenize(item, depth + 1)));
  if (isRecord(value)) {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).slice(0, 500)) {
      if (key === '__proto__') continue;
      out[key] = tokenize(value[key], depth + 1);
    }
    return Object.freeze(out);
  }
  return value;
}
