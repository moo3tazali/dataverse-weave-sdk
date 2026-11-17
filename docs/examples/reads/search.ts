// #region search-query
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
// #endregion search-query

// #region search-page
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
// #endregion search-page

// #region search-facets
export async function industryFacet(client: DataverseClient<Schema>) {
  const page = await client.search.query({
    text: '*',
    entities: [{ entity: Account, selectColumns: ['name'] }],
    facets: [{ field: Account.Fields.industrycode, count: 5, sort: '-count' }],
    top: 1,
  });
  return page.facets;
}
// #endregion search-facets

// #region search-suggest
export async function typeahead(client: DataverseClient<Schema>, typed: string) {
  const suggestions = await client.search.suggest({ text: typed, entities: [{ entity: Account, selectColumns: ['name'] }], top: 5 });
  const completion = await client.search.autocomplete({ text: typed, entities: [{ entity: Account }] });
  return { suggestions: suggestions.items.map((item) => item.text), completion: completion.text };
}
// #endregion search-suggest

// #region search-dynamic
export async function searchWithoutScopes(client: DataverseClient<Schema>) {
  const page = await client.search.query({ text: 'example' });
  // No entities named: results are not promised to belong to the generated registry, so id is unscoped and values are unknown.
  return page.items.map((hit) => ({ entity: hit.entity, id: hit.id, name: typeof hit.values.name === 'string' ? hit.values.name : null }));
}
// #endregion search-dynamic

// #region failure-recovery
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
// #endregion failure-recovery

// #region sync-status
export async function pendingSyncs(client: DataverseClient<Schema>): Promise<string[]> {
  const status = await client.search.status();
  // Absent when search is not provisioned; an empty array when it is provisioned and no relationship is indexed.
  return (status.manyToManySyncStatus ?? []).map((sync) => `${sync.relationshipName ?? 'unnamed'}: ${sync.searchEntity ?? '?'} <-> ${sync.relatedEntity ?? '?'} synced to ${sync.lastSyncedVersion ?? 'never'}`);
}
// #endregion sync-status
