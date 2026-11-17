// #region offline-imports
import { guid, isDataverseError } from 'dataverse-weave';
import { createMobileOffline, type XrmContext } from 'dataverse-weave/xrm';
import { Account, type Schema } from '../../../dataverse.generated/index.js';
// #endregion offline-imports

// #region offline-crud
export async function renameOffline(xrm: XrmContext<Schema>): Promise<string | undefined> {
  const offline = createMobileOffline(xrm); // explicit selection; xrm.client is unchanged
  if (!offline.isAvailable(Account)) return undefined; // the table is not in the user's mobile offline profile
  const created = await offline.create(Account, { name: 'Example' }); // { entityType: 'account', id: Guid<'account'> }
  await offline.update(Account, created.id, { name: 'Renamed' });
  const row = await offline.retrieve(Account, created.id, '?$select=name');
  return typeof row.name === 'string' ? row.name : undefined; // rows are unknown: check before use
}
// #endregion offline-crud

// #region offline-query
export async function firstPageOffline(xrm: XrmContext<Schema>): Promise<number> {
  const offline = createMobileOffline(xrm);
  const page = await offline.retrieveMultiple(Account, '?$select=name', 10); // 10 rows per page
  // Continue with the query part of the host's own nextLink, unchanged, and the same page size.
  if (page.nextLink !== undefined) await offline.retrieveMultiple(Account, page.nextLink.slice(page.nextLink.indexOf('?')), 10);
  return page.entities.length;
}
// #endregion offline-query

// #region offline-failure
export async function deleteOffline(xrm: XrmContext<Schema>): Promise<'deleted' | 'unknown'> {
  const offline = createMobileOffline(xrm);
  try {
    await offline.delete(Account, guid(Account, '00000000-0000-0000-0000-000000000003'));
    return 'deleted';
  } catch (error) {
    // The write is never retried. A rejected write has outcome 'unknown': the offline store may or may not hold the change.
    if (isDataverseError(error) && error.details.outcome === 'unknown') return 'unknown';
    throw error;
  }
}
// #endregion offline-failure
