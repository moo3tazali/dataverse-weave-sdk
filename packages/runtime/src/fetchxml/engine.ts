/**
 * The authored-FetchXML engine (planning/36 section 8.4). It validates the caller's XML and entity binding, runs one GET per page through the
 * single read pipeline (so retry, caller context, the long-read batch fallback, limits and errors are the ordinary ones), decodes each row with the
 * caller's explicit decoder, and continues with a validated paging cookie, or, only when the service supplied no cookie, with bounded simple paging.
 * It never fabricates a cookie, never rewrites the authored XML beyond the root `count`/`page`/`paging-cookie` attributes and reports row
 * failures by position only. Loaded lazily by the client facade and by `createFetchXmlClient`.
 */
import { mapCount } from '../read/paging.js';
import { asDescriptor, type DescriptorView } from '../read/descriptor.js';
import { joinQuery } from '../read/compile.js';
import { mappingError, queryError } from '../read/errors.js';
import { rejectLoneSurrogate } from '../read/query-text.js';
import { validateExecutionOptions } from '../read/execution.js';
import { isPlainRecord, toPlainData } from '../read/mapping.js';
import type { ExecutionOptions } from '../read/types.js';
import type { CountResult } from '../index.js';
import type { ReadContext } from '../internal/read-context.js';
import { COOKIE_ANNOTATION, parsePagingCookie } from './paging-cookie.js';
import { FETCH_XML_LIMITS, analyzeFetchXml, editRoot, type FetchXmlShape, type RootEdits } from './root-editor.js';
import { isFetchResultDecoder, type FetchResultDecoder } from './result-descriptor.js';
import type { FetchPage } from './types.js';

const FEATURE = 'fetchxml' as const;
const MORE_RECORDS = '@Microsoft.Dynamics.CRM.morerecords';
/** Only the four FetchXML paging/count annotations are requested: rows never carry formatted-value or lookup annotation noise. */
const HEADERS = Object.freeze({ Prefer: 'odata.include-annotations="Microsoft.Dynamics.CRM.fetchxmlpagingcookie,Microsoft.Dynamics.CRM.morerecords,Microsoft.Dynamics.CRM.totalrecordcount,Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded"' });
/** Documented bound of paging without a cookie: simple paging cannot reach beyond 50,000 records. */
export const SIMPLE_PAGING_RECORD_LIMIT = 50_000;
const DEFAULT_PAGE_SIZE = 5_000;

interface Request {
  readonly context: ReadContext;
  readonly shape: FetchXmlShape;
  readonly entitySet: string;
  readonly decoder: FetchResultDecoder<unknown>;
  /** Applied as the root `count` on every page when the caller set `pageSize`. */
  readonly pageSize: number | undefined;
  /** The page size the service applies, used only to bound cookie-less paging. */
  readonly effectiveSize: number;
}

const fail = (code: string, message: string, path: readonly string[]): never => { throw queryError(code, message, path, FEATURE); };

function registeredEntity(context: ReadContext, target: unknown): DescriptorView {
  const name = typeof target === 'object' && target !== null ? (target as { readonly header?: { readonly logicalName?: unknown } }).header?.logicalName : undefined;
  if (typeof name !== 'string' || !Object.hasOwn(context.entities, name) || context.entities[name] !== target) return fail('FETCHXML_ENTITY_UNKNOWN', 'entity must be a descriptor registered in the client schema.', ['entity']);
  return asDescriptor(target);
}

function parseRequest(context: ReadContext, options: unknown): { readonly request: Request; readonly execution: ExecutionOptions } {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) return fail('FETCHXML_OPTIONS_INVALID', 'query requires an options object { xml, entity, decode }.', ['options']);
  const { xml, entity, decode, pageSize, ...rest } = options as Record<string, unknown>;
  const execution = validateExecutionOptions(rest);
  if (!isFetchResultDecoder(decode)) fail('FETCHXML_DECODER_REQUIRED', 'A decoder from defineFetchResult is required: FetchXML rows are authored data, not entities.', ['decode']);
  const descriptor = registeredEntity(context, entity);
  const shape = analyzeFetchXml(xml);
  if (shape.entity !== descriptor.header.logicalName) fail('FETCHXML_ENTITY_MISMATCH', 'The entity element of the FetchXML does not name the descriptor entity.', ['xml']);
  if (pageSize !== undefined) {
    if (typeof pageSize !== 'number' || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > FETCH_XML_LIMITS.maxPageSize) fail('FETCHXML_PAGE_SIZE_INVALID', `pageSize must be an integer from 1 to ${FETCH_XML_LIMITS.maxPageSize}.`, ['pageSize']);
    if (shape.top !== undefined) fail('FETCHXML_TOP_WITH_PAGING', 'A FetchXML query cannot combine top with a page size.', ['pageSize']);
    if (shape.aggregate) fail('FETCHXML_AGGREGATE_PAGING', 'An aggregate FetchXML query is not paged; remove pageSize.', ['pageSize']);
  }
  const size = pageSize as number | undefined;
  return { request: { context, shape, entitySet: descriptor.header.entitySetName, decoder: decode as FetchResultDecoder<unknown>, pageSize: size, effectiveSize: size ?? shape.count ?? DEFAULT_PAGE_SIZE }, execution };
}

