import type { DataverseClient, Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';

// #region rollup-rejected
export function rollupRejected(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const account = client.entity(Account);
  // @ts-expect-error name is an ordinary column, not a rollup column.
  void account.record(accountId).calculateRollup('name');
  // @ts-expect-error a rollup column is calculated by Dataverse; it is not writable.
  void account.update(accountId, { newRollup: 5 });
}
// #endregion rollup-rejected
