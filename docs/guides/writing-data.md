# Writing data: create, update and delete

Use `create`, `update` and `delete` on an entity handle to change one record per call. The handle comes from `client.entity(Account)`, so every field name, every value type and every "can I write this?" rule comes from your generated schema instead of from strings you type. The compiler rejects the mistake, and the runtime rejects it again for plain JavaScript callers before anything is sent.

This page assumes a generated client (see [the generated client](generated-client.md)). Alternate-key addressing and `upsert` have their own page: [alternate keys](alternate-keys.md).

## Create

`create` takes the writable fields of the entity. Fields the metadata marks as required are required keys in the input type, so a missing `new_externalref` fails to compile.

<!-- snippet: examples/writes/crud.ts#imports -->
```ts
import { getDuplicateKind, isDataverseError, money, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
```

<!-- snippet: examples/writes/crud.ts#create-basic -->
```ts
export async function createAccount(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const receipt = await accounts.create({
    newExternalref: 'SYN-001',
    name: 'Example Account',
    revenue: money('1250.25'),
    numberofemployees: 4,
  });
  // receipt.kind is 'created'; receipt.id is a Guid<'account'>.
  return receipt.id;
}
```

The result is a `CreateReceipt`: `{ kind: 'created', id, ref, status, etag? }`. It proves that Dataverse accepted the create and tells you the new identifier. It does not re-read the row, and `etag` is present only when the response carried one. If you need data back, ask for it explicitly with a return projection.

<!-- snippet: examples/writes/crud.ts#create-return -->
```ts
export async function createAndProject(client: DataverseClient<Schema>) {
  const row = await client.entity(Account).create(
    { newExternalref: 'SYN-002', name: 'Example Account' },
    { return: (q) => q.select('name', 'revenue') },
  );
  // Exactly the projection you selected: id, name, revenue and $meta.
  return { id: row.id, name: row.name, revenue: row.revenue };
}
```

A return projection sends `Prefer: return=representation` together with a `$select` that always includes the primary key. You get exactly the fields you selected (plus `id` and `$meta`), not a receipt with a row attached and not a fabricated full record. Only scalar selection is available on a mutation; there is no expand. Choose the fields in the callback and the result type follows.

### Choose the identifier yourself

Dataverse assigns the identifier unless you pass one as the `id` option. Do that when you must know the identifier before the request leaves, for example to record it in your own system or to find the record again after a lost answer.

<!-- snippet: examples/writes/crud.ts#create-with-id -->
```ts
export async function createWithKnownId(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  // Generate the id once, for example guid<'account'>(crypto.randomUUID()), and store it before the first attempt.
  const accounts = client.entity(Account);
  try {
    const receipt = await accounts.create({ newExternalref: 'SYN-004', name: 'Example Account' }, { id: accountId });
    return { state: 'created' as const, id: receipt.id }; // the id you sent; anything else would have been an error
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    // Either no answer arrived, or a record with this id exists already. Both are settled by reading that one record.
    if (error.details.outcome !== 'unknown' && getDuplicateKind(error) !== 'record') throw error;
    const existing = await accounts.get(accountId, (q) => q.select('name', 'newExternalref'));
    return existing === null ? { state: 'absent' as const } : { state: 'present' as const, row: existing };
  }
}
```

