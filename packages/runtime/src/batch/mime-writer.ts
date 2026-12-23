/**
 * The one bounded, deterministic multipart/mixed serializer (planning/11). Nothing is assembled from unchecked strings: methods,
 * URLs, header names and values, Content-IDs and boundaries are all validated first, the header set is an allowlist (so a protected
 * header can never be emitted, whatever its casing), no part may contain a delimiter, and the total size is bounded.
 * Authorization, Cookie and Host never appear inside a part; the caller header is added by the caller of this module per request.
 */
import { LONG_URL_CHARS } from '../internal/long-query.js';
import { batchError } from './errors.js';

export const MAX_OPERATIONS = 1000;
export const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const MAX_HEADER_VALUE = 8192;
const BOUNDARY = /^[A-Za-z0-9_-]{16,70}$/;
const CONTENT_ID = /^[1-9]\d{0,3}$/;
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const FORBIDDEN_VALUE = /[\u0000-\u001f\u007f]/;
const METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
/** Every header an embedded request may carry. Anything else (Authorization, Cookie, Host, Content-Length, Transfer-Encoding, ...) is refused. */
const ALLOWED: Readonly<Record<string, string>> = {
  accept: 'Accept', 'content-type': 'Content-Type', 'odata-version': 'OData-Version', 'odata-maxversion': 'OData-MaxVersion',
  'if-match': 'If-Match', 'if-none-match': 'If-None-Match', prefer: 'Prefer',
  'mscrm.suppressduplicatedetection': 'MSCRM.SuppressDuplicateDetection', callerobjectid: 'CallerObjectId', mscrmcallerid: 'MSCRMCallerID',
};

export interface WireOperation {
  readonly contentId: string;
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly url: string;
  /**
   * Narrow internal Content-ID target (`'1'`, ...) of a changeset request whose URL names an earlier create. Only the forms in
   * `STAGED_PATH` are admitted.
   */
  readonly targetContentId?: string;
  /**
   * Content-ID of an earlier create that the body refers to as `$N` (the `@odata.id` of a staged association endpoint). The body must
   * be exactly `{"@odata.id":"$N"}`, and the writer verifies the reference the same way as `targetContentId`.
   */
  readonly bodyContentId?: string;
  /**
   * Trusted internal flag set only by the create stager: this operation creates a record, so a later operation of the same changeset may
   * reference it. It is never inferred from the method, so an association POST can never be a Content-ID target.
   */
  readonly createsRecord?: boolean;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText?: string;
}
export type WireItem =
  | { readonly kind: 'request'; readonly operation: WireOperation }
  | { readonly kind: 'changeset'; readonly operations: readonly WireOperation[] };
export interface Boundaries { readonly batch: string; readonly changeset: (ordinal: number) => string }

