// #region imports
import { decimalCompare, isDataverseError, money } from 'dataverse-weave';
import { defineQuery } from 'dataverse-weave/query';
import { createBatch } from 'dataverse-weave/batch';
import { Account, createClient, schema } from '../../dataverse.generated/index.js';
// #endregion imports

// #region numbers-only
// Importing only the exact-value helpers pulls in no client, no query engine and no transport.
export function isOverLimit(amount: string, limit: string): boolean {
  return decimalCompare(money(amount), money(limit)) === 1;
}
// #endregion numbers-only

// #region query-definition
// A reusable query built from the /query subpath compiles without creating a client.
export const activeAccountNames = defineQuery(schema, Account, (q) => q.select('name').orderBy('name').pageSize(50));
// #endregion query-definition

// #region lazy-engines
export async function firstUseLoadsTheEngine() {
  // Creating the client does not load Search, SQL, views, files, operations, FetchXML or email.
  const client = createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' } });
  // Each engine is a separate chunk that the first call imports. Applications that never call client.search never download it.
  return client.search.query({ text: 'example', entities: [{ entity: Account }] });
}
// #endregion lazy-engines

// #region opt-in-batch
export async function batchIsAnOptInImport() {
  const client = createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' } });
  // The MIME writer and parser live behind dataverse-weave/batch and are not reachable from the root entry at all.
  return createBatch(client).atomic((tx) => {
    tx.create(Account, { newExternalref: 'SYN-300', name: 'Example Account' });
  });
}
// #endregion opt-in-batch

// #region chunk-load-failure
export async function searchOrOfferReload(client: ReturnType<typeof createClient>): Promise<'results' | 'reload-the-page'> {
  try {
    await client.search.query({ text: 'example', entities: [{ entity: Account }] });
    return 'results';
  } catch (error) {
    // A lazy engine that could not be downloaded (a dropped connection, or a deployment that replaced the chunk) fails before anything is sent.
    if (isDataverseError(error, 'configuration') && error.details.code === 'MODULE_LOAD_FAILED') return 'reload-the-page';
    throw error;
  }
}
// #endregion chunk-load-failure
