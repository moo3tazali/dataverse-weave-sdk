# Migration from a hand-written Dataverse layer

This guide is for an application that already talks to the Dataverse Web API through its own code: a generic HTTP client, hand-written record classes or interfaces, and a sign-in library. It describes a migration that can be done one feature at a time, that you can reverse at any step, and that never has two writers for the same operation. It is deliberately generic. It uses synthetic names throughout, and your own codebase decides the order.

## What to use, and why

Move reads first, then writes, then the rarely used corners. Reads cannot change data, so a mistake costs an incorrect screen and not a corrupted record. Put the new client behind a small adapter that has the shape your callers already use, switch callers one at a time, and delete the adapter when nothing imports it.

Do not shadow-write. Running the old write path and the new one side by side "to compare" sends every change twice, and the comparison itself cannot tell you which side was right. Compare reads instead, and let exactly one path perform each write at any time. Wire the switch so that going back is a one-line change (a flag or an import) and not a revert of a large commit.

Pin an exact version of the package while it is pre-1.0, review the changelog before each upgrade, and run your parity tests on every bump.

## What changes

| In the hand-written layer | In the SDK | Notes |
| --- | --- | --- |
| A base class per entity, with fields named after your own conventions | `client.entity(Account)` and rows named after Dataverse logical names | The row has `id` and `$meta`, plus the columns you selected. See [reading data](reading-data.md) |
| Whole records returned by default | `list()` returns the id, the primary name column and `$meta` only | You select the columns you need. See below |
| Money and decimals as `number` | `DecimalString`, created with `money(...)` | Numbers are rejected. See [exact numerics](exact-numerics.md) |
| An ETag kept on the object, or never used | `$meta.etag`, optional, and `requireEtag(row)` for a checked update | See [concurrency and ETags](concurrency-etags.md) |
| A lookup as a bare GUID | An object with a kind, with display text in `$meta.formatted` | See [lookups and choices](lookups-and-choices.md) |
| Dates as `Date` or strings | `dateOnly`, `instant`, `wallClock` | See [dates and time](dates-and-time.md) |
| Hand-built `$batch` bodies | `createBatch`, with a report of each operation | See [batch](batch.md) |
| Your own retry wrapper | The built-in read policy, and no automatic write retry | See [retry](retry.md) |
| An HTTP client plus a sign-in library | The client's `fetch`-based transport and an auth provider | See [authentication](authentication.md) |
| `catch (e)` and inspect the status | `isDataverseError(error, kind)` and `details.outcome` | See [errors and outcomes](errors.md) |

## Success

<!-- snippet: examples/platform/migration.ts#imports -->
```ts
import { decimalToNumber, requireEtag, type Guid } from 'dataverse-weave';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
```

An adapter keeps legacy callers compiling while they move to the SDK's row shape. The money conversion is the one deliberate loss, confined to the adapter and agreed with the people who own the display. Give every adapter a removal criterion and a date.

<!-- snippet: examples/platform/migration.ts#local-adapter -->
```ts
// A temporary, application-owned adapter: it keeps legacy callers compiling while they move to the SDK's row shape.
// Give every adapter a removal criterion (for example "no importer of LegacyAccount remains") and a date.
export interface LegacyAccount {
  readonly Id: string;
  readonly name: string | null;
  readonly revenue: number | null;
  readonly etag: string | null;
}
export async function getLegacyAccount(client: Client, id: Guid<'account'>): Promise<LegacyAccount | null> {
  const row = await client.entity(Account).get(id, (q) => q.select('name', 'revenue'));
  if (row === null) return null;
  return {
    Id: row.id,
    name: row.name,
    // The legacy shape used a JavaScript number. The conversion is explicit, lossy by agreement and confined to this adapter.
    revenue: row.revenue === null ? null : decimalToNumber(row.revenue, true),
    etag: row.$meta.etag ?? null,
  };
}
```

### Reads that returned everything now need a select

A hand-written layer often returned every column. `list()` returns the identifier, the primary name column and `$meta`, and nothing else, and the row type reflects it. A caller that relied on a column it did not ask for is a compile error, which is how you find them.

<!-- snippet: examples/platform/migration.ts#list-needs-a-select -->
```ts
export async function listAccounts(client: Client) {
  const accounts = client.entity(Account);
  // list() returns the identifier, the primary name column and $meta, and nothing else.
  const defaults = await accounts.list();
  const first = defaults.items[0];
  // @ts-expect-error revenue was not selected, so it is not on the row type. Callers that relied on full rows must now ask for columns.
  void first?.revenue;
  return accounts.list({ select: ['name', 'revenue'] });
}
```

