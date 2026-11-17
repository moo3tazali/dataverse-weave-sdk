// #region imports
import { isDataverseError, requireEtag, type DataverseClient, type Etag, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
// #endregion imports

// #region existence-guard
export async function renameIfExists(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  try {
    // No ifMatch: the SDK sends If-Match: *, so this PATCH can never create a missing row.
    await client.entity(Account).update(accountId, { name: 'Revised' });
    return 'updated' as const;
  } catch (error) {
    if (isDataverseError(error, 'http') && error.details.status === 404) return 'gone' as const;
    throw error;
  }
}
// #endregion existence-guard

// #region etag-update
export async function renameIfUnchanged(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const accounts = client.entity(Account);
  const row = await accounts.get(accountId, (q) => q.select('name'));
  if (row === null) return 'missing' as const;
  // requireEtag(row) throws a TypeError before any request when the row carries no ETag.
  await accounts.update(accountId, { name: 'Revised' }, { ifMatch: requireEtag(row) });
  return 'updated' as const;
}
// #endregion etag-update

// #region conflict-recovery
export async function renameWithReload(client: DataverseClient<Schema>, accountId: Guid<'account'>, desired: string) {
  const accounts = client.entity(Account);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await accounts.get(accountId, (q) => q.select('name'));
    if (row === null) return { state: 'missing' } as const;
    if (row.name === desired) return { state: 'already-current' } as const;
    try {
      await accounts.update(accountId, { name: desired }, { ifMatch: requireEtag(row) });
      return { state: 'updated' } as const;
    } catch (error) {
      // 412: someone changed the row after you read it. The SDK never retries this;
      // your code reloads and decides again (merge, overwrite, or ask a person).
      if (isDataverseError(error, 'concurrency')) continue;
      throw error;
    }
  }
  return { state: 'contended' } as const;
}
// #endregion conflict-recovery

// #region guarded-delete
export async function deleteIfUnchanged(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const accounts = client.entity(Account);
  const row = await accounts.get(accountId);
  if (row === null) return 'missing' as const;
  await accounts.delete(accountId, { ifMatch: requireEtag(row) });
  return 'deleted' as const;
}
// #endregion guarded-delete

// #region conditional-read
export async function reloadIfChanged(client: DataverseClient<Schema>, accountId: Guid<'account'>, known: Etag) {
  // A conditional read needs formatted: false and no expansions; otherwise the SDK refuses it before sending.
  const result = await client.entity(Account).get(accountId, { ifNoneMatch: known, formatted: false });
  switch (result.kind) {
    case 'found':
      return result.row;
    case 'not-modified':
      return null; // your copy is current
    case 'not-found':
      return undefined;
  }
}
// #endregion conditional-read
