// #region imports
import { isDataverseError, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
// #endregion imports

// #region read-stored-rollup
export async function storedRollup(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const row = await client.entity(Account).get(accountId, (q) => q.select('newRollup'));
  // The value Dataverse last stored: it can be stale until the next scheduled or requested calculation.
  return row?.newRollup ?? null;
}
// #endregion read-stored-rollup

// #region calculate-rollup
export async function recalculate(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const result = await client.entity(Account).record(accountId).calculateRollup('newRollup');
  // { id, field: 'newRollup', value }: the value is typed like the column, and null when there is none.
  return result.value;
}
// #endregion calculate-rollup

// #region rollup-recovery
export async function recalculateOrExplain(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  try {
    const result = await client.entity(Account).record(accountId).calculateRollup('newRollup', { timeoutMs: 60_000 });
    return { state: 'calculated' as const, value: result.value };
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    if (error.details.kind === 'mapping') {
      // The calculation request succeeded, but the response did not contain the field or the record you asked for.
      // A missing field is an error, not a null: never treat it as "no value".
      return { state: 'unmapped' as const, code: error.details.code };
    }
    if (error.details.outcome === 'unknown') return { state: 'unknown' as const }; // read the stored value instead
    throw error;
  }
}
// #endregion rollup-recovery
