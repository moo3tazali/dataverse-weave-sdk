# dataverse-weave documentation

Dataverse Weave is a typed, tree-shakeable client for the Microsoft Dataverse Web API, with exact numbers and dates, honest handling of unknown write outcomes, batch, FetchXML, Search, SQL, saved views, operations, email, files, and a typed layer for model-driven form scripts (XRM). This is the single canonical documentation set; every code sample in it is compiled against the packed package.

The public Beta packages (`0.1.0-beta.6`) are available under the npm dist-tag `next`. Automated live Dataverse Web API and custom-operations suites and `34/34` automated read-only model-driven XRM browser cases have passed against a non-production environment alongside local Windows offline certification; `5` manual XRM cases (`XRM-003`, `XRM-004`, `XRM-023`, `XRM-024`, `XRM-034`) and live Mobile Offline host end-to-end validation remain `NOT_RUN` (deferred for the current prerelease scope), `331/453` XRM catalog members carry the contract-test-only flag outside the `34` live browser cases. The [versioning policy](project/versioning-and-deprecation.md) and the [release process](project/release-process.md) describe how releases progress. Where a guide covers a feature that is only partly shipped or deferred, the guide and [XRM Client API coverage](xrm/coverage.md) say so.

## Which environment am I using?

| Your runtime host | Import generated `createClient` from | Authentication & connection setup | Guide |
| --- | --- | --- | --- |
| **Node.js backend, worker, or CLI** | `./dataverse.generated/server.js` | Set `DATAVERSE_CONNECTION` and call `createClient()` | [Node.js](hosts/node.md) |
| **NestJS backend** | `./dataverse.generated/server.js` | Set `DATAVERSE_CONNECTION` and register `useFactory: () => createClient()` | [NestJS](hosts/nestjs.md) |
| **Dataverse Web Resource** (same origin) | `./dataverse.generated/client.js` | `createClient({ url: window.location.origin, auth: { kind: 'session' } })` | [Browser and Vite](hosts/browser-vite.md) |
| **Local Vite development** (for Web Resource) | `./dataverse.generated/client.js` | Node-side `configureServer` middleware (`fromConnectionString`) + dev-only transport under `import.meta.env.DEV` | [Browser and Vite](hosts/browser-vite.md#local-vite-development-for-a-web-resource) |
| **Standalone browser SPA** (custom origin) | `./dataverse.generated/client.js` | `{ kind: 'bearer', getToken, invalidate }` via MSAL / OIDC / BFF | [Browser and Vite](hosts/browser-vite.md#standalone-web-application-bearer-provider) |
| **Power Apps model-driven form** | `./dataverse.generated/xrm.js` | `createXrmContext(formContext)` via `dataverse-weave/xrm` | [XRM host guide](xrm/host-guide.md) |

## Start here

Install the packages, generate a typed client, authenticate and run a first query.

- [Installation](getting-started/installation.md)
- [Quickstart](getting-started/quickstart.md)
- [Authentication](guides/authentication.md)
- [Generated client](guides/generated-client.md)
- [Codegen](guides/codegen.md)
- [Schema drift](guides/schema-drift.md)

## Hosts

Complete setup for each place the client runs.

- [Node.js](hosts/node.md)
- [Browser and Vite](hosts/browser-vite.md)
- [NestJS](hosts/nestjs.md)
- [XRM host guide](xrm/host-guide.md)

## Reading data

Queries, filters, related records, paging, aggregates and the other read engines.

- [Reading data](guides/reading-data.md)
- [The query builder](guides/query-dsl.md)
- [Filters](guides/filters.md)
- [Expanding related records](guides/expands.md)
- [Paging and counts](guides/paging.md)
- [Aggregates](guides/aggregates.md)
- [Relevance Search](guides/search.md)
- [SQL](guides/sql.md)
- [Saved views](guides/views.md)
- [Long query fallback](guides/long-query-fallback.md)
- [FetchXML](guides/fetchxml.md)

## Writing data

Create, update, delete, upsert, relationships, batch, files, operations and email.

- [Writing data: create, update and delete](guides/writing-data.md)
- [Alternate keys and upsert](guides/alternate-keys.md)
- [Concurrency and ETags](guides/concurrency-etags.md)
- [Duplicate detection](guides/duplicate-detection.md)
- [Relationships](guides/relationships.md)
- [Lookups and choices](guides/lookups-and-choices.md)
- [Batch and atomic changesets](guides/batch.md)
- [Files and images](guides/files-and-images.md)
- [Actions, functions and custom APIs](guides/operations.md)
- [Activities and email](guides/activities-and-email.md)
- [Rollup columns](guides/rollups.md)

## Correctness and operations

Errors and unknown outcomes, retry, cancellation, exact values, security, bundles and testing.

- [Errors and outcomes](guides/errors.md)
- [Retry](guides/retry.md)
- [Cancellation and timeouts](guides/cancellation.md)
- [Exact numerics: decimal, money and int64](guides/exact-numerics.md)
- [Dates and time](guides/dates-and-time.md)
- [Security and token handling](guides/security.md)
- [Feature scopes and small bundles](guides/feature-scopes.md)
- [Performance and bundles](guides/performance-and-bundles.md)
- [Testing](guides/testing.md)

## Model-driven forms (XRM)

Typed forms, events, controls, navigation and generating forms from FormXML.

- [Typed forms](xrm/forms.md)
- [Form and field events](xrm/events.md)
- [Fields, controls, tabs and sections](xrm/fields-controls.md)
- [Quick views and subgrids](xrm/quick-views-and-subgrids.md)
- [Navigation and dialogs](xrm/navigation.md)
- [App, utility, device and execution](xrm/app-utility-device-execution.md)
- [Mobile offline store](xrm/offline.md)
- [FormXML](xrm/formxml.md)
- [Client API coverage](xrm/coverage.md)

## Help

Migration from a hand-written layer, common questions and diagnosing problems.

- [Migration from a hand-written Dataverse layer](guides/migration.md)
- [FAQ](guides/faq.md)
- [Troubleshooting](guides/troubleshooting.md)

## Project

How the project is run: contributing, releases, versioning and deprecation, the API reference, and the pointer files for coding agents.

- [Contributing](project/contributing.md)
- [Release process](project/release-process.md)
- [Security and dependency admission](project/security-admission.md)
- [Versioning and deprecation](project/versioning-and-deprecation.md)
- [Public API and reference](project/public-api.md)
- [Documentation for coding agents and tools](project/ai-consumers.md)
- [Agent context](agent-context.md)
