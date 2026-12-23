# Expanding related records

`expand` reads related records in the same request. You name a navigation property, say which columns you want from it, and the SDK returns them nested on the row under the alias you chose. This page covers single-valued and collection-valued expansion, nesting, and what the SDK can and cannot say about whether a related collection is complete.

## What to use, and why

Use `expand` when you need a small number of related records alongside each row and one round trip is better than many. It is a convenience for reading, not a join: you get nested objects, not a flattened set, and Dataverse limits how much it will return per relationship.

If you need to filter on a related record rather than read it, use a collection condition in the [filter](filters.md) instead (`f.any(...)`). If you need related rows as the primary result, query that table directly.

Expansion needs the schema to resolve relationships. When you use it inside `defineQuery`, use the three-argument form (`defineQuery(schema, descriptor, build)`). See the [query builder](query-dsl.md).

## Single-valued relationships

A lookup expands to the related row or `null`. The child gets its own `select` and may expand further. Choose a readable alias with `as`, because it becomes a key on the row type.

<!-- snippet: examples/reads/expands.ts#expand-single -->
```ts
import { isDataverseError, type DataverseClient } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
export async function accountsWithPrimaryContact(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).query((q) =>
    q.select('name').expand('primarycontactid', (c) => c.select('fullname', 'emailaddress1'), { as: 'primaryContact' }));
  return page.items.map((row) => ({
    account: row.name,
    // A single-valued expansion is the child row or null: no contact is a normal answer, not a failure.
    contact: row.primaryContact === null ? null : row.primaryContact.fullname,
  }));
}
```

A null expansion is a normal answer: the lookup is empty, or the related row is not visible to the caller. It is not an error.

## Collection-valued relationships

A collection expansion returns an object, not an array: its `items`, a `completeness` flag and a `paging` description. The child query may filter and order the related rows.

<!-- snippet: examples/reads/expands.ts#expand-collection -->
```ts
export async function accountsWithContacts(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).query((q) =>
    q.select('name').expand(
      'contact_customer_accounts',
      (c) => c.select('fullname').where((f) => f.isNotNull('emailaddress1')).orderBy('fullname'),
      { as: 'contacts' },
    ));
  return page.items.map((row) => ({
    account: row.name,
    contacts: row.contacts.items.map((contact) => contact.fullname),
    completeness: row.contacts.completeness, // never assume items is the whole related set
  }));
}
```

