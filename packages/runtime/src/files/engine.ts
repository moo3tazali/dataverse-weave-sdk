import { copyServerError, hasServerCode } from '../internal/server-evidence.js';
/**
 * File and Image transfers (planning/36 section 9.3, 27). One engine serves both handle kinds. Loaded on first use.
 *
 * Download: ranged `GET .../$value` through the binary transport. Chunks are pulled one request at a time and re-yielded as they are
 * read; the total is bounded by `maxResponseBytes`; every Content-Range is validated against the bytes actually received, so a short,
 * long or out-of-order range is an error instead of silently corrupt data.
 *
 * Upload: Dataverse's documented initialize / upload-block / commit actions, hidden behind `upload`. Nothing is ever replayed. Before the
 * first request the source and metadata are fully validated (including the first block). After initialization succeeds, any ambiguity
 * is outcome `unknown`: some blocks may be staged, and no cleanup is attempted because the SDK must never delete a prior file or a
 * possibly committed replacement after an ambiguous failure.
 */
import { DataverseError, isDataverseError, type Guid } from '../index.js';
import type { BinaryRequest, BinaryDownloadResponse } from './types.js';
import type { ReadResponse, WriteContext, WriteRequest } from '../internal/read-context.js';
import { asDescriptor, type DescriptorView } from '../read/descriptor.js';
import { queryError } from '../read/errors.js';
import { validateExecutionOptions } from '../read/execution.js';
import { numberToken } from '../read/mapping.js';
import { imageFactsOf } from '../schema/facts.js';
import { executeWrite, guarded } from '../write/execute.js';
import { expectStatus } from '../write/receipts.js';
import { contextOfHandle } from '../write/record.js';
import { BLOCK_BYTES, MAX_BINARY_BYTES, MAX_BLOCKS, blockId, blocksOf, toBase64, validMediaType, validName, validateUpload } from './source.js';

const NOT_FOUND_CODE = '0x80040217';
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const CHUNK = BLOCK_BYTES;
type Feature = 'file' | 'image';
interface Target { readonly context: WriteContext; readonly kind: Feature; readonly descriptor: DescriptorView; readonly id: string; readonly field: string; readonly wire: string }
type Options = ReturnType<typeof validateExecutionOptions> & { readonly size?: unknown };

function target(handle: object): Target {
  const context = contextOfHandle(handle) as WriteContext;
  const { kind, entity, id, field } = handle as unknown as { readonly kind: Feature; readonly entity: string; readonly id: string; readonly field: string };
  const descriptor = asDescriptor(context.entities[entity]);
  // The handle carries the property KEY; Dataverse addresses the column by its logical name, which the generated binary map holds.
  return { context, kind, descriptor, id, field, wire: descriptor.binary?.[field]?.logicalName ?? field };
}

