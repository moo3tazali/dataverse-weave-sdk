# Release process

This page describes how a version of `dataverse-weave` and `dataverse-weave-codegen` goes from a merged change to a package on npm, and how a bad release is recovered. The current public Beta is `0.1.0-beta.6` under the npm dist-tag `next`.

## Principles

Publication is a separate, explicitly authorized act. Passing the implementation gates does not publish anything. The artifact that is published is the exact tarball that was built, scanned, installed into the consumer fixtures and hashed; it is never rebuilt at publish time. No long-lived npm token exists anywhere, and no job that runs for a pull request can reach publishing credentials. A maintainer approves each promotion by hand.

## Recording intent

Every pull request that changes published behaviour adds a changeset (`npm run changeset`). The Changesets tooling collects them, computes the next version of each package, and writes the changelog. The two packages are linked, so they release as a coordinated pair with an exact dependency floor from the generator to the runtime. The bump level for each change follows the [versioning policy](versioning-and-deprecation.md), and a change that deprecates something says so in its text.

## The gates

A release candidate must pass every gate on a clean checkout installed with `npm ci --ignore-scripts`. The `ci` workflow runs the public subset on every pull request. The full list runs in the private source repository on the source commit before anything is offered for publication; this repository's release build repeats the package-level gates, but it does not run the admission gate or the readiness check itself.

