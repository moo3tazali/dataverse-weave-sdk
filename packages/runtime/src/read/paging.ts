import { type CountResult, type ErrorFeature } from '../index.js';
import type { ReadContext, ReadResponse } from '../internal/read-context.js';
import type { ExpansionCodec, RowCodec } from './compile.js';
import { mappingError } from './errors.js';
import { loadEngine } from '../internal/lazy.js';
import { ANNOTATION, isPlainRecord, mapRow, numberToken, type MapContext, type RelatedOwner } from './mapping.js';
import type { ExecutionOptions, ExpandedPaging, IterateOptions, Page } from './types.js';

export const WEB_API_ROOT = '/api/data/v9.2/';
/** `context.webApiUrl` takes a path relative to the API root; continuation validation compares the absolute path. */
export const relativeApiPath = (resourcePath: string): string => resourcePath.slice(WEB_API_ROOT.length);

export interface PageSpec {
  /** The only resource a continuation may target, e.g. `/api/data/v9.2/accounts`. */
  readonly resourcePath: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly feature: ErrorFeature;
  readonly countRequested: boolean;
  /** Query parameters a continuation must carry unchanged (e.g. the SQL text or the saved-query id). */
  readonly pinnedParams?: Readonly<Record<string, string>>;
  readonly formatted: boolean;
  /** Maps the `value` array of one response. */
  readonly mapRows: (rows: readonly unknown[], ctx: MapContext) => readonly unknown[];
  /** Entity codec when rows are entity rows; enables expanded-collection paging evidence. */
  readonly codec?: RowCodec;
}

/** A continuation is an opaque SDK value: same origin, same resource, bounded, carrying a skip token. */
export function validateContinuation(context: ReadContext, link: unknown, resourcePath: string, status: number, feature: ErrorFeature, pinned?: Readonly<Record<string, string>>): URL {
  const reject = (): never => { throw mappingError('CONTINUATION_INVALID', 'The server continuation link is not acceptable.', status, undefined, feature); };
  if (typeof link !== 'string' || link.length === 0 || link.length > context.maxUrlChars || /[\u0000-\u001f\u007f\\]/.test(link)) return reject();
  let url: URL;
  try { url = new URL(link); } catch { return reject(); }
  if (url.origin !== context.origin || url.username || url.password || url.hash || url.pathname !== resourcePath) return reject();
  if (!url.searchParams.has('$skiptoken') && !url.searchParams.has('$skip')) return reject();
  if (url.href.length > context.maxUrlChars) return reject();
  if (pinned) for (const [name, value] of Object.entries(pinned)) if (url.searchParams.get(name) !== value) return reject();
  return url;
}

/** Query options a related link may carry: the expand options a typed read can produce, the continuation token, and parameter aliases. */
const RELATED_OPTION = /^(?:\$(?:select|filter|orderby|top|expand|skiptoken)|@[A-Za-z_]\w*)$/;

/** A related link names exactly the expanded collection of its parent row (`<entity set>(<id>)/<navigation>`) on the validated origin, with known query options only; anything else is refused before it is ever sent. */
function relatedLink(context: ReadContext, link: unknown, status: number, feature: ErrorFeature, owner: RelatedOwner): URL {
  const reject = (): never => { throw mappingError('CONTINUATION_INVALID', 'The related-source link is not acceptable.', status, undefined, feature); };
  if (typeof link !== 'string' || link.length === 0 || link.length > context.maxUrlChars || /[\u0000-\u001f\u007f\\]/.test(link)) return reject();
  let url: URL;
  try { url = new URL(link); } catch { return reject(); }
  if (url.origin !== context.origin || url.username || url.password || url.hash || url.pathname.toLowerCase() !== `${WEB_API_ROOT}${owner.set}(${owner.id})/${owner.navigation}`.toLowerCase()) return reject();
  for (const part of url.search.slice(1).split('&')) {
    let name: string;
    try { name = decodeURIComponent(part.split('=')[0] as string); } catch { return reject(); }
    if (part !== '' && !RELATED_OPTION.test(name)) return reject();
  }
  return url;
}

