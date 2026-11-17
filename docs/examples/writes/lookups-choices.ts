// #region imports
import { choiceNumber, choiceValue, isDataverseError, ref, type DataverseClient, type Guid } from 'dataverse-weave';
import {
  Account, AccountIndustry, AccountIndustryDomain, AccountNewTags, AccountState, Contact, NewSharedcategory,
  type Schema,
} from '../../dataverse.generated/index.js';
// #endregion imports

// #region lookup-write
export async function assignLookups(
  client: DataverseClient<Schema>,
  accountId: Guid<'account'>,
  contactId: Guid<'contact'>,
  userId: Guid<'systemuser'>,
) {
  await client.entity(Account).update(accountId, {
    primarycontactid: contactId, // one possible target: the Guid of the target
    ownerid: ref('systemuser', userId), // several possible targets: ref(target, id)
    parentcustomerid: ref(Contact, contactId), // customer: an account or a contact
  });
}
// #endregion lookup-write

// #region lookup-clear
export async function clearPrimaryContact(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  // Only an ordinary single-target lookup that the schema marks as clearable accepts null.
  await client.entity(Account).update(accountId, { primarycontactid: null });
}
// #endregion lookup-clear

// #region lookup-read
export async function readLookups(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const row = await client.entity(Account).get(accountId, (q) => q.select('primarycontactid', 'ownerid'));
  if (row === null) return undefined;
  const contact = row.primarycontactid; // { kind: 'resolved', entity: 'contact', id } | null
  const owner = row.ownerid; // resolved, unresolved or null
  return {
    contactId: contact?.id,
    ownerEntity: owner !== null && owner.kind === 'resolved' ? owner.entity : undefined,
  };
}
// #endregion lookup-read

// #region choice-write
export async function writeChoices(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  await client.entity(Account).update(accountId, {
    industrycode: AccountIndustry.Accounting, // local choice
    newCategory: NewSharedcategory.Alpha, // global choice shared by several tables
    newTags: [AccountNewTags.Red, AccountNewTags.Blue], // multi-select: a non-empty array
    statecode: AccountState.Active,
  });
}
// #endregion choice-write

// #region choice-read
export async function describeIndustry(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const row = await client.entity(Account).get(accountId, (q) => q.select('industrycode'));
  const value = row?.industrycode ?? null;
  if (value === null) return 'not set';
  // A known value is a branded number. A value added after code generation arrives as an UnknownChoice.
  return typeof value === 'number' ? `known ${choiceNumber(value)}` : `unknown ${choiceNumber(value)}`;
}
// #endregion choice-read

// #region choice-copy
export async function copyIndustry(client: DataverseClient<Schema>, fromId: Guid<'account'>, toId: Guid<'account'>) {
  const source = await client.entity(Account).get(fromId, (q) => q.select('industrycode'));
  const value = source?.industrycode;
  if (value === undefined || value === null) return;
  // An unknown read value is never accepted as a write value; opting in is explicit and still server-validated.
  const write = typeof value === 'number' ? value : choiceValue(AccountIndustryDomain, value.value, { allowUnknown: true });
  try {
    await client.entity(Account).update(toId, { industrycode: write });
  } catch (error) {
    if (isDataverseError(error, 'http') && error.details.outcome === 'failed') return 'rejected-by-server';
    throw error;
  }
}
// #endregion choice-copy
