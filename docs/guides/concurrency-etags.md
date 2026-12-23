# Concurrency and ETags

Two different things are called "concurrency" when you update a record, and the SDK keeps them apart.

By default an update sends `If-Match: *`. That is an existence guard: it makes the PATCH fail instead of creating a row that was deleted. It does not protect you from overwriting someone else's change. When you want that protection, you ask for it by passing `ifMatch: requireEtag(row)`. That sends the row's actual ETag, and Dataverse rejects the write if the row changed since you read it.

Why the SDK works this way: concurrency intent is never inferred from a handle or a previous read. A version check is a decision with consequences (a conflict you must handle), so you write it where it applies.

<!-- snippet: examples/writes/concurrency.ts#imports -->
```ts
import { isDataverseError, requireEtag, type DataverseClient, type Etag, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
```

## The existence guard

<!-- snippet: examples/writes/concurrency.ts#existence-guard -->
```ts
export async function renameIfExists(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  try {
    // No ifMatch: the SDK sends If-Match: *, so this PATCH can never create a missing row.
    await client.entity(Account).update(accountId, { name: 'Revised' });
    return 'updated' as const;
  } catch (error) {
    if (isDataverseError(error, 'http') && error.details.status === 404) return 'gone' as const;
    throw error;
  }
}
```

A missing record is an ordinary HTTP rejection (`kind: 'http'`, typically status 404), not a concurrency error.

## Which tables enforce versions

A specific ETag (`ifMatch: requireEtag(row)`) is a row-version check only where Dataverse enforces concurrency. The generated schema records `IsOptimisticConcurrencyEnabled` per table. When it is `false`, and always for virtual tables, an explicit ETag fails before sending with `TABLE_VERSION_CHECK_UNSUPPORTED` instead of being silently ignored by the server. When the schema does not say (an unknown table, or concurrency not reported) the request is sent and the server decides. The existence guard `If-Match: *` is unaffected.

## Version-checked update

<!-- snippet: examples/writes/concurrency.ts#etag-update -->
```ts
export async function renameIfUnchanged(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const accounts = client.entity(Account);
  const row = await accounts.get(accountId, (q) => q.select('name'));
  if (row === null) return 'missing' as const;
  // requireEtag(row) throws a TypeError before any request when the row carries no ETag.
  await accounts.update(accountId, { name: 'Revised' }, { ifMatch: requireEtag(row) });
  return 'updated' as const;
}
```

An ETag is an opaque validator. Do not parse it, compare it arithmetically or build one. `row.$meta.etag` holds it when Dataverse returned one; it is optional because it can be absent. `requireEtag(row)` throws a `TypeError` before any request if the row has no ETag, and the SDK never invents an empty or wildcard value: `ifMatch` rejects `*` and `null` (`ETAG_INVALID`) because those are not versions. If you hold an ETag as a string, `requireEtag(text)` checks it and returns the branded type.

`ifMatch` is accepted by update (by `Guid` or by key), by delete, and by the batch `update` and `delete` operations. It is not accepted by `create`, by relationship writes or by `upsert`.

<!-- snippet: examples/writes/concurrency-negative.ts#etag-rejected -->
```ts
export function etagRejected(client: DataverseClient<Schema>, accountId: Guid<'account'>, etag: Etag) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  // @ts-expect-error a plain string is not an Etag; take it from a row with requireEtag.
  void accounts.update(accountId, { name: 'Revised' }, { ifMatch: 'W/"1"' });
  // @ts-expect-error create has no version to check, so it takes no ifMatch.
  void accounts.create({ newExternalref: 'SYN-005' }, { ifMatch: etag });
  // @ts-expect-error upsert owns its conditions through mode; use update(key, patch, { ifMatch }) for a version check.
  void accounts.upsert(key, { name: 'Revised' }, { ifMatch: etag });
}
```

Whether a table honors version checks is a platform property. The SDK sends the condition you ask for and the server is authoritative.

## Guarded delete

<!-- snippet: examples/writes/concurrency.ts#guarded-delete -->
```ts
export async function deleteIfUnchanged(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const accounts = client.entity(Account);
  const row = await accounts.get(accountId);
  if (row === null) return 'missing' as const;
  await accounts.delete(accountId, { ifMatch: requireEtag(row) });
  return 'deleted' as const;
}
```

## Conditional reads

To re-fetch a row only if it changed, pass `ifNoneMatch` to `get`. The result is a discriminated value so a 304 is never mistaken for a row or for `null`.

<!-- snippet: examples/writes/concurrency.ts#conditional-read -->
```ts
export async function reloadIfChanged(client: DataverseClient<Schema>, accountId: Guid<'account'>, known: Etag) {
  // A conditional read needs formatted: false and no expansions; otherwise the SDK refuses it before sending.
  const result = await client.entity(Account).get(accountId, { ifNoneMatch: known, formatted: false });
  switch (result.kind) {
    case 'found':
      return result.row;
    case 'not-modified':
      return null; // your copy is current
    case 'not-found':
      return undefined;
  }
}
```

Formatted values are on by default and, like expansions and lookup annotations, they prevent Dataverse from answering 304. A conditional read therefore needs `formatted: false` and no expansion; otherwise the SDK refuses it before sending (`CONDITIONAL_READ_CONFLICT`). Reads are covered in [reading data](reading-data.md).

## Failure and recovery

A failed version check is `kind: 'concurrency'`, `code: 'PRECONDITION_FAILED'`, `status: 412`, `outcome: 'failed'`. Nothing was written. The error never carries the current row, and the SDK never retries it: retrying the same stale condition cannot succeed. A create that collides with an existing record is also a 412 of this kind; [`getDuplicateKind`](errors.md#a-duplicate-or-a-stale-etag) returns `undefined` for a stale ETag and names the collision otherwise.

Your code decides what a conflict means: reload and merge, overwrite on purpose by reading a fresh ETag, or ask a person. The example below reloads and decides again, at most three times.

<!-- snippet: examples/writes/concurrency.ts#conflict-recovery -->
```ts
export async function renameWithReload(client: DataverseClient<Schema>, accountId: Guid<'account'>, desired: string) {
  const accounts = client.entity(Account);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await accounts.get(accountId, (q) => q.select('name'));
    if (row === null) return { state: 'missing' } as const;
    if (row.name === desired) return { state: 'already-current' } as const;
    try {
      await accounts.update(accountId, { name: desired }, { ifMatch: requireEtag(row) });
      return { state: 'updated' } as const;
    } catch (error) {
      // 412: someone changed the row after you read it. The SDK never retries this;
      // your code reloads and decides again (merge, overwrite, or ask a person).
      if (isDataverseError(error, 'concurrency')) continue;
      throw error;
    }
  }
  return { state: 'contended' } as const;
}
```

If the update itself ends with `outcome: 'unknown'` (a lost response), the change may or may not have been applied. Do not loop. Read the row, compare the fields you intended to change, and compare its ETag with the one you sent; then decide.

See [errors](errors.md) for the other error kinds, and [retries](retry.md) for why writes are not replayed.

## Platform references

- [Perform conditional operations using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api)
- [Update and delete table rows using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/update-delete-entities-using-web-api)

## Related guides

[Writing data](writing-data.md), [alternate keys](alternate-keys.md), [batch](batch.md).
