// #region expand-single
import { isDataverseError, type DataverseClient } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
export async function accountsWithPrimaryContact(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).query((q) =>
    q.select('name').expand('primarycontactid', (c) => c.select('fullname', 'emailaddress1'), { as: 'primaryContact' }));
  return page.items.map((row) => ({
    account: row.name,
    // A single-valued expansion is the child row or null: no contact is a normal answer, not a failure.
    contact: row.primaryContact === null ? null : row.primaryContact.fullname,
  }));
}
// #endregion expand-single

// #region expand-collection
export async function accountsWithContacts(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).query((q) =>
    q.select('name').expand(
      'contact_customer_accounts',
      (c) => c.select('fullname').where((f) => f.isNotNull('emailaddress1')).orderBy('fullname'),
      { as: 'contacts' },
    ));
  return page.items.map((row) => ({
    account: row.name,
    contacts: row.contacts.items.map((contact) => contact.fullname),
    completeness: row.contacts.completeness, // never assume items is the whole related set
  }));
}
// #endregion expand-collection

// #region expand-nested
export async function contactsWithTheirParentAccount(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).query((q) =>
    q.select('name').expand(
      'primarycontactid',
      (c) => c.select('fullname').expand('parentcustomerid_account', (a) => a.select('name'), { as: 'parent' }),
      { as: 'primaryContact' },
    ));
  return page.items.map((row) => row.primaryContact?.parent?.name ?? null);
}
// #endregion expand-nested

// #region expand-completeness
export async function everyContactOf(client: DataverseClient<Schema>, signal: AbortSignal) {
  const page = await client.entity(Account).query((q) =>
    q.select('name').expand('contact_customer_accounts', (c) => c.select('fullname').orderBy('fullname'), { as: 'contacts' }));
  const result: { readonly account: string | null; readonly contacts: readonly (string | null)[] }[] = [];
  for (const row of page.items) {
    // One extra read per account, for the whole set. It never returns a part of it: a limit, a failure or an abort rejects.
    const contacts = await row.contacts.readAll({ signal, maxItems: 5_000 });
    result.push({ account: row.name, contacts: contacts.map((contact) => contact.fullname) });
  }
  return result;
}
// #endregion expand-completeness

// #region failure-recovery
export async function nestedManyToMany(client: DataverseClient<Schema>): Promise<string> {
  try {
    await client.entity(Account).query((q) =>
      q.select('name')
        .expand('new_account_contact', (c) => c.select('fullname'))
        .expand('primarycontactid', (c) => c.select('fullname').expand('parentcustomerid_account', (a) => a.select('name'))));
    return 'sent';
  } catch (error) {
    if (isDataverseError(error, 'query') && error.details.outcome === 'not-submitted') {
      // 'EXPAND_NESTED_MANY_TO_MANY', with fieldPath naming the offending expansion. Run the many-to-many read as its own query.
      return `${error.details.code}: ${(error.details.fieldPath ?? []).join('.')}`;
    }
    throw error;
  }
}
export function rejectedByTheCompiler(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  // @ts-expect-error A single-valued expansion accepts select and expand only; it cannot be filtered.
  void accounts.query((q) => q.expand('primarycontactid', (c) => c.where((f) => f.isNull('emailaddress1'))));
  // @ts-expect-error Paging, count and top belong to the root query, not to an expansion.
  void accounts.query((q) => q.expand('contact_customer_accounts', (c) => c.top(5)));
  // @ts-expect-error An unknown relationship is not a navigation key.
  void accounts.query((q) => q.expand('nope', (c) => c));
}
// #endregion failure-recovery
