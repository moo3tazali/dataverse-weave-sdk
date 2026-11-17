# Release process

This page describes how a version of `dataverse-weave` and `dataverse-weave-codegen` goes from a merged change to a package on npm, and how a bad release is recovered. **No release has been made.** These staged offline Beta candidate packages (`0.1.0-beta.1`, intended future npm dist-tag `next`) remain unpublished offline artifacts; standalone public CI and release workflows have not yet been configured or enabled on GitHub, and nothing described under "Publication" below has been configured on npm or GitHub yet. This page is the design and the checklist a maintainer follows; it is not a record of something that happened.

## Principles

Publication is a separate, explicitly authorized act. Passing the implementation gates does not publish anything. The artifact that is published is the exact tarball that was built, scanned, installed into the consumer fixtures and hashed; it is never rebuilt at publish time. No long-lived npm token exists anywhere, and no job that runs for a pull request can reach publishing credentials. A maintainer approves each promotion by hand.

## Recording intent

Every pull request that changes published behaviour adds a changeset (`npm run changeset`). The Changesets tooling collects them, computes the next version of each package, and writes the changelog. The two packages are linked, so they release as a coordinated pair with an exact dependency floor from the generator to the runtime. The bump level for each change follows the [versioning policy](versioning-and-deprecation.md), and a change that deprecates something says so in its text.

## The gates

A release candidate must pass every gate on a clean checkout installed with `npm ci --ignore-scripts`. The `ci` workflow runs the same list on every pull request, and the `release` workflow's build job runs it again before anything is offered for publication.

1. Build, type-check and the full test suite, plus the type fixtures under all supported compilers.
2. `npm run api:check`, so the public API reports equal the declarations, and the API diff has been reviewed.
3. The packed tarballs, inspected against the allowlist (only `dist/`, `README.md`, `LICENSE`, `CHANGELOG.md` and `package.json`), with no source maps, tests, fixtures or environment files, and no install scripts.
4. The packed consumers: Node ESM and CommonJS, no-DOM, browser with Vite, Nest, the generated client, FetchXML, batch, Node auth, XRM, the XRM test host and FormXML-derived forms. They install from the tarballs, never from the workspace.
5. Bundle budgets and the import graph (no Node built-ins in the browser graph, no XRM or heavy engine in the root).
6. The documentation gate: every snippet compiled and matched, every link and topic present.
7. The privacy, secret and company-data scan over the tree, the documentation and the tarballs, and the dependency review: licenses, install scripts, `npm audit`, and no known vulnerability in a shipped runtime graph at any severity. A scanner that fails or returns stale data is a failed gate: the verification scripts run their subprocesses through a fail-closed runner (a spawn error, a signal, a missing or unexpected exit status, or missing expected output is a failure, never a pass), and the dependency recorder reports the inventory review separately from the audit clearance, so `npm audit --json` evidence that is missing, unavailable or malformed is `NOT-CLEARED` and never counted as a clean scan. The combined security and dependency verdict is enforced by the admission gate ([record](security-admission.md)): pinned Gitleaks over the tree, history and tarballs, `npm audit`, OSV, a clean install of the packed artifacts, and a reviewed-exception check. Its exit status is the classification, missing or stale admission evidence blocks release readiness, and the `release` workflow must pass it before any publication is enabled.
8. Automated release-readiness verification checks that package metadata, security admission, standalone builds, and workflow safety rules are satisfied.

The SHA-256 of each tarball is recorded in `SHA256SUMS` and carried with the artifact.

## Stages

A first release does not go straight to `latest`. It moves through private synthetic validation and packed canaries, then a public prerelease under the `next` dist-tag (alpha, beta or rc, as the version says), then a stable release under `latest`. A prerelease may ship only the implemented subset and must say so in its release matrix; it still passes every gate for what it ships. Promotion from `next` to `latest` is its own approval, after the prerelease has been installed from the registry in a smoke test and the live-environment certification has run. Stable `1.0` additionally needs the full required scope and the live evidence.

## Publication

Publication uses npm trusted publishing with OpenID Connect, so no token is stored. A maintainer configures, once, on npmjs.com, a trusted publisher for each package that names this exact repository, the workflow file `release.yml` and the environment `npm-release`. The workflow's publish job has `id-token: write` and nothing else beyond read access, runs only when the repository variable `RELEASE_ENABLED` is `true`, and waits for approval by the required reviewers of the `npm-release` environment. It downloads the artifact, checks every digest against `SHA256SUMS`, and publishes each tarball with `--provenance`, so the package carries a provenance statement that links it to the workflow run and commit. The runtime package is published first because the generator depends on it.

npm also offers a staged publishing flow in which a package is uploaded, held, and made public only after a maintainer with two-factor authentication reviews the exact tarball. That is the recommended final form of the pipeline. The syntax and the minimum npm version (trusted publishing needs npm 11.5.1 or later, staged publishing needs 11.15.0 or later at the time of writing) change, so verify them against the npm documentation when the first release is prepared, and pin the toolchain version in the workflow. If the very first publication of a new package name cannot be done through the trusted flow, prepare the exact scanned prerelease tarball, document the one-time exception, and have a maintainer publish it interactively with two-factor authentication. Never substitute a long-lived broad token.

GitHub Actions are pinned to full commit SHAs with the version in a comment, the default token is read-only, and a pull request from a fork never receives a credential. Dependabot proposes updates to the pins, and a pin update passes the same gates as any other change.

## Preparing the release commit

Authoritative development manifests remain private so that an accidental `npm publish` from development fails (this offline Beta candidate strips the private flag only in local staging). Before real npm publication, a maintainer adds owner-supplied metadata, passes full certification, adds the real `repository`, `homepage` and `bugs` fields, applies the Changesets version bump, and runs strict release-readiness and packed-artifact checks (which refuse private package manifests and require clean builds, trusted provenance, and verified CI workflows) with zero remaining blockers. These manifest changes are the "blockers" the readiness script lists today, on purpose.

## Verifying a published version

After publication, install the exact version from the registry into a clean project, compare its tarball digest with `SHA256SUMS` (`npm view <name>@<version> dist.integrity` and `dist.shasum`), run `npm audit signatures` to verify the registry signature and the provenance attestation, and run the packed consumer smoke tests against the registry copy rather than the tarball.

## Rollback

An npm version is immutable. Unpublishing is not a rollback, and it breaks everyone who installed it. Recover a bad release forward. Move the `latest` (or `next`) dist-tag back to the last good version with `npm dist-tag add <name>@<good-version> latest` so that new installs get the good build, mark the bad version with `npm deprecate <name>@<bad-version> "<reason and the fixed version>"`, and publish a fixed patch release through the normal gates. State the problem and the upgrade path in the changelog and, for a security issue, follow the process in `SECURITY.md`. A release that was never promoted from `next` is simply left there and superseded.

## Before the first publication

Every item below must be done before the first publication:

- the owner authorizes publication;
- the real repository location is filled into package metadata and GitHub Private Vulnerability Reporting is enabled on `dataverse-weave-sdk` per `SECURITY.md`;
- the trusted publishers and the `npm-release` environment are configured, and `RELEASE_ENABLED` is set;
- the license copyright holder line is confirmed;
- the pinned action SHAs and npm version are re-verified;
- the live end-to-end validation against an approved non-production environment has passed;
- the bundle ceilings for the XRM entry point and the root bundle have been decided.
