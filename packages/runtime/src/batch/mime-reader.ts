/**
 * The one bounded multipart/mixed response parser (planning/11). It splits on delimiter lines only (never on a substring that could occur
 * inside a JSON body), requires strict CRLF framing, opening and closing delimiters and correct nesting, and fails closed: an ambiguous
 * envelope, a duplicate Content-ID, an invalid status line, an oversize part count or header, truncation, or a header that could make
 * the framing ambiguous (Transfer-Encoding, mismatched Content-Length) is an error, never a guess. JSON is not parsed here.
 */
import { MAX_OPERATIONS, utf8Length } from './mime-writer.js';

export class MimeParseError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'MimeParseError'; }
}
export interface ParsedPart {
  /** The echoed Content-ID (digits only), when the part carried one. */
  readonly contentId: string | undefined;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText: string;
}
export type ParsedItem =
  | { readonly kind: 'part'; readonly part: ParsedPart }
  | { readonly kind: 'changeset'; readonly parts: readonly ParsedPart[] };

const MAX_HEADER_LINES = 64;
const MAX_HEADER_LINE = 8192;
/** Operation parts are bounded by MAX_OPERATIONS; every operation can sit in its own changeset, so containers get the same bound. */
const MAX_ITEMS = MAX_OPERATIONS * 2;
const MAX_BOUNDARY = 70;
const HEADER_LINE = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*(.*?)[ \t]*$/;
const STATUS_LINE = /^HTTP\/1\.[01] (\d{3})(?: [^\r\n]*)?$/;
const BOUNDARY_CHARS = /^[0-9A-Za-z'()+_,\-./:=?]{1,70}$/;
const CONTENT_ID = /^<?([1-9]\d{0,3})>?$/;
/** Duplicates of these would make correlation or framing ambiguous; any other repeated header is combined. */
const SINGLE = new Set(['content-type', 'content-length', 'transfer-encoding', 'content-id', 'content-transfer-encoding', 'odata-entityid', 'location', 'etag', 'retry-after', 'odata-version']);

const fail = (code: string): never => { throw new MimeParseError(code); };

/** `multipart/mixed; boundary=token` or `boundary="token"`; a repeated, missing or malformed boundary is refused. */
export function boundaryOf(contentType: string | undefined): string {
  if (typeof contentType !== 'string' || contentType.length > MAX_HEADER_LINE) return fail('BATCH_MIME_CONTENT_TYPE_INVALID');
  const pieces: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < contentType.length; index += 1) {
    const character = contentType[index] as string;
    if (character === '"') quoted = !quoted;
    if (character === '\\' && quoted) { current += character + (contentType[index + 1] ?? ''); index += 1; continue; }
    if (character === ';' && !quoted) { pieces.push(current); current = ''; continue; }
    current += character;
  }
  if (quoted) return fail('BATCH_MIME_CONTENT_TYPE_INVALID');
  pieces.push(current);
  if ((pieces[0] ?? '').trim().toLowerCase() !== 'multipart/mixed') return fail('BATCH_MIME_CONTENT_TYPE_INVALID');
  let boundary: string | undefined;
  for (const piece of pieces.slice(1)) {
    const match = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*?)\s*$/.exec(piece);
    if (!match || match[1]?.toLowerCase() !== 'boundary') continue;
    if (boundary !== undefined) return fail('BATCH_MIME_BOUNDARY_DUPLICATE');
    const raw = match[2] as string;
    boundary = raw.startsWith('"') ? (/^"((?:[^"\\]|\\.)*)"$/.exec(raw)?.[1] ?? fail('BATCH_MIME_BOUNDARY_INVALID')).replace(/\\(.)/g, '$1') : raw;
  }
  if (boundary === undefined || boundary.length > MAX_BOUNDARY || !BOUNDARY_CHARS.test(boundary)) return fail('BATCH_MIME_BOUNDARY_INVALID');
  return boundary;
}

/** A delimiter is `--boundary` at the start of a line followed by CRLF or `--`; `minIndex` leaves room for the CRLF that precedes it. */
function findDelimiter(text: string, delimiter: string, from: number, minIndex: number): number {
  let index = text.indexOf(delimiter, from);
  while (index >= 0) {
    const lineStart = index === 0 || (index >= 2 && index >= minIndex && text.charCodeAt(index - 2) === 13 && text.charCodeAt(index - 1) === 10);
    const end = index + delimiter.length;
    const terminated = text.startsWith('\r\n', end) || (text.startsWith('--', end) && (end + 2 === text.length || text.startsWith('\r\n', end + 2)));
    if (lineStart && terminated && (index === 0 || index >= minIndex)) return index;
    index = text.indexOf(delimiter, index + 1);
  }
  return -1;
}

function splitParts(text: string, boundary: string): string[] {
  const delimiter = `--${boundary}`;
  const parts: string[] = [];
  let cursor = findDelimiter(text, delimiter, 0, 0);
  if (cursor < 0) return fail('BATCH_MIME_NO_DELIMITER');
  if (cursor !== 0 && text.slice(0, cursor) !== '\r\n') return fail('BATCH_MIME_PREAMBLE_INVALID');
  while (true) {
    const after = cursor + delimiter.length;
    if (text.startsWith('--', after)) {
      const epilogue = text.slice(after + 2);
      if (epilogue !== '' && epilogue !== '\r\n') return fail('BATCH_MIME_EPILOGUE_INVALID');
      return parts;
    }
    const bodyStart = after + 2;
    const next = findDelimiter(text, delimiter, bodyStart, bodyStart + 2);
    if (next < 0) return fail('BATCH_MIME_TRUNCATED');
    parts.push(text.slice(bodyStart, next - 2));
    if (parts.length > MAX_ITEMS) return fail('BATCH_MIME_TOO_MANY_PARTS');
    cursor = next;
  }
}

