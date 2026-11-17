import { ref, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';

// #region relationship-rejected
export function relationshipRejected(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  const account = client.entity(Account).record(accountId);
  const single = account.relationship(Account.Relationships.primarycontactid);
  const collection = account.relationship(Account.Relationships.contact_customer_accounts);
  // @ts-expect-error a single-valued relationship has no associate; use set.
  void single.associate(ref('contact', contactId));
  // @ts-expect-error a collection relationship has no set; use associate.
  void collection.set(ref('contact', contactId));
  // @ts-expect-error the target must be a contact reference, not an account reference.
  void collection.associate(ref(Account, accountId));
  // @ts-expect-error a customer relationship is polymorphic, and polymorphic lookups cannot be cleared with null.
  void account.relationship(Account.Relationships.parentcustomerid_contact).set(null);
}
// #endregion relationship-rejected
