// #region imports
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isDataverseError, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
// #endregion imports

// #region file-upload-bytes
export async function attachBytes(client: DataverseClient<Schema>, accountId: Guid<'account'>, bytes: Uint8Array) {
  const attachment = client.entity(Account).record(accountId).file('newAttachment');
  const receipt = await attachment.upload({ name: 'contract.pdf', contentType: 'application/pdf', data: bytes });
  return { name: receipt.name, sizeBytes: receipt.sizeBytes };
}
// #endregion file-upload-bytes

// #region file-upload-stream
export async function attachFromDisk(client: DataverseClient<Schema>, accountId: Guid<'account'>, path: string) {
  const attachment = client.entity(Account).record(accountId).file('newAttachment');
  // A Node readable stream is an async iterable of Uint8Array chunks, so it is accepted as is.
  return attachment.upload({ name: 'contract.pdf', contentType: 'application/pdf', data: createReadStream(path) });
}
// #endregion file-upload-stream

// #region file-info
export async function describeAttachment(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const info = await client.entity(Account).record(accountId).file('newAttachment').getInfo();
  if (info === null) return 'no file';
  // Only what the platform reported is present; an unknown size is absent, never zero.
  return `${info.name ?? '(unnamed)'} ${info.sizeBytes ?? 'unknown'} bytes`;
}
// #endregion file-info

// #region file-download
export async function saveAttachment(client: DataverseClient<Schema>, accountId: Guid<'account'>, target: string) {
  const attachment = client.entity(Account).record(accountId).file('newAttachment');
  // The default ceiling is the client's response limit (16 MiB unless you changed it): raise it per call.
  const download = await attachment.download({ maxResponseBytes: 256 * 1024 * 1024 });
  await pipeline(Readable.from(download.chunks), createWriteStream(target));
  return download.info.sizeBytes;
}
// #endregion file-download

// #region image-operations
export async function thumbnailAndFull(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const logo = client.entity(Account).record(accountId).image('newLogo');
  const info = await logo.getInfo();
  const thumbnail = await logo.download({ size: 'thumbnail' });
  // size: 'full' is requested only when you ask; the platform's answer is authoritative.
  const full = await logo.download({ size: 'full' });
  return { info, thumbnailType: thumbnail.info.contentType, fullType: full.info.contentType };
}
// #endregion image-operations

// #region image-upload-delete
export async function replaceLogo(client: DataverseClient<Schema>, accountId: Guid<'account'>, png: Uint8Array) {
  const logo = client.entity(Account).record(accountId).image('newLogo');
  await logo.upload({ name: 'logo.png', contentType: 'image/png', data: png });
  const removed = await logo.delete();
  return removed.kind; // 'deleted'
}
// #endregion image-upload-delete

// #region upload-recovery
export async function uploadWithRecovery(client: DataverseClient<Schema>, accountId: Guid<'account'>, bytes: Uint8Array) {
  const attachment = client.entity(Account).record(accountId).file('newAttachment');
  try {
    await attachment.upload({ name: 'contract.pdf', contentType: 'application/pdf', data: bytes });
    return 'uploaded' as const;
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    if (error.details.outcome === 'unknown') {
      // The upload started and the answer was lost. The SDK does not delete anything: the column may hold the
      // new file, the previous file, or nothing. Compare what is stored with what you meant to store.
      const info = await attachment.getInfo();
      return info !== null && info.sizeBytes === bytes.byteLength ? ('probably-stored' as const) : ('not-confirmed' as const);
    }
    throw error; // not-submitted (bad input) and failed (rejected) both mean the column was not changed by this call
  }
}
// #endregion upload-recovery

// #region download-limits
export async function readAllWithinLimit(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const attachment = client.entity(Account).record(accountId).file('newAttachment');
  const chunks: Uint8Array[] = [];
  try {
    const download = await attachment.download({ maxResponseBytes: 1024 * 1024 });
    for await (const chunk of download.chunks) chunks.push(chunk);
    return chunks;
  } catch (error) {
    // RESPONSE_LIMIT_EXCEEDED, BINARY_DOWNLOAD_TRUNCATED and BINARY_DOWNLOAD_OVERRUN can all surface while iterating.
    if (isDataverseError(error) && error.details.feature === 'file') return { stopped: error.details.code };
    throw error;
  }
}
// #endregion download-limits
