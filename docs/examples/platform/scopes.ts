// #region scope-client
import { Account, createClient } from '../../dataverse.generated/scopes/accounts/index.js';

const client = createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' } });

export async function largestAccounts() {
  const page = await client.entity(Account).query((q) =>
    q.select('name', 'revenue').expand('primarycontactid', (c) => c.select('fullname'), { as: 'contact' })
      .orderBy('revenue', { direction: 'desc' }).top(10));
  return page.items.map((row) => ({ name: row.name, contact: row.contact?.fullname ?? null }));
}
// #endregion scope-client

// #region scope-lookup
import { guid } from 'dataverse-weave';
export async function setPrimaryContact(accountId: string, contactId: string) {
  // contact is only a lookup target in this scope, so there is no Contact descriptor: name the table in the type argument.
  await client.entity(Account).update(guid(Account, accountId), { primarycontactid: guid<'contact'>(contactId) });
}
// #endregion scope-lookup

// #region scope-rejected
export function whatTheScopeLeavesOut() {
  // @ts-expect-error the column is not in the scope
  void client.entity(Account).query((q) => q.select('creditlimit'));
  // @ts-expect-error the scope was generated with "engines": []
  void client.search;
}
// #endregion scope-rejected

// #region core-client
import { createCoreClient, fetchXmlEngine, searchEngine } from 'dataverse-weave';
import { schema } from '../../dataverse.generated/index.js';

export const searchClient = createCoreClient({
  url: 'https://example.crm.dynamics.com',
  auth: { kind: 'session' },
  schema,
  engines: [searchEngine, fetchXmlEngine],
});
// #endregion core-client
