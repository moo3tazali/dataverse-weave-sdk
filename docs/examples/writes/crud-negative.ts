import { instant, money, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';

// #region rejected-writes
export function rejectedWrites(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const accounts = client.entity(Account);
  // @ts-expect-error createdon is read-only: it is not a writable key.
  void accounts.create({ newExternalref: 'SYN-004', createdon: instant('2026-10-03T06:30:00Z') });
  // @ts-expect-error nmae is not a field of Account.
  void accounts.update(accountId, { nmae: 'typo' });
  // @ts-expect-error revenue is Money: it takes money('...'), never a JavaScript number.
  void accounts.update(accountId, { revenue: 1250.25 });
  // @ts-expect-error newExternalref is required on create.
  void accounts.create({ name: 'No external reference' });
  // @ts-expect-error newExternalref is required, so it is not clearable.
  void accounts.update(accountId, { newExternalref: null });
  void money;
}
// #endregion rejected-writes
