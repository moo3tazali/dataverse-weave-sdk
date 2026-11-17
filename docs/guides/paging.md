# Paging and counts

A Dataverse read returns one page at a time. The SDK exposes that directly: `query` returns a `Page` with `items`, `hasNext`, an optional `count`, and `next()`. This page covers how to walk pages, how to bound a loop, and how to read a count honestly. Paging is where partial results are most easily mistaken for complete ones, so most of the advice here is about saying what you have.

## What to use, and why

Use `pageSize(n)` and `next()` when you want to control each request, for example to render one screen at a time. Use `iterate` when you want every row and are happy to consume them one by one. Use `count` when you need a total and not the rows. Each choice makes the amount of work visible: `next()` is one request, `iterate` fetches pages lazily with no prefetch, and `count` is a single count request.

A page never hides the fact that more exists. `hasNext` is true when the service returned a continuation, and `next()` resolves `undefined` on the last page without sending anything. The continuation link is validated before it is followed: it must stay on the same origin and resource and carry a skip token. You do not build or edit paging links yourself.

## Walking pages

The loop below stops early at a caller-chosen limit and reports whether the result is complete. The last line matters: a loop that stops with `hasNext` still true has a partial result, and presenting it as the whole set is the usual paging bug.

<!-- snippet: examples/reads/paging.ts#page-loop -->
```ts
import type { CountResult, DataverseClient } from 'dataverse-weave';
import { Account, AccountState, type Schema } from '../../dataverse.generated/index.js';
export async function firstRows(client: DataverseClient<Schema>, limit: number) {
  const rows: { readonly id: string; readonly name: string | null }[] = [];
  let page = await client.entity(Account).query((q) => q.select('name').orderBy('name').pageSize(500));
  for (;;) {
    for (const row of page.items) rows.push({ id: row.id, name: row.name });
    if (rows.length >= limit || !page.hasNext) break;
    const next = await page.next(); // one request per call; a terminal page resolves undefined without any I/O
    if (next === undefined) break;
    page = next;
  }
  // hasNext still true means the result is partial: say so instead of presenting it as the whole set.
  return { rows: rows.slice(0, limit), complete: !page.hasNext && rows.length <= limit };
}
```

`pageSize` and `top` do not combine. `top(n)` caps the whole result; `pageSize(n)` sets the page length and expects you to follow the pages.

## Iterating

`iterate` takes the same query and an options object with `signal`, `maxPages`, `maxItems`, `timeoutMs` and `maxResponseBytes`. The first two are bounds on the loop; `timeoutMs` and `maxResponseBytes` apply to each page request, as they do for any read. It yields rows, not pages, and fetches the next page only when the loop asks for it.

<!-- snippet: examples/reads/paging.ts#iterate-bounded -->
```ts
export async function namesUpTo(client: DataverseClient<Schema>, signal: AbortSignal): Promise<readonly (string | null)[]> {
  const names: (string | null)[] = [];
  const rows = client.entity(Account).iterate((q) => q.select('name').pageSize(1_000), { maxItems: 5_000, maxPages: 10, signal });
  for await (const row of rows) names.push(row.name); // pages are fetched lazily, one at a time, with no prefetch
  return names;
}
```

Mind the two ways a bound behaves. If you pass `maxItems` or `maxPages`, reaching it ends the loop quietly, as if the data had run out. If you pass neither, the SDK still protects you with default ceilings of 1,000 pages and 1,000,000 items, and crossing one throws `ITERATION_LIMIT_EXCEEDED`. So an explicit bound is a choice to take a prefix, and you should treat what you got as a prefix. If you must know whether the prefix was the whole set, ask for a `count`, or read one row more than you need and check whether it exists.

## Counts

Dataverse counts have a ceiling, so a count is not always a number you can trust blindly. The SDK returns a `CountResult` with a `certainty`:

- `exact`: the value is the real count.
- `capped`: Dataverse reached its counting limit. The value is a lower bound, and `limit` says where counting stopped.
- `unknown`: the service did not say whether the value is exact. There may be a `value`, always with a `reason`.

