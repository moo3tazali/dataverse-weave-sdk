# Reading data

Reads start from an entity handle. `client.entity(Account)` returns an object with `get`, `list`, `query`, `iterate`, `count` and `aggregate`. This page covers the two simplest reads, `get` for one record and `list` for a first page, and the column selection that decides what a row looks like. Filtering, ordering and expansion are in the [query builder](query-dsl.md), [filters](filters.md) and [expand](expands.md) guides, and walking more than one page is in [paging and counts](paging.md).

## What to use, and why

Use `get(id)` when you know the record, `list()` when you want a first page of a table, and `query()` as soon as you need a filter, an order or a related record. All three return rows whose type is derived from the columns you selected, so there is no hand-written result interface to drift out of date. The SDK chooses to type the projection rather than the table: a row only has the properties you asked for, and every one of them is `T | null`, because a form's "required" flag is not a guarantee about stored data.

A row also carries `id`, a branded `Guid<'account'>` that cannot be passed where a contact id is expected, and `$meta`, which holds the ETag, any formatted display text and the request id. Formatted text is presentation only; it never replaces the canonical value.

The default projection, when you select nothing, is `id`, the table's primary name column and `$meta`. A table with no readable primary name returns identity only. The SDK never fabricates a full record from an id.

## Get one record

`get` returns the mapped row, or `null` when Dataverse answers with its "record not found" code. For a GUID address that code is `0x80040217`; for an alternate-key address with no matching row it is `0x80060891`. A missing record is a normal answer, not an exception. A 404 that does not carry one of those codes is not treated as "missing": it rejects, because it usually means something else is wrong.

<!-- snippet: examples/reads/reading-data.ts#get-by-id -->
```ts
import { guid, type DataverseClient } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
export async function readAccountName(client: DataverseClient<Schema>): Promise<string | null> {
  const accounts = client.entity(Account);
  const row = await accounts.get(guid<'account'>('00000000-0000-0000-0000-000000000001'));
  if (row === null) return null; // Dataverse reported "record not found": a missing record is not an error.
  return row.name; // string | null: the default projection is id, the primary name column and $meta.
}
```

`get` also accepts an alternate-key address instead of an id. See [alternate keys](alternate-keys.md).

## Choose the columns

`select(...)` replaces the projection. When you pass literal column names, the row type contains exactly those keys. When the list is built at runtime from a dynamic array, or from a union-typed value, the SDK cannot know which keys exist, so the type has them as optional properties. That is deliberate: the type never claims more certainty than the code has.

<!-- snippet: examples/reads/reading-data.ts#select-basic -->
```ts
export async function readAccountSummary(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const row = await accounts.get(guid<'account'>('00000000-0000-0000-0000-000000000001'), (q) =>
    q.select('name', 'revenue', 'numberofemployees', 'industrycode'));
  if (row === null) return undefined;
  // Exactly the selected keys exist on the row type, plus id and $meta.
  return { id: row.id, name: row.name, revenue: row.revenue, employees: row.numberofemployees };
}
```

`selectAll()` selects every generated readable scalar and lookup column. File and Image columns are never fields, and relationships are not columns, so neither appears.

<!-- snippet: examples/reads/reading-data.ts#select-all -->
```ts
export async function readEverything(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const row = await accounts.get(guid<'account'>('00000000-0000-0000-0000-000000000001'), (q) => q.selectAll());
  return row?.createdon; // every readable scalar and lookup column; File and Image columns are never fields
}
```

The primary key of a table is also a generated field, named after the key column (`accountid` for `account`). Select it, filter on it or sort by it like any other field. It reads as the exact `Guid<'account'>` of its own table and is never `null`; the key of another table is a compile-time error, so is a plain string, and it cannot be written (the generated create and update types do not have it). Selecting it adds `accountid` to the row next to `id`; the request still sends it once.

<!-- snippet: examples/reads/reading-data.ts#primary-key -->
```ts
import type { Guid } from 'dataverse-weave';
export async function readByPrimaryKey(client: DataverseClient<Schema>, id: Guid<'account'>) {
  const accounts = client.entity(Account);
  const page = await accounts.query((q) => q.select('accountid', 'name').where((f) => f.eq('accountid', id)));
  return page.items[0]?.accountid; // Guid<'account'>: the key of this table, never null
}
```

