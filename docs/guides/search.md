# Relevance Search

`client.search` talks to Dataverse search, which finds records across tables by text, ranks them by relevance, and can return facets and type-ahead suggestions. It is not a filter. Use it when a person types words and expects the best matches, and use [`query`](query-dsl.md) when you know exactly which rows you want.

Search is a separate engine and loads on first use, so it does not weigh on a client that only reads with `query`. Unlike the OData builder, it needs the search service to be provisioned in the environment.

## What to use, and why

Use `client.search.query` for ranked results across one or more tables, `suggest` for typed-ahead suggestions, and `autocomplete` for a completion of what has been typed. `client.search.status()` reports whether search is provisioned in the environment.

Name the tables you search. When you do, each hit is typed for its table: narrowing `hit.entity` narrows `hit.id` and `hit.values` to that table's selected columns. A hit's values are the columns you listed in `selectColumns`, as `T | null` like any other row, and a hit carries a relevance `score`.

## A search

Give `text`, the tables with their columns, an optional per-table `filter`, and `top`. `count: true` asks for a total.

<!-- snippet: examples/reads/search.ts#search-query -->
```ts
import { type DataverseClient } from 'dataverse-weave';
import { Account, AccountState, Contact, type Schema } from '../../dataverse.generated/index.js';
export async function findExample(client: DataverseClient<Schema>) {
  const page = await client.search.query({
    text: 'example',
    count: true,
    top: 20,
    entities: [
      { entity: Account, selectColumns: ['name', 'revenue'], searchColumns: ['name'], filter: (f) => f.eq('statecode', AccountState.Active) },
      { entity: Contact, selectColumns: ['fullname', 'emailaddress1'] },
    ],
  });
  return page.items.map((hit) => {
    // Hits are discriminated by entity: narrowing hit.entity narrows id and values to that scope.
    if (hit.entity === 'account') return { kind: 'account' as const, id: hit.id, name: hit.values.name ?? null, score: hit.score };
    return { kind: 'contact' as const, id: hit.id, name: hit.values.fullname ?? null, score: hit.score };
  });
}
```

The filter inside an entity scope is the same typed filter builder as in [filters](filters.md), bound to that table.

## Paging results

Search pages are not OData pages. The SDK moves a skip and top window, and `next()` returns the next window or `undefined` when there is none. Use `page.count` as you would any [count](paging.md): check its `certainty` instead of assuming it is exact.

<!-- snippet: examples/reads/search.ts#search-page -->
```ts
export async function searchEverything(client: DataverseClient<Schema>) {
  let page = await client.search.query({ text: 'example', count: true, top: 50, entities: [{ entity: Account, selectColumns: ['name'] }] });
  const ids: string[] = [];
  for (;;) {
    ids.push(...page.items.map((hit) => hit.id));
    const next = await page.next(); // search paging is its own skip/top window, not an OData next link
    if (next === undefined) return { ids, total: page.count };
    page = next;
  }
}
```

## Facets, suggestions and completion

Facets summarize results by a field. Pass a generated field reference, such as `Account.Fields.industryCode`, with a count and a sort. To facet a lookup, pass its generated many-to-one relationship descriptor instead (`{ field: Account.Relationships.primarycontact, count: 5 }`): the SDK sends the form Microsoft documents for lookup facets, `account:primarycontactid,count:5`, and the relationship's table must be one of the searched tables. A lookup facet takes `count` and `sort` only. Suggestions and completions are for the search box itself.

<!-- snippet: examples/reads/search.ts#search-facets -->
```ts
export async function industryFacet(client: DataverseClient<Schema>) {
  const page = await client.search.query({
    text: '*',
    entities: [{ entity: Account, selectColumns: ['name'] }],
    facets: [{ field: Account.Fields.industrycode, count: 5, sort: '-count' }],
    top: 1,
  });
  return page.facets;
}
```

<!-- snippet: examples/reads/search.ts#search-suggest -->
```ts
export async function typeahead(client: DataverseClient<Schema>, typed: string) {
  const suggestions = await client.search.suggest({ text: typed, entities: [{ entity: Account, selectColumns: ['name'] }], top: 5 });
  const completion = await client.search.autocomplete({ text: typed, entities: [{ entity: Account }] });
  return { suggestions: suggestions.items.map((item) => item.text), completion: completion.text };
}
```

## Searching without naming tables

If you name no tables, Dataverse decides where to look. The SDK then cannot promise that hits belong to your generated registry, so `hit.id` is an unscoped identifier and `hit.values` is unknown data, which you must check before using. That is the honest type, not a missing feature.