Use `entity.count(filter)` when you only need the number, or `includeCount()` on a query when you want the rows and the count together. `page.count` is `undefined` when you did not ask for one.

<!-- snippet: examples/reads/paging.ts#count-result -->
```ts
export function describeCount(count: CountResult): string {
  switch (count.certainty) {
    case 'exact': return `exactly ${count.value}`;
    case 'capped': return `at least ${count.value} (the service caps the count at ${count.limit})`;
    case 'unknown': return count.value === undefined ? `unknown (${count.reason})` : `about ${count.value} (${count.reason})`;
  }
}
export async function howManyActive(client: DataverseClient<Schema>): Promise<string> {
  const accounts = client.entity(Account);
  const count = await accounts.count((f) => f.eq('statecode', AccountState.Active));
  return describeCount(count);
}
export async function pageWithCount(client: DataverseClient<Schema>): Promise<string> {
  const page = await client.entity(Account).query((q) => q.select('name').includeCount().pageSize(100));
  return page.count === undefined ? 'count was not requested' : describeCount(page.count);
}
```

The count is a snapshot. Rows can be added or removed between the count and the pages, so the number of rows you iterate may not equal `count.value` even when it is exact.

## Failure and recovery

The failures of a paging loop are mostly about stopping correctly. A runaway loop stops at the default ceilings with `ITERATION_LIMIT_EXCEEDED` (`kind: 'query'`); the rows already collected are yours, and the recovery is to pass `maxPages` or `maxItems` so the bound is your decision. A continuation link the SDK refuses to follow rejects with `CONTINUATION_INVALID` (`kind: 'mapping'`). That means the service handed back a link on another origin or resource, or without a skip token. It is not retryable, because following it would send a request somewhere you did not choose.

<!-- snippet: examples/reads/paging.ts#failure-recovery -->
```ts
import { isDataverseError } from 'dataverse-weave';
export async function everyName(client: DataverseClient<Schema>): Promise<{ readonly names: readonly (string | null)[]; readonly stoppedBecause?: string }> {
  const names: (string | null)[] = [];
  try {
    // No explicit bound: the SDK still stops at its default ceilings instead of looping forever on a server that keeps paging.
    for await (const row of client.entity(Account).iterate((q) => q.select('name'))) names.push(row.name);
    return { names };
  } catch (error) {
    if (isDataverseError(error, 'query') && error.details.code === 'ITERATION_LIMIT_EXCEEDED') {
      return { names, stoppedBecause: 'default page or item ceiling reached; pass maxPages or maxItems to choose your own bound' };
    }
    if (isDataverseError(error, 'mapping') && error.details.code === 'CONTINUATION_INVALID') {
      // The service sent a next link the SDK refuses to follow (other origin, other resource, no skip token). Not retryable.
      return { names, stoppedBecause: 'unsafe continuation link rejected' };
    }
    throw error;
  }
}
```

Transient failures during a long loop are handled by the read retry policy, one page at a time: a page that fails is retried, not the whole walk. If the loop is cancelled (`signal`), it rejects with `kind: 'cancelled'` after the current check, and the rows you collected so far are intact. See [retry](retry.md) and [cancellation](cancellation.md).

One mistake produces no error at all: treating a page that is shorter than the page size as the last page. Only `hasNext === false` says that. Never infer completeness from the length of `items`.

Counts have a different failure shape. A capped count is a successful read that says "at least". Show it as such, as `describeCount` does, and do not use a capped `value` to decide that a table is small.

## Where this applies elsewhere

FetchXML carries its own paging cookie, which the SDK validates and keeps from you; see [FetchXML](fetchxml.md). Relevance Search pages by skip and top ([search](search.md)). An aggregate page also has `hasNext` ([aggregates](aggregates.md)). Expanded collections are not paged by the root query at all; see [expand](expands.md).

## Platform references

Microsoft Learn explains the limits behind these results: [page results](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/page-results) and [count rows](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/count-rows).
