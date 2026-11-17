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

Treat `items` as what Dataverse returned, not as the whole set. A collection can be partial.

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

`completeness` has three values in the type: `'unverified'`, `'more'` and `'complete'`. `'more'` means the service attached a link to the rest of the related collection. `'unverified'` means no link was returned, and the SDK declines to say the set is whole, because Dataverse does not promise that either. In the shipped runtime, `'complete'` is declared in the type but never produced (the type is `ExpandedCollection`; the mapper only ever returns the other two). Do not write code that waits for it. The public API contract allows `'complete'` and `'continuation'` only where a response proves them; changing that is a public API contract change.

`paging` follows the same pattern. Every related link is checked before it is kept: it must name exactly the expanded collection of its own parent row on your organization (`accounts(<id>)/<navigation>`), carry only the query options the SDK itself produces plus the service's skip token, and stay on the validated origin; anything else, such as another resource of the same API, another row, a foreign origin or a `sql=` option, fails the read with `CONTINUATION_INVALID` and is never requested. The `'source'` kind carries a `restart()` that opens the related collection as a fresh query (Dataverse's link for a single-level expansion is the filtered collection and carries no paging information). The `'continuation'` kind is produced only when the service proved it: the query has a nested expansion, a page size was requested and the link carries a skip token. Its `next()` then returns the **next** rows of the related collection, and each further call advances until it resolves `undefined`. The `'none'` kind means there is nothing to follow.

Restarting a `'source'` is a new query, not a continuation of the root page. It repeats the rows you already hold, so use the restarted pages instead of appending them to `items`. The pages of a `'continuation'` are the opposite: they extend `items`.

<!-- snippet: examples/reads/expands.ts#expand-completeness -->
```ts
import type { ExpandedCollection, Page } from 'dataverse-weave';
export async function allRelatedItems<Item>(related: ExpandedCollection<Item>): Promise<readonly Item[]> {
  if (related.paging.kind === 'none') return related.items; // no link: the SDK cannot claim more exists, and cannot claim it does not
  if (related.paging.kind === 'continuation') {
    // The service proved a true continuation (nested expansion, page size, skip token): the pages are the NEXT rows, so they extend related.items.
    const rest: Item[] = [...related.items];
    for (let page = await related.paging.next(); page !== undefined; page = await related.paging.next()) rest.push(...page.items);
    return rest;
  }
  // The service returned a link to the related collection. Restarting it is a fresh query, not a continuation of the root page,
  // and it repeats the rows already held, so the restarted pages replace related.items instead of extending it.
  const items: Item[] = [];
  let page: Page<Item> | undefined = await related.paging.restart();
  while (page !== undefined) {
    items.push(...page.items);
    page = await page.next();
  }
  return items;
}
```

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

Two kinds of problem look similar but are not. An expansion whose column the service did not return is a mapping error (`kind: 'mapping'`), because the response contradicts the request; see [schema drift](schema-drift.md). A related collection that comes back shorter than expected is not an error at all: check `completeness` and, if there is a link, follow it.

## Lookups that are not expandable

Only a generated relationship can be expanded. A polymorphic lookup that shares one navigation between its targets, the owner (`ownerid`: a `systemuser` or a `team`), is a typed lookup field and not a relationship, so `q.expand('ownerid', ...)` does not compile and is `RELATIONSHIP_UNKNOWN` at run time with nothing sent. Select the field and read the resolved target instead. A multi-table lookup that Dataverse exposes as one navigation per table, such as a customer lookup, is expandable through each of its navigations (`parentcustomerid_account`, `parentcustomerid_contact`). The reasoning is in the [codegen guide](codegen.md).

## Platform references

Microsoft Learn describes how Dataverse joins tables in a query, including its limits on nesting and on related collections: [join tables](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/join-tables).