- `id` is an option, not a field, because the primary key is not writable. It takes a `Guid` of the same table; a malformed value fails with `ADDRESS_INVALID` and nothing is sent.
- The receipt carries the identifier from the response, checked against yours. If they differ, the create fails with `MUTATION_IDENTITY_INVALID` and `outcome: 'succeeded'`: a record exists, but not under the identifier you asked for.
- An identifier that is already taken is refused with 412, and nothing is written. [`getDuplicateKind`](errors.md#a-duplicate-or-a-stale-etag) tells it apart from other refusals.
- Naming the identifier does not make a create replay by itself. It makes the result checkable: after an `unknown` outcome, one `get(id)` tells you whether the record is there. A record you find under that `id` is yours only if nothing else uses the same identifiers, so generate them randomly.

The same option exists on `create` in a [batch](batch.md) and on the [email helper](activities-and-email.md). `createMany` has no per-row identifier; use an atomic batch with `create` for that.

## Update

`update` sends a PATCH containing only the fields you pass.

<!-- snippet: examples/writes/crud.ts#update-basic -->
```ts
export async function reviseAccount(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const receipt = await client.entity(Account).update(accountId, {
    name: 'Revised',
    numberofemployees: 12,
  });
  return receipt.status;
}
```

An update means "change a record that exists". Unless you pass `ifMatch`, the SDK sends `If-Match: *`, so a PATCH against a missing record is rejected instead of silently creating a row. That header is an existence guard, not a version check. To make the update fail when someone else changed the row, see [concurrency and ETags](concurrency-etags.md).

The address can be a `Guid` or an alternate-key address from `byKey`. An update accepts the same return projection as `create`.

### Missing is not null

In an update, `undefined` and `null` mean different things.

<!-- snippet: examples/writes/crud.ts#patch-semantics -->
```ts
export async function clearAndOmit(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  await client.entity(Account).update(accountId, {
    name: 'Revised', // sent
    description: null, // clears the column: allowed only for clearable fields
    numberofemployees: undefined, // omitted: the stored value is left alone
  });
}
```

A key set to `undefined` is left out of the request, so the stored value stays as it is. A key set to `null` clears the column, and only fields the schema marks as clearable accept it; `null` for anything else is rejected before sending. An update that ends up with no fields at all (an empty object, or only `undefined` values) is rejected with `PAYLOAD_EMPTY`.

Read values that come back from the server follow the same distinction: a selected field that is `null` was empty, while a selected field that is absent from the response is a mapping error, never a silent `null`.

### What the types reject

The input types are derived from field flags, never from `Partial<Row>`. Read-only fields, system fields, unknown names, a row object spread back in (it carries `id` and `$meta`), numbers where Money is expected and `null` on a required field are all compile-time errors.

<!-- snippet: examples/writes/crud-negative.ts#rejected-writes -->
```ts
export function rejectedWrites(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const accounts = client.entity(Account);
  // @ts-expect-error createdon is read-only: it is not a writable key.
  void accounts.create({ newExternalref: 'SYN-004', createdon: instant('2026-10-03T06:30:00Z') });
  // @ts-expect-error nmae is not a field of Account.
  void accounts.update(accountId, { nmae: 'typo' });
  // @ts-expect-error revenue is Money: it takes money('...'), never a JavaScript number.
  void accounts.update(accountId, { revenue: 1250.25 });
  // @ts-expect-error newExternalref is required on create.
  void accounts.create({ name: 'No external reference' });
  // @ts-expect-error newExternalref is required, so it is not clearable.
  void accounts.update(accountId, { newExternalref: null });
  void money;
}
```

Money, Decimal and Int64 travel as exact strings built with `money`, `decimal` and `int64`; dates and times use `dateOnly`, `wallClock` and `instant`. See [exact numerics](exact-numerics.md) and [dates and time](dates-and-time.md). Lookups and choices are covered in [lookups and choices](lookups-and-choices.md).

## Delete

<!-- snippet: examples/writes/crud.ts#delete-basic -->
```ts
export async function removeAccount(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const receipt = await client.entity(Account).delete(accountId);
  return receipt.kind; // 'deleted'
}
```

`delete` returns a `DeleteReceipt` with the address you passed. It accepts an optional `ifMatch` for a version-checked delete. What Dataverse does to related rows (cascade rules, restrictions) is platform behavior that the SDK neither predicts nor hides.

## Many rows: bulk methods

Enable `bulkOperations` from `dataverse-weave/batch` through `capabilities` on `createDataverseClient` or `createXrmContext`; then `client.entity(Account)` gives `createMany`, `updateMany`, `deleteMany` and `deleteWhere`. The capability runs the batch engine, which the root client does not load. The default is atomic: one changeset, all or nothing, at most 1000 operations. `mode: 'bestEffort'` sends ordered chunks instead and must be acknowledged with `acknowledge: 'chunks-are-not-atomic'`. Each call returns a `BulkReport` with one outcome per operation, and `unknown` stays distinct from failure. An invalid call (empty, too many items, an empty or duplicate identifier) throws before anything is sent. `deleteWhere` takes a filter, requires `acknowledge: 'non-atomic-discovery'` and `maxRecords` (1 to 1000), and throws before any delete when more records match. There is no `deleteAll`.

`deleteWhere` discovers the matching records first, so it needs `acknowledge: 'non-atomic-discovery'` and `maxRecords`. It throws without sending a delete when more records match, and each delete is conditional on the ETag read for its record. See [batch](batch.md) for the full semantics and the reasons they use `$batch`.

## One request per call

Each call sends exactly one request. There is no hidden read before a write, and writes are never retried automatically, because a repeated create or action can do the work twice. The only way to opt in is `replay: 'caller-asserted-idempotent'`, which says you have checked that repeating the call is safe and that you will reconcile the result yourself. See [retries](retry.md). Cancellation and timeouts are described in [cancellation](cancellation.md): aborting before the request leaves reports `not-submitted`, aborting afterwards leaves the outcome `unknown`.

## Failure and recovery

Every write failure is a `DataverseError` whose `details.outcome` tells you what you may assume about the data.

- `not-submitted`: the SDK refused the call before sending (validation, configuration, an already aborted signal). Nothing was written.
- `failed`: Dataverse answered and rejected the request. Nothing was written by this call.
- `succeeded`: Dataverse accepted the write, but the SDK could not map the success response, for example a create without an identifier (`MISSING_ENTITY_ID`). The row exists.
- `unknown`: the request may have reached Dataverse and the answer was lost (a network failure, a timeout, a 408 timeout answer, or a 502 or 504 from a gateway). The write may or may not have happened.

`unknown` is not "catch and retry". Retrying an unknown create can produce a duplicate. Look first, using something you control such as an alternate key or an [identifier you chose](#choose-the-identifier-yourself), and decide afterwards.

<!-- snippet: examples/writes/crud.ts#failure-outcomes -->
```ts
export async function createWithRecovery(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  try {
    const receipt = await accounts.create({ newExternalref: 'SYN-003', name: 'Example Account' });
    return { state: 'created' as const, id: receipt.id };
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    switch (error.details.outcome) {
      case 'not-submitted': // validation or abort before the request left: nothing was written
      case 'failed': // Dataverse rejected the request: nothing was written
        throw error;
      case 'succeeded': // the write happened, but the response could not be mapped
        return { state: 'created-unmapped' as const, code: error.details.code };
      case 'unknown': {
        // The request may or may not have committed. Look before you write again.
        const key = accounts.byKey({ newExternalref: 'SYN-003' });
        const existing = await accounts.get(key, (q) => q.select('name'));
        return existing === null ? { state: 'absent' as const } : { state: 'present' as const, id: existing.id };
      }
    }
  }
}
```

The recovery path works because the create carries a business key (`new_externalref`) that the account also exposes as an alternate key, so the code can find out whether the row exists. Without such a key or an identifier you chose, a lost create needs a business-level check or a person. See [errors](errors.md) for the full error model and [alternate keys](alternate-keys.md).

## Platform references

- [Create a table row using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-entity-web-api)
- [Update and delete table rows using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/update-delete-entities-using-web-api)

## Related guides

[Alternate keys and upsert](alternate-keys.md), [concurrency and ETags](concurrency-etags.md), [duplicate detection](duplicate-detection.md), [batch](batch.md), [testing](testing.md).