export function mapCount(body: Readonly<Record<string, unknown>>): CountResult {
  const total = intOf(body[ANNOTATION.totalRecordCount]);
  const plain = intOf(body[ANNOTATION.count]);
  const value = total !== undefined && total >= 0 ? total : plain !== undefined && plain >= 0 ? plain : undefined;
  if (value === undefined) return { certainty: 'unknown', reason: 'not-provided' };
  const exceeded = body[ANNOTATION.totalRecordCountLimitExceeded];
  if (exceeded === true) return { certainty: 'capped', value, limit: value };
  if (exceeded === false) return { certainty: 'exact', value };
  return { certainty: 'unknown', value, reason: 'limit-metadata-missing' };
}
function intOf(value: unknown): number | undefined {
  const token = numberToken(value);
  if (token === undefined || !/^-?\d+$/.test(token)) return undefined;
  const parsed = Number(token);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

export function responseRows(response: ReadResponse, feature: ErrorFeature): { readonly body: Readonly<Record<string, unknown>>; readonly rows: readonly unknown[] } {
  const body = response.body;
  if (!isPlainRecord(body) || !Array.isArray(body.value)) throw mappingError('RESPONSE_SHAPE_INVALID', 'The response is not a collection result.', response.status, undefined, feature);
  return { body, rows: body.value as readonly unknown[] };
}

/** The mapping context of one response. When the rows are entity rows it also gives their expanded collections a way to the related rows. */
export function rowContext(context: ReadContext, spec: PageSpec, response: ReadResponse): MapContext {
  return {
    status: response.status,
    feature: spec.feature,
    ...(response.requestId === undefined ? {} : { requestId: response.requestId }),
    ...(spec.codec ? {
      relatedPaging: (link: string, childCodec: RowCodec, owner: RelatedOwner): ExpandedPaging<unknown> => relatedSource(context, spec, link, childCodec, response.status, owner),
      readRelated: async (expansion: ExpansionCodec, owner: RelatedOwner, options: IterateOptions | undefined) => (await loadEngine(() => import('./iterate.js'))).readRelated(context, expansion.plan, owner, spec.formatted, options),
    } : {}),
  };
}

export function buildPage(context: ReadContext, spec: PageSpec, response: ReadResponse, inheritedCount?: CountResult): Page<unknown> {
  const { body, rows } = responseRows(response, spec.feature);
  const items = Object.freeze([...spec.mapRows(rows, rowContext(context, spec, response))]);
  const link = body[ANNOTATION.nextLink];
  const continuation = link === undefined || link === null ? undefined : validateContinuation(context, link, spec.resourcePath, response.status, spec.feature, spec.pinnedParams);
  const count = spec.countRequested ? (Object.hasOwn(body, ANNOTATION.totalRecordCount) || Object.hasOwn(body, ANNOTATION.count) ? mapCount(body) : (inheritedCount ?? mapCount(body))) : undefined;
  const page: Page<unknown> = Object.freeze({
    items,
    hasNext: continuation !== undefined,
    ...(count === undefined ? {} : { count }),
    next: async (options?: ExecutionOptions): Promise<Page<unknown> | undefined> => {
      if (continuation === undefined) return undefined;
      return fetchPage(context, spec, continuation, options, count);
    },
  });
  return page;
}

export async function fetchPage(context: ReadContext, spec: PageSpec, url: URL, options: ExecutionOptions | undefined, inheritedCount?: CountResult): Promise<Page<unknown>> {
  const response = await context.execute({ profile: 'web-api', method: 'GET', url, headers: spec.headers, ...(options ? { options } : {}), feature: spec.feature });
  return buildPage(context, spec, response, inheritedCount);
}

/**
 * An expanded collection's link, validated against its parent row. The link itself says which of two things it is. Without `$skiptoken` it is the filtered collection with no paging information, so following it
 * re-reads the rows already held: a `source` restart. With `$skiptoken` it returns only the NEXT rows: a `continuation`. Calling the second one a restart would make a caller replace rows with their remainder.
 * Microsoft documents the token for a nested $expand with a page size; Dataverse also sends it for a single-level $expand on one record (observed live, DW-REL-010), so the shape of the query decides nothing.
 */
export function relatedSource(context: ReadContext, parent: PageSpec, link: string, childCodec: RowCodec, status: number, owner: RelatedOwner): ExpandedPaging<unknown> {
  const url = relatedLink(context, link, status, parent.feature, owner);
  const spec: PageSpec = { ...parent, resourcePath: url.pathname, countRequested: false, codec: childCodec, mapRows: rowsMapper(childCodec) };
  if (url.searchParams.has('$skiptoken')) {
    let started = false;
    let current: Page<unknown> | undefined;
    return Object.freeze({
      kind: 'continuation' as const,
      next: async (options?: ExecutionOptions): Promise<Page<unknown> | undefined> => {
        current = started ? await current?.next(options) : await fetchPage(context, spec, url, options);
        started = true;
        return current;
      },
    });
  }
  return Object.freeze({ kind: 'source' as const, restart: (options?: ExecutionOptions): Promise<Page<unknown>> => fetchPage(context, spec, url, options) });
}

export function rowsMapper(codec: RowCodec): PageSpec['mapRows'] {
  return (rows, ctx) => rows.map((row, index) => mapRow(codec, row, ctx, [String(index)]));
}

/* ---------- iterate ---------- */
export function iteratePages<Item>(first: () => Promise<Page<Item>>, options: IterateOptions | undefined): AsyncIterable<Item> {
  // Validation happens on the first pull so that every failure is a rejection, never a synchronous throw.
  return { [Symbol.asyncIterator]: () => iterateLazily(first, options) };
}

// The iteration loop and its option rules live in a chunk loaded on the first pull, off the startup path of consumers that never iterate.
async function* iterateLazily<Item>(first: () => Promise<Page<Item>>, options: IterateOptions | undefined): AsyncGenerator<Item> {
  const { iterateGenerator } = await loadEngine(() => import('./iterate.js'));
  yield* iterateGenerator(first, options);
}

/** The transport options of an `iterate` call (`signal`, `timeoutMs`, `maxResponseBytes`, `retry`), forwarded to each page request; the bounds stay with the iteration. */
export function transportOf(options: unknown): ExecutionOptions | undefined {
  if (typeof options !== 'object' || options === null) return undefined;
  const picked: Record<string, unknown> = {};
  for (const key of ['signal', 'timeoutMs', 'maxResponseBytes', 'retry'] as const) {
    const value = (options as Record<string, unknown>)[key];
    if (value !== undefined) picked[key] = value;
  }
  return picked as ExecutionOptions;
}
