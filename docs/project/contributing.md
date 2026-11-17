# Contributing

This page is the canonical contribution guide. The short `CONTRIBUTING.md` at the root of the repository points here, so there is one set of rules, not two.

Dataverse Weave is a typed client for Microsoft Dataverse. Its public interface is stable and reviewed as a diff, its behaviour is described by the guides and the reference in this documentation, and every claim in the documentation is checked by a script. Contributions are welcome when they respect those rules.

## Before you start

Read the guide and the reference for the area you are touching. If a document and the code disagree, do not pick a side silently: open an issue that states the expected behaviour, the evidence you found, why it fails, the smallest options, your recommendation and the impact.

Treat the public interface as stable. Do not rename, add, remove, widen or reinterpret a public function, method or type in a casual change. A change to anything importable from a documented subpath, to a stable error kind or code, to documented runtime behaviour, or to the generated schema ABI is a [versioning decision](versioning-and-deprecation.md) that needs maintainer approval before code is written.

## Layout

In this standalone repository layout, `packages/runtime` is the `dataverse-weave` library, `packages/codegen` is the `dataverse-weave-codegen` package (CLI binary `dvwe`), `packages/codegen/test/` and `probes/` hold the standalone unit suites, `scripts/` holds the build and API Extractor scripts, `docs/` is this documentation (with `docs/examples/` holding the example TypeScript sources), and `api/` holds the reviewed public API reports.

## The development loop

You need Node.js 22.14 or later and npm. Install with `npm ci --ignore-scripts`; the repository has no install scripts by design.

```sh
npm run build           # build runtime and codegen packages
npm run build:runtime   # build dataverse-weave only
npm run build:codegen   # build dataverse-weave-codegen only
npm run typecheck       # type-check runtime, XRM declarations, and codegen
npm test                # run the exported codegen and runtime security/transport suites
npm run api:check       # public API reports must match the declarations
npm run docs:api        # generate local TypeDoc HTML reference
```

Run the smallest relevant check while you work and the full standalone command list above before you ask for review. A failed or unavailable check is not a pass, and a test is never weakened to make a gate green. Full multi-compiler matrix checks, coverage thresholds, packed-consumer fixtures, bundle budgets, and the Windows canonical 500-entity compiler gate (`OWNER-AMENDMENT-2026-11-07-WINDOWS-CANONICAL`, certifying on `windows-native-local` fixed NTFS/ReFS volumes while Linux runs remain informational) run in the authoritative certification pipeline before release.

## Tests and coverage

In this standalone workspace, tests live in `packages/codegen/test/` (29 codegen suites) and `probes/` (4 runtime security and transport suites), totaling 33 standalone test suites that run cleanly via `npm test`. A skipped or pending test fails a certification run, because a skipped test is not a passing test.

In the authoritative release certification pipeline, the full production test suite runs across all production modules under V8 coverage over `packages/runtime/src` and `packages/codegen/src` against enforced line/branch thresholds (critical parser, query, authentication, URL, and error modules at least 95% of lines and 90% of branches both as an aggregate and individually; overall production code at least 90% of lines and 85% of branches). Do not lower a threshold or shrink coverage to reach a number; coverage complements contract tests and never replaces them.

## What every change includes

A feature or behaviour change is complete only when it ships together with its guide, its TSDoc, its entry in the error catalogue where relevant, its compiled example and its changeset. Documentation is not deferred. The rules the documentation gate enforces are simple and strict:

- Every TypeScript snippet in a guide is pasted from a region of a compiled example under `docs/examples/`. A `ts` fence needs a `<!-- snippet: examples/<group>/<file>.ts#<region> -->` line immediately before it, and the fence must match the region exactly. Edit the example, then copy the region.
- Examples import the package only through its documented subpaths, are compiled against the packed tarball (never the workspace), and compile under `strict`, `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` without casts that hide a type problem.
- Every page is listed in `docs/manifest.json` and linked from `docs/index.md`. An important guide has a failure and recovery section with a compiled snippet.
- All data is synthetic: the host `example.crm.dynamics.com`, the domain `example.test`, GUIDs such as `00000000-0000-0000-0000-000000000001`, and the sample `account` and `contact` tables. No private company names, domains, identifiers, e-mail addresses or file paths, ever.
- Do not document an API that does not exist, and do not claim live certification that has not happened.

## Code expectations

Prefer clear, cohesive, testable code over abstraction. Do not add public `any`, casts that bypass type correlation, unbranded identifiers, or fallback overloads. Preserve exact numeric and date semantics. Never log tokens, request bodies or full sensitive URLs. Normal asynchronous operations report failure through the outcome and error contract; do not swallow failures or turn an ambiguous write into a success. Generated application output is not hand-written source: change the generator, then regenerate.

New production dependencies are admitted only for a material correctness, security, protocol or maintenance benefit, after a recorded review of maintenance, advisories, license, bundle cost, install scripts and the transitive graph. Open an issue with that review before you add one.

## Public API changes

Run `npm run api:extract` after a deliberate change to a public declaration and commit the updated files in `api/`. Reviewers read those reports as the public API diff. CI runs `npm run api:check` and fails when a report differs from the committed one, so an accidental surface change cannot merge unnoticed.

## Changesets, commits and pull requests

Add a changeset with `npm run changeset` for any change that affects published behaviour, choosing the bump the [versioning policy](versioning-and-deprecation.md) calls for and writing a sentence a user can act on. Documentation-only and test-only changes need none. Commits should be small and explained; Conventional Commits are allowed but not required, because Changesets, not commit messages, drives versions.

Pull requests run the `ci` workflow with a read-only token and no secrets. Nothing in a pull request can publish, tag or deploy.

## Security issues

Do not open a public issue for a vulnerability. Follow the repository's `SECURITY.md`.

## License

By contributing you agree that your contribution is licensed under the Apache License 2.0, the license of the project.
