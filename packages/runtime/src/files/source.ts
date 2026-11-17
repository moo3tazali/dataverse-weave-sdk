/**
 * Upload input: validation of the caller-supplied name and content type, and re-blocking of any supported source into bounded blocks.
 * Memory stays at one block (plus the caller's own chunk): a chunk at least as large as a block is sliced without copying, a smaller
 * chunk is accumulated into one reusable block buffer, and a zero-length chunk is skipped (a run of them is a malformed source).
 */
import { DataverseError, type ErrorFeature } from '../index.js';
import { queryError } from '../read/errors.js';

/** Dataverse's own maximum file size (10 GiB); the shared 64 MiB response ceiling would make a legitimate download impossible. */
export const MAX_BINARY_BYTES = 10 * 1024 ** 3;
/** Dataverse documents 4 MiB blocks for chunked file upload. */
export const BLOCK_BYTES = 4 * 1024 * 1024;
export const MAX_BLOCKS = 50_000;
const MAX_EMPTY_RUN = 10_000;
const NAME_UNSAFE = /[\u0000-\u001f\u007f-\u009f/\\‪-‮⁦-⁩]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const MEDIA_TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/;

export function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 255 && !NAME_UNSAFE.test(value) && value === value.trim() && !/^\.+$/.test(value);
}
export function validMediaType(value: unknown): value is string { return typeof value === 'string' && MEDIA_TYPE.test(value); }

export function isBytes(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]';
}

export function validateUpload(input: unknown, feature: ErrorFeature): { readonly name: string; readonly contentType: string | undefined; readonly data: unknown } {
  const fail = (code: string, message: string, path: string): never => { throw queryError(code, message, [path], feature); };
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return fail('BINARY_UPLOAD_INVALID', 'An upload needs { name, contentType?, data }.', 'upload');
  for (const key of Reflect.ownKeys(input)) if (key !== 'name' && key !== 'contentType' && key !== 'data') fail('BINARY_UPLOAD_INVALID', 'An upload accepts name, contentType and data only.', String(key));
  const { name, contentType, data } = input as { readonly name?: unknown; readonly contentType?: unknown; readonly data?: unknown };
  if (!validName(name)) fail('BINARY_NAME_INVALID', 'The file name must be 1 to 255 characters with no path separator, control character or surrounding whitespace.', 'name');
  if (contentType !== undefined && !validMediaType(contentType)) fail('BINARY_CONTENT_TYPE_INVALID', 'The content type must be a plain type/subtype.', 'contentType');
  return { name: name as string, contentType: contentType as string | undefined, data };
}

