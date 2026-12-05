import { isDataverseError, money, type CountResult } from 'dataverse-weave';
import { Account, AccountState, createClient } from '../../dataverse.generated/server.js';

// #region quickstart-client
export type AppClient = ReturnType<typeof createClient>;
/** Reads DATAVERSE_CONNECTION from the Node.js environment when called; keep one singleton client per process. */
export function connect(): AppClient {
  return createClient();
}
// #endregion quickstart-client

// #region quickstart-read
export async function listActiveAccounts(client: AppClient) {
  const accounts = client.entity(Account);
  const page = await accounts.query((q) =>
    q
      .select('name', 'revenue')
      .where((f) => f.eq('statecode', AccountState.Active))
      .orderBy('name')
      .pageSize(25),
  );
  for (const row of page.items) {
    // revenue is exact decimal text or null, never a lossy number
    console.log(row.id, row.name, row.revenue);
  }
  return page.hasNext ? await page.next() : undefined;
}
// #endregion quickstart-read

// #region quickstart-write
export async function createAndRename(client: AppClient) {
  const accounts = client.entity(Account);
  const created = await accounts.create({
    newExternalref: 'EXT-1001', // This example's generated schema requires this custom field.
    name: 'Example Account',
    revenue: money('1250.25'),
  });
  const updated = await accounts.update(created.id, { name: 'Example Account (renamed)' });
  return { createdId: created.id, updateStatus: updated.status };
}
// #endregion quickstart-write

// #region quickstart-count
export function describeCount(count: CountResult): string {
  switch (count.certainty) {
    case 'exact':
      return `exactly ${count.value}`;
    case 'capped':
      return `at least ${count.value} (the platform stops counting at ${count.limit})`;
    case 'unknown':
      return `unknown (${count.reason})`;
  }
}
// #endregion quickstart-count

// #region quickstart-failure
export type CreateOutcome = 'created' | 'found-after-unknown-outcome' | 'still-unknown' | 'not-created';
export async function createAccountOnce(client: AppClient, externalRef: string, name: string): Promise<CreateOutcome> {
  const accounts = client.entity(Account);
  try {
    await accounts.create({ newExternalref: externalRef, name });
    return 'created';
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    switch (error.details.outcome) {
      case 'succeeded': return 'created';
      case 'not-submitted':
      case 'failed': return 'not-created';
      case 'unknown':
        try {
          const existing = await accounts.get(accounts.byKey({ newExternalref: externalRef }), (q) => q.select('name'));
          return existing === null ? 'still-unknown' : 'found-after-unknown-outcome';
        } catch {
          return 'still-unknown';
        }
    }
  }
}
// #endregion quickstart-failure
