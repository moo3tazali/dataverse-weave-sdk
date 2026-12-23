# dataverse-weave

All notable changes are recorded here by [Changesets](https://github.com/changesets/changesets) when a version is prepared. Entries group additions, fixes,
deprecations, breaking changes and migration actions. The versioning and deprecation policy is in `docs/project/versioning-and-deprecation.md` of the source repository.

## 0.1.0-beta.4

Public Beta maintenance release under the npm dist-tag `next`. Pre-1.0 releases may make breaking changes in a minor version and
will carry explicit migration notes.

- Fixed negated Dataverse query functions: `f.not(...)` around `In`, `Between`, `Under`, `ContainValues`, `EqualUserId` or `EqualBusinessId` (and their negative forms) is now sent as the native counterpart instead of `not(Microsoft.Dynamics.CRM...)`, which Dataverse rejects. Functions without a counterpart fail with `FILTER_NEGATION_UNSUPPORTED` before a token is requested or a request is sent. Standard OData negation is unchanged.
- Added staged relationship endpoints inside `atomic` and `plan.changeset`: `tx.associate` accepts `tx.ref(created)` as the parent, the target or both, and `tx.disassociate` accepts it as the parent. A staged `disassociate` target is rejected at compile time and with `BATCH_REF_UNSUPPORTED`, because Microsoft and OData document no wire format for it.
- **Breaking (types only).** Narrowed the write type of polymorphic lookups: a target whose generated descriptor has no navigation property is no longer accepted at compile time. Such a write already failed at runtime with `LOOKUP_NAVIGATION_MISSING`.
- Added same-changeset staged-record update targeting (`tx.update(Entity, tx.ref(created), patch)`) inside `atomic` and `plan.changeset` using native Dataverse `Content-ID` targeting (`PATCH $N` with `If-Match: *`), compile-time and runtime reference safety (`BATCH_REF_ENTITY_MISMATCH`, `BATCH_REF_FOREIGN`, `BATCH_REF_FORWARD`, `BATCH_REF_INVALID`), execution-scoped update receipt identity resolution from the referenced create, and preserved all-or-nothing rollback and unknown-outcome semantics.
- Fixed compatibility with host Fetch wrappers (such as Dynamics 365 / Power Apps) that mutate request headers in place: both text and binary built-in Fetch adapters now pass a fresh mutable header copy per invocation while SDK-owned headers remain frozen.
- Added `getTransportErrorCause(error)` for explicit, opt-in access to original transport exceptions stored in a WeakMap outside safe error fields, `Error.cause`, JSON serialization, `util.inspect`, and SDK diagnostics, preserving all existing error codes, outcome classifications, and retry/replay semantics.
- Added explicit access to bounded server error evidence while preserving safe error serialization.
