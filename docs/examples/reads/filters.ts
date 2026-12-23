// #region where-basic
import { dateOnly, guid, instant, money, type DataverseClient } from 'dataverse-weave';
import { Account, AccountIndustry, AccountNewTags, AccountState, type Schema } from '../../dataverse.generated/index.js';
export async function activeAccountsInIndustry(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) =>
    q.select('name', 'industrycode').where((f) =>
      f.and(
        f.eq('statecode', AccountState.Active),
        f.eq('industrycode', AccountIndustry.Accounting),
        f.or(f.contains('name', 'Example'), f.startsWith('accountnumber', 'EX-')),
        f.not(f.isNull('revenue')),
      )));
}
// #endregion where-basic

// #region where-typed-values
export async function typedOperands(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) =>
    q.select('name').where((f) =>
      f.and(
        f.between('revenue', money('1000.00'), money('9000.50')), // exact decimal text, not a number
        f.gt('newFoundeddate', dateOnly('2020-01-01')), // a DateOnly column takes dateOnly()
        f.lt('createdon', instant('2026-10-01T00:00:00Z')), // a UserLocal column takes instant()
        f.eq('primarycontactid', guid<'contact'>('00000000-0000-0000-0000-000000000002')), // a lookup compares by identifier
        f.in('statecode', [AccountState.Active, AccountState.Inactive]), // lists must be non-empty
      )));
}
// #endregion where-typed-values

// #region where-columns-and-collections
export async function relatedConditions(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) =>
    q.select('name').where((f) =>
      f.and(
        f.gt('revenue', f.column('creditlimit')), // compares two columns of the same row
        f.any('contact_customer_accounts', (c) => c.contains('fullname', 'Example')), // some related contact matches
      )));
}
// #endregion where-columns-and-collections

// #region where-collection-membership
export async function accountsByContactAddress(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) =>
    q.select('name').where((f) =>
      f.or(
        f.any('contact_customer_accounts', (c) => c.in('emailaddress1', ['a@example.test', 'b@example.test'])),
        f.any('contact_customer_accounts', (c) =>
          // notIn also matches a contact without an address, so exclude those explicitly.
          c.and(c.isNotNull('emailaddress1'), c.notIn('emailaddress1', ['c@example.test', 'd@example.test']))),
      )));
}
// #endregion where-collection-membership

// #region where-dataverse-functions
import { DataverseQueryFunctions } from 'dataverse-weave/query';
export async function recentlyCreated(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) =>
    q.select('name').where((f) =>
      f.dataverse(DataverseQueryFunctions.LastXDays, { field: 'createdon', value: 7 })));
}
// #endregion where-dataverse-functions

// #region where-multichoice
export async function taggedAccounts(client: DataverseClient<Schema>) {
  // A multi-select choice has no eq/ne/in: Dataverse exposes it through dedicated query functions.
  return client.entity(Account).query((q) =>
    q.select('name', 'newTags').where((f) =>
      f.dataverse(DataverseQueryFunctions.ContainValues, { field: 'newTags', value: [AccountNewTags.Red, AccountNewTags.Blue] })));
}
// #endregion where-multichoice

// #region where-alias
export async function aboveThreshold(client: DataverseClient<Schema>) {
  return client.entity(Account).query((q) => {
    const minimum = q.parameterAlias('@minimum', money('50000')); // sent as a typed query parameter, not spliced into the filter
    return q.select('name', 'revenue').where((f) => f.ge('revenue', minimum));
  });
}
// #endregion where-alias

// #region where-rejected-by-types
export function rejectedByTheCompiler(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  // @ts-expect-error Money is exact text: a JavaScript number is not a valid operand.
  void accounts.query((q) => q.where((f) => f.eq('revenue', 1250.25)));
  // @ts-expect-error A choice from another domain is not a valid operand for industrycode.
  void accounts.query((q) => q.where((f) => f.eq('industrycode', AccountState.Active)));
  // @ts-expect-error contains() applies to text columns only.
  void accounts.query((q) => q.where((f) => f.contains('revenue', '1')));
  // @ts-expect-error A column that is not part of the entity is not a field key.
  void accounts.query((q) => q.where((f) => f.eq('nonexistent', 'x')));
}
// #endregion where-rejected-by-types

// #region failure-recovery
import { isDataverseError } from 'dataverse-weave';
export function filterNeverLeftTheProcess(error: unknown): boolean {
  // kind "query" with outcome "not-submitted": the SDK rejected the filter before sending anything. Fix or partition it; do not retry it unchanged.
  return isDataverseError(error, 'query') && error.details.outcome === 'not-submitted';
}
export async function accountsByExternalRefs(client: DataverseClient<Schema>, refs: readonly string[]) {
  const names: (string | null)[] = [];
  // One IN list per request (a list holds at most 2,000 values). The SDK never splits a filter for you because that would change counts, ordering and top.
  for (let start = 0; start < refs.length; start += 200) {
    const [first, ...rest] = refs.slice(start, start + 200);
    if (first === undefined) break; // an empty IN list is rejected; it must never become "no filter" or "match nothing"
    const rows = client.entity(Account).iterate((q) =>
      q.select('name').where((f) => f.in('newExternalref', [first, ...rest])), { maxItems: 1_000 });
    for await (const row of rows) names.push(row.name);
  }
  return names;
}
// #endregion failure-recovery
