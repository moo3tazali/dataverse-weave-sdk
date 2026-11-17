# Versioning and deprecation

Dataverse Weave follows [Semantic Versioning](https://semver.org/) with a precise statement of what counts as public. The policy below is a product decision of this project, not something SemVer dictates, and it is written so that you can predict from a changelog whether an upgrade can break your code.

## What is covered

The version number promises compatibility for five things: runtime behaviour, type contracts (declarations), exports, the generated schema ABI, and stable error kinds and codes. Anything importable only through a path that is not a documented subpath, and anything not in `dist/`, is not public. The documented subpaths are `dataverse-weave`, `/node`, `/testing`, `/query`, `/batch`, `/fetchxml`, `/operations`, `/xrm` and `/testing/xrm`. The reviewed API reports in `api/` show the exact public declarations of each.

A patch release is a compatible implementation correction, a security fix or a documentation fix. A minor release is an additive, opt-in feature, a new module, or compatible support for more metadata. A major release changes a default behaviour or a result shape, removes an export, raises the supported floor, breaks assignability or inference of a valid, documented program, or makes an incompatible change to the schema ABI.

A type improvement is not automatically a major change. If a new declaration rejects only usage that was already invalid under the documented contract, it can ship as a patch or minor release with an explanation. If it breaks a valid, supported program, it is a major change. Unsafe, over-broad typing is never promised as a compatibility guarantee.

## Before 1.0

While the major version is 0, breaking proposals use a minor release, always with a written migration note, and a patch release stays compatible. Pin an exact `0.x` or prerelease version. `1.0` is frozen only after packed fixtures, live pilots on real hosts and every required gate have passed. This offline Beta release candidate (`0.1.0-beta.1`, intended future npm dist-tag `next`) has not yet been published to npm or validated in a live pilot.

## Generated code and the runtime

The generated descriptor carries its own `abi` number that is independent of the package version. The runtime accepts a supported range and fails locally, with `SCHEMA_ABI_UNSUPPORTED`, when it meets an ABI it does not know, before any request is made. The generator records `generatorVersion` and `minimumRuntimeVersion` in the manifest of the files it owns, so a project can tell which runtime its generated output needs. The runtime and the generator are released as a coordinated pair with an exact dependency floor, but they do not always share a patch number.

Regenerating after a table, column or choice change can break your code even when the SDK version has not changed, because your schema evolves on its own cycle. That is not an SDK break. The [codegen](../guides/codegen.md) and [schema drift](../guides/schema-drift.md) guides explain how to detect and review such changes.

## Runtime support

Node.js 22.14 or later is the minimum, with the maintained 22 and 24 lines supported and the current 26 line tested as advisory. An end-of-life Node.js major is dropped in an announced major release; a security policy can stop fixes for an end-of-life host with documented notice. The TypeScript floor is 5.8, and the declarations are checked with the compilers named in [Installation](../getting-started/installation.md). ESM and CommonJS parity is part of the contract. Supported browsers are the tested, current versions; there is no Internet Explorer, on-premises or offline claim.

## Deprecation

A deprecation starts with the replacement. In a minor release the replacement ships, and the old declaration is marked `@deprecated` in its TSDoc with the name of the replacement and a link to the guide. The old API then stays for at least two minor releases and at least six months, whichever is longer, and is removed only in an announced major release. The documentation and examples are tested against both the old supported path and the replacement during the window.

A security flaw or an unmanageably unsafe behaviour can justify an earlier major release, with an explicit written reason and migration steps. An ordinary regression is not a security exception. There are no permanent duplicate aliases, and the SDK does not keep deprecated APIs invented only to ease one application's migration; that compatibility belongs in the application's own adapter.

Each deprecation has an entry in the changelog under its own heading, a TSDoc `@deprecated` tag, and a changeset. The release notes of the removing major release link the original deprecation.

## Where a change is recorded

Every user-visible change has a changeset. When a version is prepared, the changelog groups the entries under additions, fixes, deprecations, breaking changes and migration actions. See the [release process](release-process.md) for how a version becomes a published package, and [Contributing](contributing.md) for how to write the changeset.
