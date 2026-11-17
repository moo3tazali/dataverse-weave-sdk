// #region long-query-client
import type { AuthProvider, DataverseClient } from 'dataverse-weave';
import { createReadBatchExecutor } from 'dataverse-weave/batch';
import { Account, createClient, type Schema } from '../../dataverse.generated/index.js';
export function createClientWithLongQueryFallback(auth: AuthProvider) {
  return createClient({
    url: 'https://example.crm.dynamics.com',
    auth,
    longQueryExecutor: createReadBatchExecutor(), // explicit opt-in: oversized ordinary reads may run as one GET inside a read-only batch
    limits: { maxUrlChars: 8_000 }, // optional: lower the direct-GET budget, for example behind a proxy with a short URL limit
  });
}
// #endregion long-query-client

// #region long-query-read
export async function namesOfManyRefs(client: DataverseClient<Schema>, refs: readonly string[]) {
  const [first, ...rest] = refs;
  if (first === undefined) return [];
  // With the fallback configured, a URL over the direct budget is sent as a batched GET. Mapping, paging, count and errors are those of a direct read.
  const page = await client.entity(Account).query((q) =>
    q.select('name').where((f) => f.in('newExternalref', [first, ...rest])));
  return page.items.map((row) => row.name);
}
// #endregion long-query-read

// #region failure-recovery
import { isDataverseError } from 'dataverse-weave';
function isTooLarge(error: unknown): boolean {
  // Both are "query" errors with outcome "not-submitted": the filter was refused before any request was sent.
  return isDataverseError(error, 'query') && (error.details.code === 'QUERY_URL_TOO_LONG' || error.details.code === 'FILTER_LIST_TOO_LONG');
}
export async function readPartitioned(client: DataverseClient<Schema>, refs: readonly string[]): Promise<readonly (string | null)[]> {
  try {
    return await namesOfManyRefs(client, refs);
  } catch (error) {
    if (!isTooLarge(error) || refs.length < 2) throw error; // a single value that is still too large cannot be partitioned
    // The SDK never splits, merges or deduplicates a query for you: partitioning changes ordering, top and counts, so it is your decision.
    const half = Math.ceil(refs.length / 2);
    return [...await readPartitioned(client, refs.slice(0, half)), ...await readPartitioned(client, refs.slice(half))];
  }
}
// #endregion failure-recovery
