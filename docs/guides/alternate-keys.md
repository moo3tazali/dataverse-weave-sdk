# Alternate keys and upsert

Use an alternate key when your data already has a natural identifier, such as an external reference, and you want to read, update, delete or upsert a record by that identifier. The SDK models a key as a generated descriptor under `Keys`, named from the key's SchemaName (see [codegen naming](codegen.md#naming)), and an address built from it with `byKey`. You never write key syntax, quoting or escaping yourself.

Why it matters for writes: an alternate key lets an integration say "make this record look like this" in one request, without reading first and without a race between the read and the write. The SDK deliberately has no read-before-write path, so keys are how you get idempotent, convergent writes.

Alternate keys are defined in Dataverse and emitted into your generated schema by code generation. Only keys whose index is active are generated. A key that was just created in Dataverse and is still building its index will appear after you regenerate once it is active (see [code generation](codegen.md)).

## Build an address

<!-- snippet: examples/writes/keys.ts#imports -->
```ts
import { isDataverseError, type DataverseClient } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
```

<!-- snippet: examples/writes/keys.ts#by-key -->
```ts
export function keyAddresses(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  // The key descriptor fixes the exact member set.
  const withDescriptor = accounts.byKey(Account.Keys.new_externalref_key, { newExternalref: 'SYN-001' });
  // Values only: the members must match exactly one generated key.
  const withValues = accounts.byKey({ newExternalref: 'SYN-001' });
  return { withDescriptor, withValues };
}
```

`byKey` validates once and returns an `AlternateKeyAddress`. Every member of exactly one generated key is required, because a partial key is not an address. Values-only calls must match exactly one generated key; if several keys have exactly those members, pass the descriptor.

The address works anywhere the handle accepts an address:

<!-- snippet: examples/writes/keys.ts#key-addressing -->
```ts
export async function keyedReadUpdateDelete(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  const row = await accounts.get(key, (q) => q.select('name'));
  await accounts.update(key, { name: 'Revised' });
  await accounts.delete(key);
  return row;
}
```

`get` by a key returns `null` when no row matches the key values (Dataverse error `0x80060891`), the same answer a GUID `get` gives for a missing record. A conditional keyed `get` resolves `{ kind: 'not-found' }` in that case. Every other failure still throws: a key that is not defined in Dataverse (`0x80060890`, `0x80060889`), a key whose values match more than one record (`0x8006089D`), a privilege failure, an authentication failure and a validation error. An absent record is never confused with those.

## Upsert modes

`upsert` writes through a key address and lets the server decide whether to create or update. The mode chooses which branch is allowed. It is available on **standard** tables only: on an elastic table a PATCH without `If-Match` replaces the whole record, and the SDK does not promise merge semantics there. For any other table, or one whose kind the schema does not establish, `upsert` fails before sending with `TABLE_UPSERT_UNSUPPORTED`.

<!-- snippet: examples/writes/keys.ts#upsert-modes -->
```ts
export async function upsertModes(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  // Create or update, whichever the server finds appropriate.
  const either = await accounts.upsert(key, { name: 'Example Upsert' });
  // Only create: fails with a precondition error when the record already exists.
  const createOnly = await accounts.upsert(key, { name: 'Example Upsert', numberofemployees: 2 }, { mode: 'create-only' });
  // Only update: fails when the record does not exist.
  const updateOnly = await accounts.upsert(key, { name: 'Revised' }, { mode: 'update-only' });
  return [either, createOnly, updateOnly];
}
```

- `upsert` (the default) sends no condition, so Dataverse creates or updates.
- `create-only` is a POST to the entity set with the payload and the key values in the body. Dataverse enforces the key's uniqueness, so the request fails if the record already exists. It sends no `If-None-Match` header, because a keyed PATCH cannot create.
- `update-only` sends `If-Match: *`, so the request fails if the record does not exist.

None of these reads first. The modes own their conditions, which is why an `ifMatch` ETag is not accepted on `upsert`; for a version-checked update by key use `update(key, patch, { ifMatch })` (see [concurrency and ETags](concurrency-etags.md)). A `create-only` payload may repeat a key member only with the same value: a different or `null` value is refused before anything is sent (`PAYLOAD_KEY_CONFLICT`, a configuration error with outcome `not-submitted`).

### Reading the receipt honestly

