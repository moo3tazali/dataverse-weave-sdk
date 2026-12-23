# Lookups and choices

Lookups and choices are the two column types where a plain value would be ambiguous: a bare GUID does not say which table it points to, and a bare number does not say which option set it belongs to. The SDK gives each of them a typed value so the compiler catches the mix-up.

<!-- snippet: examples/writes/lookups-choices.ts#imports -->
```ts
import { choiceNumber, choiceValue, isDataverseError, ref, type DataverseClient, type Guid } from 'dataverse-weave';
import {
  Account, AccountIndustry, AccountIndustryDomain, AccountNewTags, AccountState, Contact, NewSharedcategory,
  type Schema,
} from '../../dataverse.generated/index.js';
```

## Writing lookups

A lookup with one possible target takes the target's `Guid`. A lookup with several possible targets (owner, customer) takes `ref(target, id)`, which keeps the target table together with the id.

The property names in these examples come from the synthetic test fixture, where the keys happen to match the lowercase logical names. For a real table the key is the camelCase of the column's SchemaName, so `PrimaryContactId` is written `primaryContactId` and `OwnerId` is written `ownerId`. The Web API still uses the logical name on the wire. [Codegen naming](codegen.md#naming) gives the rule.

<!-- snippet: examples/writes/lookups-choices.ts#lookup-write -->
```ts
export async function assignLookups(
  client: DataverseClient<Schema>,
  accountId: Guid<'account'>,
  contactId: Guid<'contact'>,
  userId: Guid<'systemuser'>,
) {
  await client.entity(Account).update(accountId, {
    primarycontactid: contactId, // one possible target: the Guid of the target
    ownerid: ref('systemuser', userId), // several possible targets: ref(target, id)
    parentcustomerid: ref(Contact, contactId), // customer: an account or a contact
  });
}
```

The SDK joins the field to its real navigation property and sends the documented `@odata.bind` entry. There is no public bind helper, and you never write `/accounts(...)` paths. A `Guid<'systemuser'>` does not fit a lookup that targets `contact`, and a bare `Guid` does not fit a polymorphic lookup.

**Expanding a polymorphic lookup.** A lookup that Dataverse exposes as one navigation per table (a customer lookup: `parentcustomerid_account`, `parentcustomerid_contact`) is expanded through each navigation. Microsoft documents three separate navigations for an owned table (`account`: `ownerid` typed to the base type `principal`, `owninguser` to `systemuser` and `owningteam` to `team`), and `owninguser` and `owningteam` are single-target relationships in the generated schema when their table is selected: `q.expand('owninguser', ...)` and `q.expand('owningteam', ...)` return the user or the team that owns the row (exactly one of them is populated), which is the pattern Microsoft's own examples use. To know which kind of owner a row has, select the lookup: `q.select('ownerid')` gives `{ kind: 'resolved', entity: 'team' | 'systemuser', id }` from the documented `lookuplogicalname` annotation (or `unresolved` when the service did not send it, never a guessed table), and you read that owner from its own table. The owner column is written with `ref('systemuser', id)` or `ref('team', id)`; both bind through the one `ownerid` navigation. `expand('ownerid')` is never offered, even if you select the `owner` table: it is a type error and `RELATIONSHIP_UNKNOWN` for a JavaScript caller. Microsoft types that navigation as the base type `principal`, which documents only the `ownerid` property, while an expansion would select the owner table's primary name, so use the two navigations above or the lookup. A single expansion that returns a union of user and team rows is not offered.

**A target can be readable but not writable.** Writing a lookup needs a navigation property for the target. When the metadata or the CSDL document does not establish one, the generator leaves it out for that target only (see [Codegen](codegen.md)). Rows can still return that target, the other targets stay writable, and the generated write type does not accept it. An untyped write fails with `LOOKUP_NAVIGATION_MISSING` before any request.

To clear a lookup, set it to `null`. That works only for an ordinary single-target lookup that the schema marks as clearable. Owner, customer and other polymorphic lookups cannot be cleared with `null`: the compiler rejects it, and dynamic callers get `LOOKUP_CLEAR_UNSUPPORTED` before any request.

<!-- snippet: examples/writes/lookups-choices.ts#lookup-clear -->
```ts
export async function clearPrimaryContact(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  // Only an ordinary single-target lookup that the schema marks as clearable accepts null.
  await client.entity(Account).update(accountId, { primarycontactid: null });
}
```

Inside a batch, a lookup can also take a staged reference to a record created earlier in the same changeset; see [batch](batch.md). Linking records without writing a column is covered in [relationships](relationships.md).

## Reading lookups

A selected lookup is `null`, a resolved value or an unresolved value. A resolved value carries the target table and the id. An unresolved value appears when a polymorphic lookup's target table cannot be established; it carries the id and the permitted targets.

<!-- snippet: examples/writes/lookups-choices.ts#lookup-read -->
```ts
export async function readLookups(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const row = await client.entity(Account).get(accountId, (q) => q.select('primarycontactid', 'ownerid'));
  if (row === null) return undefined;
  const contact = row.primarycontactid; // { kind: 'resolved', entity: 'contact', id } | null
  const owner = row.ownerid; // resolved, unresolved or null
  return {
    contactId: contact?.id,
    ownerEntity: owner !== null && owner.kind === 'resolved' ? owner.entity : undefined,
  };
}
```

