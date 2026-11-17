import { isDataverseError, money, type CountResult } from 'dataverse-weave';
import { clientCredentialsAuth } from 'dataverse-weave/node';
import { Account, AccountState, createClient } from '../../dataverse.generated/index.js';

// #region quickstart-client
export interface ConnectionSettings {
  readonly url: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
}
export type AppClient = ReturnType<typeof createClient>;
export function connect(settings: ConnectionSettings): AppClient {
  return createClient({
    url: settings.url,
    auth: clientCredentialsAuth({
      tenantId: settings.tenantId,
      clientId: settings.clientId,
      clientSecret: settings.clientSecret,
    }),
  });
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
    newExternalref: 'EXT-1001',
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
    if (error.details.outcome !== 'unknown') {
      // not-submitted or failed: the server holds no new row, so reporting it is safe
      return 'not-created';
    }
    // The request may have been committed. Look the row up by its alternate key instead of retrying the create.
    const existing = await accounts.get(accounts.byKey({ newExternalref: externalRef }), (q) => q.select('name'));
    return existing === null ? 'still-unknown' : 'found-after-unknown-outcome';
  }
}
// #endregion quickstart-failure
