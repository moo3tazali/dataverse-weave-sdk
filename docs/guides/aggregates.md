# Aggregates

`aggregate` computes counts, sums, averages and extremes on the server and returns the result rows, instead of sending every record to you. You describe optional group keys and named measures, and the row type is built from them. This page assumes the [query builder](query-dsl.md).

## What to use, and why

Use `aggregate` when you want a number or a small table of numbers, such as revenue by industry or a headcount. Reading every row to add them up wastes requests and cannot be exact for money. Aggregation also keeps its precision: a sum of a money column is a `DecimalString`, not a rounded `number`.

Aggregate rows are not records. They have no `id` and no `$meta`, and a group key keeps the type of its source column, so a choice key is a known value, an unknown choice or `null`.

## Grouped aggregates

Call `groupBy` for each key and then name your measures: `sum`, `average`, `min`, `max` and `count`, each with an alias you choose. The alias becomes a property of the row type.

<!-- snippet: examples/reads/aggregates.ts#aggregate-basic -->
```ts
import type { DataverseClient } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
export async function revenueByIndustry(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).aggregate((a) =>
    a.groupBy('industrycode')
      .sum('revenue', 'totalRevenue')
      .average('revenue', 'meanRevenue')
      .max('numberofemployees', 'largestHeadcount')
      .count('accounts'));
  return page.items.map((row) => ({
    industry: row.industrycode, // the group key keeps its generated type: choice | unknown choice | null
    totalRevenue: row.totalRevenue, // DecimalString | null: sums of money stay exact
    accounts: row.accounts, // number
  }));
}
```

## Whole-table aggregates

Leave out `groupBy` and the result is one row for the whole table. The example uses `const [row] = page.items` and checks for `undefined`, because with `noUncheckedIndexedAccess` an index is not guaranteed to exist.

<!-- snippet: examples/reads/aggregates.ts#aggregate-whole-table -->
```ts
export async function headcount(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).aggregate((a) =>
    a.sum('numberofemployees', 'employees').count('accounts'));
  const [row] = page.items; // no group key: a single row with no id and no $meta
  return row === undefined ? undefined : { employees: row.employees, accounts: row.accounts };
}
```

## What the shipped builder does not do

The aggregate builder has no `where`. You can aggregate a whole table or a grouping of it, but you cannot restrict the rows being aggregated with the typed filter builder. When you need a filtered aggregate, use [authored FetchXML](fetchxml.md), which supports `aggregate="true"` with filters, or the [SQL](sql.md) engine's `groupBy`. This matches the public API, which defines the aggregate builder as `groupBy` plus the five measures and nothing more. Adding a filter would be a change to the public API contract, and that contract owns the decision.

Date columns cannot be group keys, because the typed builder does not support datetime grouping. Numeric measures apply to numeric columns only. Both are compile-time errors.

## Failure and recovery

Dataverse enforces limits of its own on aggregate queries, and the SDK does not hide them: a request the service rejects is an `http` error with `outcome: 'failed'`. The read changed nothing, so you may try a narrower aggregate, or move the work to FetchXML where the limits and options are better documented. A grouped result can also be paged by the service, so check `hasNext` before treating the rows as the full grouping.

<!-- snippet: examples/reads/aggregates.ts#failure-recovery -->
```ts
import { isDataverseError } from 'dataverse-weave';
export async function aggregateOrExplain(client: DataverseClient<Schema>): Promise<string> {
  try {
    const page = await client.entity(Account).aggregate((a) => a.groupBy('industrycode').count('accounts'));
    return page.hasNext ? 'partial: the service paged the grouped result' : `${page.items.length} groups`;
  } catch (error) {
    if (isDataverseError(error, 'http') && error.details.outcome === 'failed') {
      // Dataverse enforces limits of its own on aggregation (see the Microsoft Learn page linked in the guide). The read changed nothing.
      return `rejected by the service, status ${error.details.status ?? 'unknown'}`;
    }
    throw error;
  }
}
export function rejectedByTheCompiler(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  // @ts-expect-error Dates cannot be a group key: datetime grouping is not supported.
  void accounts.aggregate((a) => a.groupBy('createdon'));
  // @ts-expect-error sum applies to numeric columns only.
  void accounts.aggregate((a) => a.sum('name', 'total'));
  // @ts-expect-error An alias must be a literal that does not collide with a group key.
  void accounts.aggregate((a) => a.groupBy('industrycode').count('industrycode'));
}
```

The rest of the example is the part that fails at compile time, which is the best kind of failure: grouping by a date, summing text, and giving an alias that collides with a group key.

Every measure except `count` can be `null`, as the row type says, so treat `null` as "no data" and not as zero.

## Platform references

Microsoft Learn describes aggregation and its limits: [aggregate data](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/aggregate-data).
