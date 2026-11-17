import { type DataverseClient, type Etag, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';

// #region etag-rejected
export function etagRejected(client: DataverseClient<Schema>, accountId: Guid<'account'>, etag: Etag) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  // @ts-expect-error a plain string is not an Etag; take it from a row with requireEtag.
  void accounts.update(accountId, { name: 'Revised' }, { ifMatch: 'W/"1"' });
  // @ts-expect-error create has no version to check, so it takes no ifMatch.
  void accounts.create({ newExternalref: 'SYN-005' }, { ifMatch: etag });
  // @ts-expect-error upsert owns its conditions through mode; use update(key, patch, { ifMatch }) for a version check.
  void accounts.upsert(key, { name: 'Revised' }, { ifMatch: etag });
}
// #endregion etag-rejected
