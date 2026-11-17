import { guid, instant, money, type Guid } from 'dataverse-weave';
import {
  Account,
  AccountIndustry,
  AccountState,
  Contact,
  createClient,
  schema,
  type AccountCreate,
  type AccountRow,
  type AccountUpdate,
} from '../../dataverse.generated/index.js';

type AppClient = ReturnType<typeof createClient>;

// #region generated-registry
/** The registry is plain, frozen data you can inspect in a test or a startup log. */
export function describeRegistry() {
  return {
    entities: Object.keys(schema.entities), // ['account', 'contact']
    operations: Object.keys(schema.operations),
    fingerprint: schema.fingerprint, // changes whenever regenerated output changes
    abi: schema.abi,
  };
}
// #endregion generated-registry

// #region generated-descriptor
export function describeAccount() {
  return {
    logicalName: Account.header.logicalName, // 'account'
    entitySet: Account.header.entitySetName, // 'accounts'
    fieldNames: Object.keys(Account.fields),
    relationshipNames: Object.keys(Account.Relationships),
    alternateKeys: Object.keys(Account.Keys), // ['new_externalref_key']
  };
}
// #endregion generated-descriptor

// #region generated-dtos
export const draftAccount: AccountCreate = {
  newExternalref: 'EXT-2001', // required on create, so the type demands it
  name: 'Example Account',
  revenue: money('99.50'),
  industrycode: AccountIndustry.Accounting,
};
export const accountPatch: AccountUpdate = { name: 'Renamed', statecode: AccountState.Inactive };
export function label(row: Pick<AccountRow, 'id' | 'name'>): string {
  return `${row.name ?? '(unnamed)'} [${row.id}]`;
}
// #endregion generated-dtos

// #region generated-entry-points
export async function twoWaysToTheSameHandle(client: AppClient) {
  const byDescriptor = client.entity(Account); // normal path: no logical-name strings to repeat
  const byName = client.entity('account'); // registered logical name, for runtime selection
  const accountId: Guid<'account'> = guid(Account, '00000000-0000-0000-0000-000000000001');
  const contactId: Guid<'contact'> = guid(Contact, '00000000-0000-0000-0000-000000000002');
  return { byDescriptor, byName, accountId, contactId };
}
// #endregion generated-entry-points

// #region generated-negative
export function rejectedAtCompileTime(client: AppClient) {
  const accounts = client.entity(Account);
  const contactId = guid(Contact, '00000000-0000-0000-0000-000000000002');
  return [
    // @ts-expect-error 'nope' is not a field of account, so the projection is rejected
    accounts.query((q) => q.select('nope')),
    // @ts-expect-error revenue is exact decimal text; a JavaScript number is rejected
    accounts.create({ newExternalref: 'EXT-2002', revenue: 1250.25 }),
    // @ts-expect-error createdon is read-only, so it cannot be written
    accounts.update(guid(Account, '00000000-0000-0000-0000-000000000001'), { createdon: instant('2026-01-01T00:00:00Z') }),
    // @ts-expect-error a contact id is not an account id
    accounts.update(contactId, { name: 'Wrong table' }),
  ];
}
// #endregion generated-negative
