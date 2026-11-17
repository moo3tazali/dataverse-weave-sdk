// #region imports
import { isDataverseError, type DataverseClient } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
// #endregion imports

// #region by-key
export function keyAddresses(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  // The key descriptor fixes the exact member set.
  const withDescriptor = accounts.byKey(Account.Keys.new_externalref_key, { newExternalref: 'SYN-001' });
  // Values only: the members must match exactly one generated key.
  const withValues = accounts.byKey({ newExternalref: 'SYN-001' });
  return { withDescriptor, withValues };
}
// #endregion by-key

// #region key-addressing
export async function keyedReadUpdateDelete(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  const row = await accounts.get(key, (q) => q.select('name'));
  await accounts.update(key, { name: 'Revised' });
  await accounts.delete(key);
  return row;
}
// #endregion key-addressing

// #region upsert-modes
export async function upsertModes(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  // Create or update, whichever the server finds appropriate.
  const either = await accounts.upsert(key, { name: 'Example Upsert' });
  // Only create: fails with a precondition error when the record already exists.
  const createOnly = await accounts.upsert(key, { name: 'Example Upsert', numberofemployees: 2 }, { mode: 'create-only' });
  // Only update: fails when the record does not exist.
  const updateOnly = await accounts.upsert(key, { name: 'Revised' }, { mode: 'update-only' });
  return [either, createOnly, updateOnly];
}
// #endregion upsert-modes

// #region upsert-receipt
export async function upsertAndReport(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  const receipt = await accounts.upsert(key, { name: 'Example Upsert' });
  switch (receipt.operation) {
    case 'created':
      return `created ${receipt.id ?? '(id not reported)'}`;
    case 'updated':
      return 'updated';
    case 'unknown':
      // A 204 does not say which branch ran. Read the record if you need to know.
      return 'saved, branch not reported';
  }
}
// #endregion upsert-receipt

// #region create-once
export async function registerOnce(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  try {
    await accounts.upsert(key, { name: 'Example Account' }, { mode: 'create-only' });
    return 'created' as const;
  } catch (error) {
    // The keyed POST was refused (412): a record with this key already exists.
    if (isDataverseError(error, 'concurrency')) return 'already-exists' as const;
    throw error;
  }
}
// #endregion create-once

// #region key-validation
export function keyOrExplain(client: DataverseClient<Schema>, externalRef: string) {
  try {
    return client.entity(Account).byKey({ newExternalref: externalRef });
  } catch (error) {
    // Raised synchronously, before any request: the value cannot be used in a key.
    if (isDataverseError(error, 'query')) return { rejected: error.details.code, field: error.details.fieldPath };
    throw error;
  }
}
// #endregion key-validation
