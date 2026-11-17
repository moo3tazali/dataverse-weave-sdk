# Duplicate detection

Use `duplicateDetection: 'prevent'` when a create or an update must be checked against your organization's duplicate detection rules before it is saved. The option is explicit and per call. If you omit it, the platform default applies and nothing changes.

Why it is an option and not a helper: the matching logic belongs to Dataverse. The SDK has no local duplicate algorithm and never reads before writing; it only asks the server to apply the rules you configured. That also means the option is a different feature from [alternate keys](alternate-keys.md), which give you uniqueness and addressing. Duplicate detection rules are checks, and two requests racing each other are not guaranteed to see one another, so do not treat it as a uniqueness constraint.

For the platform side (creating and publishing rules, and when Web API requests apply them) see Microsoft's guide linked at the end. Under the hood the SDK sends the documented `MSCRM.SuppressDuplicateDetection: false` header.

<!-- snippet: examples/writes/duplicates.ts#imports -->
```ts
import { isDataverseError, type DataverseClient, type Guid } from 'dataverse-weave';
import { Contact, type Schema } from '../../dataverse.generated/index.js';
```

## Where it is supported

Create, and update by `Guid`:

<!-- snippet: examples/writes/duplicates.ts#prevent-create -->
```ts
export async function createContact(client: DataverseClient<Schema>) {
  const receipt = await client.entity(Contact).create(
    { firstname: 'Alex', lastname: 'Example', emailaddress1: 'alex@example.test' },
    { duplicateDetection: 'prevent' },
  );
  return receipt.id;
}
```

<!-- snippet: examples/writes/duplicates.ts#prevent-update -->
```ts
export async function changeEmail(client: DataverseClient<Schema>, contactId: Guid<'contact'>) {
  await client.entity(Contact).update(
    contactId,
    { emailaddress1: 'alex.new@example.test' },
    { duplicateDetection: 'prevent' },
  );
}
```

The same option exists on the matching operations inside a [batch](batch.md): a create or an update by `Guid` accepts it on its own inner request. It is not available for update by alternate key, for any upsert mode, for delete, for relationship writes, for file and image transfers, for operations, for rollups or for raw requests. The types forbid it where it is unsupported, and the runtime rejects it for dynamic callers with `DUPLICATE_DETECTION_UNSUPPORTED`.

<!-- snippet: examples/writes/duplicates-negative.ts#unsupported-families -->
```ts
export function unsupportedFamilies(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const accounts = client.entity(Account);
  const key = accounts.byKey({ newExternalref: 'SYN-001' });
  // @ts-expect-error update by alternate key does not accept duplicateDetection.
  void accounts.update(key, { name: 'Revised' }, { duplicateDetection: 'prevent' });
  // @ts-expect-error no upsert mode accepts duplicateDetection.
  void accounts.upsert(key, { name: 'Revised' }, { duplicateDetection: 'prevent' });
  // @ts-expect-error delete does not accept duplicateDetection.
  void accounts.delete(accountId, { duplicateDetection: 'prevent' });
  // @ts-expect-error the only value is 'prevent'; omit the option to keep the platform default.
  void client.entity(Contact).create({ lastname: 'Example' }, { duplicateDetection: 'allow' });
}
```

## Failure and recovery

When a rule matches, Dataverse rejects the write. The SDK recognizes this precisely: only an HTTP 500 carrying OData code `0x80040333` becomes `code: 'DUPLICATE_DETECTED'`, with `kind: 'http'` and `outcome: 'failed'`. It does not guess from message text, and the classification does not depend on whether you asked for the check. The write did not happen.

What to do next is a business decision: show the existing record to the user, merge, or create anyway by omitting the option. The SDK never replays the call for you.

<!-- snippet: examples/writes/duplicates.ts#duplicate-recovery -->
```ts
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
```

A lost response is still `outcome: 'unknown'`, and an unknown outcome does not mean "no duplicate was found". Look for the record by something you control before creating again; see [errors](errors.md) and [writing data](writing-data.md).

## Platform references

- [Manage duplicate detection during create and update](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/manage-duplicate-detection-create-update)

## Related guides

[Alternate keys](alternate-keys.md), [batch](batch.md), [writing data](writing-data.md).