/** Shared execution options only, widened to a binary-sized byte ceiling; transfers have no formatting and no safe-read retry. */
function transferOptions(raw: unknown, kind: Feature, extra: readonly string[] = []): Options {
  const options = validateExecutionOptions(raw, extra, MAX_BINARY_BYTES) as Options;
  if (options.formatted !== undefined || options.retry !== undefined) throw new DataverseError('Transfers accept signal, timeoutMs and maxResponseBytes only.', { kind: 'configuration', feature: kind, code: 'TRANSFER_OPTION_INVALID', outcome: 'not-submitted' });
  return options;
}
const shared = (options: Options) => ({ ...(options.signal ? { signal: options.signal } : {}), ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }), ...(options.maxResponseBytes === undefined ? {} : { maxResponseBytes: options.maxResponseBytes }) });
const parentRef = (t: Target) => Object.freeze({ entity: t.descriptor.header.logicalName, id: t.id as Guid<string> });
const fieldUrl = (t: Target, suffix = '') => t.context.webApiUrl(`${t.descriptor.header.entitySetName}(${t.id})/${t.wire}${suffix}`, undefined, t.kind);
function failure(t: Target, kind: 'transport' | 'mapping', code: string, message: string, status: number | undefined, outcome: 'succeeded' | 'failed' | 'unknown' = 'succeeded'): DataverseError {
  return new DataverseError(message, { kind, feature: t.kind, code, outcome, ...(status === undefined ? {} : { status }) });
}
/** Transport and cancellation errors come from the shared pipeline without a feature; a transfer names its own (`file` or `image`). */
function stamp(feature: Feature, error: unknown): unknown {
  return isDataverseError(error) && error.details.feature === undefined ? copyServerError(new DataverseError(error.message, { ...error.details, feature }), error) : error;
}
/** The one entry wrapper of every transfer operation: validation diagnostics (guarded) plus the feature stamp. */
function run<Value>(t: Target, work: () => Promise<Value>): Promise<Value> {
  return guarded(t.context, async () => { try { return await work(); } catch (error) { throw stamp(t.kind, error); } });
}
const isNotFound = (error: unknown): boolean => isDataverseError(error) && error.details.status === 404 && hasServerCode(error, NOT_FOUND_CODE);
function integer(value: unknown): number | undefined {
  const token = numberToken(value) ?? (typeof value === 'string' ? value : undefined);
  if (token === undefined || !/^\d{1,16}$/.test(token)) return undefined;
  const parsed = Number(token);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/** The documented unbound action request body: the record, the column and any step values. */
function actionBody(t: Target, values: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ Target: { '@odata.type': `Microsoft.Dynamics.CRM.${t.descriptor.header.logicalName}`, [t.descriptor.header.primaryIdField]: t.id }, FileAttributeName: t.wire, ...values });
}
function action(t: Target, name: string, bodyText: string, options: Options): WriteRequest {
  return { method: 'POST', url: t.context.webApiUrl(name, undefined, t.kind), bodyText, options: shared(options), replay: false, feature: t.kind };
}
function recordOf(response: ReadResponse, t: Target): Readonly<Record<string, unknown>> {
  const body = response.body;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw failure(t, 'mapping', 'BINARY_RESPONSE_INVALID', 'The platform response is not an object.', response.status);
  return body as Readonly<Record<string, unknown>>;
}

/* ---------- getInfo ---------- */
/** Generated capability facts of an image column (`full`: stores full-size images; `primary`); unknown stays absent. A file column has none. */
function imageFacts(t: Target): { readonly full?: boolean; readonly primary?: true } {
  const column = t.kind === 'image' ? t.descriptor.binary?.[t.field] : undefined;
  return column === undefined ? {} : imageFactsOf(column);
}

export function getInfo(handle: object, options?: unknown): Promise<unknown> {
  const t = target(handle);
  return run(t, async () => {
    const opts = transferOptions(options, t.kind);
    const facts = imageFacts(t);
    // The download-initialization action describes the FULL-SIZE content. For a file that is the content. For an image it exists only when a full-size image is stored; its absence says nothing
    // about the thumbnail (Learn, image-column-data), so an image without it is looked up through its thumbnail instead of being reported as empty.
    if (t.kind === 'file' || facts.full !== false) {
      let response: ReadResponse | undefined;
      try { response = await executeWrite(t.context, action(t, 'InitializeFileBlocksDownload', actionBody(t, {}), opts)); }
      catch (error) { if (!isNotFound(error)) throw error; }
      if (response !== undefined) {
        expectStatus(response, 'update');
        const body = recordOf(response, t);
        const sizeBytes = integer(body.FileSizeInBytes);
        return Object.freeze({
          ...(validName(body.FileName) ? { name: body.FileName } : {}),
          ...(sizeBytes === undefined ? {} : { sizeBytes }),
          ...(t.kind === 'image' ? { size: 'full' as const } : {}),
          ...(facts.primary ? { primary: true } : {}),
        });
      }
      if (t.kind === 'file') return null;
    }
    // No full-size image is stored (documented by the platform, or known from the generated facts): describe the thumbnail with a one-byte ranged probe.
    const limit = opts.maxResponseBytes ?? t.context.maxResponseBytes;
    let probe: BinaryDownloadResponse;
    try { probe = await t.context.sendBinary({ url: t.context.webApiUrl(`${t.descriptor.header.entitySetName}(${t.id})/${t.wire}/$value`, undefined, t.kind), headers: rangeHeader(0, 0), options: { ...shared(opts), maxResponseBytes: limit }, feature: t.kind }); }
    catch (error) { if (isNotFound(error)) return null; throw error; }
    try {
      const { plan, info } = interpret(t, probe, limit);
      return plan.noContent === true || plan.total === 0 ? null : Object.freeze({ ...info, size: 'thumbnail' as const, ...(facts.primary ? { primary: true } : {}) });
    } finally { await closeBody(probe.body); }
  });
}

