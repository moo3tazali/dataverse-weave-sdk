# Feature scopes and small bundles

A generated client describes every table you configured, and `createClient` installs every engine. With a bundler that splits code, a page downloads only what it uses. A single file cannot do that: a model-driven form script or an HTML web resource built as one IIFE carries everything it can reach. This guide shows the three ways to make that file smaller: select columns and relationships, generate a scope for one feature, and create a client with only the engines you call.

## What to use, and why

- **Your app splits code (Vite, webpack or Next.js with chunks).** You need none of this. Engines are already separate chunks. Select columns if the schema itself is large.
- **One feature is built as a single file.** Generate a [scope](#generate-a-scope) for it.
- **You need every table but few engines.** Use [`createCoreClient`](#choose-the-engines-yourself) with your existing schema.
- **You need only the user id or `openUrl` in a form script.** Import the [independent XRM functions](../xrm/host-guide.md#use-one-host-function-without-a-context). They need no schema and no client.

## Select columns and relationships

An entry of `entities` is a logical name, or an object that narrows the table:

```json
{
  "output": "./src/dataverse.generated",
  "entities": [
    "contact",
    { "name": "account", "columns": ["revenue", "industrycode"], "relationships": ["primarycontactid"] }
  ],
  "reverseLinks": false
}
```

- `columns` lists column logical names. Left out, the table keeps every column.
- `relationships` lists navigation property names. Left out, the table keeps every relationship, except the lookups of columns you did not select.
- `reverseLinks` controls one-to-many relationships. They are often the largest part of a table such as `account`. `false` leaves them out, and a list keeps only the ones you name, for example `["contact_customer_accounts"]`. Lookups stay either way. A table with its own `relationships` list keeps exactly that list.

The generator always keeps what the types and requests depend on: the primary id and name, the columns of alternate keys, columns that a create must have, `statecode` together with `statuscode`, the lookup column of every listed relationship, and the columns your forms use.

The snapshot still holds the complete tables. You can change a selection and run `dvwe generate --offline`; no connection is needed. A name that the snapshot does not contain stops the run with `CODEGEN_CONFIG_INVALID` and its path in the config, and nothing is written.

## Generate a scope

A scope is a second, self-contained output for one feature. It has its own tables, schema and client, and leaves the main output as it is.

```json
{
  "output": "./src/dataverse.generated",
  "entities": ["account", "contact", "email", "systemuser"],
  "operations": ["WhoAmI"],
  "forms": [{ "name": "account-main", "entity": "account", "attributes": ["name", "statecode"], "controls": { "name": "name" } }],
  "scopes": {
    "accounts": {
      "entities": [{ "name": "account", "columns": ["revenue"], "relationships": ["primarycontactid"] }],
      "engines": []
    },
    "account-form": {
      "entities": [{ "name": "account", "columns": [] }],
      "forms": ["account-main"],
      "engines": []
    }
  }
}
```

| Option | Meaning |
| --- | --- |
| `entities` | Required. The same entries as above. Every table must also be in the `entities` of the config. The columns of the main output do not limit a scope. |
| `forms` | Names from `forms` of the config. The scope gets its own `xrm.ts`; an empty list gives `xrm.ts` without forms. The columns of a form are added for you. |
| `operations` | Entries from `operations` of the config, spelled the same way. If an operation returns a table, list that table in `entities`. |
| `email` | `true` adds the facts that `client.activities.email` needs. |
| `reverseLinks` | `false` leaves out one-to-many relationships; a list keeps only the named ones. |
| `engines` | The engines of the scope's client: `search`, `sql`, `views`, `fetchXml`. Operations and email are added when the scope selects them. **Left out, the scope has the complete client with every engine.** Use `[]` for the smallest one. |

The files are in `scopes/<name>/` of the output, with the same names as the main output. Import the scope instead of the main folder:

<!-- snippet: examples/platform/scopes.ts#scope-client -->
```ts
import { Account, createClient } from '../../dataverse.generated/scopes/accounts/index.js';

const client = createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' } });

export async function largestAccounts() {
  const page = await client.entity(Account).query((q) =>
    q.select('name', 'revenue').expand('primarycontactid', (c) => c.select('fullname'), { as: 'contact' })
      .orderBy('revenue', { direction: 'desc' }).top(10));
  return page.items.map((row) => ({ name: row.name, contact: row.contact?.fullname ?? null }));
}
```

Tables that a scope only points at, such as `contact` above, are lookup targets. You can filter by them, write them and expand their primary name. They have no descriptor and no handle:

<!-- snippet: examples/platform/scopes.ts#scope-lookup -->
```ts
import { guid } from 'dataverse-weave';
export async function setPrimaryContact(accountId: string, contactId: string) {
  // contact is only a lookup target in this scope, so there is no Contact descriptor: name the table in the type argument.
  await client.entity(Account).update(guid(Account, accountId), { primarycontactid: guid<'contact'>(contactId) });
}
```

Everything the scope leaves out is a compile error, and `client.entity('contact')` fails with `ENTITY_UNKNOWN` in JavaScript:

<!-- snippet: examples/platform/scopes.ts#scope-rejected -->
```ts
export function whatTheScopeLeavesOut() {
  // @ts-expect-error the column is not in the scope
  void client.entity(Account).query((q) => q.select('creditlimit'));
  // @ts-expect-error the scope was generated with "engines": []
  void client.search;
}
```

A form script uses the `createXrmContext` of its scope:

<!-- snippet: examples/xrm/dom/functions.ts#core-context -->
```ts
import { createXrmContext } from '../../../dataverse.generated/scopes/account-form/xrm.js';
import { AccountMainForm } from '../../../dataverse.generated/scopes/account-form/forms/account-main.js';

export function onLoad(event: Xrm.Events.EventContext) {
  const xrm = createXrmContext({});
  const form = xrm.form(event, AccountMainForm);
  form.control('name').setDisabled(form.field('statecode').getValue() !== 0);
}
```

Do not import a scope and the main folder in the same file. Descriptors belong to the schema they were generated with, so a client refuses a descriptor of the other one with `ENTITY_DESCRIPTOR_MISMATCH`, and the bundle would carry both.

`dvwe check` and `dvwe diff` cover scopes like every other generated file. Removing a scope from the config removes its files on the next `generate`.

## Choose the engines yourself

`createCoreClient` takes the options of `createDataverseClient` and a list of engines. Reads, writes, `raw` and `withCaller` are always there:

<!-- snippet: examples/platform/scopes.ts#core-client -->
```ts
import { createCoreClient, fetchXmlEngine, searchEngine } from 'dataverse-weave';
import { schema } from '../../dataverse.generated/index.js';

export const searchClient = createCoreClient({
  url: 'https://example.crm.dynamics.com',
  auth: { kind: 'session' },
  schema,
  engines: [searchEngine, fetchXmlEngine],
});
```

| Engine | Installs |
| --- | --- |
| `searchEngine` | `client.search` |
| `sqlEngine` | `client.sql` |
| `viewsEngine` | `client.views` |
| `fetchXmlEngine` | `client.fetchXml` |
| `operationsEngine` | `client.operations` |
| `activitiesEngine` | `client.activities` |

A module you did not install is missing from the type and from the object. An unknown or repeated engine fails with `CONFIG_INVALID` when the client is created. Each installed module behaves exactly as it does in the complete client. `createBatch`, `createOperations` and `createFetchXmlClient` accept a core client; they bring their own code, so they need no engine.

For a model-driven form, `createCoreXrmContext` from `dataverse-weave/xrm` takes the same `engines` list.

## Build one file

In the Vite config, set `build.lib` with your entry, a `name` and `formats: ['iife']`. Vite then writes one file, and no option to inline dynamic imports is needed. To put the file in an HTML web resource, place its content in a `<script>` element and replace `</script` in the content by `<\/script`.

Before `0.1.0-beta.6` this build failed for a file that used the package without the complete client.

These are single IIFE files built by Vite 8 from the packed packages, and executed in a headless browser against a stub `fetch`. No figure comes from a live environment.

| File | Minified | Gzip |
| --- | --- | --- |
| Generated client, 100 synthetic tables, one query | 920 kB | 97.8 kB |
| The same schema with `createCoreClient` and no engines | 820 kB | 67.9 kB |
| The same query from a scope of one table | 149 kB | 46.5 kB |
| A create from a scope of 12 tables | 158 kB | 47.3 kB |
| Generated client, small schema, one query | 258 kB | 77.6 kB |
| The same query from a scope of one table | 150 kB | 46.8 kB |
| A file download with `createCoreClient`, small schema | 157 kB | 47.9 kB |
| Form script with the complete `createXrmContext` | 334 kB | 99.0 kB |
| Form script from a scope | 229 kB | 68.4 kB |
| Core client with Search | 172 kB | 53.5 kB |
| `currentUserId` alone | 5 kB | 2.1 kB |
| `openUrl` alone | 5 kB | 2.3 kB |

Most of a large file is the schema: a table selection saves more than an engine selection. The runtime of a scope without engines is about 140 kB minified, because reads and writes, with their validation, are always included. A scope also gives the compiler less to check.

## Failure and recovery

- `CODEGEN_CONFIG_INVALID` names the path, for example `scopes.accounts.entities.account.columns`. Fix the name and run `generate` again. The previous output is untouched.
- "the snapshot has no email facts" means that `email` is not in the `entities` of the config. Add it and run `generate` with a connection.
- A property that exists in the main client is missing in the scope. Add the column, relationship or engine to the scope, then run `dvwe generate --offline`.

## Related guides

[Codegen](codegen.md) covers the config file and the commands. [Performance and bundles](performance-and-bundles.md) has the sizes of a build with code splitting. The [XRM host guide](../xrm/host-guide.md) covers form scripts and web resources.
