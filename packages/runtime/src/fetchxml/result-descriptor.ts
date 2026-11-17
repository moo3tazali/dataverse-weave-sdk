/**
 * The explicit FetchXML result decoder (planning/36 section 8.4). FetchXML rows are caller-authored aliases and values, never entities, so no shape
 * is inferred from the XML string: a decoder is required, receives each row as a plain frozen record whose JSON numbers are their exact source
 * text (so a decoder can validate its numeric category before any lossy conversion), and its failure is reported by row position only.
 */
export type FetchRow = Readonly<Record<string, unknown>>;

/** The value `defineFetchResult` returns. The brand is type-level; the runtime check is the `kind` tag and a callable `decode`. */
export interface FetchResultDecoder<Item> {
  /** Runtime tag the engine checks; a query given anything else is rejected with `FETCHXML_DECODER_REQUIRED`. */
  readonly kind: 'fetch-result';
  /**
   * Called once per row, in order, with the row and its zero-based index within the current page. It must narrow `unknown` values itself. If it throws, the query fails with a `mapping` error
   * `FETCHXML_DECODE_FAILED` that names only the row position, never your message or the row data.
   */
  readonly decode: (row: FetchRow, index: number) => Item;
  /** Type-only brand that carries the item type; it does not exist at runtime. */
  readonly '~decoder'?: Item;
}

/**
 * Defines the decoder for the aliases an authored FetchXML selects. Each row reaches your function as a plain frozen record: keys are the attribute names or aliases you authored,
 * annotation keys are removed, JSON numbers are their exact source text (validate the category before any lossy conversion), and an attribute whose value is null may be absent. Decide there whether absent and `null` mean the same.
 * @param decode - Maps one row (and its zero-based index within the page) to your item; narrow every value from `unknown` yourself.
 * @returns A frozen decoder to pass as `decode` to `client.fetchXml.query`.
 * @throws `TypeError` when `decode` is not a function.
 * @example
 * ```ts
 * const decodeAccount = defineFetchResult((row) => ({
 *   name: typeof row.name === 'string' ? row.name : null,
 *   revenue: typeof row.revenue === 'string' ? money(row.revenue) : null, // numbers arrive as exact text
 * }));
 * ```
 */
export function defineFetchResult<Item>(decode: (row: FetchRow, index: number) => Item): FetchResultDecoder<Item> {
  if (typeof decode !== 'function') throw new TypeError('defineFetchResult requires a decode function.');
  return Object.freeze({ kind: 'fetch-result' as const, decode });
}

/**
 * Tells whether a value is a decoder made by `defineFetchResult` (the `fetch-result` tag and a callable `decode`).
 * @param value - Any value.
 * @returns `true` when it can be used as a FetchXML decoder.
 */
export function isFetchResultDecoder(value: unknown): value is FetchResultDecoder<unknown> {
  return typeof value === 'object' && value !== null && (value as { readonly kind?: unknown }).kind === 'fetch-result' && typeof (value as { readonly decode?: unknown }).decode === 'function';
}
