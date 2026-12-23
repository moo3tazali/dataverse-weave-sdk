# Filters

`where` takes a callback that receives a filter builder, `f`, and returns a predicate. The builder offers comparison, text, null, membership, range, column-to-column, collection and Dataverse-function conditions, and combines them with `and`, `or` and `not`. Every operand is checked against the column it is compared with, so most wrong filters are compile errors instead of empty result sets at runtime. This page assumes the [query builder](query-dsl.md).

## What to use, and why

Use the builder, not a string. A filter written as text has to escape quotes, format dates, and keep a decimal as text; the builder does all of that, and it carries the type of each column through to the operand. An exact decimal column takes `money('100.00')`, not `100.00`. A DateOnly column takes `dateOnly(...)`, a UserLocal datetime takes `instant(...)`, a lookup compares by an identifier and a choice by a generated value. A JavaScript number where money belongs is rejected at compile time because a binary floating-point number cannot promise the value you meant.

## Common conditions

`eq`, `ne`, `gt`, `ge`, `lt`, `le` compare a column with an operand. `contains`, `startsWith` and `endsWith` apply to text columns. `isNull` and `isNotNull` test for null. `in`, `notIn` and `between` take lists and ranges. `and`, `or` and `not` combine predicates.

<!-- snippet: examples/reads/filters.ts#where-basic -->
```ts
import { dateOnly, guid, instant, money, type DataverseClient } from 'dataverse-weave';
import { Account, AccountIndustry, AccountNewTags, AccountState, type Schema } from '../../dataverse.generated/index.js';
export async function activeAccountsInIndustry(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) =>
    q.select('name', 'industrycode').where((f) =>
      f.and(
        f.eq('statecode', AccountState.Active),
        f.eq('industrycode', AccountIndustry.Accounting),
        f.or(f.contains('name', 'Example'), f.startsWith('accountnumber', 'EX-')),
        f.not(f.isNull('revenue')),
      )));
}
```

## Typed operands

`between` takes a low and a high operand, `in` and `notIn` a non-empty list. The operand type must match the column, so a lookup compares against `guid<'contact'>(...)`, not a plain string.

<!-- snippet: examples/reads/filters.ts#where-typed-values -->
```ts
export async function typedOperands(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) =>
    q.select('name').where((f) =>
      f.and(
        f.between('revenue', money('1000.00'), money('9000.50')), // exact decimal text, not a number
        f.gt('newFoundeddate', dateOnly('2020-01-01')), // a DateOnly column takes dateOnly()
        f.lt('createdon', instant('2026-10-01T00:00:00Z')), // a UserLocal column takes instant()
        f.eq('primarycontactid', guid<'contact'>('00000000-0000-0000-0000-000000000002')), // a lookup compares by identifier
        f.in('statecode', [AccountState.Active, AccountState.Inactive]), // lists must be non-empty
      )));
}
```

Filtering by a datetime with the TimeZoneIndependent behavior is not validated against a live environment in this release, because the wire format of that behavior differs from the others. Read such a column back as a `WallClockString`, and check the filter against your own data before relying on it. See [dates and time](dates-and-time.md).

## The primary key

The primary key is an ordinary filterable field, and it is filtered by its field key. For Account that key is `accountid`, so `f.eq('accountid', accountId)` and `f.in('accountid', [...])` both work. The row alias `id` that every read returns is not a filter key: it names no field, so a filter on `id` is rejected. Filter on the key field.

## Columns and collections

`f.column(key)` compares one field, named by its property key, with another field of the same row. The key can differ from the column's logical name; the request always carries the logical name. `f.any(relationship, ...)` and `f.all(relationship, ...)` test related records through a collection-valued relationship.

<!-- snippet: examples/reads/filters.ts#where-columns-and-collections -->
```ts
export async function relatedConditions(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) =>
    q.select('name').where((f) =>
      f.and(
        f.gt('revenue', f.column('creditlimit')), // compares two columns of the same row
        f.any('contact_customer_accounts', (c) => c.contains('fullname', 'Example')), // some related contact matches
      )));
}
```

### Lists inside `any` and `all`

`in` and `notIn` work inside a collection condition too. Dataverse documents its `In` and `NotIn` functions only outside `any` and `all`, and rejects the OData `in` operator there, so the SDK writes the list as the comparisons it stands for: `in` becomes `eq ... or eq ...`, and `notIn` becomes `ne ... and ne ...`.

