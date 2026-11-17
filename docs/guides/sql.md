# SQL

`client.sql` runs a read-only SQL statement through the Dataverse **Web API**: the SDK sends it as the `sql` query option of an ordinary entity-set request and reads the answer as a normal Web API page of rows. Use it for the cases the OData builder is awkward at, such as joins across several tables with one projection, or grouped aggregates that are easier to say in SQL. It returns typed rows from a builder, or decoded rows from raw text you wrote. The engine loads on first use, so a client that never calls it does not carry it.

## Which SQL this is

Dataverse has two separate SQL features, and this guide is about only one of them.

- **The Web API `sql` query option** is what `client.sql` uses. It goes through the same URL, authentication, caller context, paging and error handling as every other read, and it accepts a deliberately small, read-only subset of SELECT.
- **The TDS endpoint** is a different connection that speaks the SQL Server protocol, for tools such as SQL Server Management Studio or Power BI. `client.sql` is not the TDS endpoint: the SDK does not use it, wrap it or ship a driver for it. If you need it, use a SQL Server client with the connection details Microsoft documents.

Because `client.sql` is a Web API request, the limits below are those of the Web API option, not of a database connection: one statement, no writes, and the paging described in [Paging](#paging). The subset differs from Transact-SQL in many ways, which Microsoft lists in [How Dataverse SQL differs from Transact-SQL](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/how-dataverse-sql-differs-from-transact-sql).

## What to use, and why

Prefer the builder. It is a schema-aware SELECT: tables, joins, columns and operands are checked against your generated client, values are sent safely, and the result row type is inferred from your selection. A column from a LEFT JOIN is typed as nullable because the join can produce no row.

Use `sql.raw` only when the builder cannot express what you need. Raw text is your responsibility: the SDK parses it for safety, but it cannot type the result, so you supply a decoder, and you name the root table so the SDK can choose the endpoint instead of guessing from the text.

The subset is deliberately narrow: one read-only SELECT. No writes, no DDL, no subqueries, no common table expressions, and no right, full or cross joins.

## The builder

`s.from` starts with a table and an alias. Joins take a generated relationship. `s.column(source, field)` names a column of a source, and `select` takes an object whose keys become the row properties.

<!-- snippet: examples/reads/sql.ts#sql-query -->
```ts
import { money, type DataverseClient } from 'dataverse-weave';
import { Account, AccountState, type Schema } from '../../dataverse.generated/index.js';
export async function accountsWithContact(client: DataverseClient<Schema>) {
  const page = await client.sql.query((s) => {
    const account = s.from(Account, { as: 'a' });
    const contact = s.leftJoin(account, Account.Relationships.primarycontactid, { as: 'c' });
    return s.select({ name: s.column(account, 'name'), contact: s.column(contact, 'fullname'), revenue: s.column(account, 'revenue') })
      .where(s.and(s.eq(s.column(account, 'statecode'), AccountState.Active), s.gt(s.column(account, 'revenue'), money('1000'))))
      .orderBy('name');
  }, { pageSize: 100 });
  // The row type is inferred from the selection: contact comes from a LEFT JOIN, so it is a string or null.
  return page.items.map((row) => ({ name: row.name, contact: row.contact, revenue: row.revenue }));
}
```

## Aggregates and grouping

Aggregates are expressions inside the same `select`. Unlike the OData [aggregate](aggregates.md) builder, SQL can filter before it aggregates, because `where` and `groupBy` are both available.

<!-- snippet: examples/reads/sql.ts#sql-aggregate -->
```ts
export async function accountsPerState(client: DataverseClient<Schema>) {
  const page = await client.sql.query((s) => {
    const account = s.from(Account, { as: 'a' });
    const state = s.column(account, 'statecode');
    return s.select({ state, accounts: s.count(), revenue: s.sum(s.column(account, 'revenue')) }).groupBy(state);
  });
  return page.items.map((row) => ({ state: row.state, accounts: row.accounts, revenue: row.revenue }));
}
```

The sum of a whole-number column is a `number` that is range-checked: a value with a fraction, an exponent or more than 2^53 − 1 is rejected with a `mapping` error instead of being rounded (sums of `bigint` columns come back as exact `Int64String`, `decimal` and `money` as exact `DecimalString`). An aggregate (and a column or predicate) belongs to the `query` callback that created it: using one in another query fails with `SQL_SOURCE_FOREIGN` before anything is sent. A `where` is bounded to 500 conditions; an `in` list counts as one condition and may hold up to 1,000 members, and the statement as a whole may not exceed 32,000 characters. `orderBy(alias, options)` takes `{ direction: 'asc' | 'desc' }` or nothing; anything else is `SQL_ORDER_INVALID`.

## Raw SQL

Raw SQL returns whatever the service sends. Each row arrives as unknown data, and your `decode` function turns it into the type you want. Nothing is inferred from the SQL text.

<!-- snippet: examples/reads/sql.ts#sql-raw -->
```ts
export async function rawNames(client: DataverseClient<Schema>) {
  const page = await client.sql.raw("SELECT a.name AS name FROM account AS a WHERE a.name LIKE 'Example%'", {
    entity: Account, // the root entity selects the endpoint; the SDK does not guess it from the text
    decode: (row) => (typeof row.name === 'string' ? row.name : null), // raw results are runtime data: you decide their shape
  });
  return page.items;
}
```

The SDK checks raw text before sending it. It accepts one SELECT in the documented subset and rejects multiple statements, writes, DDL, `HAVING`, subqueries, `SELECT *`, right/full/cross joins and unsupported functions, including `TOP`, `OFFSET` and `FETCH` (Microsoft's own page contradicts itself about paging statements, so none is exposed; page with `pageSize`).

Three forms go beyond what the typed builder writes, all as Microsoft documents them:

- **Manual equijoins.** `INNER JOIN contact AS c ON a.name = c.fullname` equates a column of the joined table with a column of an earlier source; any two readable columns of comparable kinds qualify, not only a lookup of the generated schema. A filter-only ON clause, `<>` in the ON clause and a column from a third table are rejected.
- **Additional ON filters.** `... ON a.accountid = c.parentcustomerid AND c.fullname LIKE 'A%'`: filters of the joined table, combined with `AND`, optionally as a parenthesized `OR` group. A filter on the other table, or an `OR` at the top level next to the equality, is rejected.
- **`DATEADD` and `GETUTCDATE`.** In `WHERE` and in an ON filter, as a value: `a.createdon >= DATEADD(day, -3, GETUTCDATE())` or `DATEADD(day, -3, '2023-01-01 17:00:00')`. A function is never applied to a column, never appears in the select list, `ORDER BY` or `GROUP BY`, and the date part must be one of year, quarter, month, week, day, hour, minute or second (Microsoft shows only `day`; the service validates the rest). `NOT LIKE` is accepted too.

Raw SQL is checked for structure, not escaped for you, so never concatenate untrusted input into it; see [Security](security.md#authored-query-text). Text with an unpaired UTF-16 surrogate is rejected with `QUERY_TEXT_INVALID` before any request.

## Paging

Pass `pageSize` for the number of rows per page and follow `next()` as you do for [any page](paging.md). `TOP` and `OFFSET` are not exposed. Microsoft's own documentation is inconsistent about them: it lists them as supported syntax and, elsewhere, says they are not supported and directs callers to the standard paging mechanism. Until that is resolved, the SDK uses only the standard paging route and leaves SQL `TOP` and `OFFSET` out. The [public API contract](../project/public-api.md) owns that decision.

## Failure and recovery

There are two kinds of failure, and they differ in what they say about the request.

A statement the SDK cannot prove to be a single read-only SELECT is rejected before sending, with `kind: 'query'`, `feature: 'sql'` and `outcome: 'not-submitted'`. Fix the statement. The example sends an injected second statement on purpose to show the rejection.

A statement that was sent and answered, but whose rows do not match the selection or are refused by your decoder, rejects with `kind: 'mapping'` and `feature: 'sql'`. The query ran. The error names the field path and never includes the row values. Fix the selection or the decoder, or regenerate the client if the schema moved ([schema drift](schema-drift.md)).

<!-- snippet: examples/reads/sql.ts#failure-recovery -->
```ts
import { isDataverseError } from 'dataverse-weave';
export async function sqlOrExplain(client: DataverseClient<Schema>): Promise<string> {
  try {
    // A statement the SDK cannot prove is a single read-only SELECT never leaves the process.
    await client.sql.raw('SELECT a.name AS name FROM account AS a; DELETE FROM account', { entity: Account, decode: (row) => row });
    return 'sent';
  } catch (error) {
    if (isDataverseError(error, 'query') && error.details.feature === 'sql' && error.details.outcome === 'not-submitted') {
      return `rejected before sending: ${error.details.code}`;
    }
    if (isDataverseError(error, 'mapping') && error.details.feature === 'sql') {
      // The statement ran and the service answered, but a row did not match the selection or your decoder. The row's values are never in the message.
      return `unusable result at ${(error.details.fieldPath ?? []).join('.')}: ${error.details.code}`;
    }
    throw error;
  }
}
```

A read that ends in an unknown outcome, for example a dropped connection, is safe to repeat, because SQL here cannot write.

## What is not confirmed

The behavior of the Web API `sql` option beyond the documented subset, including how it pages large results, joins and aggregates, has not been checked against a real organization in this release. The examples run against scripted responses. Check the cases you rely on in your own environment.

## Platform references

Microsoft Learn documents the Web API option this guide describes, with its supported syntax: [Use SQL to query data through the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/sql), and how the dialect differs from Transact-SQL: [How Dataverse SQL differs from Transact-SQL](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/how-dataverse-sql-differs-from-transact-sql).

The TDS endpoint is documented separately ([Microsoft's TDS endpoint documentation](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/dataverse-sql-query)). It is a different feature: `client.sql` is not the TDS endpoint and does not use it.