Treat `items` as what Dataverse returned, not as the whole set. A collection can be partial; [`readAll()`](#read-every-related-record) reads all of it.

## Nesting

Expansion nests. A related row can expand its own relationships, within the limits Dataverse sets.

<!-- snippet: examples/reads/expands.ts#expand-nested -->
```ts
export async function contactsWithTheirParentAccount(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).query((q) =>
    q.select('name').expand(
      'primarycontactid',
      (c) => c.select('fullname').expand('parentcustomerid_account', (a) => a.select('name'), { as: 'parent' }),
      { as: 'primaryContact' },
    ));
  return page.items.map((row) => row.primaryContact?.parent?.name ?? null);
}
```

## Is the collection complete?

Not necessarily, and the response alone often cannot tell you. `completeness` has three values in the type: `'unverified'`, `'more'` and `'complete'`. `'more'` means the service attached a link to the rest of the related collection, or to all of it. `'unverified'` means no link was returned, and the SDK declines to say the set is whole, because Dataverse does not promise that either. In the shipped runtime, `'complete'` is declared in the type but never produced. Do not write code that waits for it. The public API contract allows `'complete'` only where a response proves it; changing that is a public API contract change.

### Read every related record

When you need the whole set, call `readAll()` on the collection.

<!-- snippet: examples/reads/expands.ts#expand-completeness -->
```ts
export async function everyContactOf(client: DataverseClient<Schema>, signal: AbortSignal) {
  const page = await client.entity(Account).query((q) =>
    q.select('name').expand('contact_customer_accounts', (c) => c.select('fullname').orderBy('fullname'), { as: 'contacts' }));
  const result: { readonly account: string | null; readonly contacts: readonly (string | null)[] }[] = [];
  for (const row of page.items) {
    // One extra read per account, for the whole set. It never returns a part of it: a limit, a failure or an abort rejects.
    const contacts = await row.contacts.readAll({ signal, maxItems: 5_000 });
    result.push({ account: row.name, contacts: contacts.map((contact) => contact.fullname) });
  }
  return result;
}
```

`readAll` runs a new query of that row's relationship, with the same fields, filter, order and nested expansions as the expansion, and follows it to the last page. It ignores `items`, so the answer is right whatever `completeness` says and no row is counted twice.

- **All or nothing.** Reaching `maxItems` or `maxPages` while more rows remain rejects with `ITERATION_LIMIT_EXCEEDED`. A failed page or an abort rejects with that error. You never get a part of the set that looks like all of it. The limits count the rows and pages received, so leave some room above the size you expect.
- **Options.** The options are those of [`iterate`](paging.md): `signal`, `maxPages`, `maxItems`, and per page `timeoutMs`, `maxResponseBytes` and `retry`.
- **Cost.** Every call is at least one request, so call it for the rows that need it. To read the related rows of many parents, it is cheaper to query the related table and filter on its lookup.
- **Timing.** The rows are read when you call it. They can differ from `items` if the data changed in between, and a set that changes during the read has no single snapshot.

### Follow the link yourself

`paging` exposes the link the service returned, for when you want the related rows page by page. Every link is checked before it is kept: it must name exactly the expanded collection of its own parent row on your organization (`accounts(<id>)/<navigation>`), carry only the query options the SDK itself produces plus the service's skip token, and stay on the validated origin; anything else, such as another resource of the same API, another row, a foreign origin or a `sql=` option, fails the read with `CONTINUATION_INVALID` and is never requested. The link itself decides the kind:

- `'continuation'`: the link carries a skip token, so it resumes after `items`. `next()` returns the **next** rows, each further call advances, and it resolves `undefined` at the end. These pages extend `items`.
- `'source'`: the link carries no skip token. It is the filtered collection from the start, so `restart()` repeats the rows you already hold. Use its pages instead of `items`, never in addition to them. This is what Dataverse sends for a single-level expansion of a list, even when a parent has few related rows or none.
- `'none'`: the service returned no link. There is nothing to follow, which is not proof that `items` is everything.

## Failure and recovery

Some expansions are refused before sending, with `kind: 'query'` and `outcome: 'not-submitted'`. A many-to-many expansion cannot be nested with another expansion in the same request, and the error says which one (`EXPAND_NESTED_MANY_TO_MANY`, with the offending path in `fieldPath`). The recovery is to run the many-to-many read as its own query.

<!-- snippet: examples/reads/expands.ts#failure-recovery -->
```ts
export async function nestedManyToMany(client: DataverseClient<Schema>): Promise<string> {
  try {
    await client.entity(Account).query((q) =>
      q.select('name')
        .expand('new_account_contact', (c) => c.select('fullname'))
        .expand('primarycontactid', (c) => c.select('fullname').expand('parentcustomerid_account', (a) => a.select('name'))));
    return 'sent';
  } catch (error) {
    if (isDataverseError(error, 'query') && error.details.outcome === 'not-submitted') {
      // 'EXPAND_NESTED_MANY_TO_MANY', with fieldPath naming the offending expansion. Run the many-to-many read as its own query.
      return `${error.details.code}: ${(error.details.fieldPath ?? []).join('.')}`;
    }
    throw error;
  }
}
export function rejectedByTheCompiler(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  // @ts-expect-error A single-valued expansion accepts select and expand only; it cannot be filtered.
  void accounts.query((q) => q.expand('primarycontactid', (c) => c.where((f) => f.isNull('emailaddress1'))));
  // @ts-expect-error Paging, count and top belong to the root query, not to an expansion.
  void accounts.query((q) => q.expand('contact_customer_accounts', (c) => c.top(5)));
  // @ts-expect-error An unknown relationship is not a navigation key.
  void accounts.query((q) => q.expand('nope', (c) => c));
}
```

The same example shows what the compiler rejects: a filter on a single-valued expansion, paging controls inside an expansion, and a relationship that does not exist. Paging, count and `top` belong to the root query. Inside an expansion, only the options the service supports are offered.

Two kinds of problem look similar but are not. An expansion whose column the service did not return is a mapping error (`kind: 'mapping'`), because the response contradicts the request; see [schema drift](schema-drift.md). A related collection that comes back shorter than expected is not an error at all: if you need all of it, use `readAll()`.

## Lookups that are not expandable

Only a generated relationship can be expanded. A polymorphic lookup that shares one navigation between its targets, the owner (`ownerid`: a `systemuser` or a `team`), is a typed lookup field and not a relationship, so `q.expand('ownerid', ...)` does not compile and is `RELATIONSHIP_UNKNOWN` at run time with nothing sent. Select the field and read the resolved target instead. A multi-table lookup that Dataverse exposes as one navigation per table, such as a customer lookup, is expandable through each of its navigations (`parentcustomerid_account`, `parentcustomerid_contact`). The reasoning is in the [codegen guide](codegen.md).

## Platform references

Microsoft Learn describes how Dataverse joins tables in a query, including its limits on nesting and on related collections: [join tables](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/join-tables).
