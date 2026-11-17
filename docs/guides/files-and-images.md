# Files and images

Use a record handle to work with a File or Image column: `client.entity(Account).record(accountId).file('new_attachment')` and `.image('new_logo')`. Each handle offers `getInfo`, `download`, `upload` and `delete`. The column names are checked against your generated schema, so `file('name')` for an ordinary text column does not compile.

File and Image columns are not ordinary scalar fields. They cannot be written in a `create` or `update` payload (the runtime rejects that with `PAYLOAD_FIELD_BINARY`), and they do not appear in a row. The SDK handles Dataverse's chunked transfer protocol for you: uploads go in 4 MiB blocks and downloads arrive in ranged requests, and neither direction needs the whole file in memory.

## Where the bytes come from and go to

The SDK's declarations do not mention `Buffer`, Node streams, `Blob` or DOM streams. An upload's `data` is a `BinarySource`: a `Uint8Array`, an `AsyncIterable<Uint8Array>`, or anything with a web-stream style `getReader()`. A Node readable stream is an async iterable, and a browser `file.stream()` has `getReader()`, so both work as they are. A download returns `{ info, chunks }`, where `chunks` is an `AsyncIterable<Uint8Array>` that you consume at your own pace. The pull-based design gives you backpressure, and stopping early cancels the transfer.

<!-- snippet: examples/writes/files.ts#imports -->
```ts
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isDataverseError, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
```

## Upload

<!-- snippet: examples/writes/files.ts#file-upload-bytes -->
```ts
export async function attachBytes(client: DataverseClient<Schema>, accountId: Guid<'account'>, bytes: Uint8Array) {
  const attachment = client.entity(Account).record(accountId).file('newAttachment');
  const receipt = await attachment.upload({ name: 'contract.pdf', contentType: 'application/pdf', data: bytes });
  return { name: receipt.name, sizeBytes: receipt.sizeBytes };
}
```

<!-- snippet: examples/writes/files.ts#file-upload-stream -->
```ts
export async function attachFromDisk(client: DataverseClient<Schema>, accountId: Guid<'account'>, path: string) {
  const attachment = client.entity(Account).record(accountId).file('newAttachment');
  // A Node readable stream is an async iterable of Uint8Array chunks, so it is accepted as is.
  return attachment.upload({ name: 'contract.pdf', contentType: 'application/pdf', data: createReadStream(path) });
}
```

In a browser, pass the stream of a `File` (this example is compiled with the DOM library):

<!-- snippet: examples/writes/dom/files-browser.ts#upload-browser-file -->
```ts
export async function uploadSelectedFile(client: DataverseClient<Schema>, accountId: Guid<'account'>, file: File) {
  const attachment = client.entity(Account).record(accountId).file('newAttachment');
  // file.stream() is read in blocks; the whole file is never buffered by the SDK.
  return attachment.upload({
    name: file.name,
    ...(file.type === '' ? {} : { contentType: file.type }), // an empty type is rejected, so leave it out
    data: file.stream(),
  });
}
```

An upload needs a name of 1 to 255 characters without path separators, control characters or surrounding whitespace, optionally a plain `type/subtype` content type (an empty string is rejected, so leave it out), and at least one byte. The result is an `UploadReceipt` that contains only what the commit response returned: `fileId`, `name`, `sizeBytes` and `contentType` appear when the platform supplied them. A size the platform reports must equal the number of bytes you sent, or the call fails with `BINARY_SIZE_MISMATCH`.

The column's own maximum size is a platform setting; Dataverse enforces it and the SDK reports its rejection.

## Read metadata

<!-- snippet: examples/writes/files.ts#file-info -->
```ts
export async function describeAttachment(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const info = await client.entity(Account).record(accountId).file('newAttachment').getInfo();
  if (info === null) return 'no file';
  // Only what the platform reported is present; an unknown size is absent, never zero.
  return `${info.name ?? '(unnamed)'} ${info.sizeBytes ?? 'unknown'} bytes`;
}
```

`getInfo` returns `null` when Dataverse reports no such content (error `0x80040217`; Dataverse uses that code for a missing record too, so `null` does not prove which). Values the platform did not state are absent; an unknown size is never reported as zero.

## Download

<!-- snippet: examples/writes/files.ts#file-download -->
```ts
export async function saveAttachment(client: DataverseClient<Schema>, accountId: Guid<'account'>, target: string) {
  const attachment = client.entity(Account).record(accountId).file('newAttachment');
  // The default ceiling is the client's response limit (16 MiB unless you changed it): raise it per call.
  const download = await attachment.download({ maxResponseBytes: 256 * 1024 * 1024 });
  await pipeline(Readable.from(download.chunks), createWriteStream(target));
  return download.info.sizeBytes;
}
```

Downloads are bounded. Without `maxResponseBytes` the limit is the client's response limit, which is 16 MiB unless you changed `limits.maxResponseBytes` on the client, so a larger file needs an explicit value on the call. `download.info` may be partial, because the platform does not always send a name or a length. Downloads are never retried.

## Images

<!-- snippet: examples/writes/files.ts#image-operations -->
```ts
export async function thumbnailAndFull(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const logo = client.entity(Account).record(accountId).image('newLogo');
  const info = await logo.getInfo();
  const thumbnail = await logo.download({ size: 'thumbnail' });
  // size: 'full' is requested only when you ask; the platform's answer is authoritative.
  const full = await logo.download({ size: 'full' });
  return { info, thumbnailType: thumbnail.info.contentType, fullType: full.info.contentType };
}
```