1. Build, type-check and the full test suite, plus the type fixtures under all supported compilers.
2. `npm run api:check`, so the public API reports equal the declarations, and the API diff has been reviewed.
3. The packed tarballs, inspected against the allowlist (only `dist/`, `README.md`, `LICENSE`, `CHANGELOG.md` and `package.json`), with no source maps, tests, fixtures or environment files, and no install scripts.
4. The packed consumers: Node ESM and CommonJS, no-DOM, browser with Vite, Nest, the generated client, FetchXML, batch, Node auth, XRM, the XRM test host and FormXML-derived forms. They install from the tarballs, never from the workspace.
5. Bundle budgets and the import graph (no Node built-ins in the browser graph, no XRM or heavy engine in the root).
6. The documentation gate: every snippet compiled and matched, every link and topic present.
7. The privacy, secret and company-data scan over the tree, the documentation and the tarballs, and the dependency review: licenses, install scripts, and the policy-aware advisory audit (`node scripts/audit-policy.mjs`) over the lockfile and the packed tarballs. The shipped runtime graph admits no known vulnerability at any severity, and a development-scope advisory is accepted only through a reviewed record in `security/accepted-risks.json` (see [Accepted advisory risks](security-admission.md#accepted-advisory-risks)). A scanner that fails or returns stale data is a failed gate: the verification scripts run their subprocesses through a fail-closed runner (a spawn error, a signal, a missing or unexpected exit status, or missing expected output is a failure, never a pass), and the dependency recorder reports the inventory review separately from the audit clearance, so `npm audit --json` evidence that is missing, unavailable or malformed is `NOT-CLEARED` and never counted as a clean scan. The combined security and dependency verdict is enforced by the admission gate ([record](security-admission.md)): pinned Gitleaks over the tree, history and tarballs, `npm audit`, OSV, a clean install of the packed artifacts, and a reviewed-exception check. Its exit status is the classification, missing or stale admission evidence blocks release readiness, and the `release` workflow must pass it before any publication is enabled.
8. Automated release-readiness verification checks that package metadata, security admission, standalone builds, and workflow safety rules are satisfied.

The SHA-256 of each tarball is recorded in `SHA256SUMS` and carried with the artifact.

## Stages

A first release does not go straight to `latest`. It moves through private synthetic validation and packed canaries, then a public prerelease under the `next` dist-tag (alpha, beta or rc, as the version says), then a stable release under `latest`. A prerelease may ship only the implemented subset and must say so in its release matrix; it still passes every gate for what it ships. Promotion from `next` to `latest` is its own approval, after the prerelease has been installed from the registry in a smoke test and the live-environment certification has run. Stable `1.0` additionally needs the full required scope and the live evidence.

## Publication

This repository's `.github/workflows/release.yml` is the only publication path. It is triggered only by `workflow_dispatch`, with two inputs: `dist-tag` (`next`, the default, or `latest`) and `expected-sha`, the full 40-character commit the run must be built from. It has four jobs:

1. `guard` refuses any run unless the repository is `dataverse-weave-sdk`, the ref is `refs/heads/main`, `expected-sha` is a full commit SHA, and it equals the dispatched commit.
2. `build` runs `npm ci --ignore-scripts`, the type-check, `api:check`, the tests and the build, packs `dataverse-weave` and `dataverse-weave-codegen`, and lists the entries of each tarball into a file before checking it: the listing must be non-empty, must contain `package/package.json`, and may hold only allowlisted entries, with no source maps, tests or environment files. A corrupt or unreadable archive fails the run. It installs both tarballs into an empty consumer and runs `dvwe --help`, then records `SHA256SUMS`. The build also runs the production audit (`npm audit --omit=dev --audit-level=low`) and the policy-aware advisory audit over the lockfile and both packed tarballs; a failing or unclear result stops the run before publication. It holds no publishing credential.
3. `publish` runs only when the repository variable RELEASE_ENABLED is true, only from `main` in `dataverse-weave-sdk`, and only after a required reviewer of the `npm-release` environment approves it. It has `id-token: write` and no other write access. It checks every digest against `SHA256SUMS`, refuses a commit other than `expected-sha`, and then, runtime first and codegen second, publishes the exact tarballs that `build` produced; it never rebuilds them. It works in two phases.

   First it submits both packages. For each one it runs `npm view <name>@<version> dist.integrity`: an absent version is published with `--provenance --access public --tag <dist-tag>`; a version that is already there with the same integrity is not published again; a different integrity fails the run; and a lookup that keeps failing for any reason other than `E404` fails the run before that package is published. If npm refuses a publish because the version already exists, the lookup was stale and the run goes on to the second phase. Any other publish failure stops the run.

   Then it verifies both packages, again and again for up to 15 minutes: the integrity on the registry must equal the packed tarball, and the dist-tag must point to the version. An integrity that differs fails at once. The window is this long because `npm publish` answers before every reader can see the version: on 2026-12-23 the public registry served package documents through a cache with a lifetime of 300 seconds, and two earlier releases had failed after 200 seconds with a correct package already published.

Publication uses npm trusted publishing with OpenID Connect, so no token is stored. A maintainer configures, once, on npmjs.com, a trusted publisher for each package that names the `dataverse-weave-sdk` repository, the workflow file `release.yml` and the environment `npm-release`. This workflow uses trusted publishing for `npm publish`. It does not use trusted publishing to move dist-tags. When a dist-tag still does not point to its version at the end of the verification, the run fails and prints the command for a maintainer to run interactively, with two-factor authentication: `npm dist-tag add <name>@<version> <tag>`. Trusted publishing needs npm 11.5.1 or later; the publish job pins npm 11.15.0, and that pin is re-verified at release time. `--provenance` links each package to the workflow run and commit, and it requires the `repository` field of the package to name the repository that built it.

The distribution `build` job does not run the admission gate or the readiness check; it runs only the audits described above. Before a publication is dispatched, the owner confirms that a green certification run exists in the private repository for the exact source commit from which the distribution commit passed as `expected-sha` was exported.

### The GitHub Release

The fourth job, `github-release`, runs after `publish` succeeded. It has `contents: write`, and no access to npm publishing. `scripts/github-release.mjs` downloads both packages from the registry, compares them with the tarballs of the run, checks the signatures and the provenance (repository, workflow and commit), and then creates the tag and the release from `releases/<version>.md`. `build` stops early when that file is missing.

The job never changes an existing tag or release. When the release already exists with the right commit, it does nothing, so it is safe to rerun. When this job fails, the packages are already published: rerun only this job. Do not rerun `publish`.

npm also lists a version `0.0.0-stage` of both packages. It is a placeholder from the registration of the package names. It has no tag, no GitHub Release and no matching commit, so do not install it.

### The publication window

RELEASE_ENABLED must be `true` only while a run reaches its publish job, which reads it once when the build is done. In the private repository, `node scripts/release-window.mjs --repo <owner>/<name> --sha <expected-sha>` opens and closes that window for one run: it refuses to start when the variable already exists or when `main` is not the expected commit, sets the variable, dispatches the workflow, waits until the publish job is past its condition, deletes the variable and reads back that it is gone. It deletes it on success, failure, timeout and interruption, and it exits with an error that names the exact command when it cannot. It never approves a run; the publish job then waits for the reviewer of the `npm-release` environment.

### After a partial publication

When a publish run fails after one package was published, rerun the failed job of the same run. It uses the same tarballs, verifies what is already on the registry, and publishes only what is missing. A rerun never publishes a version twice and never changes a published one. The window must be open again for the rerun; the same script does that with `--rerun <run id>`.

npm also offers a staged publishing flow in which a package is uploaded, held, and made public only after a maintainer with two-factor authentication reviews the exact tarball. That is the recommended final form of the pipeline. The syntax and the minimum npm version (trusted publishing needs npm 11.5.1 or later, staged publishing needs 11.15.0 or later at the time of writing) change, so verify them against the npm documentation when the first release is prepared, and pin the toolchain version in the workflow. If the very first publication of a new package name cannot be done through the trusted flow, prepare the exact scanned prerelease tarball, document the one-time exception, and have a maintainer publish it interactively with two-factor authentication. Never substitute a long-lived broad token.

GitHub Actions are pinned to full commit SHAs with the version in a comment, the default token is read-only, and a pull request from a fork never receives a credential. Dependabot proposes updates to the pins, and a pin update passes the same gates as any other change.

## Preparing the release commit

The authoritative development manifests remain private. The `--beta-public` export projects the Beta version, repository metadata and publishable package manifests from the certified source. Maintainers verify the source and distribution commit identities, the release controls and the exact packed artifacts before authorizing publication. These manifest changes are the "blockers" the readiness script lists today, on purpose.

## Verifying a published version

After publication, install the exact version from the registry into a clean project, compare its tarball digest with `SHA256SUMS` (`npm view <name>@<version> dist.integrity` and `dist.shasum`), run `npm audit signatures` to verify the registry signature and the provenance attestation, and run the packed consumer smoke tests against the registry copy rather than the tarball.

## Rollback

An npm version is immutable. Unpublishing is not a rollback, and it breaks everyone who installed it. Recover a bad release forward. Move the `latest` (or `next`) dist-tag back to the last good version with `npm dist-tag add <name>@<good-version> latest` so that new installs get the good build, mark the bad version with `npm deprecate <name>@<bad-version> "<reason and the fixed version>"`, and publish a fixed patch release through the normal gates. State the problem and the upgrade path in the changelog and, for a security issue, follow the process in `SECURITY.md`. A release that was never promoted from `next` is simply left there and superseded.

## Before the first publication

Every item below must be done before the first publication:

- the owner authorizes publication;
- the real repository location is filled into package metadata and GitHub Private Vulnerability Reporting is enabled on `dataverse-weave-sdk` per `SECURITY.md`;
- a green certification run in the private repository exists for the source commit from which the distribution commit passed as `expected-sha` was exported;
- the trusted publishers and the `npm-release` environment are configured, and the RELEASE_ENABLED repository variable does not exist outside a publication window;
- the license copyright holder line is confirmed;
- the pinned action SHAs and npm version are re-verified;
- the approved Beta live-validation scope has passed and deferred manual XRM and Mobile Offline coverage remains disclosed in the README;
- the bundle ceilings for the XRM entry point and the root bundle have been decided.