function parseHeaders(block: string): Record<string, string> {
  const headers = Object.create(null) as Record<string, string>;
  if (block === '') return headers;
  const lines = block.split('\r\n');
  if (lines.length > MAX_HEADER_LINES) return fail('BATCH_MIME_TOO_MANY_HEADERS');
  for (const line of lines) {
    if (line.length > MAX_HEADER_LINE || line.startsWith(' ') || line.startsWith('\t')) return fail('BATCH_MIME_HEADER_INVALID');
    const match = HEADER_LINE.exec(line);
    if (!match || /[\u0000-\u0008\u000a-\u001f\u007f]/.test(match[2] as string)) return fail('BATCH_MIME_HEADER_INVALID');
    const name = (match[1] as string).toLowerCase();
    if (Object.hasOwn(headers, name)) {
      if (SINGLE.has(name)) return fail('BATCH_MIME_HEADER_DUPLICATE');
      headers[name] = `${headers[name]}, ${match[2] as string}`;
    } else headers[name] = match[2] as string;
  }
  return headers;
}

/** Splits `headers CRLF CRLF rest`; a block with no headers starts with CRLF. */
function splitHead(raw: string): { readonly head: string; readonly rest: string } {
  if (raw.startsWith('\r\n')) return { head: '', rest: raw.slice(2) };
  const end = raw.indexOf('\r\n\r\n');
  if (end < 0) return fail('BATCH_MIME_PART_INVALID');
  return { head: raw.slice(0, end), rest: raw.slice(end + 4) };
}

function embeddedResponse(message: string, contentId: string | undefined): ParsedPart {
  const lineEnd = message.indexOf('\r\n');
  if (lineEnd < 0) return fail('BATCH_STATUS_LINE_INVALID');
  const status = STATUS_LINE.exec(message.slice(0, lineEnd));
  if (!status) return fail('BATCH_STATUS_LINE_INVALID');
  const code = Number(status[1]);
  if (code < 100 || code > 599) return fail('BATCH_STATUS_LINE_INVALID');
  const { head, rest } = splitHead(message.slice(lineEnd + 2));
  const headers = parseHeaders(head);
  if (Object.hasOwn(headers, 'transfer-encoding')) return fail('BATCH_PART_FRAMING_AMBIGUOUS');
  if (Object.hasOwn(headers, 'content-length') && (!/^\d{1,16}$/.test(headers['content-length'] as string) || Number(headers['content-length']) !== utf8Length(rest))) return fail('BATCH_PART_LENGTH_MISMATCH');
  return Object.freeze({ contentId, status: code, headers: Object.freeze(headers), bodyText: rest });
}

function leaf(raw: string): ParsedPart {
  const { head, rest } = splitHead(raw);
  const headers = parseHeaders(head);
  const encoding = headers['content-transfer-encoding'];
  if (encoding !== undefined && encoding.toLowerCase() !== 'binary') return fail('BATCH_MIME_ENCODING_INVALID');
  if (!/^application\/http\s*(?:;|$)/i.test(headers['content-type'] ?? '')) return fail('BATCH_MIME_PART_TYPE_INVALID');
  const id = headers['content-id'] === undefined ? undefined : CONTENT_ID.exec(headers['content-id'])?.[1];
  if (headers['content-id'] !== undefined && id === undefined) return fail('BATCH_CONTENT_ID_INVALID');
  return embeddedResponse(rest, id);
}

/**
 * Parses a batch response into its ordered top-level items (a response part, or a nested changeset response). `maxBytes` bounds the
 * decoded size; Content-IDs must be unique across the whole envelope.
 */
export function parseBatchResponse(text: string, contentType: string | undefined, maxBytes: number): ParsedItem[] {
  if (typeof text !== 'string' || utf8Length(text) > maxBytes) return fail('BATCH_MIME_TOO_LARGE');
  const items: ParsedItem[] = [];
  const seen = new Set<string>();
  let leaves = 0;
  const register = (part: ParsedPart): ParsedPart => {
    leaves += 1;
    if (leaves > MAX_OPERATIONS) return fail('BATCH_MIME_TOO_MANY_PARTS');
    if (part.contentId !== undefined) { if (seen.has(part.contentId)) return fail('BATCH_CONTENT_ID_DUPLICATE'); seen.add(part.contentId); }
    return part;
  };
  for (const raw of splitParts(text, boundaryOf(contentType))) {
    const { head, rest } = splitHead(raw);
    const type = parseHeaders(head)['content-type'] ?? '';
    if (/^multipart\/mixed\s*(?:;|$)/i.test(type)) {
      // One nesting level only: a changeset response holds application/http parts and never another multipart.
      const nested = splitParts(rest, boundaryOf(type)).map((part) => register(leaf(part)));
      if (nested.length === 0) return fail('BATCH_MIME_EMPTY_CHANGESET');
      if (nested.length === 1 && nested[0]!.status >= 400) {
        // Dataverse OData returns a failed changeset wrapped in multipart/mixed holding only the single failing part.
        items.push({ kind: 'part', part: nested[0]! });
      } else {
        items.push({ kind: 'changeset', parts: nested });
      }
    } else items.push({ kind: 'part', part: register(leaf(raw)) });
  }
  if (items.length === 0) return fail('BATCH_MIME_EMPTY');
  return items;
}