A lookup value carries no display name. If you request formatted values they appear under `row.$meta.formatted` as presentation text; they are never identity.

## Writing choices

Generated constants are the normal way to write a choice. Each constant is branded with its choice domain, so a number from one option set does not fit another. Local and global option sets work the same way, and a multi-select column takes a non-empty array of distinct values (`null` clears it).

<!-- snippet: examples/writes/lookups-choices.ts#choice-write -->
```ts
export async function writeChoices(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  await client.entity(Account).update(accountId, {
    industrycode: AccountIndustry.Accounting, // local choice
    newCategory: NewSharedcategory.Alpha, // global choice shared by several tables
    newTags: [AccountNewTags.Red, AccountNewTags.Blue], // multi-select: a non-empty array
    statecode: AccountState.Active,
  });
}
```

Dataverse validates state and status transitions and any plugin rules; the SDK does not predict them. A rejected transition is an ordinary failed write.

## Reading choices, including values you do not know yet

A choice column is read as a known value or as an `UnknownChoice`. The unknown case exists because option sets change after you generate code: a new option added in Dataverse must not be dropped or silently mapped to something else, so it arrives as `{ kind: 'unknown-choice', value }`.

<!-- snippet: examples/writes/lookups-choices.ts#choice-read -->
```ts
export async function describeIndustry(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const row = await client.entity(Account).get(accountId, (q) => q.select('industrycode'));
  const value = row?.industrycode ?? null;
  if (value === null) return 'not set';
  // A known value is a branded number. A value added after code generation arrives as an UnknownChoice.
  return typeof value === 'number' ? `known ${choiceNumber(value)}` : `unknown ${choiceNumber(value)}`;
}
```

A known value is a branded number, so `typeof value === 'number'` separates the two cases, and `choiceNumber(value)` gives you the number for either. If a value you do not know keeps appearing, your generated schema is behind the environment; see [schema drift](schema-drift.md) for the choices you have.

## Writing a value you do not know

An `UnknownChoice` that you read is evidence, not a write value, and the compiler refuses to accept it. Writing a number that your generated code does not list is possible, but it takes an explicit step, and Dataverse still validates it.

<!-- snippet: examples/writes/lookups-choices.ts#choice-copy -->
```ts
export async function copyIndustry(client: DataverseClient<Schema>, fromId: Guid<'account'>, toId: Guid<'account'>) {
  const source = await client.entity(Account).get(fromId, (q) => q.select('industrycode'));
  const value = source?.industrycode;
  if (value === undefined || value === null) return;
  // An unknown read value is never accepted as a write value; opting in is explicit and still server-validated.
  const write = typeof value === 'number' ? value : choiceValue(AccountIndustryDomain, value.value, { allowUnknown: true });
  try {
    await client.entity(Account).update(toId, { industrycode: write });
  } catch (error) {
    if (isDataverseError(error, 'http') && error.details.outcome === 'failed') return 'rejected-by-server';
    throw error;
  }
}
```

## What the types reject

<!-- snippet: examples/writes/lookups-choices-negative.ts#lookup-choice-rejected -->
```ts
export function lookupChoiceRejected(
  client: DataverseClient<Schema>,
  accountId: Guid<'account'>,
  contactId: Guid<'contact'>,
  userId: Guid<'systemuser'>,
) {
  const accounts = client.entity(Account);
  // @ts-expect-error a polymorphic lookup needs ref(target, id); a bare Guid is ambiguous.
  void accounts.update(accountId, { ownerid: userId });
  // @ts-expect-error primarycontactid targets contact only; a Guid<'systemuser'> is a different brand.
  void accounts.update(accountId, { primarycontactid: userId });
  // @ts-expect-error ownerid is not clearable: an owner cannot be null.
  void accounts.update(accountId, { ownerid: null });
  // @ts-expect-error AccountState belongs to another choice domain, even though 0 and 1 are valid industry numbers.
  void accounts.update(accountId, { industrycode: AccountState.Active });
  // @ts-expect-error a plain number is not a choice value; use the generated constants.
  void accounts.update(accountId, { industrycode: 1 });
  void [ref, contactId, AccountIndustry];
}
```

## Failure and recovery

Typed code rarely hits lookup or choice validation at runtime. Dynamic callers can: an untyped payload with a wrong target (`LOOKUP_TARGET_INVALID`), a bare id for a polymorphic lookup (`LOOKUP_TARGET_REQUIRED`) or a number outside the field's choice domain (`CHOICE_DOMAIN_INVALID`) is rejected before sending, with `outcome: 'not-submitted'` and the field path in `details.fieldPath`. Server-side rejections, such as a choice value Dataverse does not accept, are `kind: 'http'` with `outcome: 'failed'`, as in the last example above. See [errors](errors.md).

## Platform references

- [Navigation properties](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/web-api-navigation-properties)
- [Create a table row using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-entity-web-api) (associating rows on create)
- [Multi-select choice columns](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/multi-select-picklist)

## Related guides

[Writing data](writing-data.md), [relationships](relationships.md), [batch](batch.md), [generated client](generated-client.md).
