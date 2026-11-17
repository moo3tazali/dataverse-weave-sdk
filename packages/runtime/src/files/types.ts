/**
 * Public File/Image types plus the portable binary seam. Type-level only: importing them adds nothing to a bundle. The shapes
 * follow planning/36 sections 4, 9.2, 9.3 and 27: no `Buffer`, Node stream, `Blob` or DOM `ReadableStream` appears anywhere, so a
 * Node readable (an async iterable) and a browser `file.stream()` (the narrow reader shape) are both accepted structurally.
 */
import type { EntityRef } from '../index.js';
import type { ExecutionOptions } from '../read/types.js';
import type { HttpRequest, HttpResponse } from '../transport.js';

/**
 * The narrow reader shape the SDK needs from a web-style stream, so a browser `file.stream()` is accepted without the DOM `ReadableStream` type appearing in the declarations.
 */
export interface ByteReader {
  /**
   * Reads the next chunk. `done: true` ends the stream; otherwise `value` must be a `Uint8Array` (any other chunk rejects the upload with `BINARY_SOURCE_INVALID`).
   * @returns The next chunk, or `done: true` at the end.
   */
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  /**
   * Called best-effort when the SDK stops reading before the end (for example after an abort or a failed step), so the producer can release its resources.
   * @param reason - Why reading stopped.
   */
  cancel?(reason?: unknown): Promise<void>;
  /** Called when the SDK is finished with the reader, after `cancel`, so the stream can be reused or closed by its owner. */
  releaseLock(): void;
}
/**
 * A web-stream-style source of bytes: anything with `getReader()`, such as the stream of a browser `File`. The SDK takes one reader and reads it to the end or cancels it.
 */
export interface ByteReadable {
  /**
   * Takes the reader the SDK will read from.
   * @returns A `ByteReader`.
   */
  getReader(): ByteReader;
}
/**
 * The bytes of an upload: a `Uint8Array`, an async iterable of `Uint8Array` chunks (a Node readable stream qualifies) or a reader-style stream. The SDK re-blocks any of them into 4 MiB blocks and holds at most one block in memory.
 * Every chunk must be a `Uint8Array`; zero-length chunks are skipped and an empty source is rejected (`BINARY_SOURCE_EMPTY`).
 */
export type BinarySource = Uint8Array | AsyncIterable<Uint8Array> | ByteReadable;
/**
 * Request given to an advanced `BinaryTransport`: the standard transport request with a byte-source body in place of text. It carries the same validated URL, authorization and limits as every other request.
 */
export interface BinaryHttpRequest extends Omit<HttpRequest, 'body'> {
  /**
   * Request body as bytes, an async iterable or a reader-style stream; absent for requests without a body (such as a ranged GET).
   */
  body?: BinarySource;
}
/**
 * Response returned by a `BinaryTransport`: the standard response head with the body as an async iterable of bytes instead of text.
 */
export interface BinaryHttpResponse extends Omit<HttpResponse, 'bodyText'> {
  /**
   * Response body as chunks of bytes, consumed incrementally. The SDK stops iterating (calls `return()`) as soon as it has what it needs, so the transport should release the connection then.
   */
  body: AsyncIterable<Uint8Array>;
}
/**
 * Optional byte-preserving capability of an advanced transport (`transport.binary`): byte-source request, byte-iterable response, same validated auth, URL and limits. The built-in fetch transports supply one for File and Image downloads.
 * Without one, a File or Image download fails with `BINARY_TRANSPORT_UNAVAILABLE` before anything is sent (uploads use JSON actions on the ordinary transport).
 */
export interface BinaryTransport {
  /**
   * Sends one request and resolves when the response head arrives; the body streams afterwards.
   * @param request - The request, with a byte-source body when it has one.
   * @returns The response head and its body as an async iterable of bytes.
   */
  send(request: BinaryHttpRequest): Promise<BinaryHttpResponse>;
}

/**
 * Result of a File or Image `download`: partial metadata plus the content as a pull-based stream. `info` may be incomplete because the platform does not always send a name, type or length.
 */
