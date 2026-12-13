# dataverse-weave

All notable changes are recorded here by [Changesets](https://github.com/changesets/changesets) when a version is prepared. Entries group additions, fixes,
deprecations, breaking changes and migration actions. The versioning and deprecation policy is in `docs/project/versioning-and-deprecation.md` of the source repository.

## 0.1.0-beta.2

Public Beta maintenance release under the npm dist-tag `next`. Pre-1.0 releases may make breaking changes in a minor version and
will carry explicit migration notes.

- Fixed compatibility with host Fetch wrappers (such as Dynamics 365 / Power Apps) that mutate request headers in place: both text and binary built-in Fetch adapters now pass a fresh mutable header copy per invocation while SDK-owned headers remain frozen.
- Added `getTransportErrorCause(error)` for explicit, opt-in access to original transport exceptions stored in a WeakMap outside safe error fields, `Error.cause`, JSON serialization, `util.inspect`, and SDK diagnostics, preserving all existing error codes, outcome classifications, and retry/replay semantics.
- Added explicit access to bounded server error evidence while preserving safe error serialization.
