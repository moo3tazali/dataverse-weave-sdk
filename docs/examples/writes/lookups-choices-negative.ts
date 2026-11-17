import { ref, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, AccountIndustry, AccountState, type Schema } from '../../dataverse.generated/index.js';

// #region lookup-choice-rejected
export function lookupChoiceRejected(
  client: DataverseClient<Schema>,
  accountId: Guid<'account'>,
  contactId: Guid<'contact'>,
  userId: Guid<'systemuser'>,
) {
  const accounts = client.entity(Account);
  // @ts-expect-error a polymorphic lookup needs ref(target, id); a bare Guid is ambiguous.
  void accounts.update(accountId, { ownerid: userId });
  // @ts-expect-error primarycontactid targets contact only; a Guid<'systemuser'> is a different brand.
  void accounts.update(accountId, { primarycontactid: userId });
  // @ts-expect-error ownerid is not clearable: an owner cannot be null.
  void accounts.update(accountId, { ownerid: null });
  // @ts-expect-error AccountState belongs to another choice domain, even though 0 and 1 are valid industry numbers.
  void accounts.update(accountId, { industrycode: AccountState.Active });
  // @ts-expect-error a plain number is not a choice value; use the generated constants.
  void accounts.update(accountId, { industrycode: 1 });
  void [ref, contactId, AccountIndustry];
}
// #endregion lookup-choice-rejected