export interface BinaryDownload {
  /** Metadata the platform supplied with the first response; each property is absent when unknown, never zero. */
  readonly info: {
    /** File name from the response headers, when the platform sent a valid one. */
    readonly name?: string;
    /** Media type (`type/subtype`, parameters removed) from the response headers, when valid. */
    readonly contentType?: string;
    /** Total size in bytes as declared by the platform (Content-Length, Content-Range total or the file-size header); absent when it declared none. */
    readonly sizeBytes?: number;
  };
  /**
   * The content as chunks of bytes, fetched in ranged requests of at most 4 MiB as you iterate (backpressure applies; breaking out of the loop cancels the transfer).
   * The total is bounded by `maxResponseBytes`. Failures surface from the iterator (`RESPONSE_LIMIT_EXCEEDED`, `BINARY_DOWNLOAD_TRUNCATED`, `BINARY_DOWNLOAD_OVERRUN`, `BINARY_CONTENT_RANGE_INVALID`), and a cancelled signal ends it with outcome `unknown`.
   */
  readonly chunks: AsyncIterable<Uint8Array>;
  /**
   * Present (`true`) only when the platform answered `204 No Content`: there is nothing to download and `chunks` is empty, which is NOT the same as an empty file (an empty file is a normal download whose `info.sizeBytes` is `0`).
   * For `size: 'full'` of an image, Microsoft documents this answer for a column that does not store full-size images (or did not when the image was uploaded); the platform does not say whether the thumbnail exists, and the SDK does not guess.
   * A missing record is a different thing: that is an HTTP error (`404`), never this flag.
   */
  readonly noContent?: true;
}
/** Input of a File or Image `upload`. */
export interface BinaryUpload {
  /**
   * File name, 1 to 255 characters with no path separator, control character or surrounding whitespace (`BINARY_NAME_INVALID`).
   */
  readonly name: string;
  /**
   * Optional plain `type/subtype` media type. An empty string is rejected (`BINARY_CONTENT_TYPE_INVALID`), so leave the property out when unknown.
   */
  readonly contentType?: string;
  /** The bytes to upload; at least one byte is required. See `BinarySource`. */
  readonly data: BinarySource;
}

/**
 * Metadata of a File column's content, from `file(...).getInfo()`. Only evidence the platform returned is present; an unknown value is absent, never zero.
 */
export interface FileInfo {
  /** File name, when the platform returned a valid one. */
  readonly name?: string;
  /** Media type, when the platform returned it. `getInfo` currently reports `name` and `sizeBytes` only. */
  readonly contentType?: string;
  /** Size in bytes, when the platform returned it; absent (never `0`) when unknown. */
  readonly sizeBytes?: number;
  /** Platform file identifier, when returned. */
  readonly fileId?: string;
}
/**
 * Metadata of an Image column's content, from `image(...).getInfo()`. Every property is present only when the platform returned it; capability evidence (`primary`, `fullSize`) is never inferred.
 */
export interface ImageInfo {
  /** File name, when the platform returned a valid one. */
  readonly name?: string;
  /** Media type, when the platform returned it. `getInfo` currently reports `name` and `sizeBytes` only. */
  readonly contentType?: string;
  /** Size in bytes, when the platform returned it; absent (never `0`) when unknown. */
  readonly sizeBytes?: number;
  /** Image width in pixels, only when the platform returned it. */
  readonly width?: number;
  /** Image height in pixels, only when the platform returned it. */
  readonly height?: number;
  /** Platform file identifier, when returned. */
  readonly fileId?: string;
  /** Whether the platform reports this as the record's primary image; absent when it did not state it. */
  readonly primary?: boolean;
  /** Whether the platform reports that a full-size image is stored; absent when it did not state it. The SDK never infers it. */
  readonly fullSize?: boolean;
  /**
   * Which stored image `name` and `sizeBytes` describe, from the route that answered: `'full'` when the platform's download initialization (which exists for the full-size image) answered,
   * `'thumbnail'` when no full-size image answered and the thumbnail did. It is evidence about this answer, not a statement about what the column can store.
   */
  readonly size?: 'thumbnail' | 'full';
}

