/** Public FetchXML types (planning/36 section 8.4). Type-level only: importing them adds nothing to a bundle. */
import type { CountResult } from '../index.js';
import type { EntityDescriptorIn, ExecutionOptions } from '../read/types.js';
import type { FetchResultDecoder } from './result-descriptor.js';

/** One page of authored-FetchXML results. `hasNext` means the response supplied a continuation; `next()` on a terminal page resolves `undefined` without I/O. */
export interface FetchPage<Item> {
  /** The rows of this page, decoded by your decoder in service order (a frozen array; it can be empty). */
  readonly items: readonly Item[];
  /**
   * `true` when the service reported more records and a continuation exists: a validated paging cookie, or bounded cookie-less paging. Aggregate and `top` queries are never paged.
   * Only `hasNext: false` means you have everything.
   */
  readonly hasNext: boolean;
  /**
   * Present only when the authored FetchXML requested `returntotalrecordcount`. Check `certainty`: the service can cap the total. A later page that omits the total keeps the first page's value.
   */
  readonly count?: CountResult;
  /**
   * Fetches the next page, or resolves `undefined` without any request when this page is terminal. The SDK carries the validated paging cookie and sets the root `page` and
   * `paging-cookie`; you never edit them.
   * @param options - Execution options for this page's request only.
   * @returns The next page, or `undefined` when `hasNext` is `false`.
   * @throws `DataverseError` of kind `query` and code `FETCHXML_PAGING_LIMIT_EXCEEDED` when the service supplied no paging cookie and simple paging would pass 50,000 records (narrow or partition the query); of kind `mapping`
   * with `FETCHXML_COOKIE_INVALID` (cookie not acceptable), `FETCHXML_ROW_INVALID`, `FETCHXML_DECODE_FAILED` (your decoder threw; only the row position is reported) or `RESPONSE_SHAPE_INVALID`.
   * These responses were served, so repeating the call returns the same thing. Throttling and transport failures follow the ordinary read retry policy.
   */
  next(options?: ExecutionOptions): Promise<FetchPage<Item> | undefined>;
}

/**
 * Options of one authored-FetchXML query, plus the shared execution options. FetchXML always requests only the paging and count annotations, so rows never carry formatted values
 * and `formatted` does not add them.
 */
export interface FetchXmlQueryOptions<Descriptor, Item> extends ExecutionOptions {
  /**
   * Caller-authored FetchXML: a `fetch` root with exactly one `entity` child, at most 262,144 characters, 64 levels and 20,000 elements. The runtime owns `page` and `paging-cookie` (authoring them is
   * `FETCHXML_PAGING_OWNED`) and rewrites only the root start tag (`count`, `page`, `paging-cookie`); every other byte is sent as authored. A DOCTYPE, other declaration, processing instruction or
   * entity reference beyond the five predefined ones is `FETCHXML_XML_FORBIDDEN`. Escape any untrusted value you place in the XML; the SDK does not.
   */
  readonly xml: string;
  /**
   * The base entity: a descriptor registered in the client's schema (`FETCHXML_ENTITY_UNKNOWN`) whose logical name equals the `entity` element of the XML (`FETCHXML_ENTITY_MISMATCH`).
   */
  readonly entity: Descriptor;
  /**
   * Decoder from `defineFetchResult` that turns each row into your item type. It is required (`FETCHXML_DECODER_REQUIRED`) because nothing is inferred from the XML string.
   */
  readonly decode: FetchResultDecoder<Item>;
  /**
   * Sets the root `count` (rows per page) on every page: an integer from 1 to 5,000 (`FETCHXML_PAGE_SIZE_INVALID`), overriding an authored `count`. Without it, the authored `count` or the
   * service default of 5,000 applies. It cannot be combined with `top` (`FETCHXML_TOP_WITH_PAGING`) or with an aggregate query (`FETCHXML_AGGREGATE_PAGING`).
   */
  readonly pageSize?: number;
}

/**
 * The FetchXML executor exposed as `client.fetchXml`: it validates authored FetchXML, runs one GET per page through the ordinary read pipeline and decodes rows with your decoder.
 */
export interface FetchXmlModule<Schema> {
  /**
   * Runs authored FetchXML and returns its first page; continue with `page.next()`. Each page is one GET through the ordinary read pipeline, so retry, caller context, limits, the long-query
   * fallback and errors are the ordinary ones. A read can be repeated after an `unknown` outcome. Rows are decoded as plain frozen records whose numbers are their exact source text.
   * @param options - The XML, the base entity, the decoder and optional `pageSize` and execution options.
   * @returns The first page of decoded rows.
   * @throws `DataverseError` of kind `query` and feature `fetchxml` before sending (`outcome: 'not-submitted'`): `FETCHXML_OPTIONS_INVALID`, `FETCHXML_XML_REQUIRED`, `FETCHXML_XML_INVALID`, `FETCHXML_XML_FORBIDDEN`, `FETCHXML_XML_TOO_LARGE`,
   * `FETCHXML_ROOT_INVALID`, `FETCHXML_ENTITY_INVALID`, `FETCHXML_PAGING_OWNED`, `FETCHXML_COUNT_INVALID`, `FETCHXML_TOP_INVALID`, `FETCHXML_ENTITY_UNKNOWN`, `FETCHXML_ENTITY_MISMATCH`, `FETCHXML_DECODER_REQUIRED`, `FETCHXML_PAGE_SIZE_INVALID`,
   * `FETCHXML_TOP_WITH_PAGING`, `FETCHXML_AGGREGATE_PAGING`; or of kind `mapping` for an unusable response (see `FetchPage.next`).
   * @example
   * ```ts
   * const page = await client.fetchXml.query({ xml, entity: Account, decode: decodeAccount, pageSize: 100 });
   * ```
   */
  query<const Descriptor extends EntityDescriptorIn<Schema>, Item>(options: FetchXmlQueryOptions<Descriptor, Item>): Promise<FetchPage<Item>>;
}
/** `createFetchXmlClient(client)`: the same executor for a client that was built by hand. */
export interface FetchXmlClient<Schema = unknown> extends FetchXmlModule<Schema> {}
