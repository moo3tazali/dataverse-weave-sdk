// #region imports
import { isDataverseError, type DataverseClient, type Guid } from 'dataverse-weave';
import { Contact, type Schema } from '../../dataverse.generated/index.js';
// #endregion imports

// #region prevent-create
export async function createContact(client: DataverseClient<Schema>) {
  const receipt = await client.entity(Contact).create(
    { firstname: 'Alex', lastname: 'Example', emailaddress1: 'alex@example.test' },
    { duplicateDetection: 'prevent' },
  );
  return receipt.id;
}
// #endregion prevent-create

// #region prevent-update
export async function changeEmail(client: DataverseClient<Schema>, contactId: Guid<'contact'>) {
  await client.entity(Contact).update(
    contactId,
    { emailaddress1: 'alex.new@example.test' },
    { duplicateDetection: 'prevent' },
  );
}
// #endregion prevent-update

// #region duplicate-recovery
export async function createContactOnce(client: DataverseClient<Schema>) {
  try {
    const receipt = await client.entity(Contact).create(
      { firstname: 'Alex', lastname: 'Example', emailaddress1: 'alex@example.test' },
      { duplicateDetection: 'prevent' },
    );
    return { state: 'created' as const, id: receipt.id };
  } catch (error) {
    if (isDataverseError(error, 'http') && error.details.code === 'DUPLICATE_DETECTED') {
      // Dataverse matched an enabled duplicate detection rule and wrote nothing.
      // Show the user the existing record, or choose to create anyway without the option.
      return { state: 'duplicate' as const, odataCode: error.details.odataCode };
    }
    if (isDataverseError(error) && error.details.outcome === 'unknown') {
      // The response was lost. This is not the same as "no duplicate": check before creating again.
      return { state: 'unknown' as const };
    }
    throw error;
  }
}
// #endregion duplicate-recovery
