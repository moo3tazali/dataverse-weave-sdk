# Codegen

`dvwe` is the command line tool (installed by the `dataverse-weave-codegen` package) that turns Dataverse table definitions into the source your application imports. It runs at development or build time and is never imported by your application. This guide covers the configuration file, the four commands, what gets written where, how drift and ownership are checked, and how to recover when a run is interrupted.

## What to use and why

Run the generator against a development environment, commit its output, and let CI verify the committed output with `check`. The alternative of reading metadata when the application starts would make a deployment's behavior depend on whichever environment it happens to reach. A reviewed, committed snapshot makes every schema change visible in a pull request and keeps builds reproducible.

The generator reads metadata for the tables you list, normalizes it into a versioned intermediate form, and emits descriptors, option-set constants, a registry and a thin client factory. It never emits credentials, tenant ids, tokens or your organization URL. See [Generated client](generated-client.md) for what the output means.

## Configuration

The configuration file is JSON, not executable code, and its default name is `dataverse.config.json` in the directory where you run the command. Parent directories are never searched. `init` creates a template without overwriting anything.

```json
{
  "output": "./src/dataverse.generated",
  "state": { "directory": "./.dataverse" },
  "entities": ["account", "contact"],
  "operations": ["WhoAmI", "new_ExampleCustomApi"],
  "connection": { "fromEnv": "DATAVERSE_CONNECTION" }
}
```

`output` is required (the `--output` flag supplies it for one run) and `entities` lists table logical names. An entry can also be an object that selects columns and relationships, `reverseLinks` leaves out one-to-many relationships, and `scopes` adds small self-contained outputs for single features; see [Feature scopes](feature-scopes.md). `state.directory` defaults to `./.dataverse`.

