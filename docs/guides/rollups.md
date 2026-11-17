# Rollup columns

Use `record.calculateRollup('new_rollup')` to recalculate one rollup column of one record and get the fresh value back. A rollup column is a calculated column that Dataverse fills in by aggregating related rows, and the platform recalculates it in the background. A normal read returns the last stored value, which can be stale. `calculateRollup` asks Dataverse to recalculate that single column now, through the official `CalculateRollupField` function.

Only generated rollup fields can be named. The method lives on the record handle (`client.entity(Account).record(accountId)`), not on the entity handle, and its field argument is checked against your schema.

<!-- snippet: examples/writes/rollups.ts#imports -->
```ts
import { isDataverseError, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
```

## Read the stored value

<!-- snippet: examples/writes/rollups.ts#read-stored-rollup -->
```ts
export async function storedRollup(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const row = await client.entity(Account).get(accountId, (q) => q.select('newRollup'));
  // The value Dataverse last stored: it can be stale until the next scheduled or requested calculation.
  return row?.newRollup ?? null;
}
```

Rollup columns are read-only. You can select and filter them like any other readable column, and you cannot write them in a `create` or an `update`.

## Recalculate

<!-- snippet: examples/writes/rollups.ts#calculate-rollup -->
```ts
export async function recalculate(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const result = await client.entity(Account).record(accountId).calculateRollup('newRollup');
  // { id, field: 'newRollup', value }: the value is typed like the column, and null when there is none.
  return result.value;
}
```

The result is a `RollupResult`: the record's `id`, the `field` you asked for and its `value`. It is not a full row. Dataverse returns the whole calculated record, but the SDK decodes only the identity and the requested field, so you never get a fabricated entity. The `value` has the column's type, for example `number | null` for an integer rollup, or an exact string for a decimal or money rollup (see [exact numerics](exact-numerics.md)), and is `null` when Dataverse has no value.

`calculateRollup` accepts the usual execution options (`signal`, `timeoutMs`, `maxResponseBytes`). It is never retried. It is sent as a GET, but it changes calculation state, so "safe to repeat" does not hold the way it does for a read.

<!-- snippet: examples/writes/rollups-negative.ts#rollup-rejected -->
```ts
export function rollupRejected(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const account = client.entity(Account);
  // @ts-expect-error name is an ordinary column, not a rollup column.
  void account.record(accountId).calculateRollup('name');
  // @ts-expect-error a rollup column is calculated by Dataverse; it is not writable.
  void account.update(accountId, { newRollup: 5 });
}
```

## Failure and recovery

Validation problems are rejected before sending: a field that is not a rollup field, or a descriptor from another entity (`ROLLUP_FIELD_INVALID`, `ROLLUP_FIELD_FOREIGN` for dynamic callers).

The more interesting failures happen after a successful response. If the response does not identify your record, identifies a different record, or does not contain the requested field, the SDK reports a `mapping` error with `outcome: 'succeeded'` (for example `MISSING_ENTITY_ID`, `MAPPING_ENTITY_MISMATCH` or `MAPPING_FIELD_MISSING`). A missing field is an error and not a `null`: `null` means "calculated, no value", and a field that is absent from the response tells you nothing. If the response is lost (`outcome: 'unknown'`), read the stored value instead and treat it as possibly stale.

<!-- snippet: examples/writes/rollups.ts#rollup-recovery -->
```ts
export async function recalculateOrExplain(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  try {
    const result = await client.entity(Account).record(accountId).calculateRollup('newRollup', { timeoutMs: 60_000 });
    return { state: 'calculated' as const, value: result.value };
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    if (error.details.kind === 'mapping') {
      // The calculation request succeeded, but the response did not contain the field or the record you asked for.
      // A missing field is an error, not a null: never treat it as "no value".
      return { state: 'unmapped' as const, code: error.details.code };
    }
    if (error.details.outcome === 'unknown') return { state: 'unknown' as const }; // read the stored value instead
    throw error;
  }
}
```

See [errors](errors.md) and [operations](operations.md) for the other operation-style calls.

## Verification status

The `CalculateRollupField` request and its response mapping follow Microsoft's documentation and are verified against synthetic protocol tests. They have not yet been certified against a live Dataverse environment.

## Platform references

- [CalculateRollupField function](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/calculaterollupfield)

## Related guides

[Operations](operations.md), [reading data](reading-data.md), [exact numerics](exact-numerics.md).
