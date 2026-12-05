import type { DataverseError, ErrorFeature } from '../index.js';
import type { BinaryDownloadResponse, BinaryRequest } from '../files/types.js';
import type { ExecutionOptions } from '../read/types.js';
import type { MimeText } from './json-body.js';

/** Statuses a caller may receive as a response instead of an error (304 conditional, 404 absent record). */
export type PassStatus = 304 | 404;
export interface ReadRequest {
  readonly profile: 'web-api' | 'search';
  readonly method: 'GET' | 'POST';
  readonly url: URL;
  /** SDK-owned semantic headers only (Prefer, If-None-Match). Never caller supplied. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly options?: ExecutionOptions;
  readonly passStatuses?: readonly PassStatus[];
  readonly feature: ErrorFeature;
}
export interface ReadResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  /** Exact-parsed JSON (numbers are lossless tokens); undefined for an empty body. */
  readonly body: unknown;
  readonly requestId?: string;
}
/** The narrow seam between the client core and read engines (entity reads, Search, SQL, views). */
export interface ReadContext {
  readonly origin: string;
  /** Longest URL a typed read (or its continuation link) may have: the batch budget when a long-query executor is configured. */
  readonly maxUrlChars: number;
  readonly formatted: boolean;
  readonly entities: Readonly<Record<string, unknown>>;
  readonly schemaFingerprint: string | undefined;
  /** The sealed schema's capability facets (`schema.facets`), read only by the module that enforces them; absent means none were established. */
  readonly schemaFacets?: unknown;
  webApiUrl(path: string, query?: string, feature?: ErrorFeature): URL;
  searchUrl(endpoint: string): URL;
  execute(request: ReadRequest): Promise<ReadResponse>;
}

/** One semantic mutation. Everything here is SDK-validated: the URL, the owned headers and the pre-serialized exact JSON body. */
export interface WriteRequest {
  readonly method: 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  readonly url: URL;
  /** SDK-owned semantic headers only (Prefer, MSCRM.SuppressDuplicateDetection). Never caller supplied. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly ifMatch?: string;
  readonly ifNoneMatch?: string;
  readonly bodyText?: string;
  /** Shared execution options only (signal, timeoutMs, maxResponseBytes). */
  readonly options?: ExecutionOptions;
  /** True only for the explicit `replay: "caller-asserted-idempotent"` opt-in. */
  readonly replay: boolean;
  readonly feature: ErrorFeature;
}
/** The seam the write engine uses. The core dispatches exactly one attempt; replay is decided by the engine, only on explicit opt-in. */
export interface WriteContext extends ReadContext {
  dispatchWrite(request: WriteRequest): Promise<ReadResponse>;
  readonly retryPolicy: { readonly maxAttempts: number; readonly totalDeadlineMs: number; readonly baseDelayMs: number; readonly maxDelayMs: number };
  readonly diagnostics: ((event: import('./diagnostics.js').SafeDiagnosticEvent) => void) | undefined;
  /** Emits the safe `validation` diagnostic for a pre-dispatch failure. */
  reportValidation(error: DataverseError): void;
  /** Caller header(s) every embedded Web API request of this client carries; empty for an unbound client. */
  readonly innerHeaders: Readonly<Record<string, string>>;
  readonly maxResponseBytes: number;
  /** The outer `$batch` request. Loaded on first use; never part of the root graph. */
  sendOuter(request: OuterRequest): Promise<OuterResult>;
  /** One ranged binary GET (File/Image download). Loaded on first use. */
  sendBinary(request: BinaryRequest): Promise<BinaryDownloadResponse>;
}

/** The outer request of a multipart batch: authentication only, never a caller header (planning/39). */
export interface OuterRequest {
  readonly body: MimeText;
  /** `read` only for a single vetted GET (the long-read executor); every other batch is a write and is never replayed. */
  readonly intent: 'read' | 'write';
  readonly continueOnError: boolean;
  readonly options?: ExecutionOptions;
  readonly feature: ErrorFeature;
}
export interface OuterResult {
  readonly sensitiveSpans?: readonly Uint32Array[];

  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
  readonly requestId?: string;
}