`list` is the shortest way to read a first page. It takes the usual execution options plus an optional `select` array and returns a page, so check `hasNext` before assuming you have every row.

<!-- snippet: examples/reads/reading-data.ts#list-select -->
```ts
export async function listAccountNames(client: DataverseClient<Schema>): Promise<readonly (string | null)[]> {
  const page = await client.entity(Account).list({ select: ['name', 'accountnumber'] });
  return page.items.map((row) => row.name); // one page; page.hasNext says whether the service has more
}
```

## What a row contains

Values keep the precision and meaning Dataverse gave them. Money and decimal columns are exact decimal text, 64-bit integers are exact text, dates are tagged by their behavior, choices are checked against the generated domain, and lookups say what they point at.

| Column kind | Row value |
| --- | --- |
| string, memo | `string` |
| integer, double | `number` |
| bigint | `Int64String`, exact text |
| decimal, money | `DecimalString`, exact text |
| datetime, DateOnly | `DateOnlyString` |
| datetime, TimeZoneIndependent | `WallClockString` (a trailing `Z` on the wire is not read as UTC) |
| datetime, UserLocal | `InstantString` |
| choice | a generated value, or `{ kind: 'unknown-choice', value }` |
| multi-select choice | a readonly array of the same |
| lookup | `{ kind: 'resolved', entity, id }`, or `{ kind: 'unresolved', id, permittedTargets }` for a polymorphic lookup the service did not resolve |
| guid | `UnscopedGuid` |

<!-- snippet: examples/reads/reading-data.ts#read-values -->
```ts
export async function readValueShapes(client: DataverseClient<Schema>) {
  const row = await client.entity(Account).get(guid<'account'>('00000000-0000-0000-0000-000000000001'), (q) =>
    q.select('revenue', 'newFoundeddate', 'newAlarm', 'createdon', 'industrycode', 'primarycontactid', 'ownerid', 'versionnumber'));
  if (row === null) return undefined;
  const revenue = row.revenue; // DecimalString | null: exact text such as "1250.25", never a JavaScript number
  const founded = row.newFoundeddate; // DateOnlyString | null, for example "2026-10-03"
  const alarm = row.newAlarm; // WallClockString | null: the components are the value, no time zone is implied
  const created = row.createdon; // InstantString | null: a UTC instant
  const version = row.versionnumber; // Int64String | null: exact text, beyond Number.MAX_SAFE_INTEGER
  const industry = row.industrycode; // known choice | unknown-choice | null
  const industryNumber = industry === null ? null : 'kind' in industry ? industry.value : industry;
  const contact = row.primarycontactid; // { kind: 'resolved', entity: 'contact', id } | null
  const owner = row.ownerid; // polymorphic: 'resolved' with the target, or 'unresolved' when the service sent no target
  const ownerId = owner === null ? null : owner.id;
  const etag = row.$meta.etag; // present when the service sent one
  const display = row.$meta.formatted.revenue; // optional presentation text, never the canonical value
  return { revenue, founded, alarm, created, version, industryNumber, contact, ownerId, etag, display };
}
```

The [exact numbers](exact-numerics.md), [dates and time](dates-and-time.md) and [lookups and choices](lookups-and-choices.md) guides explain each representation and how to convert it. An unknown choice is not an error: a table can gain an option after you generated your client, and the row tells you the number it received instead of pretending it was one you knew about.

Formatted display text is requested by default and lands in `$meta.formatted`. Turn it off for a whole client with `annotations: { formatted: false }` or for one call with `formatted: false`.

## Missing is not null

A column that is present in the response with a null value reads as `null`. A column you selected that is absent from the response does not read as `null`: the SDK rejects the row with a mapping error (`MAPPING_FIELD_MISSING`). Dataverse returns every selected column of an ordinary read, null or not, so a missing one means the answer does not match the request, and filling in `null` would hide that.

Columns you did not select are not on the row type at all. Reading `row.revenue` after selecting only `name` is a compile error, not a silent `undefined`.

