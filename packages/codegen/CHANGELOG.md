# dataverse-weave-codegen

All notable changes are recorded here by [Changesets](https://github.com/changesets/changesets) when a version is prepared. Entries group additions, fixes,
deprecations, breaking changes and migration actions. The versioning and deprecation policy is in `docs/project/versioning-and-deprecation.md` of the source repository.

## 0.1.0-beta.6

Public Beta maintenance release under the npm dist-tag `next`. Pre-1.0 releases may make breaking changes in a minor version and
will carry explicit migration notes.

### Changes since `0.1.0-beta.5`

- Added column and relationship selection. An entry of `entities` can be `{ "name", "columns", "relationships" }`, and `reverseLinks` leaves out one-to-many relationships: `false` for all of them, or a list of the ones to keep. The snapshot stays complete, so a selection can change with `--offline`.
- Added `scopes`: self-contained outputs under `scopes/<name>` for single features, with their own tables, forms, operations, email facts and engines.
- Without these options the generated files are unchanged, apart from the generator version in the fingerprints. Existing generated clients work without regeneration.

### Changes in `0.1.0-beta.5`

- No changes in generated output. Released together with `dataverse-weave`, which adds caller-assigned identifiers, `getDuplicateKind`, `readAll` on expanded collections, list filters inside `any` and `all`, and email priority. Existing generated clients work without regeneration.

### Changes in earlier prereleases

- Fixed generation for polymorphic lookups whose targets share one navigation property in relationship metadata while the CSDL binds that property to a single target. The lookup stays writable for the target the CSDL confirms, the other targets stay readable but are left out of the write type, and an inverse collection the CSDL does not expose is left out, with a diagnostic. Any other disagreement with the CSDL still fails.
- Synchronized release paired with `dataverse-weave` runtime maintenance updates.