An `UpsertReceipt` has `address`, `status`, an optional `id`, an optional `etag` and an `operation`. A key-addressed response need not reveal the record's GUID, so `id` is absent unless the response names it, and the SDK never invents one. The `operation` field is `created` when the response is HTTP 201, and for every keyed `create-only` upsert, because that POST can only create. A PATCH answered 204 or 200 does not say which branch ran, so it is reported as `unknown`; the `updated` value is reserved for authoritative evidence that current responses do not provide. If your code must know what happened, read the record.

<!-- snippet: examples/writes/keys.ts#upsert-receipt -->
```ts
export async function upsertAndReport(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  const receipt = await accounts.upsert(key, { name: 'Example Upsert' });
  switch (receipt.operation) {
    case 'created':
      return `created ${receipt.id ?? '(id not reported)'}`;
    case 'updated':
      return 'updated';
    case 'unknown':
      // A 204 does not say which branch ran. Read the record if you need to know.
      return 'saved, branch not reported';
  }
}
```

## Payload rules

Key members describe the address, so they must not also appear in the body. This holds for update by key and for every upsert mode, even when the value is equal and even when the property is explicitly `undefined`.

<!-- snippet: examples/writes/keys-negative.ts#key-payload-rejected -->
```ts
export function keyPayloadRejected(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  // @ts-expect-error a key member that addresses the record cannot also be in the payload, even with an equal value.
  void accounts.upsert(key, { newExternalref: 'SYN-001', name: 'Example' });
  // @ts-expect-error the same rule applies to update by key.
  void accounts.update(key, { newExternalref: 'SYN-002' });
  // @ts-expect-error a partial key is not an address: byKey needs every member of one generated key.
  void accounts.byKey({ name: 'Example Account' });
}
```

Microsoft documents different body-key handling for an existing and a missing record, so the SDK rejects the ambiguous payload for both. Dynamic JavaScript callers get the same rule at runtime (`ALTERNATE_KEY_PAYLOAD_MEMBER`, before any request).

For ordinary `upsert`, the payload is limited to fields that are valid on both branches: fields you can write on create and on update. If a field is required on create but cannot be written on update, ordinary `upsert` is not available for that entity and the compiler says so (the input type becomes `never`); use `create-only` or `update-only` instead. Address members must themselves be writable on create when the create branch can run (`UPSERT_BRANCH_INVALID`). To change a key value, address the record by its `Guid` or by another key.

## What a key may contain

Supported member kinds are string, integer, Int64, decimal, guid, datetime and choice. Members must be present and non-null. String values may not be empty or contain any of `/ < > * % & : \ ? + #` or control characters; Dataverse does not support them in keys and percent-encoding does not change that. `byKey` throws these errors synchronously, before any request.

## Failure and recovery

Two failures are worth designing for. The first is a create-only upsert that finds the record already there: Dataverse answers 412 (`0x80060892`, or `0x80040237`) and the SDK reports `kind: 'concurrency'`. That is usually the answer you wanted ("someone else got there first"), not an outage.

<!-- snippet: examples/writes/keys.ts#create-once -->
```ts
export async function registerOnce(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  try {
    await accounts.upsert(key, { name: 'Example Account' }, { mode: 'create-only' });
    return 'created' as const;
  } catch (error) {
    // The keyed POST was refused (412): a record with this key already exists.
    if (isDataverseError(error, 'concurrency')) return 'already-exists' as const;
    throw error;
  }
}
```

The second is a value that cannot be used in a key:

<!-- snippet: examples/writes/keys.ts#key-validation -->
```ts
export function keyOrExplain(client: DataverseClient<Schema>, externalRef: string) {
  try {
    return client.entity(Account).byKey({ newExternalref: externalRef });
  } catch (error) {
    // Raised synchronously, before any request: the value cannot be used in a key.
    if (isDataverseError(error, 'query')) return { rejected: error.details.code, field: error.details.fieldPath };
    throw error;
  }
}
```

An upsert whose response is lost has `outcome: 'unknown'`. It is never replayed for you. Because the key identifies the record, a repeated upsert with the same data usually converges, but only you know whether your plugins and flows are safe to run twice; `replay: 'caller-asserted-idempotent'` is how you say so. Otherwise read the record with `get(key)` and decide. See [errors](errors.md) and [retries](retry.md).

Alternate keys give uniqueness and addressing. They are separate from [duplicate detection](duplicate-detection.md), which applies platform rules and does not replace a key.

## Platform references

- [Reference a table row with an alternate key](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/use-alternate-key-reference-record)
- [Use upsert to insert or update a row](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/use-upsert-insert-update-record)

## Related guides

[Writing data](writing-data.md), [concurrency and ETags](concurrency-etags.md), [schema drift](schema-drift.md), [batch](batch.md).