<!-- snippet: examples/reads/filters.ts#where-collection-membership -->
```ts
export async function accountsByContactAddress(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) =>
    q.select('name').where((f) =>
      f.or(
        f.any('contact_customer_accounts', (c) => c.in('emailaddress1', ['a@example.test', 'b@example.test'])),
        f.any('contact_customer_accounts', (c) =>
          // notIn also matches a contact without an address, so exclude those explicitly.
          c.and(c.isNotNull('emailaddress1'), c.notIn('emailaddress1', ['c@example.test', 'd@example.test']))),
      )));
}
```

- An empty list does not compile, and plain JavaScript gets `FILTER_LIST_EMPTY`. It never turns into "match everything" or "match nothing".
- Each value counts as one condition of the 500 a query may hold, and it lengthens the URL. Outside `any` and `all` a list still counts as one.
- `notIn`, `ne` and `not(...)` also match a row whose column has no value, inside `any` as at the top level. Add `isNotNull` when you want only rows with a value.
- `f.any(relationship, notIn)` means "at least one related record is not in the list". For "no related record is in the list", use `f.not(f.any(relationship, (c) => c.in(...)))`.
- `all` did not match a parent without related records when it was checked against a live environment, unlike the usual mathematical reading. When such parents should match, ask instead that no related record breaks the condition: `f.not(f.any(relationship, (c) => c.not(...)))`.
- `between` and the other Dataverse functions stay unavailable inside `any` and `all` (`FILTER_LAMBDA_UNSUPPORTED`). Write a range as `ge` and `le`.

## Dataverse query functions

Dataverse defines functions such as `LastXDays` and `ContainValues` that have no ordinary operator form. They are exposed through `f.dataverse(...)`, using the `DataverseQueryFunctions` catalog from `dataverse-weave/query`. The function name, the field and the value are checked together, so a function that needs a number will not accept text.

<!-- snippet: examples/reads/filters.ts#where-dataverse-functions -->
```ts
import { DataverseQueryFunctions } from 'dataverse-weave/query';
export async function recentlyCreated(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) =>
    q.select('name').where((f) =>
      f.dataverse(DataverseQueryFunctions.LastXDays, { field: 'createdon', value: 7 })));
}
```

A multi-select choice has no `eq`, `ne` or `in`. Dataverse reads it through dedicated functions, and the filter builder follows that rather than inventing an equivalent.

<!-- snippet: examples/reads/filters.ts#where-multichoice -->
```ts
export async function taggedAccounts(client: DataverseClient<Schema>) {
  // A multi-select choice has no eq/ne/in: Dataverse exposes it through dedicated query functions.
  return client.entity(Account).query((q) =>
    q.select('name', 'newTags').where((f) =>
      f.dataverse(DataverseQueryFunctions.ContainValues, { field: 'newTags', value: [AccountNewTags.Red, AccountNewTags.Blue] })));
}
```

## Negating query functions

