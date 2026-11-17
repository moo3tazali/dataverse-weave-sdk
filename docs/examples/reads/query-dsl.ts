// #region query-basic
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
// #endregion query-basic

// #region query-execution
export async function topCustomersWithLimits(client: DataverseClient<Schema>, signal: AbortSignal) {
  return client.entity(Account).query(
    (q) => q.select('name').orderBy('name').top(10),
    { signal, timeoutMs: 5_000, maxResponseBytes: 1_000_000, formatted: false, retry: 'never' },
  );
}
// #endregion query-execution

// #region define-query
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
// #endregion define-query

// #region builder-misuse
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
// #endregion builder-misuse
