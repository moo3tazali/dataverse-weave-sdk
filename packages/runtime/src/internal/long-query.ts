/**
 * The explicit long-read capability (planning/08, 36 section 27, ADR-0014). `createReadBatchExecutor()` from `dataverse-weave/batch`
 * returns an opaque value; the client consumes it only through the package-private symbol below, so the root graph never imports
 * the MIME engine. The type has no members: nothing public can be implemented against it, which keeps the seam limited to one
 * oversized ordinary read and prevents it from becoming a transport, bulk or middleware hook.
 */
export const LONG_QUERY: unique symbol = Symbol.for('dataverse-weave.long-query-executor') as never;
/**
 * The opaque capability that lets the client send one oversized ordinary read (OData or FetchXML) as a GET inside a read-only batch. Get it from `createReadBatchExecutor()` in `dataverse-weave/batch` and pass it as `longQueryExecutor` when creating the client.
 * It has no members to implement and is not a transport, bulk or middleware hook; without it an oversized read fails before sending.
 */
export interface LongQueryExecutor {
  /** Type-only brand that makes the type opaque. It carries nothing a caller can use. */
  readonly __longQuery: 'long-query-executor' }

/** Conservative safety budget for the URL of a GET inside a multipart batch (platform ceiling 65,536; planning/08). */
export const LONG_URL_CHARS = 65_000;

/** One embedded read, already validated by the client. `headers` are SDK-owned semantic headers; the caller header is added by the engine. */
export interface LongReadSpec {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly callerHeaders: Readonly<Record<string, string>>;
}
/** The encoded multipart text of a long read and the boundary that delimits it. */
export interface LongReadEncoded { readonly text: string; readonly boundary: string }
/** The single embedded response extracted from a long read's batch response. */
export interface LongReadHead { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly bodyText: string }
/** The package-private implementation stored under `LONG_QUERY`. */
export interface LongQueryCapability {
  encode(spec: LongReadSpec): LongReadEncoded;
  /** Extracts the one embedded response. Throws a DataverseError for anything that is not exactly one well-formed response. */
  decode(response: { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly bodyText: string }, limits: { readonly maxResponseBytes: number }): LongReadHead;
}

/**
 * Reads the package-private capability out of an executor value.
 *
 * @param value - The `longQueryExecutor` option.
 * @returns The capability, or `undefined` when `value` is not a valid executor.
 */
export function longQueryCapability(value: unknown): LongQueryCapability | undefined {
  const capability = typeof value === 'object' && value !== null ? (value as { readonly [LONG_QUERY]?: Partial<LongQueryCapability> })[LONG_QUERY] : undefined;
  return typeof capability?.encode === 'function' && typeof capability.decode === 'function' ? capability as LongQueryCapability : undefined;
}