### Lookups carry their display text separately

A lookup is `null`, or an object with a `kind`. The text a user sees is in `$meta.formatted`, and is there only when Dataverse supplied it. See [lookups and choices](lookups-and-choices.md).

<!-- snippet: examples/platform/migration.ts#lookup-reads -->
```ts
export async function readOwnerFields(client: Client, id: Guid<'account'>) {
  const row = await client.entity(Account).get(id, (q) => q.select('name', 'primarycontactid'));
  const contact = row?.primarycontactid;
  // A lookup is null, or an object with a kind. Its display text is not on the lookup: it lives in $meta.formatted, when Dataverse supplied it.
  return contact?.kind === 'resolved' ? { id: contact.id, label: row?.$meta.formatted.primarycontactid } : undefined;
}
```

## Failure and recovery

The two migration failures that cost real data are a silently skipped version check and a repeated write.

The first comes from assuming an ETag is always there. `$meta.etag` is optional, because a response is allowed to omit it. `requireEtag` turns the absence into a `TypeError` thrown before any write is sent, so a version check is never silently skipped. Decide what your caller does when it cannot check (re-read, or ask the user), and do not fall back to an unconditional update.

<!-- snippet: examples/platform/migration.ts#etag-is-optional -->
```ts
export async function renameIfVersionKnown(client: Client, id: Guid<'account'>, name: string) {
  const accounts = client.entity(Account);
  const row = await accounts.get(id, (q) => q.select('name'));
  if (row === null) return 'missing' as const;
  // $meta.etag is optional. requireEtag throws a TypeError locally, before any write is sent, when it is absent, so a version check is never silently skipped.
  await accounts.update(id, { name }, { ifMatch: requireEtag(row) });
  return 'updated' as const;
}
```

The second comes from carrying over an old retry wrapper. The SDK retries reads and never retries writes, so delete the wrapper around writes and handle the evidence on the error instead. A write whose outcome is `unknown` is looked up by a business key, not repeated; the pattern is in [errors and outcomes](errors.md), and an [alternate key](alternate-keys.md) makes it cheap.

If a migrated screen misbehaves, switch that caller back to the old path, find the difference with a parity test, and switch again. Because only one path writes at a time, going back never leaves two versions of the truth.

## Prove it with parity tests

For each migrated call, record the responses your old layer received (replace every real value with synthetic data first), script them into the SDK with the scripted transport, and assert that the adapter returns what the old layer returned. See [testing](testing.md). Two kinds of difference are expected and should be listed, not fixed: money and decimals become strings, and unselected columns disappear.

Reads can also be compared live: run both paths for the same input and log only the differences, using identifiers and column names and never values. Never do this for writes.

## Mechanical changes and codemods

A syntax-tree codemod is a good tool for the renames that follow a pattern: an import path, a class that becomes `client.entity(...)`, a column name that becomes a logical name. It is the wrong tool for behavior: whether a caller can tolerate a missing ETag, or what to do with an unknown outcome, is a decision per call site. Make the codemod change only what it can prove, and review the rest by hand.

## What is not part of this release

The SDK does not ship change tracking (delta synchronization) or typed offline data. If your current layer depends on either, keep that part in place and migrate around it. Say so in your plan and do not emulate it with a polling loop that looks like it. See [writing data](writing-data.md) and [reading data](reading-data.md) for what is covered.

## Finish

A migration is finished when the adapters have no importers, the old HTTP and authentication code is deleted, and the parity tests have been moved into your normal suite as ordinary regression tests. Write the criterion down at the start, so deleting the old path is a task and not a debate.

## Platform references

- [Web API overview](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/overview) describes the service the SDK and your old layer both call.
- [Execute batch operations](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api) explains the protocol behind `createBatch`.
- [Perform conditional operations](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api) explains ETags and `If-Match`.

## Related guides

[Generated client](generated-client.md) and [codegen](codegen.md) explain what replaces hand-written record classes. [Errors and outcomes](errors.md) and [retry](retry.md) explain what replaces your own error handling. [Testing](testing.md) shows the parity tests. [FAQ](faq.md) and [troubleshooting](troubleshooting.md) cover the surprises people meet first.