Authored FetchXML and saved views are the exception: they may omit null-valued columns. Those results are decoded by your own function, which decides what an absent key means. See [FetchXML](fetchxml.md) and [views](views.md).

## Conditional reads

If you hold a copy of a record, pass its ETag as `ifNoneMatch` and the result becomes a discriminated union instead of a row: `found`, `not-modified` or `not-found`. A 304 is therefore never mistaken for a row or for a missing record. A conditional read cannot also ask for formatted values, expansions or lookup columns, because the service does not answer those with a 304; the SDK rejects the combination before sending (`CONDITIONAL_READ_CONFLICT`). See [concurrency and ETags](concurrency-etags.md) for the write side of ETags.

<!-- snippet: examples/reads/reading-data.ts#conditional-get -->
```ts
import type { Etag } from 'dataverse-weave';
export async function refreshIfChanged(client: DataverseClient<Schema>, known: Etag) {
  const accounts = client.entity(Account);
  const result = await accounts.get(guid<'account'>('00000000-0000-0000-0000-000000000001'), (q) => q.select('name'), {
    ifNoneMatch: known,
    formatted: false, // a conditional read cannot also ask for formatted annotations
  });
  switch (result.kind) {
    case 'not-modified': return undefined; // 304: the cached copy is current
    case 'not-found': return null; // the record was deleted since it was cached
    case 'found': return result.row; // a new version with a new $meta.etag
  }
}
```

## Failure and recovery

Every read that does not return a row rejects with a `DataverseError` whose `details` say what happened without echoing row data. Four situations cover most cases, and they call for different reactions.

A call rejected before anything was sent has `kind: 'query'` and `outcome: 'not-submitted'`. The request is wrong, so fix the call. A response that arrived but contradicts the generated metadata has `kind: 'mapping'` and `outcome: 'succeeded'`: a field of the wrong type, a missing selected field, a lookup that points outside the generated targets. The service did answer, repeating the request returns the same body, so regenerate your client or decode the result yourself. See [schema drift](schema-drift.md) for the choices. Throttling and transport failures are different again: the SDK has already retried a read up to three times inside a two-minute budget, honoring `Retry-After`, so what reaches you has outlasted that policy.

<!-- snippet: examples/reads/reading-data.ts#failure-recovery -->
```ts
import { isDataverseError } from 'dataverse-weave';
export type ReadRecovery =
  | { readonly action: 'fix-the-call' } // rejected before anything was sent: a programming or configuration error
  | { readonly action: 'regenerate-or-decode' } // the service answered, but not what the generated metadata promised
  | { readonly action: 'wait-then-read-again'; readonly afterMs?: number } // safe for a read; the SDK already retried within its policy
  | { readonly action: 'rethrow' };
export function recoveryFor(error: unknown): ReadRecovery {
  if (!isDataverseError(error)) return { action: 'rethrow' };
  const { kind, outcome, retryAfterMs } = error.details;
  if (kind === 'query' && outcome === 'not-submitted') return { action: 'fix-the-call' };
  if (kind === 'mapping' && outcome === 'succeeded') return { action: 'regenerate-or-decode' };
  if (kind === 'throttled' || kind === 'transport') return retryAfterMs === undefined ? { action: 'wait-then-read-again' } : { action: 'wait-then-read-again', afterMs: retryAfterMs };
  return { action: 'rethrow' };
}
export async function readNameOrReport(client: DataverseClient<Schema>) {
  try {
    const row = await client.entity(Account).get(guid<'account'>('00000000-0000-0000-0000-000000000001'), (q) => q.select('name', 'revenue'));
    return { ok: true as const, name: row?.name ?? null };
  } catch (error) {
    return { ok: false as const, recovery: recoveryFor(error) };
  }
}
```

Because a read has no side effects, repeating one whose outcome is unknown is safe. That is not true of writes: a write whose outcome is `unknown` may have happened, and catching the error and sending it again can do the work twice. The [errors](errors.md) and [retry](retry.md) guides explain the difference, and [cancellation](cancellation.md) covers `signal` and `timeoutMs`.

## Platform references

Microsoft Learn describes the underlying requests: [query data using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/overview), [select columns](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/select-columns), [retrieve a table row](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/retrieve-entity-using-web-api) and [conditional operations](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api).