`naming.publisherPrefix` selects how names are derived; see [Naming](#naming). `workspaceRoot` defaults to the config directory and is the safety boundary: output and state must be distinct locations inside it, and the workspace root itself is not an allowed destination. A monorepo may set a parent `workspaceRoot` on purpose. Every path in the file, and every `--output` or `--state-directory` override, resolves relative to the config file's directory, so the same config behaves identically from any working directory. A new nested output or state path such as `./src/generated/dataverse` is created for you level by level below the workspace root; every existing level must be a plain directory (a file, symbolic link or junction anywhere between the workspace root and the destination is refused with `CODEGEN_PATH_UNSAFE`), and the whole chain is checked again at every guarded read, write, lock, journal and cleanup step, so a directory that is swapped for a link while a run is in progress stops the run instead of redirecting it.

`connection` takes one of two forms. The usual form names an environment variable that holds a connection string:

```json
{ "connection": { "fromEnv": "DATAVERSE_CONNECTION" } }
```

`fromEnv` names the variable that holds the connection string. `init` writes `DATAVERSE_CONNECTION`, and the generated server entry reads `DATAVERSE_CONNECTION` when the config has no `connection.fromEnv`. The generator reads it only for commands that need live metadata, and it parses and validates the string before any request. Values are masked in every diagnostic, and the string is never written to the output, the snapshot or the manifest.

The connection string is a list of `Key=Value` pairs separated by `;`:

- Key names are case-insensitive. Spaces around a key and around an unquoted value are ignored.
- The keys are `Url` (alias `ServiceUri`), `AuthType`, `TenantId`, `ClientId` (alias `AppId`) and `ClientSecret` (alias `Secret`). All five are required, and each may appear once. A repeated key, an unknown key, an empty key or a segment without `=` is rejected.
- `AuthType` must be `ClientSecret`.
- `TenantId` and `ClientId` must be GUIDs.
- `Url` must be an `https` origin: no path other than `/`, and no query, fragment or user information.
- A value that contains `;` or starts with a quote is wrapped in `"` or `'`. Doubling the quote character stands for one quote inside the value, and only spaces may follow a closing quote.

The shape, with placeholders only:

```text
Url=https://<org>.crm.dynamics.com;AuthType=ClientSecret;TenantId=<tenant-guid>;ClientId=<client-guid>;ClientSecret=<client-secret>
```

A missing variable fails with `CODEGEN_CONNECTION_MISSING`. A string that breaks a rule above fails with `CODEGEN_CONNECTION_INVALID`; the message names the variable and the rule, never the value.

The advanced form is for a token source you control. It takes `url` (a literal `https` origin) or `urlEnv` (the name of an environment variable that holds the origin), never both, together with `auth` of kind `provider`. `fromEnv` cannot be combined with `url`, `urlEnv` or `auth`. The provider names a module you control that exports a bearer auth provider:

```json
{ "kind": "provider", "module": "./tools/dataverse-auth.mjs", "export": "default" }
```

The config never holds secret values. A field whose name looks like a credential is rejected with `CODEGEN_CONFIG_CREDENTIALS`, and only the `*Env` names are exempt. A provider module is trusted local code and is loaded only for commands that need live metadata.

The provider entry's canonical target must remain inside the canonical `workspaceRoot`. An entry link to another workspace is rejected before module evaluation; a link whose target stays inside is accepted. The module's imported dependency graph remains trusted application code.

Active writer locks cover overlapping directory resources: a lock on an ancestor or descendant of either output or state blocks another writer, including a nested configuration with a narrower workspace. Observation is read-only and repeated after acquiring the existing exclusive locks. Disjoint siblings and nested paths without active overlap remain supported. Other writers' locks are never removed automatically; this covers accidental local concurrency, not malicious same-user filesystem races.

Metadata continuations retain the server's original URL and opaque query bytes. Origin, API version, traversal, duplicate parameter names and the original metadata resource are validated before further authentication. The private continuation transport preserves response/request/page limits, exact numeric bounds and token-specific 401 invalidation without replay. JSON continuation responses receive lexical admission before parsing: duplicate and escaped duplicate keys, unsafe prototype keys, depth above 64, numeric tokens above 256 characters and exponent magnitude above 1000 reject. Exact MinValue/MaxValue tokens remain lossless, including Int64 and decimal bounds. Source-byte limits remain enforced; JSON acquisition retains its 30-second deadline and CSDL its 120-second deadline. A custom metadata source that cannot follow a literal continuation fails closed.

`operations` selects actions, functions and Custom APIs as `Name`, `Namespace.Name` for unbound ones, or `Name@entity` for ones bound to a selected table. Operations are generated as methods on `client.operations`, and their descriptors are exported from `operations/index.ts` (not from the main `index.ts`). `forms` declares model-driven forms, either by hand or from an exported FormXML file, and is described in the [FormXML guide](../xrm/formxml.md). Saved views are not generated in V1. The generated output also includes `server.ts`, the Node server entry whose `createClient()` resolves the connection variable; see [Authentication](authentication.md#generated-server-client).

`jsdoc` controls JSDoc comments on generated entity descriptors, primary keys, columns and choice option members. It accepts three forms:

- `false` (the default): no comments and no labels. Generated files are byte-identical to earlier output.
- `true`: comments with labels in English, the same as `{ "languageCode": 1033 }`.
- `{ "languageCode": <lcid> }`: comments with labels in that Windows language code, an integer from 1 to 2147483647. Any other key in the object is rejected.

Any other value (a string, a number such as `1`, `null`, an array, `0`, or a fractional or out-of-range code) stops the run with a configuration error.

Each comment always states facts the generator holds: the logical name, the entity set, the column kind and flags, lookup targets, and for choice options the English label with its numeric value. When labels are on, entities and columns also get a `Display name` line and a `Description` line, and choice option members use the display name in the requested language. Operations have no labels.

Labels are read only from the `LocalizedLabels` entry for the requested language. `UserLocalizedLabel` is never read, so the output does not depend on the calling user's language. A label that is missing, blank, or longer than the limit is omitted; the generator never writes invented text. Choice symbol names still come from the English label, so turning labels on does not rename any generated member.

Metadata text is sanitized before it is written: comment terminators are escaped, `@` is replaced by a full-width form so no tag can start, line separators and control characters become spaces, and each text is cut to 200 code points.

Turning labels on changes the generated text, the selection fingerprint and the generation fingerprint, so the next `generate` rewrites the affected files. The language is recorded in `schema.snapshot.json` only when labels are on. Offline commands (`check --offline`) read the labels from that snapshot. If the configured `jsdoc` setting differs from the snapshot's recorded language, the run stops with `CODEGEN_SNAPSHOT_INCOMPATIBLE`; regenerate online to change the language. A targeted run (`--entity`) uses the same setting and produces the same output as a full generation.

## Naming

Generated names come from the Dataverse `SchemaName` of each table, column and key, after an optional publisher prefix is removed. `naming.publisherPrefix` selects the rule and accepts only `"strip"` (the default) or `"preserve"`. Any other value, or another key in `naming`, fails with `CODEGEN_CONFIG_INVALID`.

- `"strip"` removes a custom component's publisher prefix. Live generation reads the prefixes once from the `CustomizationPrefix` column of the `publishers` table and stores them in the snapshot, so offline regeneration reproduces the same names without the network. Only the longest matching `<prefix>_` is removed. A standard name is never changed, and a name is kept whole when removing the prefix would leave nothing or a name that starts with a digit.
- `"preserve"` keeps every prefix. It makes no request to `publishers`.

The mode is part of the committed snapshot, and offline regeneration refuses a snapshot made under the other mode.

| Generated item | Rule | `strip` | `preserve` |
| --- | --- | --- | --- |
| Entity exports (descriptor, row, create and update types) | PascalCase of the table `SchemaName` | `new_Project` becomes `Project` | `NewProject` |
| Field keys (properties of rows and patches) | camelCase of the column `SchemaName` | `StateCode` becomes `stateCode`; `dwt_ProjectCode` becomes `projectCode` | `StateCode` becomes `stateCode`; `dwt_ProjectCode` becomes `dwtProjectCode` |
| Alternate keys (under `Keys`) | The key `SchemaName`, with a custom publisher prefix stripped in `strip` mode. A prefix that is not a publisher prefix, such as `AK_`, is kept. | prefix stripped | prefix kept |
| Global choice sets and Custom API operations | Prefix stripped when the item is custom | `new_Priority` becomes `Priority` | `NewPriority` |

Built-in operations such as `WhoAmI`, local (column-level) option sets and forms keep their names in both modes. The Web API always uses the logical name on the wire (for example `statecode` or `dwt_projectcode`), whatever the property key is. Property keys and export names only spell identifiers in your code: `select`, filters, `ref`, `byKey` and patches all use the field keys.

If two names map to the same key within one entity (compared case-insensitively), or a name collides with a reserved key, generation stops with `CODEGEN_NAMING_COLLISION` and names both sources. Nothing is suffixed silently, so rename the custom column or key in Dataverse, or switch the mode, and regenerate.

Changing `publisherPrefix` changes names, so run `generate` without `--entity` after the change. That full run rewrites the files the generator owns under their new names and writes a new snapshot in the new mode. Names that were retired stay reserved (see [Retired names](#retired-names)).

## Commands

| Command | Effect | Exit codes |
| --- | --- | --- |
| `init` | Creates a config template at the chosen path. Never overwrites. | 0, or 2 |
| `generate` | Reads live metadata and writes owned files. Prints the resolved output and state paths first. | 0, or 2 |
| `generate --entity <logicalName>` | Regenerates one configured table from live metadata and keeps the other tables from the snapshot. The configuration file is unchanged. Not with `--offline`. | 0, or 2 |
| `generate --dry-run` | Reports what would change. Writes nothing. | 0, or 2 on conflicts |
| `check` | Compare live metadata with the committed output. Add `--offline` to compare with the snapshot instead; the notice says the live environment was not verified. | 0 in sync, 1 drift, 2 error |
| `diff` | Like `check`, with the semantic schema changes listed. | 0, or 2 on conflicts |

`generate`, `check` and `diff` accept `--config`, `--output`, `--state-directory` and `--offline`. `--dry-run` and `--entity` belong to `generate` only. Giving the same option twice is a `CODEGEN_USAGE` error.

- **Offline workflow (`--offline`):** Once `./.dataverse/schema.snapshot.json` is committed, `dvwe generate --offline`, `dvwe check --offline`, and `dvwe diff --offline` reproduce and verify generated code cleanly with no `DATAVERSE_CONNECTION`, no credentials, and no network access. Changing `connection.fromEnv`, `output` naming, `reverseLinks`, `scopes`, or the columns and relationships of an entity does not require live Dataverse access if the snapshot matches your `entities` and `operations` selection.
- **Online-only boundaries:** Adding a new table or operation, updating column metadata after Dataverse customization changes, changing `jsdoc` language from what the snapshot recorded, or running `generate --entity <logicalName>` all require live metadata access (`--offline` cannot discover metadata not yet in the snapshot, and `--entity` updates only that table using the remaining tables from the snapshot).

With `--offline` the commands use the committed snapshot instead of the environment. That proves the output reproduces from the snapshot, and nothing about whether any environment still matches it. There is no `--force` and no way to adopt existing files. Selected tables are reviewed configuration, not command line arguments.

`dvwe --help` or `dvwe -h` prints the command and option summary on standard output and exits 0. A missing or unknown command exits 2 with a usage error that repeats the command list. `--help` is read only as the first argument, so `dvwe generate --help` is not supported.

## Targeted regeneration

`generate --entity <logicalName>` reads live metadata for one table and merges it into the saved snapshot. Every other table keeps its snapshot content, so only that table's files and the shared artifacts it changes are rewritten. A name the environment does not return fails with `CODEGEN_ENTITY_NOT_FOUND`. It cannot be combined with `--offline`, because it needs fresh metadata.

A targeted run is refused with `CODEGEN_TARGET_SHARED` when the table's change would alter a shared artifact that other tables use, and the snapshot cannot update that artifact: a global choice set, the schema-level email facets, or, in `strip` mode, the publisher prefix list used to strip names (a changed list would rename tables the run does not read). The other tables' copies of it are known only from the snapshot, so the tool does not widen the run silently. Run `generate` without `--entity` to refresh every table. A shared choice that the target no longer uses does not refuse the run. The targeted read has no fresh copy of that choice to compare, so the snapshot copy is kept, as for any choice the target does not use; a change to such a choice needs a full `generate`.

A targeted run does not re-read the other tables, so any table whose lookups or relationships point at the target may be stale after it. The run prints a `note: warning CODEGEN_TARGET_STALE_DEPENDENTS` line that names those kept tables and recommends a full `generate`. No warning is printed when no other configured table references the target. The result of a targeted run is the same as a full generation of the same environment only when no such warning applies, and `check` and `diff` are clean afterwards.

## Retired names

Generated export names (entity descriptor, row, create and update types, choice constant and domain, and operation descriptors) are recorded with their owner in `generation.json`. A recorded name is never released. If a table leaves the configuration or is renamed, its old name stays reserved for it, so a different table cannot take that name silently: the other table gets an escalated name, for example `Widget_new_other`. The same table may reclaim its own old name later. Operation names cannot escalate, so an operation that collides with a reserved name fails with `CODEGEN_NAMING_COLLISION` and writes nothing. A malformed reservation list fails with `CODEGEN_STATE_INVALID`, and it is never ignored.

## The snapshot

`schema.snapshot.json` in the state folder is the normalized metadata the output was generated from, and it is the baseline `check` compares against. `generation.json` holds the fingerprint that ties the snapshot, the output and the manifest together. The snapshot contains your schema, so commit it to a private repository. It never contains secrets or your URL.

`diff` classifies each change. Removing a field, a table, an option value, a key or an operation, or changing a field's type, writability, requiredness, lookup targets, precision, option domain, relationship or an operation signature, is breaking. Adding tables, fields, option values, keys or operations is not breaking, although a regenerated option set can still affect an exhaustive `switch` in your code.

## What is committed

| Material | Policy |
| --- | --- |
| Generated source in `output` and `.manifest.json` | Commit. Review like application code. |
| `schema.snapshot.json` and `generation.json` | Commit, privately. |
| `.codegen.lock`, `.generation.pending.json`, `*.dwtmp` residue | Ignore. These are transient run state. |
| Tokens and secrets | Never written by the generator. |

## The shape of generated descriptors

An entity Integer column must agree with the `Edm.Int32` codec; narrower CSDL widths are contradictions. Unsupported Money `PrecisionSource` values fail generation and offline snapshot validation. Supported attribute, organization and currency policies remain distinct; missing facts never become an invented scale. Known status-to-state pairs survive partial metadata in the existing descriptor `states` map. A missing pair remains unknown, while a known state outside an available state domain is rejected.

Each table's descriptor is declared with its exact type (the header spelled out, and `fields`, `relationships`, `keys` and `binary` as `typeof` references to the same constant objects), and `schema` is declared with a registry type that points at the descriptors lazily. The types are the same ones TypeScript would infer from the object literals; they are written out so that a language service can answer `schema.`, `client.entity(` or `select('')` without checking every table's literal, which kept completions fast with hundreds of tables (see [Performance and bundles](performance-and-bundles.md#editor-responsiveness)). Do not edit the files; regenerate them. The shape is part of the generated output, not of the runtime package, so an older generated folder keeps working and only misses the speed-up.

## Check in CI

Run `check` after every merge and fail the build on drift. The helper below turns the documented exit codes and stderr into a report. It stays tiny on purpose: exit code 0 means in sync, 1 means drift, and 2 means an error whose stable code appears in `error CODE (area): message`.

<!-- snippet: examples/start/codegen.ts#codegen-check -->
```ts
export type CodegenResult = 'in-sync' | 'drift' | 'error';
export interface CodegenReport {
  readonly result: CodegenResult;
  readonly errorCode?: string;
  readonly nextStep?: string;
}
const NEXT_STEPS: Readonly<Record<string, string>> = {
  CODEGEN_RECOVERY_REQUIRED: 'restore output, manifest, snapshot and generation.json as one reviewed set from version control, or generate into fresh empty roots',
  CODEGEN_OWNERSHIP_CONFLICT: 'a generated file was edited or an unowned file collides; restore it from version control, never hand-edit generated files',
  CODEGEN_BUSY: 'another run may be active; after verifying none is, remove the leftover .codegen.lock file',
  CODEGEN_SNAPSHOT_MISSING: 'generate once from live metadata and commit schema.snapshot.json before using --offline',
  CODEGEN_SNAPSHOT_INCOMPATIBLE: 'the committed snapshot was made for a different selection; generate from live metadata',
  CODEGEN_CONFIG_CREDENTIALS: 'remove the credential-looking value from the config and name an environment variable instead',
};
/** Exit codes: 0 in sync, 1 drift, 2 any error. Errors print `error CODE (area): message` on stderr. */
export function interpretCodegenRun(exitCode: number | null, stderr: string): CodegenReport {
  if (exitCode === 0) return { result: 'in-sync' };
  if (exitCode === 1) return { result: 'drift' };
  const code = /error (CODEGEN_[A-Z_]+) \(/.exec(stderr)?.[1];
  const nextStep = code === undefined ? undefined : NEXT_STEPS[code];
  return {
    result: 'error',
    ...(code === undefined ? {} : { errorCode: code }),
    ...(nextStep === undefined ? {} : { nextStep }),
  };
}
export function runCodegenCheck(configPath: string, offline: boolean): CodegenReport {
  const args = ['dvwe', 'check', '--config', configPath, ...(offline ? ['--offline'] : [])];
  const run = spawnSync('npx', args, { encoding: 'utf8' });
  return interpretCodegenRun(run.status, run.stderr);
}
```

Do not run `generate` and `check` concurrently, and do not build while a generation is running. CI should serialize generate, then check, then build.

## Facts, diagnostics and unknowns

Generation reads, per table, its kind (`TableType`, `DataProviderId`, `IsOptimisticConcurrencyEnabled`), numeric bounds, the money precision source, the state of each status, image capability, and, when `email` is selected, the tables an email may be regarding and each party column may reference. A fact the response does not carry is **not guessed**: it is left out and reported as a diagnostic in the snapshot (`table-type-unavailable`, `table-type-unrecognized`, `precision-source-unrecognized`, `status-state-incomplete`, `facet-source-unavailable`, `facet-target-not-selected`, `facet-navigation-unresolved`, `reserved-name`). The runtime then treats the fact as unknown. A table whose kind could not be established is therefore refused for atomic changesets and `upsert` until you regenerate against a server that reports it. The owner is the documented example of a lookup with a base-typed navigation. Microsoft documents three navigations for an owned table: `ownerid` (typed to the base type `principal`, which `systemuser` and `team` derive from; the `owner` table), `owninguser` (`systemuser`) and `owningteam` (`team`), each with one referenced table, and a write binds either derived table through `ownerid` (`ownerid@odata.bind` to `systemusers(...)` or `teams(...)`). The generator therefore emits `owninguser` and `owningteam` as ordinary single-target relationships, and the Owner-type column `ownerid` as a typed lookup field that lists every target and binds each through the column's only relationship row (the one that references the base table). That rule applies only to a column whose metadata type is Owner, and only when no relationship row names a target directly; an ambiguous or missing row leaves the column read-only with a `lookup-navigation-unresolved` diagnostic. Written as `ref('systemuser', id)` or `ref('team', id)`. The `ownerid` navigation is not a relationship even when you select the `owner` table: Microsoft types it as the base type `principal`, which documents only the `ownerid` property, whereas an expansion selects the target's primary key and primary name (`name` for the `owner` table), and a relationship cannot restrict its columns. It is left out with a `polymorphic-navigation` diagnostic, decided from the column's metadata type (Owner), not its name. (Selecting the `owner` table also cannot be combined with CSDL-checked `operations`, because the document names that type `principal`.) A navigation that several different tables share through one lookup column cannot be a relationship either, because a relationship names exactly one target; whether a navigation is shared is decided from every metadata row of the table, never from your selection, and such a navigation is left out of the generated `relationships` with a `polymorphic-navigation` diagnostic. A lookup with one navigation per target (`parentcustomerid_account`, `parentcustomerid_contact`) is unaffected: each navigation is a typed relationship. Two relationships on the same navigation that are NOT one lookup column shared by several tables are ambiguous metadata, and generation fails with `CODEGEN_METADATA_INVALID`.

**Shared lookup navigations.** Dataverse metadata can name one navigation property for several targets of a lookup while the CSDL document types that property as only one of them. For example, `queue` and `systemuser` can share a navigation that the document types as `queue`. With `operations` selected, generation reconciles that one case before it compares the metadata with the document:

- Targets the document supports are unchanged.
- Each other target stays readable but loses the navigation, so it cannot be written. The generated write type leaves it out, and an untyped write fails with `LOOKUP_NAVIGATION_MISSING` before any request (see [Lookups and choices](lookups-and-choices.md)).
- The matching one-to-many relationship on that target is left out when the document does not expose it.
- The lookup is reported once as `shared-navigation-reconciled`.

Every other disagreement still fails with `CODEGEN_CSDL_MISMATCH`: a lookup with one target, separate navigations, a collection navigation, no supported target, an ambiguous type name, or an exposed relationship of the wrong type. The reconciliation makes no extra request, and `--offline` runs reuse the reconciled result from the snapshot.

A bound that equals the type's own range is dropped, a bound that contradicts its column (inverted, or fractional for an integer) stops generation with `CODEGEN_METADATA_INVALID`, and a selected table named `__proto__` stops it with `CODEGEN_NAME_UNSUPPORTED`. When operations are selected, the generator also checks the CSDL document against the metadata: a column whose Edm type contradicts its kind, or a navigation whose target or cardinality differs, fails with `CODEGEN_CSDL_MISMATCH` and a per-fact list. An alternate key that the environment marks inactive is excluded from the generated upserts and reported as a `key-inactive` diagnostic. An attribute whose `SourceType` is not one of 0 (simple), 1 (calculated), 2 (rollup), 3 (formula) or 4 (prompt) is dropped and reported as `unknown-source-type`; it is never coerced to a simple column. Formula and prompt columns are server-computed: they are read, never written, and do not enable rollup recalculation.

The snapshot format changed with these facts. An older snapshot is refused with `CODEGEN_SNAPSHOT_INCOMPATIBLE`; run `generate` against live metadata once to replace it.

## Failure and recovery

Generation is built so that an interrupted or conflicting run never leaves you guessing which files are trustworthy. Every file the generator wrote is listed in `.manifest.json` with its hash. It refuses to overwrite a file it does not own and a file it owns that you edited. It writes files, then the snapshot, and writes the manifest last, with a journal in the state folder while it works.

| Code | What happened | Recovery |
| --- | --- | --- |
| `CODEGEN_OWNERSHIP_CONFLICT` | An unowned file collides with output, or an owned file was edited. | Restore the file from version control, or choose a fresh output root. |
| `CODEGEN_RECOVERY_REQUIRED` | A previous run was interrupted, or the manifest, `generation.json` and `schema.ts` carry different fingerprints. | Restore output, manifest, snapshot and `generation.json` together from version control, or generate into a fresh empty root and review the diff. |
| `CODEGEN_BUSY` | A lock file is present. | Confirm no run is active, then remove the leftover `.codegen.lock`. A lock is never cleared automatically. |
| `CODEGEN_SNAPSHOT_MISSING`, `CODEGEN_SNAPSHOT_INCOMPATIBLE` | `--offline` has no usable snapshot for this selection. | Generate once from live metadata and commit the result. |
| `CODEGEN_ENTITY_NOT_FOUND` | A listed table does not exist in the environment. | Fix the name or point at the right environment. |
| `CODEGEN_AUTH_FAILED`, `CODEGEN_ACQUISITION_FAILED` | Credentials or metadata retrieval failed. | Check the environment variables and the application user's rights. |
| `CODEGEN_TARGET_SHARED` | A `--entity` run would change a shared choice set, the email facets, or (in `strip` mode) the publisher prefix list that other tables use. | Run `generate` without `--entity` to refresh every table. |
| `CODEGEN_TARGET_STALE_DEPENDENTS` (warning, printed as `note:` and does not fail the run) | A `--entity` run kept other tables that reference the target; they may be stale. The line names them. | Run `generate` without `--entity` to refresh every table. |
| `CODEGEN_STATE_INVALID` | `generation.json` holds malformed name reservations. | Restore `generation.json` from version control with the snapshot and manifest. |
| `CODEGEN_PATH_UNSAFE`, `CODEGEN_NAMING_COLLISION` | A path left the workspace (an output or state path, or an auth provider module that lies or resolves outside it) or two names collide. | Fix `output`, `state` or the selection; keep the auth provider module inside the workspace root. |
| `CODEGEN_MANIFEST_INVALID` | The ownership manifest is unusable, so it grants no ownership. Reported by `check` and `generate` as a blocker. | Restore the manifest from version control. |
| `CODEGEN_CONFIG_INVALID`, `CODEGEN_CONFIG_CREDENTIALS`, `CODEGEN_CONFIG_UNREADABLE`, `CODEGEN_CONFIG_EXISTS` | The config file fails validation, holds a field that looks like a credential, cannot be read, or `init` would overwrite an existing file. | Fix the field the message names, move the secret into the environment variable that `connection.fromEnv` names, or choose another path for `init`. |
| `CODEGEN_CONNECTION_MISSING`, `CODEGEN_CONNECTION_INVALID` | The environment variable that holds the connection string is not set or is not a valid connection string. | Set the variable to a connection string in the documented form. |
| `CODEGEN_FORMXML_UNREADABLE`, `CODEGEN_FORMXML_PATH_UNSAFE`, `CODEGEN_FORMXML_INVALID`, `CODEGEN_FORM_INVALID` | A configured FormXML file cannot be opened, is not a regular UTF-8 file within the size limit, or leaves the workspace; or the FormXML or a manual form declaration is not usable. | Fix the path or file the message names, then regenerate. |
| `CODEGEN_CSDL_INVALID`, `CODEGEN_CSDL_MALFORMED`, `CODEGEN_CSDL_TOO_LARGE`, `CODEGEN_CSDL_DOCTYPE_REJECTED`, `CODEGEN_CSDL_ENTITY_REJECTED` | The CSDL document is not well-formed or exceeds a limit, contains a DOCTYPE or entity declaration, or has an element the parser rejects. The message gives the line and column. | Run `generate` again so the metadata is fetched afresh. If it repeats, report it with the line and column. DTDs and entity declarations are never accepted. |
| `CODEGEN_CSDL_MISMATCH` | When operations are selected, a column's Edm type or a navigation's target or cardinality differs from the metadata. The message lists each fact. A shared lookup navigation is reconciled first (see above). | Regenerate against the current environment, then review the operation selection. |
| `CODEGEN_FORMXML_MALFORMED`, `CODEGEN_FORMXML_TOO_LARGE`, `CODEGEN_FORMXML_DOCTYPE_REJECTED`, `CODEGEN_FORMXML_ENTITY_REJECTED` | The FormXML document breaks the same well-formedness, size or declaration rules as CSDL. | Export the form again from the environment as a plain XML document with no DOCTYPE or entity declarations, then regenerate. |
| `CODEGEN_METADATA_INVALID`, `CODEGEN_METADATA_INCOMPLETE`, `CODEGEN_METADATA_LIMIT` | Metadata contradicts itself (for example a bound that contradicts its column, or two conflicting relationships on one navigation), lacks a value the generator needs (such as a schema name or the primary id column), or exceeds a request, page, row or attribute limit. | Review the environment's metadata for the named table, then regenerate. |
| `CODEGEN_NAME_UNSUPPORTED` | A selected table or name cannot be generated, for example a table named `__proto__`. | Rename the table or choose a different selection. |
| `CODEGEN_NAMING_COLLISION` | Two generated names collide. | Adjust the naming configuration or the selection. |
| `CODEGEN_SNAPSHOT_INVALID` | The snapshot is malformed at the named path. | Regenerate from live metadata, or restore the reviewed snapshot from version control. |
| `CODEGEN_SCHEMA_INVALID` | The projected schema failed runtime validation. The message includes the validator's reason. | Regenerate. If it repeats, report it with the message. |
| `CODEGEN_OPERATION_TYPE_UNSUPPORTED`, `CODEGEN_OPERATION_NOT_FOUND`, `CODEGEN_OPERATION_AMBIGUOUS`, `CODEGEN_OPERATION_ENTITY_NOT_SELECTED` | A configured operation cannot be generated: its kind is unsupported, it is not in the CSDL document, it matches more than one operation, or its entity is not in the selection. | Correct the operation entry; qualify an ambiguous name with a namespace. |
| `CODEGEN_TARGET_UNSUPPORTED`, `CODEGEN_TARGET_OFFLINE`, `CODEGEN_ENTITY_INVALID`, `CODEGEN_ENTITY_NOT_CONFIGURED` | `--entity` was combined with configured operations or with `--offline`, names something that is not a logical name, or is not in the configured entities list. | Run `generate` in full, or correct the `--entity` value and the config. |
| `CODEGEN_USAGE` | The command line is not valid. | Read the usage text printed with the error. |
| `CODEGEN_INTERNAL` | An internal invariant failed. It is not caused by your input. | Report it with the command and the error text. |

The codes listed here are the `CODEGEN_*` codes the CLI can print. Codegen errors are CLI errors, printed as `error CODEGEN_… (area): …`; they are not `DataverseError` values, so the `kind` and `outcome` fields in [errors](errors.md) do not apply to them.

Nonmutating commands never create locks, journals or directories, and if they see an active writer or an unfinished journal they report it instead of a false "in sync". The tool does not promise safety against a hostile process on the same machine or atomicity on network file systems. It supports local file systems. The supported assumption is the one the contract states: a trusted local user, local file systems, accidental concurrent runs. The ancestry is checked immediately before each operation, but Node offers no directory-handle based file access, so a process that swaps a directory above the output or state root into the instant between a check and the system call is outside the guarantee. Replacing a staged file and releasing a lock are safe even then (they are bound to the staged name and to the run's token); creating a staging file and deleting by path (obsolete files, the journal) are the residual operations, so do not generate into a workspace whose parent directories other users can write. When the chain is no longer intact at cleanup time the tool leaves its lock, journal and staging files where they are rather than deleting through the changed path, and the next run reports them. A metadata continuation (`@odata.nextLink`) is checked exactly as received before it is decoded or followed: it must be on this environment's origin and the `v9.2` Web API root, without user information, a fragment, backslashes, dot or empty path segments, encoded separators or undecodable escapes, and its query parameter names must not repeat (the admitted metadata continuation profile rejects repeated names with `CODEGEN_METADATA_INVALID`).

Next, read [schema drift](schema-drift.md) for what to do when `check` reports a difference, and [generated client](generated-client.md) for the output. Microsoft's pages on [querying metadata](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api) and [Custom API actions](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/use-web-api-actions) describe the sources.

### Stable facts and composable operation results

Generated schemas retain descriptor ABI v1 and original registered entity/field identities. Schema, operation and form fact admission rejects getters/setters (even constant getters), custom prototypes, functions, forbidden cycles, excessive nesting and oversized fact objects before evaluating accessors. Ordinary plain/null-prototype records and native arrays are validated; registration freezes owned facts without replacing entity/field identities. Mutable advanced operation descriptors remain revalidated; this is not a guarantee against arbitrary hostile Proxies.

For eligible composable collection Functions, the generator emits a private companion in the operation file and registers it through the `registerOperationResultFacts` generated-support helper in the existing `/query` seam. It references that exact operation and result type, and imports the actual registered entity descriptor for entity results. Complex/scalar companions contain no entity header or fabricated identity. The lazy operations engine admits only the category's approved query subset; see [operation composition](operations.md#composable-collection-functions).

### Native metadata text admission

Native metadata continuations and CSDL retrieval reject malformed or truncated UTF-8 bytes with `CODEGEN_ACQUISITION_FAILED` before accepting text. Valid multibyte characters may span response chunks. Continuations retain the existing exact numeric lexemes, duplicate/unsafe-key rejection, parser and byte limits, opaque URL identity, authentication and deadlines. A custom transport still owns its raw-text and response-bound contract.