/**
 * Options of File and Image transfers: `signal`, `timeoutMs` and `maxResponseBytes` only. Transfers have no safe-read retry, no formatting and no replay, and `formatted` or `retry` are rejected with `TRANSFER_OPTION_INVALID`.
 */
export interface TransferOptions {
  /**
   * Cancels the transfer. Aborting an upload before its first request is `not-submitted`; once an upload has started, or while a download is being iterated, the outcome is `unknown` and the SDK performs no cleanup.
   */
  readonly signal?: AbortSignal;
  /** Deadline in milliseconds for each HTTP request of the transfer (every range and every block), not for the whole transfer. An integer from 1 to 600000; defaults to the client's `timeoutMs` (30000). */
  readonly timeoutMs?: number;
  /**
   * Bounds the total bytes of a download (and each JSON response of an upload step), in bytes. Unlike reads, it may be raised up to 10 GiB. Without it the limit is the client's `limits.maxResponseBytes` (16 MiB unless configured), so a larger file needs an explicit value. Exceeding it fails with `RESPONSE_LIMIT_EXCEEDED`.
   */
  readonly maxResponseBytes?: number;
}
/** Options of an Image `download`: the transfer options plus the requested size. */
export interface ImageDownloadOptions extends TransferOptions {
  /** `'thumbnail'` (the platform default) or `'full'`; any other value is rejected with `IMAGE_SIZE_INVALID`. `'full'` is requested only when you ask, and the platform's answer is authoritative. */
  readonly size?: 'thumbnail' | 'full';
}

/**
 * Receipt of a File or Image `upload`. It contains only what the commit response itself returned; a reported size must equal the bytes this call sent, or the call fails with `BINARY_SIZE_MISMATCH`.
 */
export interface UploadReceipt<Entity extends string, Field extends string> {
  /** Discriminant identifying an upload receipt. */
  readonly kind: 'uploaded';
  /** Reference to the record that owns the column. */
  readonly parent: EntityRef<Entity>;
  /** Logical name of the File or Image column. */
  readonly field: Field;
  /** HTTP status of the commit response. */
  readonly status: number;
  /** Platform file identifier (a lower-case GUID), when the commit response returned one. */
  readonly fileId?: string;
  /** File name as the commit response reported it; absent when it reported none. */
  readonly name?: string;
  /** Size in bytes as the commit response reported it (verified equal to the bytes sent); absent when it reported none. */
  readonly sizeBytes?: number;
  /** Media type as the commit response reported it; absent when it reported none. */
  readonly contentType?: string;
}
/**
 * Receipt of a File or Image `delete`: it names the parent record and the column. It is not an entity-delete receipt and the record itself is not deleted.
 */
export interface BinaryDeleteReceipt<Entity extends string, Field extends string> {
  /** Discriminant identifying a binary delete receipt. */
  readonly kind: 'deleted';
  /** Reference to the record that owns the column. */
  readonly parent: EntityRef<Entity>;
  /** Logical name of the File or Image column that was cleared. */
  readonly field: Field;
  /** HTTP status of the success response (204 or 200). */
  readonly status: number;
}

/**
 * Internal contract between the transfer engine and the client: one ranged binary GET, already validated by the engine. Not part of the application-facing surface.
 */
export interface BinaryRequest {
  /** Absolute organization URL of the column's `$value` resource. */
  readonly url: URL;
  /** SDK-owned headers only (Range). */
  readonly headers: Readonly<Record<string, string>>;
  /** Shared execution options of the transfer (signal, timeout and byte ceiling). */
  readonly options?: ExecutionOptions;
  /** Which feature the request belongs to; stamped on any error it produces. */
  readonly feature: 'file' | 'image';
}
/** Internal result of one ranged binary GET, after status validation. Not part of the application-facing surface. */
export interface BinaryDownloadResponse {
  /** HTTP status: 200 (whole content), 204 (no content), 206 (a range) or 416 (empty content). */
  readonly status: number;
  /** Response headers with lower-cased names. */
  readonly headers: Readonly<Record<string, string>>;
  /** Guarded body: every pull re-checks cancellation and the timeout, and stopping early ends the request. */
  readonly body: AsyncIterable<Uint8Array>;
}
