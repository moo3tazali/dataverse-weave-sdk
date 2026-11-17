/**
 * `createReadBatchExecutor()` (planning/11, 36 sections 10 and 27): the explicit capability that lets one oversized ordinary typed read
 * travel as a single GET inside `$batch`, outside any changeset. It uses the same writer and reader as every batch (there is no second
 * parser), takes no client (so it can be configured on one without circularity), and exposes nothing that can be implemented
 * against: the client consumes it through a package-private symbol. It is not a bulk-read or batching API.
 */
import { DataverseError } from '../index.js';
import { LONG_QUERY, LONG_URL_CHARS, type LongQueryCapability, type LongQueryExecutor, type LongReadEncoded, type LongReadHead, type LongReadSpec } from '../internal/long-query.js';
import { batchError } from './errors.js';
import { MimeParseError, parseBatchResponse } from './mime-reader.js';
import { randomBoundary, serializeBatch } from './mime-writer.js';

function encode(spec: LongReadSpec): LongReadEncoded {
  let url: URL;
  try { url = new URL(spec.url); } catch { throw batchError('BATCH_URL_INVALID', 'The read URL is invalid.'); }
  if (spec.url.length > LONG_URL_CHARS || url.username || url.password || url.hash || !/^\/api\/data\/v\d+\.\d+\//.test(url.pathname)) throw batchError('BATCH_URL_INVALID', 'The read URL is invalid or too long.');
  const headers = { Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0', ...spec.headers, ...spec.callerHeaders };
  const boundary = randomBoundary('batch');
  return { text: serializeBatch([{ kind: 'request', operation: { contentId: '1', method: 'GET', url: spec.url, headers } }], { batch: boundary, changeset: () => boundary }), boundary };
}

function decode(response: { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly bodyText: string }, limits: { readonly maxResponseBytes: number }): LongReadHead {
  const invalid = (code: string): DataverseError => new DataverseError('The batch response does not contain exactly one well-formed read response.', { kind: 'mapping', feature: 'odata', code, outcome: 'succeeded', status: response.status });
  let items: ReturnType<typeof parseBatchResponse>;
  try { items = parseBatchResponse(response.bodyText, response.headers['content-type'], limits.maxResponseBytes); }
  catch (error) { throw invalid(error instanceof MimeParseError ? error.code : 'BATCH_RESPONSE_INVALID'); }
  const only = items[0];
  if (items.length !== 1 || only?.kind !== 'part') throw invalid('BATCH_RESPONSE_INVALID');
  if (only.part.contentId !== undefined && only.part.contentId !== '1') throw invalid('BATCH_CONTENT_ID_UNKNOWN');
  return { status: only.part.status, headers: only.part.headers, bodyText: only.part.bodyText };
}

/**
 * Creates the opt-in capability that lets one oversized ordinary typed read travel as a single GET inside a read-only `$batch`, outside any changeset. Pass the result
 * as the `longQueryExecutor` option when you create the client; without it a read whose URL exceeds the direct limit (32,000 characters by default) is rejected before sending
 * with `QUERY_URL_TOO_LONG`. With it, the batch route accepts URLs up to 65,000 characters. Mapping, paging, counts, retry policy and errors stay those of a direct read; the
 * embedded GET carries the client's caller header and the outer request only authentication. It is not a bulk-read or batching API, takes no client (so it can be configured on
 * one without circularity) and exposes nothing you can implement against.
 * @returns An opaque, frozen executor to hand to the client; it has no public members.
 * @throws Nothing when called. While serving a read, a URL the batch route cannot carry fails with kind `batch` code `BATCH_URL_INVALID` (`outcome: 'not-submitted'`), and a response that is not
 * exactly one well-formed embedded response fails with kind `mapping`, feature `odata`, code `BATCH_RESPONSE_INVALID`, `BATCH_CONTENT_ID_UNKNOWN` or a `BATCH_MIME_*` code (`outcome: 'succeeded'`).
 * @example
 * ```ts
 * const client = createClient({ url: 'https://example.crm.dynamics.com', auth, longQueryExecutor: createReadBatchExecutor() });
 * ```
 */
export function createReadBatchExecutor(): LongQueryExecutor {
  const capability: LongQueryCapability = Object.freeze({ encode, decode });
  return Object.freeze({ [LONG_QUERY]: capability }) as unknown as LongQueryExecutor;
}
