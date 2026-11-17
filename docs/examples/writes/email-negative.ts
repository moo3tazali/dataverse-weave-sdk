import { ref, type DataverseClient, type Guid } from 'dataverse-weave';
import { Contact, type Schema } from '../../dataverse.generated/index.js';

// #region email-rejected
export function emailRejected(client: DataverseClient<Schema>, userId: Guid<'systemuser'>, contactId: Guid<'contact'>) {
  void client.activities.email.create({
    subject: 'Welcome',
    body: 'Hello',
    // @ts-expect-error a contact cannot be the sender; the sender is a user or a queue.
    from: [ref(Contact, contactId)],
    // @ts-expect-error a party is a reference such as ref(Contact, id), never a bare Guid or an address.
    to: [contactId],
  });
  void userId;
}
// #endregion email-rejected
