# Relationships

Use a record handle's `relationship(...)` to connect records: `record(accountId).relationship(Account.Relationships.primarycontactid)`. The generated relationship descriptor names the navigation property and the target table, and its cardinality decides which methods the handle has. Relationship keys are the Web API navigation names, lowercase as Dataverse emits them, and are not camelCased like column keys. You never build a navigation URL, and you cannot call a method that does not make sense for the relationship.

A single-valued relationship (many-to-one) gives you `get` and `set`. A collection relationship (one-to-many or many-to-many) gives you `query`, `associate` and `disassociate`. These calls use Dataverse's `$ref` operations. Setting a lookup column in a create or an update (`primarycontactid: contactId`) is a different route to a similar result; see [lookups and choices](lookups-and-choices.md). Use the lookup field when you are writing the row anyway, and the relationship handle when the link is the whole operation, when the relationship is many-to-many, or when you need to read the related rows.

<!-- snippet: examples/writes/relationships.ts#imports -->
```ts
import { isDataverseError, ref, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
```

## Single-valued relationships

<!-- snippet: examples/writes/relationships.ts#single-valued -->
```ts
export async function primaryContact(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  const account = client.entity(Account).record(accountId);
  // The generated descriptor names the navigation property and the target table.
  const relationship = account.relationship(Account.Relationships.primarycontactid);
  const set = await relationship.set(ref('contact', contactId));
  const current = await relationship.get((q) => q.select('fullname'));
  const cleared = await relationship.set(null);
  return { set: set.kind, current: current?.fullname ?? null, cleared: cleared.kind };
}
```

`set` takes a reference to the relationship's target table, `ref('contact', contactId)`. `get` returns the related row, or `null` when the navigation is empty. If the parent record itself does not exist, that is an error, not an empty `null`.

`set(null)` removes the link, and it is available only for an ordinary single-target lookup that the schema marks as clearable. Owner, customer and other polymorphic lookups cannot be cleared this way; the type does not allow `null` and the runtime refuses it with `RELATIONSHIP_CLEAR_UNSUPPORTED`.

## Collections

<!-- snippet: examples/writes/relationships.ts#collection -->
```ts
export async function accountContacts(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  const account = client.entity(Account).record(accountId);
  const contacts = account.relationship(Account.Relationships.contact_customer_accounts);
  await contacts.associate(ref('contact', contactId));
  const page = await contacts.query((q) => q.select('fullname').pageSize(10));
  await contacts.disassociate(ref('contact', contactId));
  return page.items.length;
}
```

`associate` adds a reference and `disassociate` removes it. The removal always targets the `$ref` of the relationship, so it can never delete the related row itself. `query` is the typed query builder over the related table and returns a `Page`: it may hold only the first part of the collection, so check `hasNext` before concluding that a row is absent, and treat any `count` according to its certainty (see [paging](paging.md)).

## Many-to-many

<!-- snippet: examples/writes/relationships.ts#many-to-many -->
```ts
export async function linkContact(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  // A navigation key works too; the handle's methods follow the relationship's cardinality.
  const link = client.entity(Account).record(accountId).relationship('new_account_contact');
  const receipt = await link.associate(ref('contact', contactId));
  return receipt.target?.id;
}
```

The navigation key (`'new_account_contact'`) is accepted instead of the descriptor value when you prefer it. Each side of a many-to-many relationship has its own generated descriptor, for example `Contact.Relationships.new_contact_account`.

## What the types reject

<!-- snippet: examples/writes/relationships-negative.ts#relationship-rejected -->
```ts
export function relationshipRejected(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  const account = client.entity(Account).record(accountId);
  const single = account.relationship(Account.Relationships.primarycontactid);
  const collection = account.relationship(Account.Relationships.contact_customer_accounts);
  // @ts-expect-error a single-valued relationship has no associate; use set.
  void single.associate(ref('contact', contactId));
  // @ts-expect-error a collection relationship has no set; use associate.
  void collection.set(ref('contact', contactId));
  // @ts-expect-error the target must be a contact reference, not an account reference.
  void collection.associate(ref(Account, accountId));
  // @ts-expect-error a customer relationship is polymorphic, and polymorphic lookups cannot be cleared with null.
  void account.relationship(Account.Relationships.parentcustomerid_contact).set(null);
}
```

Relationship writes accept execution options and nothing else. There is no `ifMatch` and no `duplicateDetection`, and the target must be a reference to exactly the entity the relationship targets (`RELATIONSHIP_TARGET_MISMATCH` and `RELATIONSHIP_TARGET_INVALID` protect dynamic callers). Inside a [batch](batch.md), `associate` and `disassociate` are available for collection relationships.

## Failure and recovery

Association and disassociation are writes, so they are never retried automatically, even though repeating one might look harmless. A rejected call has `outcome: 'failed'`. A lost response has `outcome: 'unknown'`, and then the link may exist.

<!-- snippet: examples/writes/relationships.ts#relationship-recovery -->
```ts
export async function moveContact(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  const contacts = client.entity(Account).record(accountId).relationship(Account.Relationships.contact_customer_accounts);
  try {
    await contacts.associate(ref('contact', contactId));
    return 'associated' as const;
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    if (error.details.outcome === 'unknown') {
      // The link may exist. Read the collection before deciding; associating again is not automatic.
      const page = await contacts.query((q) => q.select('fullname').pageSize(50));
      const present = page.items.some((item) => item.id === contactId);
      return present ? ('associated' as const) : page.hasNext ? ('undetermined' as const) : ('absent' as const);
    }
    throw error;
  }
}
```

The example reads the collection before deciding, and it admits when it cannot decide: if the page that came back is not the whole collection (`hasNext`), absence is not proven. Whether and how to repeat the call is yours to decide; see [retries](retry.md) and [errors](errors.md).

## Verification status

The `$ref` request shapes follow Microsoft's documentation and are verified against synthetic protocol tests. They have not yet been certified against a live Dataverse environment.

## Platform references

- [Associate and disassociate table rows using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/associate-disassociate-entities-using-web-api)
- [Navigation properties](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/web-api-navigation-properties)

## Related guides

[Lookups and choices](lookups-and-choices.md), [writing data](writing-data.md), [batch](batch.md), [reading data](reading-data.md).
