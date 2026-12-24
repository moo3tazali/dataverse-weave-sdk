# Generated client

The generated client is the normal way to use Dataverse Weave. The generator turns the tables you selected into a small folder of ordinary TypeScript: one descriptor per table, constants for option sets, a registry that lists everything, and a thin `createClient` that binds your schema to the runtime. This guide explains what is in that folder, what the types guarantee, and where the guarantees stop.

## What to use and why

Use `client.entity(Account)` with the generated descriptor rather than strings. The descriptor carries the logical name, entity set name, field kinds, lookup targets, navigation names, choice values, alternate keys and file or image columns, so you never repeat them. Field keys are literal unions, which gives autocomplete and rejects typos at compile time. A key is the property name you use in code; it can differ from the column's logical name, which appears only on the wire, in FetchXML, in SQL text and in search. A lower-level `createDataverseClient({ schema, ...options })` exists from `dataverse-weave` for hand-authored schemas and tests, but the generated `createClient` is the default path and takes no schema argument.

Nothing in the generated folder talks to Dataverse. It is data and types, loaded like any other module. The generator is development tooling and is never imported at runtime.

## What the folder contains

`server.ts` is the Node.js and NestJS entry point: its `createClient()` resolves `DATAVERSE_CONNECTION` (or your configured `connection.fromEnv` variable) when called without `url`/`auth`, and still accepts `{ timeoutMs }` or explicit `{ url, auth }`. `index.ts` and `client.ts` are portable (zero Node.js or XRM imports): `client.ts` holds the core `createClient({ url, auth })` factory, and `index.ts` re-exports that factory alongside the registry, entity descriptors, and choice constants. `schema.ts` builds the registry. `entities/` holds one descriptor per table together with its `Row`, `Create` and `Update` types. `choices/` holds branded option constants and their domains. `operations/` appears when you select actions, functions or Custom APIs. `xrm.ts` and `forms/` appear only when you select forms, and neither `index.ts` nor `server.ts` imports them, so a backend stays free of host types. The `.manifest.json` file records ownership and is never imported. [Codegen](codegen.md) covers how the folder is produced and protected.

### Which generated entry point should I import?

| Entry file | Safe in browsers? | When to use |
| --- | --- | --- |
| `./dataverse.generated/server.js` | **No** (imports `dataverse-weave/node`) | Node.js services, NestJS providers, CLIs, workers (`createClient()` reads `DATAVERSE_CONNECTION`). |
| `./dataverse.generated/client.js` or `index.js` | Yes | Dataverse Web Resources, Vite dev/prod builds, standalone SPAs, Edge runtimes, or explicit `{ url, auth }` servers. |
| `./dataverse.generated/xrm.js` | Yes (XRM host only) | Power Apps model-driven forms (`@types/xrm` required; exclude from backend `tsconfig.json`). |
| `./dataverse.generated/scopes/<name>/index.js`, `server.js` or `xrm.js` | As above | One feature with its own tables, forms and engines; see [Feature scopes](feature-scopes.md). |
| `./dataverse.generated/operations/index.js` | Yes | Importing generated operation descriptors individually outside `client.operations.*`. |

## Metadata facts in the descriptors

Besides names, kinds and flags, a generated descriptor carries the facts the SDK enforces locally. Each is read from your organization's metadata when you generate, and an **absent fact means "not established"**, never "supported":

