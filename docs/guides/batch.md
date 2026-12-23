# Batch and atomic changesets

Use `createBatch(client)` from `dataverse-weave/batch` when several requests must travel in one HTTP call, and `atomic` when several writes must succeed or fail together. Batch is its own subpath so the multipart machinery stays out of the default client; there is no `client.batch`.

<!-- snippet: examples/writes/batch.ts#imports -->
```ts
import { ref, requireEtag, type DataverseClient, type Guid } from 'dataverse-weave';
import { bulkOperations, createBatch, getBatchReport, type BatchReport } from 'dataverse-weave/batch';
import { Account, Contact, type Schema } from '../../dataverse.generated/index.js';
```

A batch is built from the client you pass, including a client derived with `withCaller`. It offers three methods. `atomic(build)` stages one changeset (all-or-nothing) and runs it. `plan(build)` composes ordered top-level requests, reads and explicit changesets without running anything. `execute(plan)` runs a plan.

For an authoritatively correlated failed operation, `getServerErrorDetails(operation.error)` retrieves optional untrusted server evidence. Default report serialization remains safe. A rolled-back sibling does not inherit the failed member’s server message; uncorrelated failures are not attributed to a member. Apply the disclosure policy described in [Errors and outcomes](errors.md#original-dataverse-error-evidence).

## Which tables can be in a changeset

A changeset is all-or-nothing only on **standard** tables. The generated schema records each table's kind from its metadata (`TableType` and the data provider), and the SDK refuses to stage a create, update, delete, associate or disassociate for any other table inside `atomic` or `changeset`, before anything is sent: `TABLE_ATOMIC_UNSUPPORTED` (kind `configuration`, outcome `not-submitted`, feature `batch`). Dataverse documents that a changeset on an elastic table is accepted but not atomic, and virtual tables depend on their provider. A table whose kind the schema does not establish (a hand-written schema, or an older generated one) is not assumed to be standard: regenerate, or declare `header.profile` yourself. Requests outside a changeset have no such requirement.

## An atomic changeset

<!-- snippet: examples/writes/batch.ts#atomic-staged -->
```ts
export async function createAccountWithContact(client: DataverseClient<Schema>) {
  const report = await createBatch(client).atomic((tx) => {
    const account = tx.create(Account, { newExternalref: 'SYN-010', name: 'Example Account' });
    // tx.ref(account) points at the account created earlier in this same changeset.
    tx.create(Contact, { lastname: 'Example', parentcustomerid: tx.ref(account) });
  });
  return report;
}
```

The callback only stages work. It must be synchronous and return nothing (an async callback or a returned handle is rejected with `BATCH_BUILDER_RETURN_INVALID`). `tx.create` returns a handle, not a promise and not a row, and the new GUID does not exist yet. `tx.ref(handle)` is a staged reference: it stands for a record created earlier in this same changeset and is accepted either in a lookup field of a later `create` or `update` or as the target of a later `update` inside that same changeset. It is not a `Guid` and not an `EntityRef`, so it does not fit `ref()`, `delete`, `associate` or any normal client call.

### Updating a record created earlier in the same changeset

Pass `tx.ref(handle)` as the second argument of `tx.update(...)` inside `atomic` or `plan.changeset` to update a record created earlier in the same changeset (for example, creating with a valid initial state/status and transitioning it before the transaction commits):

<!-- snippet: examples/writes/batch.ts#atomic-staged-update -->
```ts
export async function createAndUpdateInChangeset(client: DataverseClient<Schema>) {
  const report = await createBatch(client).atomic((tx) => {
    const account = tx.create(Account, { newExternalref: 'SYN-013', name: 'Example Initial' });
    // Target the newly created record in the same changeset via Content-ID (PATCH $1 with If-Match: *).
    tx.update(Account, tx.ref(account), { name: 'Example Finalized' });
  });
  return report;
}
```

The SDK serializes the follow-up update as `PATCH $N HTTP/1.1` with `If-Match: *` inside the same changeset, preserving single-changeset all-or-nothing atomicity. When the changeset commits, the update receipt's `address` is resolved per execution from the referenced create's validated response identity (never stored on a reusable plan and never fabricated if the create identity is missing or conflicting). Explicit `ifMatch` and `duplicateDetection` options are not supported on staged-reference updates and are rejected at compile time and runtime (`BATCH_OPTION_INVALID`, `DUPLICATE_DETECTION_UNSUPPORTED`).

TypeScript cannot express every rule about staged references, so the runtime enforces them: a reference from another changeset, a top-level staged update, a wrong-entity target, a forward reference, a raw create handle, a forged object, or any use after the callback returned is rejected before sending (`BATCH_REF_FOREIGN`, `BATCH_REF_ENTITY_MISMATCH`, `BATCH_REF_FORWARD`, `BATCH_REF_INVALID`, `BATCH_BUILDER_CLOSED`). Raw strings such as `"$1"` are never accepted as record identifiers (`ADDRESS_INVALID`).

### Linking records created earlier in the same changeset

`associate` and `disassociate` inside `atomic` or `plan.changeset` accept a staged reference (`tx.ref(handle)`) for an earlier create of the same changeset as an endpoint. `associate` accepts one as the parent, as the target, or as both. `disassociate` accepts one only as the parent. Top-level `plan.associate` and `plan.disassociate` take only `ref(entity, id)`.

<!-- snippet: examples/writes/batch.ts#atomic-staged-relationship -->
```ts
export async function createAccountWithLinkedContact(client: DataverseClient<Schema>) {
  const report = await createBatch(client).atomic((tx) => {
    const account = tx.create(Account, { newExternalref: 'SYN-030', name: 'Example Parent' });
    const contact = tx.create(Contact, { lastname: 'Example', emailaddress1: 'example@example.test' });
    // Both endpoints are staged: the link is POST $1/contact_customer_accounts/$ref with @odata.id $2.
    tx.associate(tx.ref(account), Account.Relationships.contact_customer_accounts, tx.ref(contact));
  });
  return report;
}
```

A staged endpoint is sent as a Content-ID reference (`$N`) in the request URL or in the `@odata.id` of the body, so the protocol resolves it to the record that the earlier create of the same changeset produced. `N` and `M` are the Content-IDs of the earlier creates:

| Operation | Parent | Target | Request in the changeset |
| --- | --- | --- | --- |
| `associate` | `tx.ref(handle)` | `ref(entity, id)` | `POST $N/<navigation>/$ref`, with `@odata.id` the absolute URL of the target record |
| `associate` | `ref(entity, id)` | `tx.ref(handle)` | `POST <absolute parent URL>/<navigation>/$ref`, with `@odata.id` `$M` |
| `associate` | `tx.ref(handle)` | `tx.ref(handle)` | `POST $N/<navigation>/$ref`, with `@odata.id` `$M` |
| `disassociate` | `tx.ref(handle)` | `ref(entity, id)` | `DELETE $N/<navigation>(<guid>)/$ref`, with no body |
| `disassociate` | any | `tx.ref(handle)` | rejected: `BATCH_REF_UNSUPPORTED` |

A staged create cannot be the target of `disassociate`. Its reference would have to sit inside a navigation key, and neither the OData protocol nor the Web API documents that form inside a changeset. Do not send it as a raw request either: in a test environment, one undocumented variant returned success and deleted the record instead of removing the link. The call is a compile error, and the runtime rejects it with `BATCH_REF_UNSUPPORTED` before any authentication or request. Other invalid endpoints keep their own codes: a foreign, forged, closed or raw-handle reference, a wrong-entity target (`BATCH_REF_ENTITY_MISMATCH`), and a `"$1"` string (`BATCH_RELATIONSHIP_PARENT_INVALID` or `RELATIONSHIP_TARGET_INVALID`).

The receipt of a relationship operation reports the parent and target Guids. For a staged endpoint, each Guid is taken from the receipt of its create in the same committed changeset, never stored on a reusable plan. If that identity is missing or malformed, the operation reports `succeeded` with `resultStatus: 'unavailable'` and `errorCode: 'MISSING_ENTITY_ID'`. A rolled-back changeset rolls back its associations together with its creates.

To remove a link to a record created in the same changeset, disassociate it after the changeset commits, using the collection relationship handle with the record's Guid (see [relationships](relationships.md)). Relationship operations between records that already exist keep their GUID endpoints and their existing request format.

The four supported forms and the rollback were verified against a live Dataverse test environment on a one-to-many relationship, by reading the committed link back. Many-to-many relationships use the same requests and are covered by synthetic protocol tests only.

A changeset can mix `create`, `update`, `delete`, `associate` and `disassociate` for collection relationships. Each operation takes the options its ordinary counterpart takes: `ifMatch` on update and delete (see [concurrency and ETags](concurrency-etags.md)), `duplicateDetection: 'prevent'` on create and on update by `Guid` (see [duplicate detection](duplicate-detection.md)), and `id` on create to [choose the identifier yourself](writing-data.md#choose-the-identifier-yourself). A create with an `id` can still be the target of `tx.ref`.

<!-- snippet: examples/writes/batch.ts#atomic-mixed -->
```ts
export async function reviseAndLink(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  const accounts = client.entity(Account);
  const row = await accounts.get(accountId, (q) => q.select('name'));
  if (row === null) return undefined;
  return createBatch(client).atomic((tx) => {
    tx.update(Account, accountId, { name: 'Revised' }, { ifMatch: requireEtag(row) });
    tx.associate(ref(Account, accountId), Account.Relationships.contact_customer_accounts, ref(Contact, contactId));
    tx.create(Contact, { lastname: 'Example', emailaddress1: 'example@example.test' }, { duplicateDetection: 'prevent' });
  });
}
```

Alternate-key addresses are not accepted inside a batch; use the `Guid`. Reads (`get`) are top level only because Dataverse does not allow a GET inside a changeset. There is no nested batch or changeset, and V1 does not stage operations (actions and functions); call them with [operations](operations.md) outside the batch.

## Plans: reads, independent requests and changesets

<!-- snippet: examples/writes/batch.ts#plan-execute -->
```ts
export async function readThenWrite(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const batch = createBatch(client);
  const plan = batch.plan((p) => {
    p.get(Account, accountId, (q) => q.select('name')); // reads are top level only
    p.update(Account, accountId, { description: 'Touched by a plan' }); // an independent request
    p.changeset((tx) => {
      // an explicit all-or-nothing section inside the plan
      const first = tx.create(Account, { newExternalref: 'SYN-011', name: 'Example A' });
      tx.update(Account, tx.ref(first), { name: 'Example A Updated' });
      tx.create(Account, { newExternalref: 'SYN-012', name: 'Example B' });
    });
  });
  return batch.execute(plan, { continueOnError: true });
}
```

Top-level requests are processed in order. Without `continueOnError`, a failure stops the remaining top-level requests, which are then reported as `not-executed`. With it, later requests still run. A changeset inside a plan stays all-or-nothing either way.

Limits protect you from accidents: at most 1,000 operations per batch (`BATCH_TOO_MANY_OPERATIONS`), and a bound on the request and response size. A plan that is too big fails before sending. The SDK never splits an atomic changeset into several requests, because that would not be atomic.

## Reading the report

`atomic` and `execute` return a `BatchReport` whenever Dataverse answered in a way the SDK can attribute to individual operations. It has an overall `outcome`, one entry per planned operation in plan order, and the groups (changesets).

<!-- snippet: examples/writes/batch.ts#read-report -->
```ts
export function createdIds(report: BatchReport) {
  const ids: Guid<string>[] = [];
  for (const operation of report.operations) {
    if (operation.outcome !== 'succeeded') continue;
    if (operation.resultStatus === 'unavailable') continue; // it committed, but no receipt could be mapped
    if ('receipt' in operation && operation.receipt.kind === 'created') ids.push(operation.receipt.id);
  }
  return ids;
}
```

Each operation has an `operationId` (its one-based position as a string), a zero-based `index`, an optional `groupId` (`'group-1'`, `'group-2'`, ...) and a `request` describing its kind and entity. Its `outcome` is one of:

- `succeeded`, with either decoded data (a receipt, or a read result) or `resultStatus: 'unavailable'` when the write committed but the SDK could not map a receipt (for example a create whose response names another record than the `id` you gave); that stays a success and is never reclassified as failed.
- `failed`, with sanitized evidence (kind, code, HTTP status and OData code, never a message, URL or body). Pass that `error` to [`getDuplicateKind`](errors.md#a-duplicate-or-a-stale-etag) to tell a duplicate from a stale ETag.
  A gateway answer (502 or 504) or a request timeout (408) to a write is not `failed`: it cannot prove the server did not run the operation, so the operation is `unknown` (a read that gets one is simply `failed`).
- `rolled-back`, for the members of a changeset that failed as a whole: no effects of the group persisted.
- `not-executed`, for operations after a stop or when the whole request provably never ran.
- `unknown`, when nothing proves what happened.

**How a response is matched to your operations.** A part is matched by its echoed Content-ID first. A part without one is matched by position only when the structure proves it: the envelope is complete (as many anonymous parts as operations still unanswered), or, without `continueOnError`, the earlier parts succeeded and the last one is a definite failure (an authoritative stop, so what follows is `not-executed`). Anything else matches nothing by position: a response with fewer anonymous parts than operations, extra parts, a duplicated or unknown Content-ID, or an incomplete changeset leaves the affected operations `unknown` and the call throws a `batch` error (`BATCH_RESPONSE_MISSING`, `BATCH_RESPONSE_EXTRA`, `BATCH_CONTENT_ID_*`, `BATCH_CHANGESET_INCOMPLETE`) that carries the partial report. A receipt is therefore never attached to an operation on a guess; receipts of parts that were proven stay in that report. A gateway answer to a write (`BATCH_PART_OUTCOME_UNKNOWN`) is also `unknown`, and it does not count as a stop: operations after it are `unknown`, not `not-executed`. If the response body of the outer request is lost after a 2xx status, every operation is `unknown` (the outer status is never proof).

The overall `outcome` is `success`, `known-failure` or `unknown`. An outer HTTP 200 is never proof that the inner operations succeeded, and a created record's GUID appears only in the receipt of an operation that committed; a rolled-back group exposes none. Operation ids are unique within one report; they are not server idempotency keys.

## Failure and recovery

There are two failure paths, and both need handling. A report with `outcome: 'known-failure'` is an authoritative answer: Dataverse told you what failed. A thrown `DataverseError` means the answer cannot be trusted: the response was lost, truncated, malformed, or could not be matched to your operations. The best evidence the SDK collected is available through `getBatchReport(error)`, which returns `undefined` for errors that are not batch failures.

<!-- snippet: examples/writes/batch.ts#batch-recovery -->
```ts
export async function createPairWithRecovery(client: DataverseClient<Schema>) {
  const batch = createBatch(client);
  try {
    const report = await batch.atomic((tx) => {
      const account = tx.create(Account, { newExternalref: 'SYN-020', name: 'Example Account' });
      tx.create(Contact, { lastname: 'Example', parentcustomerid: tx.ref(account) });
    });
    if (report.outcome === 'success') return { state: 'committed' as const, ids: createdIds(report) };
    // known-failure: Dataverse answered and the changeset was rolled back as a whole.
    const failed = report.operations.filter((operation) => operation.outcome === 'failed');
    return { state: 'rolled-back' as const, failed: failed.map((operation) => operation.operationId) };
  } catch (error) {
    // Thrown when the answer cannot be trusted: lost response, malformed or uncorrelated multipart reply.
    const evidence = getBatchReport(error);
    if (evidence !== undefined && evidence.outcome === 'unknown') {
      // Do not rerun the changeset. Reconcile with the business keys you chose for these records.
      const unknown = evidence.operations.filter((operation) => operation.outcome === 'unknown');
      return { state: 'unknown' as const, unknown: unknown.map((operation) => operation.operationId) };
    }
    throw error; // no evidence at all: configuration or preflight failures are raised before anything is sent
  }
}
```

A report is an authoritative answer, so you can act on a rolled-back or failed result. An `unknown` result is not: the changeset may have committed. Do not rerun it. Reconcile using the business keys you chose for the records, or the receipts of operations that are known to have succeeded. A batch is never replayed automatically, and no option makes the SDK replay an unknown atomic changeset. Aborting before the request is sent throws an error with outcome `not-submitted`, and the attached report marks every operation `not-executed`; aborting after it was sent leaves the operations `unknown`.

Reports can contain record identifiers and selected read data, so they are for your code to inspect, and `toJSON` and the safe diagnostics never include them. See [errors](errors.md).

Foreign Content-IDs, extra parts or inconsistent request/changeset shapes invalidate positional completeness and stop inference. Anonymous parts then remain `unknown`; they cannot supply success receipts or prove that later writes did not execute. Independently correlated explicit Content-ID outcomes remain available through `getBatchReport`, while the inconsistent envelope's overall outcome is `unknown`. Complete valid anonymous responses and authoritative stops retain their normal semantics. Malformed or truncated MIME cannot establish framing and never invents receipts.

## Impersonation

<!-- snippet: examples/writes/batch.ts#batch-caller -->
```ts
export function batchAsUser(client: DataverseClient<Schema>, systemUserId: Guid<'systemuser'>) {
  // Every embedded request of this batch carries the caller; the outer request carries authentication only.
  return createBatch(client.withCaller({ systemUserId }));
}
```

The caller header is written on every embedded request, never on the outer request, and authentication stays on the outer request only. Mixed callers inside one batch are not possible.

## Bulk methods

`dataverse-weave/batch` exports `bulkOperations`. Pass it in `capabilities` when creating the client, and every entity handle gains `createMany`, `updateMany`, `deleteMany` and `deleteWhere`:

<!-- snippet: examples/writes/batch.ts#bulk -->
```ts
type BulkClient = DataverseClient<Schema, readonly [typeof bulkOperations]>;

export async function bulkWrites(client: BulkClient, accountId: Guid<'account'>) {
  const accounts = client.entity(Account);
  // Atomic (the default): one changeset, so every operation commits or none does. At most 1000 operations per call.
  const created = await accounts.createMany([{ newExternalref: 'SYN-020', name: 'Example Bulk' }]);
  // Best effort: chunks of non-changeset requests. The call must acknowledge that the chunks are not atomic together.
  const updated = await accounts.updateMany([{ id: accountId, patch: { name: 'Revised' } }], {
    mode: 'bestEffort',
    acknowledge: 'chunks-are-not-atomic',
    chunkSize: 50,
  });
  return { created, updated };
}
```

Each call stages its operations through the batch builders and sends them with the batch executor. No native bulk API is called and no OData is built by hand. Without the capability, the root client and its entity handles do not include these methods. `withCaller` keeps the capability, so bulk calls from a derived client carry its caller.

- **Atomic** (the default): all operations are one changeset. Either every operation commits or none does. A call takes at most 1000 operations.
- **Best effort**: the operations are sent in ordered, non-changeset `$batch` requests of `chunkSize` operations (default 100, from 1 to 1000). Each operation succeeds or fails on its own, and the chunks are not atomic together. The call must say so with `acknowledge: 'chunks-are-not-atomic'`.

Every chunk is planned before the first request is sent, so an invalid call (empty, more than 1000 items, an empty or duplicate identifier, an unsupported option) throws before anything is sent. Every call returns a `BulkReport`: the batch report of the operations it sent, plus the `mode`. `report.outcome` keeps `unknown` distinct from failure, as in the batch report.

A best-effort call stops after a chunk whose outcome is `unknown`: the chunks after it are not sent and are reported `not-executed`. An abort is checked before each chunk, so an aborted call sends nothing more. An abort during a chunk leaves that chunk `unknown`.

### `deleteWhere`

`deleteWhere` reads the matching records first (every page, identifier and ETag), then deletes them. The read and the delete are not one transaction, so the set can change in between. The call therefore requires `acknowledge: 'non-atomic-discovery'` and a `maxRecords` limit (1 to 1000). When more records match, the call throws before any delete is sent, and nothing is deleted. Each delete is conditional on the ETag read for its record. Zero matches send no delete and report `success` with `matched: 0`. A filter callback is always required.

<!-- snippet: examples/writes/batch.ts#bulk-delete-where -->
```ts
export function deleteTemporaryAccounts(client: BulkClient) {
  // The filter is read first, then each matched record is deleted under its own ETag. No deleteAll exists.
  return client.entity(Account).deleteWhere((f) => f.eq('name', 'Example Temporary'), {
    acknowledge: 'non-atomic-discovery',
    maxRecords: 100,
  });
}
```

With `mode: 'bestEffort'`, `deleteWhere` also needs `acknowledgeChunks: 'chunks-are-not-atomic'`, because the discovered deletes are sent in ordered, non-atomic chunks of `chunkSize` operations (default 100). Without that acknowledgement the call throws `BULK_OPTION_INVALID` before anything is read or sent.

<!-- snippet: examples/writes/batch.ts#bulk-delete-where-best-effort -->
```ts
export function deleteTemporaryAccountsBestEffort(client: BulkClient) {
  // Best effort also states that the discovered deletes are sent in chunks that are not atomic together.
  return client.entity(Account).deleteWhere((f) => f.eq('name', 'Example Temporary'), {
    mode: 'bestEffort',
    acknowledge: 'non-atomic-discovery',
    acknowledgeChunks: 'chunks-are-not-atomic',
    maxRecords: 100,
    chunkSize: 50,
  });
}
```

### Why bulk methods use `$batch`

Dataverse offers native bulk endpoints for creating, updating and deleting many rows. The SDK does not use them. The bulk methods reuse the batch engine, so each operation gets the same guarantees as an explicit batch: one changeset for the atomic mode, stable Content-IDs, the same report shape, the same caller and header handling, and the same `unknown` semantics. A second execution path would need its own proof for each of these. Atomic changesets are not available for every table type, so a call that needs atomicity should be checked against the tables it targets; best-effort mode is the explicit alternative. Platform behavior for batch requests is described in [Execute batch operations using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api).

For independent changes you do not want batched, call `create`, `update` or `delete` with bounded concurrency in your own code and keep each call's receipt or error. Chunking a large job into several batches gives you one transaction per chunk and a possible partial result overall; never describe it as one transaction.

## Verification status

The `$batch` envelope, changeset responses and Content-ID behavior follow Microsoft's documentation and are verified against synthetic protocol tests. They have not yet been certified against a live Dataverse environment.

## Platform references

- [Execute batch operations using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api)

## Related guides

[Writing data](writing-data.md), [relationships](relationships.md), [errors](errors.md), [retries](retry.md), [performance and bundles](performance-and-bundles.md).
