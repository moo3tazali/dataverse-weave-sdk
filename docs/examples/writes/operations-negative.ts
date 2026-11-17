import { ref, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, Contact, type Schema } from '../../dataverse.generated/index.js';

// #region operations-rejected
export function operationsRejected(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  // @ts-expect-error Target is required by the custom API.
  void client.operations.newExampleCustomApi({ Mode: 'Fast' });
  // @ts-expect-error Slow is not a member of the example_mode enum.
  void client.operations.newExampleCustomApi({ Target: 'x', Mode: 'Slow' });
  // @ts-expect-error a bound operation takes the record it is bound to first.
  void client.operations.exampleBoundAction({ Reason: 'x' });
  // @ts-expect-error this operation is bound to account, so a contact reference is rejected.
  void client.operations.exampleBoundAction(ref(Contact, contactId), {});
  void accountId;
}
// #endregion operations-rejected