function rowsOf(request: Request, body: Readonly<Record<string, unknown>>, status: number): readonly unknown[] {
  const rows = body.value;
  if (!Array.isArray(rows)) throw mappingError('RESPONSE_SHAPE_INVALID', 'The response is not a collection result.', status, undefined, FEATURE);
  return Object.freeze(rows.map((row: unknown, index: number) => {
    if (!isPlainRecord(row)) throw mappingError('FETCHXML_ROW_INVALID', 'A FetchXML row is not an object.', status, [String(index)], FEATURE);
    // Annotation keys (`@odata.etag` and the like) are protocol, not authored aliases; every other value is exact text for numbers.
    const plain: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(row)) if (!key.includes('@') && key !== '__proto__') plain[key] = toPlainData(row[key]);
    try { return request.decoder.decode(Object.freeze(plain), index); } catch {
      // The decoder's own message may contain row data, so only the position is reported.
      throw mappingError('FETCHXML_DECODE_FAILED', 'The FetchXML decoder rejected a row.', status, [String(index)], FEATURE);
    }
  }));
}

interface Continuation { readonly page: number; readonly cookie: string | undefined }

async function runPage(request: Request, page: number, cookie: string | undefined, options: ExecutionOptions | undefined, inherited: CountResult | undefined): Promise<FetchPage<unknown>> {
  const edits: RootEdits = { ...(request.pageSize === undefined ? {} : { count: request.pageSize }), ...(page > 1 ? { page, ...(cookie === undefined ? {} : { pagingCookie: cookie }) } : {}) };
  const xml = Object.keys(edits).length === 0 ? request.shape.xml : editRoot(request.shape, edits);
  rejectLoneSurrogate(xml, FEATURE);
  const url = request.context.webApiUrl(request.entitySet, joinQuery([['fetchXml', xml]]), FEATURE);
  const response = await request.context.execute({ profile: 'web-api', method: 'GET', url, headers: HEADERS, ...(options ? { options } : {}), feature: FEATURE });
  const body = response.body;
  if (!isPlainRecord(body)) throw mappingError('RESPONSE_SHAPE_INVALID', 'The response is not a collection result.', response.status, undefined, FEATURE);
  const items = rowsOf(request, body, response.status);
  const count: CountResult | undefined = request.shape.returnTotal ? (Object.hasOwn(body, '@Microsoft.Dynamics.CRM.totalrecordcount') || Object.hasOwn(body, '@odata.count') ? mapCount(body) : (inherited ?? mapCount(body))) : undefined;
  // Aggregate and top queries have no continuation; otherwise the service says whether more records exist.
  const more = body[MORE_RECORDS] === true && !request.shape.aggregate && request.shape.top === undefined;
  let continuation: Continuation | undefined;
  if (more) {
    // A cookie, when present, is validated for provenance and must name exactly the next page. Without one, bounded simple paging continues.
    const parsed = Object.hasOwn(body, COOKIE_ANNOTATION) ? parsePagingCookie(body[COOKIE_ANNOTATION], page, response.status) : { page: page + 1, cookie: undefined };
    continuation = { page: parsed.page, cookie: parsed.cookie };
  }
  return Object.freeze({
    items,
    hasNext: continuation !== undefined,
    ...(count === undefined ? {} : { count }),
    next: async (next?: ExecutionOptions): Promise<FetchPage<unknown> | undefined> => {
      if (continuation === undefined) return undefined;
      const validated = next === undefined ? undefined : validateExecutionOptions(next);
      if (continuation.cookie === undefined && continuation.page * request.effectiveSize > SIMPLE_PAGING_RECORD_LIMIT) {
        throw queryError('FETCHXML_PAGING_LIMIT_EXCEEDED', 'The service supplied no paging cookie and simple paging cannot continue beyond 50,000 records; narrow the query or partition it.', undefined, FEATURE);
      }
      return runPage(request, continuation.page, continuation.cookie, validated, count);
    },
  });
}

/** Entry point bound by the client facade (`client.fetchXml.query`) and by `createFetchXmlClient`. */
export async function fetchXmlQuery(context: ReadContext, options: unknown): Promise<FetchPage<unknown>> {
  const { request, execution } = parseRequest(context, options);
  return runPage(request, 1, undefined, execution, undefined);
}
