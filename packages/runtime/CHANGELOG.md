# dataverse-weave

All notable changes are recorded here by [Changesets](https://github.com/changesets/changesets) when a version is prepared. Entries group additions, fixes,
deprecations, breaking changes and migration actions. The versioning and deprecation policy is in `docs/project/versioning-and-deprecation.md` of the source repository.

## 0.1.0-beta.6

Public Beta maintenance release under the npm dist-tag `next`. Pre-1.0 releases may make breaking changes in a minor version and
will carry explicit migration notes.

### Changes since `0.1.0-beta.5`

- Added `createCoreClient`: a client with reads, writes, `raw`, `withCaller` and only the engines you list (`searchEngine`, `sqlEngine`, `viewsEngine`, `fetchXmlEngine`, `operationsEngine`, `activitiesEngine`). `createDataverseClient` still has all of them. `createBatch`, `createOperations`, `createFetchXmlClient` and `createMobileOffline` accept both.
- Added `createCoreXrmContext` to `dataverse-weave/xrm`: `createXrmContext` with a core client and the same `engines` list.
- Added independent host functions to `dataverse-weave/xrm`: `currentUserId`, `currentUser`, `organization`, `environment`, `loading`, `openUrl`, `navigation`, `app`, `utility`, `device`, `encoding` and `copilot`. They take the host and need no context and no data client.
- Fixed single-file builds. A Vite IIFE build failed for every import that did not use the complete client, for example `guid`, `createSchema` or `dataverse-weave/batch`, because the bundler split the output.
- `record.calculateRollup` no longer brings the operation engine into a bundle.
- A table that is in a schema only as a lookup target (from a codegen scope) has no handle: the compiler says so, and `client.entity` fails with `ENTITY_UNKNOWN`.

### Changes in `0.1.0-beta.5`

- Added caller-assigned identifiers: `create(input, { id })` on entity handles, `tx.create` and `plan.create` in batches, and `client.activities.email.create(input, { id })`. The value is validated before sending (`ADDRESS_INVALID`) and the response must name the same record (`MUTATION_IDENTITY_INVALID`, outcome `succeeded`). Creates are still never replayed unless you opt in.
- Added `getDuplicateKind(error)` and the type `DuplicateKind`. It tells a duplicate primary id (`'record'`) and a duplicate alternate key (`'alternate-key'`) from a stale ETag, for thrown errors and for the `error` of a batch operation. Existing kinds and codes are unchanged.
- Added `readAll(options?)` on expanded collections. It reads every related record with a fresh query, returns no row twice, and rejects instead of returning a part of the set. **Breaking (types only)** for code that builds an `ExpandedCollection` itself, such as a test double: add a `readAll` method.
- Fixed the paging of an expanded collection whose link carries a skip token without a nested expansion or a page size. It was reported as `'source'`, although following it returns only the remaining rows, so replacing `items` with them lost the first ones. It is now `'continuation'`. Code that handles both kinds needs no change. Following the link of a single record's expansion now also asks for formatted values and lookup types, as the first request did.
- Added `in` and `notIn` inside `any` and `all`, sent as the equivalent comparisons. They used to fail with `FILTER_LAMBDA_UNSUPPORTED`. Every value counts toward the 500 conditions of a query.
- Added `priority` (`'low'`, `'normal'` or `'high'`) to the email creation input. Without it the request is unchanged.
- Made reads faster. Response JSON is now checked and parsed in one pass instead of four, with the same limits, refusals and exact numbers. A page of 5,000 rows took about a quarter of the time in our measurement.
- Creating a client no longer inspects a schema again that `createSchema` already sealed. For a schema of 500 tables this saved about 17 ms per client in our measurement.
- `in`, `notIn` and the Dataverse query functions that take a list refuse an array with holes (`FILTER_NULL_VALUE` or `FILTER_FUNCTION_VALUE_INVALID`) instead of sending an incomplete filter.
- Reduced the size of the root entry with the single-pass parser and by loading retry timing and raw URL handling only when they are used.

### Changes in earlier prereleases

- Fixed negated Dataverse query functions: `f.not(...)` around `In`, `Between`, `Under`, `ContainValues`, `EqualUserId` or `EqualBusinessId` (and their negative forms) is now sent as the native counterpart instead of `not(Microsoft.Dynamics.CRM...)`, which Dataverse rejects. Functions without a counterpart fail with `FILTER_NEGATION_UNSUPPORTED` before a token is requested or a request is sent. Standard OData negation is unchanged.
- Added staged relationship endpoints inside `atomic` and `plan.changeset`: `tx.associate` accepts `tx.ref(created)` as the parent, the target or both, and `tx.disassociate` accepts it as the parent. A staged `disassociate` target is rejected at compile time and with `BATCH_REF_UNSUPPORTED`, because Microsoft and OData document no wire format for it.
- **Breaking (types only).** Narrowed the write type of polymorphic lookups: a target whose generated descriptor has no navigation property is no longer accepted at compile time. Such a write already failed at runtime with `LOOKUP_NAVIGATION_MISSING`.
- Added same-changeset staged-record update targeting (`tx.update(Entity, tx.ref(created), patch)`) inside `atomic` and `plan.changeset` using native Dataverse `Content-ID` targeting (`PATCH $N` with `If-Match: *`), compile-time and runtime reference safety (`BATCH_REF_ENTITY_MISMATCH`, `BATCH_REF_FOREIGN`, `BATCH_REF_FORWARD`, `BATCH_REF_INVALID`), execution-scoped update receipt identity resolution from the referenced create, and preserved all-or-nothing rollback and unknown-outcome semantics.
- Fixed compatibility with host Fetch wrappers (such as Dynamics 365 / Power Apps) that mutate request headers in place: both text and binary built-in Fetch adapters now pass a fresh mutable header copy per invocation while SDK-owned headers remain frozen.
- Added `getTransportErrorCause(error)` for explicit, opt-in access to original transport exceptions stored in a WeakMap outside safe error fields, `Error.cause`, JSON serialization, `util.inspect`, and SDK diagnostics, preserving all existing error codes, outcome classifications, and retry/replay semantics.
- Added explicit access to bounded server error evidence while preserving safe error serialization.