| Fact | Where | Used for |
| --- | --- | --- |
| Table profile `{ kind, concurrency? }` (standard, elastic, virtual) | `header.profile` | atomic changesets, `upsert`, explicit ETags |
| `min` / `max` (exact) | numeric fields | local range check before sending |
| `precisionSource` and `precision` | money and decimal fields | which scale, if any, is enforced locally |
| `states` (status to state) | the status choice domain | a status written with the wrong state is rejected |
| `full` / `primary` | image columns | whether a full-size image exists |
| `primaryKey` (the table's own name) | the primary-key field (`accountid`) | the key is a read-only, filterable field typed `Guid<'account'>`, never null, and absent from create and update |
| email facet | `schema.facets.activities.email` | which tables an email may be regarding and which tables each party column accepts, with their bind navigation names |

Facts are validated when the module that uses them reads them, and a malformed one fails with `SCHEMA_INVALID` instead of being ignored. A facet version this package does not know fails with `SCHEMA_FACET_UNSUPPORTED`. A column or relationship may have any name Dataverse allows, including `constructor` or `prototype`; only `__proto__` cannot be represented and is left out with a `reserved-name` diagnostic.

## The registry

The registry is a sealed, deeply frozen object of plain data. You can print it at startup or assert on it in a test, which makes it the inspectable record of what your build was generated from. Its `fingerprint` changes when the generated output changes, and `abi` is the schema contract version the runtime checks. A runtime that does not understand an `abi` rejects the schema with `SCHEMA_ABI_UNSUPPORTED` before any request.

<!-- snippet: examples/start/generated-client.ts#generated-registry -->
```ts
/** The registry is plain, frozen data you can inspect in a test or a startup log. */
export function describeRegistry() {
  return {
    entities: Object.keys(schema.entities), // ['account', 'contact']
    operations: Object.keys(schema.operations),
    fingerprint: schema.fingerprint, // changes whenever regenerated output changes
    abi: schema.abi,
  };
}
```

The registry holds only descriptors that you selected. Asking the client for a table you did not generate fails with `ENTITY_UNKNOWN`, and passing a descriptor that is not the registered one fails with `ENTITY_DESCRIPTOR_MISMATCH`. Nothing is traversed or fetched on your behalf.

## Descriptors

A descriptor is a constant, not a class. Reading it is how you discover what was generated.

Descriptor names come from each table's SchemaName in PascalCase. Under the default `naming.publisherPrefix: "strip"`, a custom table loses its publisher prefix (`new_project` becomes `Project`); under `"preserve"` it keeps it (`NewProject`). The generated `Row`, `Create` and `Update` types take the descriptor's base name. If two names collide, generation stops with `CODEGEN_NAMING_COLLISION`; nothing is suffixed silently. The name is a generated identifier only: the runtime always addresses the table by its logical name.

The key in the example above is the synthetic fixture's; with a real table and a stripped publisher prefix, an alternate key is its SchemaName minus that prefix.

Property keys follow the same kind of rule. A column key is the camelCase of its SchemaName (`PrimaryContactId` becomes `primaryContactId`, `StateCode` becomes `stateCode`). Only a custom column loses its publisher prefix, and only in `strip` mode. A key is never the wire name: the Web API, FetchXML, SQL and search always use the logical name (`primarycontactid`). Relationship properties are keyed by their Web API navigation name (`Account.Relationships.primarycontactid`), not camelCased. Alternate keys under `Keys` keep their SchemaName after the same prefix rule, so underscores stay. [Codegen naming](codegen.md#naming) has the full table.

<!-- snippet: examples/start/generated-client.ts#generated-descriptor -->
```ts
export function describeAccount() {
  return {
    logicalName: Account.header.logicalName, // 'account'
    entitySet: Account.header.entitySetName, // 'accounts'
    fieldNames: Object.keys(Account.fields),
    relationshipNames: Object.keys(Account.Relationships),
    alternateKeys: Object.keys(Account.Keys), // ['new_externalref_key']
  };
}
```

Only runtime-needed facts are in it. Localized labels, raw metadata ids, generator versions and unused relationship graphs are deliberately left out, which keeps the registry small and keeps tree shaking effective.

## Types you get for free

`AccountCreate`, `AccountUpdate` and `AccountRow` are derived from the descriptor. Columns the table requires on create (SystemRequired and creatable, excluding platform-defaulted columns) are required in `AccountCreate`, read-only columns cannot be written, Money and Decimal use exact decimal text, lookups and choices are typed to their targets and domains, and projections narrow the row type to what you selected.

<!-- snippet: examples/start/generated-client.ts#generated-dtos -->
```ts
export const draftAccount: AccountCreate = {
  newExternalref: 'EXT-2001', // required on create, so the type demands it
  name: 'Example Account',
  revenue: money('99.50'),
  industrycode: AccountIndustry.Accounting,
};
export const accountPatch: AccountUpdate = { name: 'Renamed', statecode: AccountState.Inactive };
export function label(row: Pick<AccountRow, 'id' | 'name'>): string {
  return `${row.name ?? '(unnamed)'} [${row.id}]`;
}
```

There are two ways to reach the same handle. The descriptor form is the normal one. The registered logical name form exists for runtime selection, for example when a table name arrives as data.

<!-- snippet: examples/start/generated-client.ts#generated-entry-points -->
```ts
export async function twoWaysToTheSameHandle(client: AppClient) {
  const byDescriptor = client.entity(Account); // normal path: no logical-name strings to repeat
  const byName = client.entity('account'); // registered logical name, for runtime selection
  const accountId: Guid<'account'> = guid(Account, '00000000-0000-0000-0000-000000000001');
  const contactId: Guid<'contact'> = guid(Contact, '00000000-0000-0000-0000-000000000002');
  return { byDescriptor, byName, accountId, contactId };
}
```

## Failure and recovery

The most useful failures are the ones the compiler reports. The cases below are real compile errors that are kept in the documentation build with `@ts-expect-error`, so they stay true: an unknown field, a number where exact money text is required, a write to a read-only column, and an id from the wrong table.

<!-- snippet: examples/start/generated-client.ts#generated-negative -->
```ts
export function rejectedAtCompileTime(client: AppClient) {
  const accounts = client.entity(Account);
  const contactId = guid(Contact, '00000000-0000-0000-0000-000000000002');
  return [
    // @ts-expect-error 'nope' is not a field of account, so the projection is rejected
    accounts.query((q) => q.select('nope')),
    // @ts-expect-error revenue is exact decimal text; a JavaScript number is rejected
    accounts.create({ newExternalref: 'EXT-2002', revenue: 1250.25 }),
    // @ts-expect-error createdon is read-only, so it cannot be written
    accounts.update(guid(Account, '00000000-0000-0000-0000-000000000001'), { createdon: instant('2026-01-01T00:00:00Z') }),
    // @ts-expect-error a contact id is not an account id
    accounts.update(contactId, { name: 'Wrong table' }),
  ];
}
```

The compiler cannot see the service, though. If the environment changes after generation, a value or a column can disagree with the descriptor at runtime. The SDK never repairs that silently: it reports a mapping error, an unknown choice or a lookup target outside the registry, and you decide. [Schema drift](schema-drift.md) lists each case and the options, and `check` in [codegen](codegen.md) finds drift before runtime does.

Generated output is not hand-edited. If a name or type is wrong, change the selection in `dataverse.config.json` or the table in Dataverse, then regenerate. A locally edited generated file blocks the next generation on purpose.

Continue with [reading data](reading-data.md), [writing data](writing-data.md), or [the quickstart](../getting-started/quickstart.md). Microsoft's [metadata reference](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api) describes the table definitions the generator reads.
