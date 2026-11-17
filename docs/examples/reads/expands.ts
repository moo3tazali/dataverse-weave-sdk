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
import type { ExpandedCollection, Page } from 'dataverse-weave';
export async function allRelatedItems<Item>(related: ExpandedCollection<Item>): Promise<readonly Item[]> {
  if (related.paging.kind === 'none') return related.items; // no link: the SDK cannot claim more exists, and cannot claim it does not
  if (related.paging.kind === 'continuation') {
    // The service proved a true continuation (nested expansion, page size, skip token): the pages are the NEXT rows, so they extend related.items.
    const rest: Item[] = [...related.items];
    for (let page = await related.paging.next(); page !== undefined; page = await related.paging.next()) rest.push(...page.items);
    return rest;
  }
  // The service returned a link to the related collection. Restarting it is a fresh query, not a continuation of the root page,
  // and it repeats the rows already held, so the restarted pages replace related.items instead of extending it.
  const items: Item[] = [];
  let page: Page<Item> | undefined = await related.paging.restart();
  while (page !== undefined) {
    items.push(...page.items);
    page = await page.next();
  }
  return items;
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
