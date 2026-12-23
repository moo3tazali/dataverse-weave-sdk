// #region imports
import { getDuplicateKind, isDataverseError, money, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
// #endregion imports

// #region create-basic
export async function createAccount(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const receipt = await accounts.create({
    newExternalref: 'SYN-001',
    name: 'Example Account',
    revenue: money('1250.25'),
    numberofemployees: 4,
  });
  // receipt.kind is 'created'; receipt.id is a Guid<'account'>.
  return receipt.id;
}
// #endregion create-basic

// #region create-return
export async function createAndProject(client: DataverseClient<Schema>) {
  const row = await client.entity(Account).create(
    { newExternalref: 'SYN-002', name: 'Example Account' },
    { return: (q) => q.select('name', 'revenue') },
  );
  // Exactly the projection you selected: id, name, revenue and $meta.
  return { id: row.id, name: row.name, revenue: row.revenue };
}
// #endregion create-return

// #region create-with-id
export async function createWithKnownId(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  // Generate the id once, for example guid<'account'>(crypto.randomUUID()), and store it before the first attempt.
  const accounts = client.entity(Account);
  try {
    const receipt = await accounts.create({ newExternalref: 'SYN-004', name: 'Example Account' }, { id: accountId });
    return { state: 'created' as const, id: receipt.id }; // the id you sent; anything else would have been an error
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    // Either no answer arrived, or a record with this id exists already. Both are settled by reading that one record.
    if (error.details.outcome !== 'unknown' && getDuplicateKind(error) !== 'record') throw error;
    const existing = await accounts.get(accountId, (q) => q.select('name', 'newExternalref'));
    return existing === null ? { state: 'absent' as const } : { state: 'present' as const, row: existing };
  }
}
// #endregion create-with-id

// #region update-basic
export async function reviseAccount(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const receipt = await client.entity(Account).update(accountId, {
    name: 'Revised',
    numberofemployees: 12,
  });
  return receipt.status;
}
// #endregion update-basic

// #region patch-semantics
export async function clearAndOmit(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  await client.entity(Account).update(accountId, {
    name: 'Revised', // sent
    description: null, // clears the column: allowed only for clearable fields
    numberofemployees: undefined, // omitted: the stored value is left alone
  });
}
// #endregion patch-semantics

// #region delete-basic
export async function removeAccount(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const receipt = await client.entity(Account).delete(accountId);
  return receipt.kind; // 'deleted'
}
// #endregion delete-basic

// #region failure-outcomes
export async function createWithRecovery(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  try {
    const receipt = await accounts.create({ newExternalref: 'SYN-003', name: 'Example Account' });
    return { state: 'created' as const, id: receipt.id };
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    switch (error.details.outcome) {
      case 'not-submitted': // validation or abort before the request left: nothing was written
      case 'failed': // Dataverse rejected the request: nothing was written
        throw error;
      case 'succeeded': // the write happened, but the response could not be mapped
        return { state: 'created-unmapped' as const, code: error.details.code };
      case 'unknown': {
        // The request may or may not have committed. Look before you write again.
        const key = accounts.byKey({ newExternalref: 'SYN-003' });
        const existing = await accounts.get(key, (q) => q.select('name'));
        return existing === null ? { state: 'absent' as const } : { state: 'present' as const, id: existing.id };
      }
    }
  }
}
// #endregion failure-outcomes