<!-- snippet: examples/reads/search.ts#search-dynamic -->
```ts
export async function searchWithoutScopes(client: DataverseClient<Schema>) {
  const page = await client.search.query({ text: 'example' });
  // No entities named: results are not promised to belong to the generated registry, so id is unscoped and values are unknown.
  return page.items.map((hit) => ({ entity: hit.entity, id: hit.id, name: typeof hit.values.name === 'string' ? hit.values.name : null }));
}
```

## Failure and recovery

Search has failure modes that ordinary reads do not. It requires the service to be provisioned, and it does not support running as another user. Calling it on a client created with `withCaller(...)` is rejected as a configuration error (`CALLER_CONTEXT_UNSUPPORTED`) before anything is sent. The recovery is to use a client without caller context for search.

Every Search method answers with the envelope Microsoft documents, `{ "response": "<escaped JSON>" }`; the SDK decodes the escaped text exactly (large numbers keep their digits) and reads column values from each hit's `Attributes`. A payload whose `Error` member is set is the service reporting a failure inside a 200 answer: it is raised as `SEARCH_SERVICE_ERROR` (`kind: 'http'`, `outcome: 'failed'`, `odataCode` only when the service's code is a safe token) and the service's message is never copied. A payload that is not valid JSON, not an object, or has no result list is `SEARCH_RESPONSE_INVALID` (`kind: 'mapping'`, `outcome: 'succeeded'`). `status()` reports the provisioning, lockbox and customer-managed-key states, the per-table index state (`entities`, each with `objectTypeCode`, `primaryNameField`, `entityStatus`, `indexedFields` and both sync timestamps) and the many-to-many synchronization records (`manyToManySyncStatus`, below).

`manyToManySyncStatus` carries every record of Microsoft's documented `manytomanyrelationshipsyncstatus` list (`relationshipName`, `relationshipMetadataId`, `searchEntity`, `relatedEntity`, `searchEntityIdAttribute`, `relatedEntityIdAttribute`, `intersectEntity`, `searchEntityObjectTypeCode` and `lastSyncedVersion`), each member present only when the service returned it. An empty list stays an empty array; when the service omits the list (for example before search is provisioned) the member is absent, not empty. A list that is not a list, a record that is not an object, text longer than 200 characters, a `relationshipMetadataId` that is not a GUID, or an object type code that is not an exact integer is `SEARCH_RESPONSE_INVALID`.

<!-- snippet: examples/reads/search.ts#sync-status -->
```ts
export async function pendingSyncs(client: DataverseClient<Schema>): Promise<string[]> {
  const status = await client.search.status();
  // Absent when search is not provisioned; an empty array when it is provisioned and no relationship is indexed.
  return (status.manyToManySyncStatus ?? []).map((sync) => `${sync.relationshipName ?? 'unnamed'}: ${sync.searchEntity ?? '?'} <-> ${sync.relatedEntity ?? '?'} synced to ${sync.lastSyncedVersion ?? 'never'}`);
}
```

When the service refuses a request, the error is `kind: 'http'` with `outcome: 'failed'` and the status. Search reads change nothing, so asking again is safe. Before blaming the query, ask the environment whether search is provisioned with `status()`.

<!-- snippet: examples/reads/search.ts#failure-recovery -->
```ts
import { isDataverseError } from 'dataverse-weave';
export async function searchOrExplain(client: DataverseClient<Schema>, text: string): Promise<string> {
  try {
    const page = await client.search.query({ text, count: true, entities: [{ entity: Account, selectColumns: ['name'] }] });
    const count = page.count.certainty === 'exact' ? String(page.count.value) : 'unknown';
    return `${page.items.length} hits of ${count}`;
  } catch (error) {
    if (isDataverseError(error, 'configuration') && error.details.code === 'CALLER_CONTEXT_UNSUPPORTED') {
      return 'Search does not support withCaller(): use a client without caller context for search.';
    }
    if (isDataverseError(error, 'http') && error.details.outcome === 'failed') {
      // The service refused the request. Ask the environment whether Search is provisioned before blaming the query.
      const status = await client.search.status();
      return `Search request rejected (status ${error.details.status ?? 'unknown'}); provision state: ${status.provisionState ?? 'unreported'}`;
    }
    throw error;
  }
}
```

A count from search carries the same certainty field as other counts, and a total is not always exact. See [paging and counts](paging.md).

## What is not confirmed

Search is a Microsoft service whose behavior outside the documented cases has not been checked against a real organization in this release. The request shapes follow Microsoft's documentation, and the examples here run against scripted responses, not a live environment. Treat unusual cases, such as very large offsets, unusual field types and facets on unusual columns, as unverified until you have tried them against your own environment. The [public API contract](../project/public-api.md) owns what is promised.

## Platform references

Microsoft Learn describes the service and its prerequisites: [search for Dataverse records](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/relevance-search).