`size: 'thumbnail'` is the platform default; `size: 'full'` adds the full-size request. Microsoft documents that an image column may store only the thumbnail: the Web API then answers a full-size request with `204 No Content`, and the download-initialization action (which only knows the full-size image) fails with `0x80040217`. The SDK therefore keeps three cases apart:

- **Image `getInfo`.** A stored full-size image is described by the initialization (`size: 'full'`). When it reports nothing, the SDK does not conclude the image is missing: it probes the thumbnail with a one-byte ranged request and, if one exists, describes it (`size: 'thumbnail'`). `null` means neither exists (404 `0x80040217`, `204`, or an empty range). This needs a binary-capable transport (the built-in fetch transports have one); without it you get `BINARY_TRANSPORT_UNAVAILABLE` instead of a wrong `null`.
- **Image `download`.** A `204 No Content` is not an error and not an empty file: the result has `noContent: true` and empty `chunks`, and the SDK does not say why (for `size: 'full'` Microsoft documents it for a column that does not store full-size images; the platform does not say whether a thumbnail exists). A missing record is still an HTTP `404` error, so `204` and `404` are never interchangeable.
- **Generated facts.** When the schema says an image column does not store full-size images (`full: false`), `download({ size: 'full' })` is refused before anything is sent (`IMAGE_FULL_UNAVAILABLE`, `not-submitted`). An unknown or `true` fact is never treated as support: the request is sent and the server's answer is authoritative.

`ImageInfo` carries `width`, `height`, and the capability evidence `primary` and `fullSize` only when the platform or the generated metadata stated them; `fullSize` is never inferred from which route answered (use `size` for that). Microsoft's file-column page does not say what an empty File column answers; a `204` there is reported with the same `noContent` flag and nothing more.

<!-- snippet: examples/writes/files.ts#image-upload-delete -->
```ts
export async function replaceLogo(client: DataverseClient<Schema>, accountId: Guid<'account'>, png: Uint8Array) {
  const logo = client.entity(Account).record(accountId).image('newLogo');
  await logo.upload({ name: 'logo.png', contentType: 'image/png', data: png });
  const removed = await logo.delete();
  return removed.kind; // 'deleted'
}
```

`delete` returns a `BinaryDeleteReceipt` naming the parent record and the column. It is not an entity-delete receipt and it does not delete the record.

## Failure and recovery

Transfers use `signal`, `timeoutMs` and `maxResponseBytes`; they accept no formatting or retry options. Their errors carry `feature: 'file'` or `feature: 'image'`.

An upload source is the caller's resource. A pending read of it is abandoned the moment `signal` aborts (before the first request: `not-submitted`; after it: `unknown`), a signal that is already aborted never starts reading it, a reader-style stream is cancelled directly so a pending `read()` is released, and the SDK waits at most about two seconds for a source to answer its own cleanup before it stops waiting. `timeoutMs` is a deadline for each HTTP request (every range, every block), not for the whole transfer or for a slow source; bound a slow source with your own `signal`.

Every locally opened input is released when the upload leaves, including initialization rejection or an unusable continuation response. Cleanup is local: a reader is cancelled and unlocked, or an iterator is returned. A failed, inaccessible or non-cooperating cleanup cannot replace the original result, and the existing two-second cleanup bound still applies.

An upload has several steps (initialize, send blocks, commit), so the outcome depends on how far it got. Validation problems, a bad source or an aborted signal before the first request are `not-submitted`. Once the upload has started, any ambiguity, including a cancelled signal or a source that fails halfway, is `unknown`, and `details.operation` names the step when it is known (`initialize`, `upload-block` or `commit`). The SDK performs no server-side cleanup: it does not delete a possibly committed or previous file, because it cannot know which one is in the column.

<!-- snippet: examples/writes/files.ts#upload-recovery -->
```ts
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
```

The example compares the stored size with the size it meant to store. That is a heuristic. If the content matters, compare something stronger that you control, such as a checksum kept in your own record.

Downloads fail while you iterate. A response larger than the limit (`RESPONSE_LIMIT_EXCEEDED`), a body shorter than its declared length (`BINARY_DOWNLOAD_TRUNCATED`), one longer than declared (`BINARY_DOWNLOAD_OVERRUN`) or a range that does not continue the file (`BINARY_CONTENT_RANGE_INVALID`) all surface from the iterator, so wrap the loop and not just the `download` call. Do not treat a partially written destination as a complete file.

<!-- snippet: examples/writes/files.ts#download-limits -->
```ts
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
```

A custom text-only transport has no byte-preserving capability; File and Image calls then fail before sending with `BINARY_TRANSPORT_UNAVAILABLE`. Supply a transport with a `binary` capability (see [testing](testing.md)). The SDK rejects redirects on binary requests and does not forward credentials anywhere else; see [security](security.md).

## Verification status

The chunked upload actions, the ranged `$value` downloads and image `?size=full` follow Microsoft's documentation and are verified against synthetic protocol tests. They have not yet been certified against a live Dataverse environment.

## Platform references

- [File columns](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/file-column-data)
- [Image columns](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/image-column-data)
- [Files and images overview](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/files-images-overview)

## Related guides

[Email attachments](activities-and-email.md), [errors](errors.md), [cancellation](cancellation.md), [performance and bundles](performance-and-bundles.md).