/* ---------- download ---------- */
interface RangePlan { readonly mode: 'empty' | 'full' | 'ranged'; readonly expected: number | undefined; readonly total: number | undefined; readonly noContent?: true }
const RANGE = /^bytes (\d{1,16})-(\d{1,16})\/(\d{1,16})$/;

function mediaType(headers: Readonly<Record<string, string>>): string | undefined {
  const raw = (headers.mimetype ?? headers['content-type'])?.split(';')[0]?.trim().toLowerCase();
  return validMediaType(raw) ? raw : undefined;
}

/** A first response is interpreted strictly; a malformed Content-Range is rejected rather than guessed at. */
function interpret(t: Target, response: BinaryDownloadResponse, limit: number): { readonly plan: RangePlan; readonly info: Readonly<Record<string, unknown>> } {
  const bad = (message: string) => failure(t, 'transport', 'BINARY_CONTENT_RANGE_INVALID', message, response.status, 'failed');
  const length = response.headers['content-length'] === undefined ? undefined : integer(response.headers['content-length']);
  if (response.headers['content-length'] !== undefined && length === undefined) throw bad('Content-Length is not a valid size.');
  const name = response.headers['x-ms-file-name'];
  const declared = response.headers['x-ms-file-size'] === undefined ? undefined : integer(response.headers['x-ms-file-size']);
  const contentType = mediaType(response.headers);
  const meta = (sizeBytes: number | undefined) => Object.freeze({ ...(validName(name) ? { name } : {}), ...(contentType === undefined ? {} : { contentType }), ...((sizeBytes ?? declared) === undefined ? {} : { sizeBytes: (sizeBytes ?? declared) as number }) });
  if (response.status === 204) return { plan: { mode: 'empty', expected: 0, total: 0, noContent: true }, info: meta(undefined) };
  if (response.status === 416) {
    if (response.headers['content-range'] !== 'bytes */0') throw bad('A 416 response must report an empty file (bytes */0).');
    return { plan: { mode: 'empty', expected: 0, total: 0 }, info: meta(0) };
  }
  if (response.status === 200) {
    if (length !== undefined && length > limit) throw failure(t, 'transport', 'RESPONSE_LIMIT_EXCEEDED', 'The download exceeds maxResponseBytes.', 200);
    return { plan: { mode: 'full', expected: length, total: length }, info: meta(length) };
  }
  const match = RANGE.exec(response.headers['content-range'] ?? '');
  if (!match) throw bad('A 206 response must carry a bytes start-end/total Content-Range.');
  const [start, end, total] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (start !== 0 || end < start || end >= total || !Number.isSafeInteger(total) || end - start + 1 > CHUNK) throw bad('The Content-Range does not describe the first chunk.');
  if (length !== undefined && length !== end - start + 1) throw bad('Content-Length disagrees with Content-Range.');
  if (total > limit) throw failure(t, 'transport', 'RESPONSE_LIMIT_EXCEEDED', 'The download exceeds maxResponseBytes.', 206);
  return { plan: { mode: 'ranged', expected: end - start + 1, total }, info: meta(total) };
}

const rangeHeader = (start: number, end: number) => ({ Range: `bytes=${start}-${end}` });

