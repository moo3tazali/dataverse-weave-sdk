/**
 * `dataverse-weave/fetchxml`: the advanced FetchXML adapter (planning/36 section 8.4). `client.fetchXml` is the normal path; this subpath carries
 * the explicit result decoder helper and an adapter for a client assembled by hand. Like `/operations` it reaches the client only through its
 * package-private context and is never part of the root graph.
 */
import type { CoreClient, DataverseClient } from './client-core.js';
import { DataverseError } from './base.js';
import { CLIENT_CONTEXT } from './internal/context-key.js';
import type { ReadContext } from './internal/read-context.js';
import { loadEngine } from './internal/lazy.js';
import type { FetchXmlClient, FetchXmlQueryOptions } from './fetchxml/types.js';

export { defineFetchResult } from './fetchxml/result-descriptor.js';
export type { FetchResultDecoder, FetchRow } from './fetchxml/result-descriptor.js';
export type { FetchPage, FetchXmlClient, FetchXmlModule, FetchXmlQueryOptions } from './fetchxml/types.js';

/**
 * Binds the FetchXML adapter to a client. `client.fetchXml` is the normal path; this adapter serves a client assembled by hand, and a client derived with `withCaller` keeps its caller. The engine loads on first use.
 *
 * @param client - A client created by `createDataverseClient`, `createCoreClient` or the generated `createClient`.
 * @returns A frozen adapter whose `query` runs authored FetchXML with a decoder you supply.
 * @throws `DataverseError` of kind `configuration` with code `FETCHXML_CLIENT_INVALID` (outcome `not-submitted`) when `client` is not a Dataverse Weave client.
 */
export function createFetchXmlClient<Schema>(client: DataverseClient<Schema> | CoreClient<Schema>): FetchXmlClient<Schema> {
  const context = typeof client === 'object' && client !== null ? (client as { readonly [CLIENT_CONTEXT]?: ReadContext })[CLIENT_CONTEXT] : undefined;
  if (context === undefined || typeof context.execute !== 'function') throw new DataverseError('createFetchXmlClient requires a Dataverse Weave client.', { kind: 'configuration', feature: 'fetchxml', code: 'FETCHXML_CLIENT_INVALID', outcome: 'not-submitted' });
  return Object.freeze({
    query: async (options: FetchXmlQueryOptions<unknown, unknown>) => (await loadEngine(() => import('./fetchxml/engine.js'), 'fetchxml')).fetchXmlQuery(context, options),
  }) as unknown as FetchXmlClient<Schema>;
}
