import type { DataverseClient } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';

// #region key-payload-rejected
export function keyPayloadRejected(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  // @ts-expect-error a key member that addresses the record cannot also be in the payload, even with an equal value.
  void accounts.upsert(key, { newExternalref: 'SYN-001', name: 'Example' });
  // @ts-expect-error the same rule applies to update by key.
  void accounts.update(key, { newExternalref: 'SYN-002' });
  // @ts-expect-error a partial key is not an address: byKey needs every member of one generated key.
  void accounts.byKey({ name: 'Example Account' });
}
// #endregion key-payload-rejected