`f.not(...)` also applies to Dataverse functions. Dataverse does not accept a `not()` around a function, so the SDK rewrites the negation when it builds the request. A function with a native counterpart is sent as that counterpart: `f.not(f.in(...))` is sent as `NotIn`, and `f.not(f.notIn(...))` as `In`. The pairs are `In`/`NotIn`, `Between`/`NotBetween`, `Under`/`NotUnder`, `ContainValues`/`DoesNotContainValues`, `EqualUserId`/`NotEqualUserId` and `EqualBusinessId`/`NotEqualBusinessId`, and each works in both directions. The rewrite covers the whole filter, including `and()` and `or()` (the SDK applies De Morgan's laws) and the filter of an expanded collection. Two negations cancel, so `not(not(...))` sends the function itself.

Every other Dataverse function has no native counterpart, so `not()` cannot be applied to it. Such a negation fails with `FILTER_NEGATION_UNSUPPORTED` (kind `query`, outcome `not-submitted`). The message names the function and never its values. The check runs when the query is executed, before a token is requested and before any request is sent. Defining the query and `debugQuery` do not raise it. A negation that cancels out, such as a double `not()`, is accepted.

A native counterpart keeps Dataverse's own semantics, including what it returns for rows whose field has no value. The SDK does not change those results, so check the behavior against your own data if your filter depends on rows without a value. The rewrite is covered by synthetic protocol tests and was not run against a live environment in this release.

## Parameter aliases

A parameter alias moves a value out of the filter text and sends it as a typed query parameter. It is useful when the same value appears more than once, or when you want the value kept apart from the filter structure.

<!-- snippet: examples/reads/filters.ts#where-alias -->
```ts
export async function aboveThreshold(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) => {
    const minimum = q.parameterAlias('@minimum', money('50000')); // sent as a typed query parameter, not spliced into the filter
    return q.select('name', 'revenue').where((f) => f.ge('revenue', minimum));
  });
}
```

## What the compiler rejects

The type system catches a number for money, a choice from another domain, `contains` on a non-text column, and a column that does not exist. Each of these lines is meant to fail compilation, so the examples carry an expected-error marker with a comment saying why.

<!-- snippet: examples/reads/filters.ts#where-rejected-by-types -->
```ts
export function rejectedByTheCompiler(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  // @ts-expect-error Money is exact text: a JavaScript number is not a valid operand.
  void accounts.query((q) => q.where((f) => f.eq('revenue', 1250.25)));
  // @ts-expect-error A choice from another domain is not a valid operand for industrycode.
  void accounts.query((q) => q.where((f) => f.eq('industrycode', AccountState.Active)));
  // @ts-expect-error contains() applies to text columns only.
  void accounts.query((q) => q.where((f) => f.contains('revenue', '1')));
  // @ts-expect-error A column that is not part of the entity is not a field key.
  void accounts.query((q) => q.where((f) => f.eq('nonexistent', 'x')));
}
```

A query may submit at most 500 conditions, counted on the final filter of the whole query (the root filter plus every expansion's filter, at any depth): each comparison, null test, string function and Dataverse function is one condition, `and`, `or` and `not` add none, an `in` list is one (inside `any` and `all`, one per value), and a `any`/`all` collection test counts itself and its child conditions. The 501st fails with `FILTER_TOO_MANY_CONDITIONS` before any token is requested. Predicates you built and then discarded do not count, though a builder that creates more than 1,000 predicates in total fails with `FILTER_TOO_COMPLEX`.

## Failure and recovery

A filter can be refused before anything is sent (`kind: 'query'`, `outcome: 'not-submitted'`), and then the right reaction is to change the filter, not to repeat it. Typical causes are an `in` list over 2,000 values (`FILTER_LIST_TOO_LONG`) or a URL longer than the direct limit (`QUERY_URL_TOO_LONG`). An empty `in` list does not compile, because the type requires at least one value. The SDK does not rewrite an oversized filter, because splitting it into several requests changes counts, ordering and `top`. Choosing how to split is your decision. The example below splits a large list into chunks of 200.

<!-- snippet: examples/reads/filters.ts#failure-recovery -->
```ts
import { isDataverseError } from 'dataverse-weave';
export function filterNeverLeftTheProcess(error: unknown): boolean {
  // kind "query" with outcome "not-submitted": the SDK rejected the filter before sending anything. Fix or partition it; do not retry it unchanged.
  return isDataverseError(error, 'query') && error.details.outcome === 'not-submitted';
}
export async function accountsByExternalRefs(client: DataverseClient<Schema>, refs: readonly string[]) {
  const names: (string | null)[] = [];
  // One IN list per request (a list holds at most 2,000 values). The SDK never splits a filter for you because that would change counts, ordering and top.
  for (let start = 0; start < refs.length; start += 200) {
    const [first, ...rest] = refs.slice(start, start + 200);
    if (first === undefined) break; // an empty IN list is rejected; it must never become "no filter" or "match nothing"
    const rows = client.entity(Account).iterate((q) =>
      q.select('name').where((f) => f.in('newExternalref', [first, ...rest])), { maxItems: 1_000 });
    for await (const row of rows) names.push(row.name);
  }
  return names;
}
```

Two notes on the example. First, an empty chunk is skipped explicitly, since an empty `in` list must not turn into "no filter" or "match nothing" without you choosing which. Second, the chunks are separate queries, so the results are concatenated in chunk order and no single ordering applies across them. If you need a global order or a total count, merge and sort on your side.

If the problem is only that the generated URL is long, the opt-in [long query fallback](long-query-fallback.md) can send an oversized read inside a batch.

A filter that was accepted and answered but returned no rows is not a failure. An empty page means no row matched. To find rows where a column has no value, use `isNull`; a comparison operator is not a test for null.

## Platform references

Microsoft Learn documents the operators and functions these filters produce: [filter rows](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/filter-rows) and [query functions](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/queryfunctions).