/** 128-bit random boundary token from the runtime's cryptographic source; there is no weaker fallback. */
export function randomBoundary(prefix: 'batch' | 'changeset'): string {
  const crypto = (globalThis as { readonly crypto?: { getRandomValues<T extends Uint8Array>(array: T): T } }).crypto;
  if (!crypto || typeof crypto.getRandomValues !== 'function') throw batchError('BATCH_CRYPTO_UNAVAILABLE', 'A cryptographic random source is required to build a batch boundary.');
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `${prefix}_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff) { bytes += 4; index += 1; }
    else bytes += 3;
  }
  return bytes;
}

/**
 * What may follow `$N` in the URL of a request that references an earlier create, per method: nothing (update), a collection navigation `$ref` (associate with a
 * staged parent) or one member of it (disassociate with a staged parent). A bare DELETE of `$N` is never admitted.
 */
const STAGED_PATH: Partial<Record<WireOperation['method'], RegExp>> = {
  PATCH: /^$/,
  POST: /^\/[A-Za-z_]\w*\/\$ref$/,
  DELETE: /^\/[A-Za-z_]\w*\([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\)\/\$ref$/,
};

function validateOperation(operation: WireOperation, inChangeset: boolean, earlierCreates?: ReadonlySet<string>): string[] {
  if (!METHODS.has(operation.method)) throw batchError('BATCH_METHOD_INVALID', 'An embedded request uses an unsupported method.');
  if (inChangeset && operation.method === 'GET') throw batchError('BATCH_GET_IN_CHANGESET', 'A GET cannot be part of a changeset.');
  if (typeof operation.contentId !== 'string' || !CONTENT_ID.test(operation.contentId)) throw batchError('BATCH_CONTENT_ID_INVALID', 'A Content-ID is invalid.');
  // A reference must name a genuine create staged earlier in this changeset, and the URL or body must be exactly the form built from it.
  const earlier = (id: string): boolean => inChangeset && earlierCreates?.has(id) === true;
  const { targetContentId: target, bodyContentId: bodyTarget } = operation;
  if (target !== undefined) {
    if (!earlier(target) || typeof operation.url !== 'string' || !operation.url.startsWith(`$${target}`) || STAGED_PATH[operation.method]?.test(operation.url.slice(target.length + 1)) !== true) {
      throw batchError('BATCH_URL_INVALID', 'An embedded Content-ID reference is invalid.');
    }
  } else if (typeof operation.url !== 'string' || operation.url.length > LONG_URL_CHARS || /[\s\u0000-\u001f\u007f\\]/.test(operation.url) || !/^https?:\/\/[^/]+\/api\/data\/v\d+\.\d+\/[^#]+$/.test(operation.url)) {
    throw batchError('BATCH_URL_INVALID', 'An embedded request URL is invalid or too long.');
  }
  if (bodyTarget !== undefined && (!earlier(bodyTarget) || operation.method !== 'POST' || !operation.url.endsWith('/$ref') || operation.bodyText !== `{"@odata.id":"$${bodyTarget}"}`)) throw batchError('BATCH_URL_INVALID', 'An embedded Content-ID reference is invalid.');
  const lines: string[] = [];
  const seen = new Set<string>();
  const entries = Object.entries(operation.headers).sort(([left], [right]) => (left.toLowerCase() < right.toLowerCase() ? -1 : 1));
  for (const [name, value] of entries) {
    const canonical = typeof name === 'string' && TOKEN.test(name) ? ALLOWED[name.toLowerCase()] : undefined;
    if (canonical === undefined) throw batchError('BATCH_HEADER_PROTECTED', 'An embedded request header is not allowed.');
    if (seen.has(canonical)) throw batchError('BATCH_HEADER_INVALID', 'An embedded request header is repeated.');
    if (typeof value !== 'string' || value.length > MAX_HEADER_VALUE || FORBIDDEN_VALUE.test(value)) throw batchError('BATCH_HEADER_INVALID', 'An embedded request header value is invalid.');
    seen.add(canonical);
    lines.push(`${canonical}: ${value}`);
  }
  if (operation.bodyText !== undefined && (typeof operation.bodyText !== 'string' || operation.method === 'GET' || operation.method === 'DELETE')) throw batchError('BATCH_BODY_INVALID', 'This request cannot carry a body.');
  return lines;
}

function part(operation: WireOperation, inChangeset: boolean, earlierCreates?: ReadonlySet<string>): string {
  const headerLines = validateOperation(operation, inChangeset, earlierCreates);
  const embedded = `${operation.method} ${operation.url} HTTP/1.1\r\n${headerLines.map((line) => `${line}\r\n`).join('')}\r\n${operation.bodyText ?? ''}`;
  return `Content-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: ${operation.contentId}\r\n\r\n${embedded}\r\n`;
}

/** Serializes the plan once. Throws a `batch` error (outcome `not-submitted`) for any invalid element, a collision, or a size/count overrun. */
export function serializeBatch(items: readonly WireItem[], boundaries: Boundaries, maxBytes = MAX_REQUEST_BYTES): string {
  if (!BOUNDARY.test(boundaries.batch)) throw batchError('BATCH_BOUNDARY_INVALID', 'The batch boundary is invalid.');
  const ids = new Set<string>();
  let count = 0;
  const segments: string[] = [];
  const claim = (operation: WireOperation): void => {
    count += 1;
    if (count > MAX_OPERATIONS) throw batchError('BATCH_TOO_MANY_OPERATIONS', `A batch holds at most ${MAX_OPERATIONS} operations.`);
    if (ids.has(operation.contentId)) throw batchError('BATCH_CONTENT_ID_DUPLICATE', 'A Content-ID is used twice.');
    ids.add(operation.contentId);
  };
  // Expected delimiter count per boundary: one per part plus the close. Any extra occurrence means a value contains a delimiter.
  const expected = new Map<string, number>([[boundaries.batch, items.length + 1]]);
  let changesetOrdinal = 0;
  for (const item of items) {
    if (item.kind === 'request') {
      claim(item.operation);
      segments.push(`--${boundaries.batch}\r\n${part(item.operation, false)}`);
      continue;
    }
    if (item.operations.length === 0) throw batchError('BATCH_CHANGESET_EMPTY', 'A changeset needs at least one operation.');
    changesetOrdinal += 1;
    const token = boundaries.changeset(changesetOrdinal);
    if (!BOUNDARY.test(token) || expected.has(token)) throw batchError('BATCH_BOUNDARY_INVALID', 'A changeset boundary is invalid or not unique.');
    expected.set(token, item.operations.length + 1);
    let body = '';
    const earlierCreates = new Set<string>();
    for (const operation of item.operations) {
      claim(operation);
      body += `--${token}\r\n${part(operation, true, earlierCreates)}`;
      if (operation.createsRecord === true) earlierCreates.add(operation.contentId);
    }
    segments.push(`--${boundaries.batch}\r\nContent-Type: multipart/mixed;boundary=${token}\r\n\r\n${body}--${token}--\r\n`);
  }
  if (count === 0) throw batchError('BATCH_EMPTY', 'A batch needs at least one operation.');
  const text = `${segments.join('')}--${boundaries.batch}--\r\n`;
  for (const [token, count] of expected) if (text.split(`--${token}`).length - 1 !== count) throw batchError('BATCH_BOUNDARY_COLLISION', 'A request value contains a batch delimiter.');
  if (utf8Length(text) > maxBytes) throw batchError('BATCH_TOO_LARGE', 'The serialized batch exceeds the request size limit.');
  return text;
}