type ByteIterator = AsyncIterator<Uint8Array, unknown, undefined>;
function isIterable(value: unknown): value is AsyncIterable<Uint8Array> {
  return typeof value === 'object' && value !== null && typeof (value as { readonly [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function';
}
interface Reader { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel?(reason?: unknown): Promise<void>; releaseLock(): void }
function isReadable(value: unknown): value is { getReader(): Reader } {
  return typeof value === 'object' && value !== null && typeof (value as { readonly getReader?: unknown }).getReader === 'function';
}

/** How long cleanup of a caller-supplied source may take before the SDK stops waiting for it. The source belongs to the caller; a source that never answers `return()` must not hold the upload. */
export const CLEANUP_GRACE_MS = 2_000;

/** A reader-style stream as an iterator whose `return()` cancels the reader directly, so a pending `read()` is released (an async generator could not be returned while it is suspended in `read()`). */
function readerIterator(source: { getReader(): Reader }): ByteIterator {
  const reader = source.getReader();
  return {
    next: async () => { const next = await reader.read(); return next.done ? { done: true, value: undefined } : { done: false, value: next.value as Uint8Array }; },
    return: async () => {
      try { await reader.cancel?.(); } catch { /* best effort */ }
      try { reader.releaseLock(); } catch { /* best effort */ }
      return { done: true, value: undefined };
    },
  };
}

/** Rejects as soon as `signal` aborts, whatever the pending source read does; the late result of `work` is discarded. */
function abortable<Value>(work: Promise<Value>, signal: AbortSignal | undefined, aborted: () => unknown): Promise<Value> {
  if (!signal) return work;
  if (signal.aborted) { work.catch(() => undefined); return Promise.reject(aborted()); }
  return new Promise<Value>((resolve, reject) => {
    const onAbort = (): void => reject(aborted());
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

/** Tells the source to stop, waiting at most `CLEANUP_GRACE_MS`; every failure of the source's own cleanup is swallowed. */
async function release(iterator: ByteIterator | undefined): Promise<void> {
  if (iterator === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(() => iterator.return?.(undefined)).catch(() => undefined),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, CLEANUP_GRACE_MS); (timer as { unref?: () => void }).unref?.(); }),
    ]);
  } finally { clearTimeout(timer); }
}

/** The blocks of an upload source, pulled one at a time. It is an async iterator, but its waits and its cleanup are cancellation-aware (see `blocksOf`). */
export interface BlockReader {
  next(): Promise<IteratorResult<Uint8Array, void>>;
  /** Stops reading and releases the source, waiting at most `CLEANUP_GRACE_MS`. Safe to call at any time and more than once. */
  return(value?: undefined): Promise<IteratorResult<Uint8Array, void>>;
  [Symbol.asyncIterator](): BlockReader;
}

/**
 * Blocks of at most `blockBytes`, in source order. Every chunk must be a `Uint8Array`; anything else rejects the whole source. Nothing is read before the first `next()`.
 * With a `signal`, a pending read of the source is abandoned the moment it aborts (the rejection is a `cancelled` error, outcome `not-submitted`; the upload engine turns it into `unknown` once a
 * request has been sent), and the source is released with a bounded wait, so a stalled or non-cooperating source can never hold the caller beyond cancellation.
 */
export function blocksOf(data: unknown, feature: ErrorFeature, blockBytes = BLOCK_BYTES, signal?: AbortSignal): BlockReader {
  const bad = (): never => { throw queryError('BINARY_SOURCE_INVALID', 'The data must be a Uint8Array, an async iterable of Uint8Array chunks, or a reader-style stream.', ['data'], feature); };
  const source = isBytes(data) || isIterable(data) || isReadable(data) ? data : bad();
  const cancelled = (): DataverseError => new DataverseError('The upload was cancelled.', { kind: 'cancelled', feature, code: 'REQUEST_ABORTED', outcome: 'not-submitted' });
  let iterator: ByteIterator | undefined;
  let view: Uint8Array | undefined;
  let pending: Uint8Array | undefined;
  let filled = 0;
  let empties = 0;
  let ended = false;
  const open = (): ByteIterator => {
    if (isBytes(source)) { let given = false; return { next: async () => (given ? { done: true, value: undefined } : (given = true, { done: false, value: source })) }; }
    return isIterable(source) ? source[Symbol.asyncIterator]() : readerIterator(source as { getReader(): Reader });
  };
  const stop = async (): Promise<void> => { const held = iterator; ended = true; view = undefined; pending = undefined; iterator = undefined; await release(held); };
  const reader: BlockReader = {
    async next() {
      if (ended) return { done: true, value: undefined };
      try {
        while (true) {
          if (view !== undefined && view.byteLength > 0) {
            if (filled === 0 && view.byteLength >= blockBytes) { const out = view.subarray(0, blockBytes); view = view.subarray(blockBytes); return { done: false, value: out }; }
            pending ??= new Uint8Array(blockBytes);
            const take = Math.min(blockBytes - filled, view.byteLength);
            pending.set(view.subarray(0, take), filled);
            filled += take;
            view = view.subarray(take);
            if (filled === blockBytes) { const out = pending; pending = undefined; filled = 0; return { done: false, value: out }; }
            continue;
          }
          iterator ??= open();
          const next = await abortable(Promise.resolve().then(() => (iterator as ByteIterator).next()), signal, cancelled);
          if (next.done) {
            const tail = pending !== undefined && filled > 0 ? pending.subarray(0, filled) : undefined;
            const held = iterator;
            iterator = undefined; ended = true; pending = undefined; filled = 0;
            await release(held); // a reader-style stream is cancelled and unlocked once the SDK is finished with it, even after a normal end
            return tail === undefined ? { done: true, value: undefined } : { done: false, value: tail };
          }
          const chunk: unknown = next.value;
          if (!isBytes(chunk)) throw queryError('BINARY_SOURCE_INVALID', 'Every chunk must be a Uint8Array.', ['data'], feature);
          if (chunk.byteLength === 0) {
            if ((empties += 1) > MAX_EMPTY_RUN) throw queryError('BINARY_SOURCE_INVALID', 'The source produced too many empty chunks in a row.', ['data'], feature);
            continue;
          }
          empties = 0;
          view = chunk;
        }
      } catch (error) { await stop(); throw error; }
    },
    async return() { await stop(); return { done: true, value: undefined }; },
    [Symbol.asyncIterator]: () => reader,
  };
  return reader;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}
/** Fixed-width block identifiers: Azure-style block lists require every identifier of a blob to have the same length. */
export function blockId(index: number): string { return btoa(String(index).padStart(8, '0')); }
