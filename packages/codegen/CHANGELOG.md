# dataverse-weave-codegen

All notable changes are recorded here by [Changesets](https://github.com/changesets/changesets) when a version is prepared. Entries group additions, fixes,
deprecations, breaking changes and migration actions. The versioning and deprecation policy is in `docs/project/versioning-and-deprecation.md` of the source repository.

## 0.1.0-beta.4

Public Beta maintenance release under the npm dist-tag `next`. Pre-1.0 releases may make breaking changes in a minor version and
will carry explicit migration notes.

- Fixed generation for polymorphic lookups whose targets share one navigation property in relationship metadata while the CSDL binds that property to a single target. The lookup stays writable for the target the CSDL confirms, the other targets stay readable but are left out of the write type, and an inverse collection the CSDL does not expose is left out, with a diagnostic. Any other disagreement with the CSDL still fails.
- Synchronized release paired with `dataverse-weave` runtime maintenance updates.
