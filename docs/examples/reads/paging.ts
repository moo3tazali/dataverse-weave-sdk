// #region page-loop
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
// #endregion page-loop

// #region iterate-bounded
export async function namesUpTo(client: DataverseClient<Schema>, signal: AbortSignal): Promise<readonly (string | null)[]> {
  const names: (string | null)[] = [];
  const rows = client.entity(Account).iterate((q) => q.select('name').pageSize(1_000), { maxItems: 5_000, maxPages: 10, signal });
  for await (const row of rows) names.push(row.name); // pages are fetched lazily, one at a time, with no prefetch
  return names;
}
// #endregion iterate-bounded

// #region count-result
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
// #endregion count-result

// #region failure-recovery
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
// #endregion failure-recovery
