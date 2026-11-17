# The query builder

`query` is the general read. It takes a callback that receives a builder, and returns a page of rows. The builder covers `select`, `where`, `orderBy`, `expand`, `top`, `pageSize` and `includeCount`; each step narrows the row type, so what you get back matches what you asked for. This page explains how the builder behaves. Filtering is in [filters](filters.md), related records in [expand](expands.md), and walking pages and counts in [paging and counts](paging.md).

## What to use, and why

Use `query` when `get` and `list` are not enough: you need a filter, an order, a limit or a related record. The builder is a typed description, not a string. Column names, operand types and relationship names are checked against your generated client at compile time, and the request URL is produced by the SDK, so you never concatenate `$filter` text or escape a literal by hand.

The builder is immutable and runs nothing. The query executes when `query` or `iterate` receives it, and the result is a `Page` that carries its rows, `hasNext`, an optional `count`, and a `next()` method.

## A first query

The callback chains builder calls and returns the last one. The row type follows `select`: this one has `id`, `name`, `revenue` and `$meta`, and `revenue` is a `DecimalString | null`.

<!-- snippet: examples/reads/query-dsl.ts#query-basic -->
```ts
import { money, type DataverseClient } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
export async function topCustomers(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).query((q) =>
    q.select('name', 'revenue')
      .where((f) => f.gt('revenue', money('100000')))
      .orderBy('revenue', { direction: 'desc' })
      .pageSize(50));
  return page.items.map((row) => ({ id: row.id, name: row.name, revenue: row.revenue }));
}
```

`top(n)` limits the total result. `pageSize(n)` sets how many rows each response carries when you are going to page. The two answer different questions, so they cannot be combined (see the failure section below).

## Execution options

Every read accepts a second argument of execution options: `signal` and `timeoutMs` for cancellation, `maxResponseBytes` to refuse an oversized body, `formatted` to turn display text off for this call, and `retry` to opt out of the read retry policy with `'never'`. Reads retry by default, up to three attempts inside a two-minute budget, because a read cannot change data. The [retry](retry.md) and [cancellation](cancellation.md) guides cover the policy.

<!-- snippet: examples/reads/query-dsl.ts#query-execution -->
```ts
export async function topCustomersWithLimits(client: DataverseClient<Schema>, signal: AbortSignal) {
  return client.entity(Account).query(
    (q) => q.select('name').orderBy('name').top(10),
    { signal, timeoutMs: 5_000, maxResponseBytes: 1_000_000, formatted: false, retry: 'never' },
  );
}
```

## Reusable queries

`defineQuery` builds a query once and lets you run it many times, against `query` or `iterate`. It is imported from `dataverse-weave/query`. The two-argument form, `defineQuery(descriptor, build)`, covers select, filter, order and paging. Queries that use `expand` need the three-argument form, `defineQuery(schema, descriptor, build)`, because resolving a relationship needs the schema. The generated client exports `schema` for that purpose.

`debugQuery` describes a query without sending it. It reports operators, field names and counts, and it deliberately leaves out literal values and URLs, so it is safe to log.

<!-- snippet: examples/reads/query-dsl.ts#define-query -->
```ts
import { debugQuery, defineQuery } from 'dataverse-weave/query';
import { schema } from '../../dataverse.generated/index.js';
const largeAccounts = defineQuery(schema, Account, (q) =>
  q.select('name', 'revenue')
    .where((f) => f.ge('revenue', money('1000000')))
    .orderBy('name')
    .pageSize(100));
export async function runLargeAccounts(client: DataverseClient<Schema>) {
  const first = await client.entity(Account).query(largeAccounts);
  const description = debugQuery(largeAccounts); // operators, field names and counts: no literal values, no URL
  return { rows: first.items.length, operators: description.filter?.operators ?? [] };
}
export async function everyLargeAccount(client: DataverseClient<Schema>): Promise<number> {
  let total = 0;
  for await (const row of client.entity(Account).iterate(largeAccounts, { maxItems: 10_000 })) {
    if (row.revenue !== null) total += 1;
  }
  return total;
}
```

## Failure and recovery

The builder rejects a query it cannot express faithfully, before any request is sent. Those errors have `kind: 'query'` and `outcome: 'not-submitted'`. They are bugs in the call, not conditions of the environment, so the recovery is to fix the call. Retrying the same builder produces the same error.

<!-- snippet: examples/reads/query-dsl.ts#builder-misuse -->
```ts
import { isDataverseError } from 'dataverse-weave';
export async function conflictingLimits(client: DataverseClient<Schema>): Promise<string> {
  try {
    // top() caps the total result; pageSize() sets the page length. Dataverse ignores $top when a page size is requested,
    // so the SDK refuses the combination instead of sending a request that does not mean what it says.
    await client.entity(Account).query((q) => q.top(10).pageSize(5));
    return 'sent';
  } catch (error) {
    if (isDataverseError(error, 'query') && error.details.outcome === 'not-submitted') {
      return error.details.code; // 'QUERY_TOP_PAGESIZE_CONFLICT': nothing was sent, fix the call
    }
    throw error;
  }
}
```

Things the builder will not do for you are worth knowing up front, because each is a deliberate refusal rather than a missing feature:

- It does not combine `top` with `pageSize`, because Dataverse ignores `$top` when a page size is requested.
- It does not accept an empty `in` list: the type requires at least one value, because an empty list could mean "match nothing" or "no filter" and the SDK will not guess. A list holds at most 2,000 values.
- It does not split a long query. See [long query fallback](long-query-fallback.md).
- It does not claim a collection is complete when it is not. See [expand](expands.md) and [paging and counts](paging.md).

A query that was sent and answered is a different case. The response can contradict the generated metadata (a field of an unexpected type, an unlisted lookup target), and that rejects with `kind: 'mapping'` and `outcome: 'succeeded'`. Repeating the read returns the same body, so the fix is to regenerate the client or choose how to treat drift: see [schema drift](schema-drift.md). A failure whose outcome is `unknown` on a read, for example a dropped connection, is safe to repeat, which is what the SDK's read retry already does. That reasoning does not transfer to writes; see [errors](errors.md).

## Where the builder stops

The builder is the common path, not the whole of Dataverse. Aggregation has its own builder ([aggregates](aggregates.md)). Relevance Search, SQL and saved views are separate services with their own entry points ([search](search.md), [SQL](sql.md), [views](views.md)), and authored FetchXML is covered in [FetchXML](fetchxml.md). Each returns a `Page`-style result with the same error model, but their typing differs, and the guides say where.

## Platform references

The builder produces the requests described in Microsoft Learn: [query data using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/overview), [order rows](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/order-rows) and [page results](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/page-results).