export function download(handle: object, options?: unknown): Promise<unknown> {
  const t = target(handle);
  return run(t, async () => {
    const opts = transferOptions(options, t.kind, t.kind === 'image' ? ['size'] : []);
    if (opts.size !== undefined && opts.size !== 'thumbnail' && opts.size !== 'full') throw queryError('IMAGE_SIZE_INVALID', 'The image size must be "thumbnail" or "full".', ['size'], 'image');
    if (opts.size === 'full' && imageFacts(t).full === false) throw queryError('IMAGE_FULL_UNAVAILABLE', 'This image column is known not to store full-size images; ask for the thumbnail.', ['size'], 'image');
    const limit = opts.maxResponseBytes ?? t.context.maxResponseBytes;
    const url = t.context.webApiUrl(`${t.descriptor.header.entitySetName}(${t.id})/${t.wire}/$value`, opts.size === 'full' ? 'size=full' : undefined, t.kind);
    const request = (range: Readonly<Record<string, string>>): BinaryRequest => ({ url, headers: range, options: { ...shared(opts), maxResponseBytes: limit }, feature: t.kind });
    const first = await t.context.sendBinary(request(rangeHeader(0, CHUNK - 1)));
    let plan: ReturnType<typeof interpret>;
    try { plan = interpret(t, first, limit); }
    catch (error) { await closeBody(first.body); throw error; }
    return Object.freeze({ info: plan.info, chunks: chunks(t, first, plan.plan, limit, opts.signal, (range) => t.context.sendBinary(request(range))), ...(plan.plan.noContent ? { noContent: true as const } : {}) });
  });
}

async function closeBody(body: AsyncIterable<Uint8Array>): Promise<void> {
  try { await body[Symbol.asyncIterator]().return?.(); } catch { /* best effort */ }
}

async function* chunks(t: Target, first: BinaryDownloadResponse, plan: RangePlan, limit: number, signal: AbortSignal | undefined, next: (range: Readonly<Record<string, string>>) => Promise<BinaryDownloadResponse>): AsyncGenerator<Uint8Array> {
  let response = first;
  let expected = plan.expected;
  let position = 0;
  let received = 0;
  try {
    while (true) {
      if (signal?.aborted) throw new DataverseError('The download was cancelled.', { kind: 'cancelled', feature: t.kind, code: 'REQUEST_ABORTED', outcome: 'unknown' });
      let got = 0;
      for await (const piece of response.body) {
        if (piece.byteLength === 0) continue;
        got += piece.byteLength;
        received += piece.byteLength;
        if (received > limit) throw failure(t, 'transport', 'RESPONSE_LIMIT_EXCEEDED', 'The download exceeds maxResponseBytes.', response.status);
        if (expected !== undefined && got > expected) throw failure(t, 'transport', 'BINARY_DOWNLOAD_OVERRUN', 'The response delivered more bytes than its range declared.', response.status, 'failed');
        yield piece;
      }
      if (expected !== undefined && got !== expected) throw failure(t, 'transport', 'BINARY_DOWNLOAD_TRUNCATED', 'The response ended before its declared length.', response.status);
      if (plan.mode !== 'ranged') return;
      position += got;
      const total = plan.total as number;
      if (position >= total) return;
      const end = Math.min(position + CHUNK - 1, total - 1);
      response = await next(rangeHeader(position, end));
      const match = response.status === 206 ? RANGE.exec(response.headers['content-range'] ?? '') : null;
      if (!match || Number(match[1]) !== position || Number(match[2]) !== end || Number(match[3]) !== total) {
        throw failure(t, 'transport', 'BINARY_CONTENT_RANGE_INVALID', 'A later chunk does not continue the file at the expected range.', response.status, 'failed');
      }
      expected = end - position + 1;
    }
  } catch (error) { throw stamp(t.kind, error); }
  finally { await closeBody(response.body); }
}

/* ---------- upload ---------- */
/** Once initialization has been dispatched, a step that was never sent (cancelled, source failure) is still an ambiguous upload, not "not submitted". */
function afterInitialize(error: unknown, step: string): DataverseError {
  if (!isDataverseError(error)) return new DataverseError('The upload source failed after the transfer started.', { kind: 'transport', code: 'BINARY_SOURCE_FAILED', outcome: 'unknown', operation: step });
  const outcome = error.details.outcome === 'not-submitted' ? 'unknown' : error.details.outcome;
  return copyServerError(new DataverseError(error.message, { ...error.details, outcome, operation: step }), error);
}

