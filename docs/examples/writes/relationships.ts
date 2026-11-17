// #region imports
import { isDataverseError, ref, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
// #endregion imports

// #region single-valued
export async function primaryContact(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  const account = client.entity(Account).record(accountId);
  // The generated descriptor names the navigation property and the target table.
  const relationship = account.relationship(Account.Relationships.primarycontactid);
  const set = await relationship.set(ref('contact', contactId));
  const current = await relationship.get((q) => q.select('fullname'));
  const cleared = await relationship.set(null);
  return { set: set.kind, current: current?.fullname ?? null, cleared: cleared.kind };
}
// #endregion single-valued

// #region collection
export async function accountContacts(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  const account = client.entity(Account).record(accountId);
  const contacts = account.relationship(Account.Relationships.contact_customer_accounts);
  await contacts.associate(ref('contact', contactId));
  const page = await contacts.query((q) => q.select('fullname').pageSize(10));
  await contacts.disassociate(ref('contact', contactId));
  return page.items.length;
}
// #endregion collection

// #region many-to-many
export async function linkContact(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  // A navigation key works too; the handle's methods follow the relationship's cardinality.
  const link = client.entity(Account).record(accountId).relationship('new_account_contact');
  const receipt = await link.associate(ref('contact', contactId));
  return receipt.target?.id;
}
// #endregion many-to-many

// #region relationship-recovery
export async function moveContact(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  const contacts = client.entity(Account).record(accountId).relationship(Account.Relationships.contact_customer_accounts);
  try {
    await contacts.associate(ref('contact', contactId));
    return 'associated' as const;
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    if (error.details.outcome === 'unknown') {
      // The link may exist. Read the collection before deciding; associating again is not automatic.
      const page = await contacts.query((q) => q.select('fullname').pageSize(50));
      const present = page.items.some((item) => item.id === contactId);
      return present ? ('associated' as const) : page.hasNext ? ('undetermined' as const) : ('absent' as const);
    }
    throw error;
  }
}
// #endregion relationship-recovery
