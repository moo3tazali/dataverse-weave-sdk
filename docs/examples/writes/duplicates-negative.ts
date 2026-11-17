import type { DataverseClient, Guid } from 'dataverse-weave';
import { Account, Contact, type Schema } from '../../dataverse.generated/index.js';

// #region unsupported-families
export function unsupportedFamilies(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  // @ts-expect-error update by alternate key does not accept duplicateDetection.
  void accounts.update(key, { name: 'Revised' }, { duplicateDetection: 'prevent' });
  // @ts-expect-error no upsert mode accepts duplicateDetection.
  void accounts.upsert(key, { name: 'Revised' }, { duplicateDetection: 'prevent' });
  // @ts-expect-error delete does not accept duplicateDetection.
  void accounts.delete(accountId, { duplicateDetection: 'prevent' });
  // @ts-expect-error the only value is 'prevent'; omit the option to keep the platform default.
  void client.entity(Contact).create({ lastname: 'Example' }, { duplicateDetection: 'allow' });
}
// #endregion unsupported-families
