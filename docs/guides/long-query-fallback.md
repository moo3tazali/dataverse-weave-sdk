# Long query fallback

A Web API read is a GET, and its filter lives in the URL. A large `in` list or a deeply nested filter can produce a URL longer than proxies and servers accept. The SDK checks the length before sending, and by default rejects a read whose URL exceeds a budget of 32,000 characters. The long query fallback is an explicit opt-in that lets such a read travel as one GET inside a read-only batch instead, where the query is in the request body.

## What to use, and why

Use the fallback when a read is legitimately long and cannot be shortened, for example a filter on a list of identifiers that comes from another system. Do not turn it on to avoid thinking about queries: a very long filter is also slow to evaluate. Shorten the query, or split it deliberately, when you can.

The fallback is a decision about transport, not about the query. Mapping, paging, counts and errors behave exactly as for a direct read. It applies to ordinary OData and FetchXML reads; it is not a general way to run any request in a batch, and it is unrelated to write batches ([batch](batch.md)).

## Turning it on

The fallback is configured when the client is created, with `longQueryExecutor` set to `createReadBatchExecutor()` from `dataverse-weave/batch`. Without it, nothing changes. You can also lower `limits.maxUrlChars` if something between you and Dataverse accepts shorter URLs than the default.

<!-- snippet: examples/reads/long-query-fallback.ts#long-query-client -->
```ts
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
```

With the executor set, a read whose URL is over the direct budget is sent through the batch route. The batch route has its own ceiling of 65,000 characters, and a URL beyond it is rejected.

## Reading with it

Nothing in the read changes. The query builder produces the same request, and the SDK chooses the transport.

<!-- snippet: examples/reads/long-query-fallback.ts#long-query-read -->
```ts
export async function namesOfManyRefs(client: DataverseClient<Schema>, refs: readonly string[]) {
  const [first, ...rest] = refs;
  if (first === undefined) return [];
  // With the fallback configured, a URL over the direct budget is sent as a batched GET. Mapping, paging, count and errors are those of a direct read.
  const page = await client.entity(Account).query((q) =>
    q.select('name').where((f) => f.in('newExternalref', [first, ...rest])));
  return page.items.map((row) => row.name);
}
```

## Failure and recovery

Some queries are too large even for the fallback, and some clients do not enable it. In both cases the SDK rejects the read before sending, with `kind: 'query'` and `outcome: 'not-submitted'`. `QUERY_URL_TOO_LONG` says the URL is over the limit. `FILTER_LIST_TOO_LONG` says an `in` list holds more than 2,000 values, which no transport can fix.

The SDK never splits a query for you. Splitting changes ordering, `top` and counts, and the right way depends on what the query means. The example splits a list in halves and reads both, and it stops when one value alone is still too large, because a single value cannot be partitioned.

<!-- snippet: examples/reads/long-query-fallback.ts#failure-recovery -->
```ts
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
```

The halves are separate reads, so their results arrive in partition order and do not form one globally ordered result. If you need ordering or a total, sort and count after you merge.

A batch that fails as a whole reports a `batch` error rather than a `query` error. Because the read inside it changes nothing, repeating it is safe. See [batch](batch.md) and [retry](retry.md).

## Platform references

Microsoft Learn describes batching: [execute batch operations using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api). Service limits that also matter for long reads are in [service protection API limits](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/api-limits).