export function upload(handle: object, input: unknown, options?: unknown): Promise<unknown> {
  const t = target(handle);
  return run(t, async () => {
    const opts = transferOptions(options, t.kind);
    const { name, contentType, data } = validateUpload(input, t.kind);
    const cancelled = (): DataverseError => new DataverseError('The upload was cancelled.', { kind: 'cancelled', feature: t.kind, code: 'REQUEST_ABORTED', outcome: 'not-submitted' });
    // A signal that is already aborted never starts consuming the caller's source.
    if (opts.signal?.aborted) throw cancelled();
    const blocks = blocksOf(data, t.kind, BLOCK_BYTES, opts.signal);
    try {
      let firstBlock: IteratorResult<Uint8Array, void>;
      try { firstBlock = await blocks.next(); }
      catch (error) {
        if (isDataverseError(error)) throw error;
        throw queryError('BINARY_SOURCE_FAILED', 'The upload source failed before the transfer started.', ['data'], t.kind);
      }
      if (firstBlock.done) throw queryError('BINARY_SOURCE_EMPTY', 'An empty upload is not supported.', ['data'], t.kind);
      if (opts.signal?.aborted) throw cancelled();

      const initialized = await executeWrite(t.context, action(t, 'InitializeFileBlocksUpload', actionBody(t, { FileName: name }), opts));
      let token: unknown;
      try { expectStatus(initialized, 'update'); token = recordOf(initialized, t).FileContinuationToken; }
      catch (error) { throw afterInitialize(error, 'initialize'); }
      if (typeof token !== 'string' || token.length === 0 || token.length > 4096 || /[\u0000-\u001f\u007f]/.test(token)) throw afterInitialize(failure(t, 'mapping', 'BINARY_CONTINUATION_INVALID', 'The platform did not return a usable transfer continuation.', initialized.status), 'initialize');

      const ids: string[] = [];
      let total = 0;
      let step = 'upload-block';
      try {
        let block: IteratorResult<Uint8Array, void> = firstBlock;
        while (!block.done) {
          if (ids.length >= MAX_BLOCKS) throw queryError('BINARY_SOURCE_TOO_LARGE', 'The upload exceeds the maximum number of blocks.', ['data'], t.kind);
          if (opts.signal?.aborted) throw cancelled();
          const id = blockId(ids.length + 1);
          const uploaded = await executeWrite(t.context, action(t, 'UploadBlock', JSON.stringify({ BlockId: id, BlockData: toBase64(block.value), FileContinuationToken: token }), opts));
          expectStatus(uploaded, 'update');
          ids.push(id);
          total += block.value.byteLength;
          block = await blocks.next();
        }
        step = 'commit';
        if (opts.signal?.aborted) throw cancelled();
        const committed = await executeWrite(t.context, action(t, 'CommitFileBlocksUpload', JSON.stringify({ FileName: name, ...(contentType === undefined ? {} : { MimeType: contentType }), BlockList: ids, FileContinuationToken: token }), opts));
        expectStatus(committed, 'update');
        return receipt(t, committed, total);
      } catch (error) {
        throw afterInitialize(error, step);
      }
    } finally { await blocks.return(); }
  });
}

/** Only what the commit response returned; a size the platform reports must equal the bytes this call sent. */
function receipt(t: Target, response: ReadResponse, sent: number): unknown {
  const body = response.body === undefined ? {} : recordOf(response, t);
  const fileId = typeof body.FileId === 'string' && GUID.test(body.FileId) ? body.FileId.toLowerCase() : undefined;
  const sizeBytes = integer(body.FileSizeInBytes);
  if (sizeBytes !== undefined && sizeBytes !== sent) throw failure(t, 'mapping', 'BINARY_SIZE_MISMATCH', 'The committed size differs from the bytes uploaded.', response.status);
  return Object.freeze({
    kind: 'uploaded' as const, parent: parentRef(t), field: t.field, status: response.status,
    ...(fileId === undefined ? {} : { fileId }),
    ...(validName(body.FileName) ? { name: body.FileName } : {}),
    ...(sizeBytes === undefined ? {} : { sizeBytes }),
    ...(validMediaType(body.MimeType) ? { contentType: body.MimeType } : {}),
  });
}

/* ---------- delete ---------- */
async function remove(handle: object, options?: unknown): Promise<unknown> {
  const t = target(handle);
  return run(t, async () => {
    const opts = transferOptions(options, t.kind);
    const response = await executeWrite(t.context, { method: 'DELETE', url: fieldUrl(t), options: shared(opts), replay: false, feature: t.kind });
    expectStatus(response, 'delete');
    return Object.freeze({ kind: 'deleted' as const, parent: parentRef(t), field: t.field, status: response.status });
  });
}
export { remove as delete };
