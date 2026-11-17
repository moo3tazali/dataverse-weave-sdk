// #region imports
import type { DataverseClient, Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../../dataverse.generated/index.js';
// #endregion imports

// #region upload-browser-file
export async function uploadSelectedFile(client: DataverseClient<Schema>, accountId: Guid<'account'>, file: File) {
  const attachment = client.entity(Account).record(accountId).file('newAttachment');
  // file.stream() is read in blocks; the whole file is never buffered by the SDK.
  return attachment.upload({
    name: file.name,
    ...(file.type === '' ? {} : { contentType: file.type }), // an empty type is rejected, so leave it out
    data: file.stream(),
  });
}
// #endregion upload-browser-file
