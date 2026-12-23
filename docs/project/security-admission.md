# Security and dependency admission

This page records which security and dependency checks the project runs, with which tools, what they found, and what they do **not** prove. It is the current static and supply-chain admission record over source, lockfiles, packed tarballs, and public advisory databases; live Dataverse Web API and model-driven XRM functional validation is recorded separately.

## How a result is classified

Every check ends in exactly one status, and the command's exit status is that classification (`0` for `PASS`, `1` for `FAIL`, `2` for `NOT-CLEARED` or `NOT-VERIFIED`). A passing command is therefore never evidence of a clean audit when evidence is missing.

| Status | Meaning |
| --- | --- |
| `PASS` | The check ran to completion on complete evidence and found nothing blocking. |
| `FAIL` | The check ran and found a blocking problem (a leak, an advisory that policy does not allow, an unadmitted dependency). |
| `NOT-CLEARED` | Evidence needed for a clearance is missing, unavailable, malformed, incomplete or stale (for example `npm audit` could not reach the registry). |
| `NOT-VERIFIED` | The check was not executed here: the scanner is absent, its version or checksum does not match the pin, or there was nothing to scan. |
| `NOT-APPLICABLE` | The check does not apply to this scope. It never substitutes for a check that could not run. |

The overall status is the worst one. An empty set of checks is `NOT-VERIFIED`, never `PASS`.

## How admission checks run

The security and dependency admission checks are executed in the authoritative pre-release verification pipeline before any release is authorized, combining pinned secret scanning, `npm audit`, OSV dependency queries, and clean-install checks over packed tarballs.

When automated Gitleaks verification runs, the runner downloads the pinned release, verifies its archive and unpacked binary SHA-256 checksums against the pinned admission policy (a checksum fetched from the same origin is never trusted blindly), and refuses execution (`NOT-VERIFIED`) on any mismatch or missing scanner. Diagnostic `npm audit --json` inputs without verified execution provenance cannot grant clearance, skipping OSV leaves the dependency gate `NOT-CLEARED`, and any missing, malformed, or stale evidence blocks release readiness. A private-repository admission run never substitutes for scanning the actual standalone public repository history and published artifacts.

Executed audits require successful launch, no signal or process error, an expected integer exit status and a complete report. Audit status `0` must agree with a clean report; status `1` must agree with vulnerability findings, which retain the existing severity/exception policy. Failed commands cannot contribute clean stdout to the inventory recorder. `npm ls` needs a valid tree shape and a status consistent with its problems; unavailable or malformed tree output is `NOT-VERIFIED`. A thrown runner or timeout is execution failure, even when successful-looking stdout is available.

## Tools and pins

| Tool | Identity | Scope |
| --- | --- | --- |
| Gitleaks | v8.30.1, official release `gitleaks_8.30.1_linux_x64.tar.gz` from github.com/gitleaks/gitleaks, archive SHA-256 `551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb` (equal to the release's published checksums file), binary SHA-256 `88f91962aa2f93ac6ab281d553b9e125f5197bbbce38f9f2437f7299c32e5509`; on Windows x64 the same release's `gitleaks_8.30.1_windows_x64.zip`, archive SHA-256 `d29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e` (equal to the published checksums file and the GitHub asset digest; no upstream signature or attestation exists), `gitleaks.exe` SHA-256 `17157e2ee8b76fc8b1d8bee607a250e34b8a8023c8bc81822d4b5ee4d78fcb7c` | The files a commit of the working tree would contain, every commit reachable from `HEAD`, and the extracted packed tarballs with the generated API documentation |
| `npm audit` | the npm that runs the script | The production graph (`--omit=dev`) and the full graph, from the lockfile; the policy-aware audit (`scripts/audit-policy.mjs`) judges both against the accepted-risk register |
| OSV | `POST https://api.osv.dev/v1/querybatch`, then one `GET /v1/vulns/<id>` per reported advisory; when that cannot answer completely, the OSV bulk export `https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip`, evaluated locally | Every locked third-party package at its locked version |
| Clean install | `npm install --ignore-scripts --omit=dev` of the two packed tarballs into an empty project, then `npm audit --omit=dev` | The exact artifacts that would ship, as a consumer receives them |

Before any Gitleaks result is believed, the script scans a synthetic token it assembles at run time and requires it to be detected under the production configuration. If it is not detected, every Gitleaks check is `NOT-VERIFIED`. The scanner runs locally; nothing from the repository is uploaded. Only public npm package names and versions are sent to OSV, and first-party packages are never sent.

### The OSV coverage decision

OSV is **included**, not omitted as redundant. It aggregates GitHub Security Advisories and other databases and is queried per exact version, so it is a second view over the same lockfile rather than a copy of `npm audit`. The admission rules treat OSV cleanly within its scope: it queries the OSV REST API first and reads the same database from OSV's published bulk export when the API cannot answer completely. A blocking advisory from the API is final, and a bulk export is accepted only when its checksum and age check out (the checksum guards against corruption, not forgery). It reports what OSV knows on the day of the run, and a failure of both routes or a disagreement with `npm audit` is `NOT-CLEARED`.

## Continuous integration

Public CI and release workflows for `dataverse-weave-sdk` have not been enabled or run on GitHub yet. Once public CI is configured, it must fetch history and run the same pinned admission checks:

- **Gitleaks** downloaded and verified against the pinned release archive and binary SHA-256 checksums before execution (a mismatch unpacks nothing and fails as `NOT-VERIFIED`).
- **OSV** queried over HTTPS against `api.osv.dev`; when that cannot answer completely, the same database is read from OSV's published bulk export (`NOT-CLEARED` when neither route gives complete evidence).
- **npm audit** run against the standalone lockfile (`--omit=dev` and full graph).

The pinned Gitleaks download, checksum refusal, and full admission checks passed locally on Node 22.14.0 and Node 24.21.0; whether a hosted runner reaches every upstream endpoint is established only by the first real CI run.

## Policy

- No known vulnerability, at any severity, is allowed in the shipped runtime graph. A production-scope finding is `FAIL` and cannot be excepted.
- A development or build finding of critical or unknown severity is `FAIL` and is never accepted.
- A development or build finding of high severity is `FAIL` unless its record in the accepted-risk register matches an owner authorization in code; see [Accepted advisory risks](#accepted-advisory-risks).
- A development or build finding of moderate or low severity passes only through a reviewed record in the accepted-risk register; see [Accepted advisory risks](#accepted-advisory-risks).
- Every third-party package in the shipped graph needs an admission record (purpose, native alternative, license, install scripts, maintenance, targets, pin rationale, decision). A shipped package without one, or a record for a package that no longer ships, is `FAIL`.
- Pending evidence defers; it is never presumed safe.

## Accepted advisory risks

A known vulnerability that has no fix yet can be accepted only in development scope, and only through one register, `security/accepted-risks.json`. `scripts/audit-policy.mjs` judges the register. It runs `npm audit` on the full graph and on the production graph (`--omit=dev`), checks each finding against the register, checks the packed tarballs and the consumer lockfile for accepted packages, and exits `0` for PASS, `1` for FAIL or `2` for NOT-CLEARED. The CLI accepts no audit evidence, clock or skip from its arguments or environment.

The rules are fail-closed:

- The production graph admits no known vulnerability at any severity. A finding there is `FAIL`, and no record applies.
- Critical and unknown severity are never accepted. Such a finding is `FAIL`.
- A high-severity acceptance also needs an owner authorization in code (the owner-authorization table of `scripts/lib/advisory-policy.mjs`) whose SHA-256 equals the SHA-256 of the record's text. An edit to the register alone cannot grant it. A moderate or low acceptance needs only a reviewed record.
- A record covers exact installed versions and exact dependents. Another version, or a dependent the record does not list, is `FAIL`.
- A record stops applying on its `reviewBy` date. After that date the finding is `FAIL`.
- Scope drift is `FAIL`: an accepted package reached through a production path, found in a shipped tarball or the consumer lockfile, or reported at a different severity from the recorded one.
- Missing, malformed or unavailable evidence is `NOT-CLEARED`. In the admission gate, a disagreement between `npm audit` and OSV about the accepted set is also `NOT-CLEARED`. The policy CLI judges `npm audit` output only.
- `FAIL` outranks `NOT-CLEARED`, which outranks PASS. An invalid register is never a PASS.

Each label is reported with its exit status:

| Label | Exit | Meaning |
| --- | --- | --- |
| **CLEAN** | `0` | No advisory in the audited graphs. |
| **KNOWN_RISK_ACCEPTED** | `0` | Advisories remain, each covered by an unexpired record, and no other advisory is reported. |
| **FAIL** | `1` | A blocking finding, an invalid register, scope drift, an expired record, or a high acceptance without its authorization. |
| **NOT-CLEARED** | `2` | Evidence is missing, malformed or unavailable. |

The register records each accepted advisory as `KNOWN VULNERABILITY — RISK ACCEPTED`. These vulnerabilities remain in the named development dependencies.

| Advisory | Package and version | Severity | Dependents | Review by |
| --- | --- | --- | --- | --- |
| GHSA-g3hv-75wg-m249 (CVE-2026-118764) | `minimatch` 10.2.6 | moderate | `typedoc` | 2027-01-22 |
| GHSA-c859-jr93-m5j4 (CVE-2026-140006) | `minimatch` 10.2.6 | moderate | `typedoc` | 2027-01-22 |
| GHSA-hp3w-g68c-fv3c | `sprintf-js` 1.0.3 | moderate | `argparse` (on the API Extractor path) | 2027-01-09 |

The listed copies are development tooling only. No fixed release of `sprintf-js` is available for the affected range. TypeDoc 0.28.20 requires `minimatch` 10.x. The patches for the two minimatch advisories are in 11.0.1 and 11.0.8, respectively. API Extractor uses the scoped override to 11.0.10. TypeDoc 0.28.20 does not run with minimatch 11 (it calls a method that release line removed), so the same override is not available for it.

The `ci` workflow and the release workflows run the policy audit as a blocking step.

### Policy amendment record

On 2026-11-18 the repository owner authorized the register, the policy-aware audit, and the scoped development-only acceptances above. The mechanism for high-severity acceptances remains in force: such a record is bound by its SHA-256 digest to an owner authorization held in code (the owner authorization list in `scripts/lib/advisory-policy.mjs`), and any new high acceptance needs a new owner authorization entry there. The amendment is limited to the advisories in the register. It adds no global rule, makes no severity downgrade, and does not change the production rule. The `sprintf-js` record was reviewed on 2026-10-09, before this amendment.

### Retired acceptances

- `picomatch` 4.0.7, GHSA-fc5q-39xc-vjpf (CVE-2026-112366), high, development only. The repository owner authorized this high acceptance on 2026-11-18. It was retired the same day because GitHub withdrew the advisory at 2026-11-18T15:38:56Z. No active advisory affects `picomatch` 4.0.7. The retirement records a withdrawal, not a remediation. The removed record is recoverable from git history at commit `013f0bc`. If the advisory is reinstated, the policy audit fails until the owner decides again, because no acceptance for it remains in the register or in code.

## Current verification

This page records the admission policy and standing exceptions rather than copying date-stamped machine measurement logs. Each prerelease or release candidate requires a fresh pass of the scanners, audits, and admission records listed in the tables above.

### Gitleaks findings and their disposition

In the authoritative repository's static scan history, Gitleaks' default `generic-api-key` rule flagged the bundler entry path `internal/auth-diagnostics` in `scripts/build.mjs` (a module path matched due to the substring `auth`) and synthetic dummy-secret test fixtures (prefix `synthetic-secret-`). No real credential was ever present. Any allowlist rule used in scanning extends the full default ruleset with tight anchored whole-line patterns rather than whole-file path exclusions, so an accidental token added elsewhere in a file is still reported.

### Gitleaks ignore mechanisms

Gitleaks can suppress findings through local files or environment overrides. Before accepting a clean scan, the admission gate verifies `gitleaks ignore mechanisms absent`:

- an ignore file `.gitleaksignore` or a configuration file `.gitleaks.toml` at any depth, in the working tree (tracked or untracked), in the gate's directory or the repository root even when Git ignores it, or in the history of any ref (including files since deleted);
- an inline allow marker (matched case-insensitively) in a working-tree file, or in the history of a commit that adds or removes such a line;
- a `GITLEAKS_*` environment variable (only the names are reported, never the values).

If any exists, that check is `FAIL`, naming each mechanism and its location (the first five, then a count). Every Gitleaks check that would otherwise be `PASS` is capped to `NOT-VERIFIED`, and its reason names the same mechanisms. If the enumeration cannot be completed (for example, the history cannot be read), the check is `NOT-VERIFIED` and the same cap applies. A `FAIL` from the scanner itself is never changed. The gate never deletes, edits or excludes any such entry; a clean Gitleaks result requires that none exists.

Each Gitleaks run is also neutralised where possible: an explicit empty ignore file replaces the default one, inline allow markers are disabled (`--ignore-gitleaks-allow`), and the scanner process receives no `GITLEAKS_*` variable. Neutralisation alone does not decide the result. In the measurements with Gitleaks v8.30.1, an explicit ignore path did not stop a `.gitleaksignore` in the scanned root from being honoured, which is why detection is what keeps the gate fail-closed.

The configuration is also judged line by line, not only by its anchored patterns. After blank lines and full-line comments are removed, every line must be one of a fixed set of exact forms: `title`; `[extend]` followed by `useDefault = true`; `[[allowlists]]` with a `description`, `regexTarget = "line"` and one regular expression in the single-quoted triple form. Any other line is a problem, including a spacing, quoting or case variant of those headers, a dotted key, an inline table, another table, and any path, commit, stopword or condition filter, because Gitleaks honours some of those variants. Each allowlist block must set exactly one anchored whole-line pattern and map one-to-one to a reviewed disposition record.

Limits: the gate's command line never supplies a baseline file, so the gate neither passes nor detects `--baseline-path`; every environment variable whose name starts with the Gitleaks prefix, including the one that names a baseline file, is scrubbed like the others. Detection is deliberately conservative: it reports an ignore file that a directory scan would not read. The automated tests exercise detection, judgement and the cap with synthetic repositories, fixtures and the real configuration. They do not run Gitleaks. The scanner's behaviour with each mechanism was measured by hand with a v8.30.1 Windows build that does not match the pinned Linux checksum.

### Dependency decision

The runtime has one third-party dependency, `lossless-json` 4.3.1 (MIT, no dependencies, no install scripts, exact pin), accepted because exact JSON number text cannot be obtained from `JSON.parse`. The code generator depends only on the runtime. The probe-time admission is not used as the production admission.

## Parser admission

No third-party XML or FetchXML parser ships. The CSDL and FormXML readers (`packages/codegen/src/csdl/xml.ts`) and the FetchXML scanner in the runtime are first-party, with a profile of size, depth, element and attribute limits, no DOCTYPE, no entity declarations and own-key-safe entity lookup. The only parsing dependency is `lossless-json`, recorded above. The dependency inventory also fails if the bundled code generator CLI contains any third-party input, so a parser cannot enter the generator unnoticed.

## What this does not establish

- It is not proof that no vulnerability or secret exists: advisory databases change daily, and local admission checks verified the authoritative lockfile and build prior to public publication.
- When `dataverse-weave-sdk` is published as a standalone public repository, that public tree, its commit history, and its final packed artifacts must pass a fresh admission and secret scan in public CI before npm publication.
- Hosted controls (GitHub secret scanning, Dependabot alerts and security updates) are configured on the hosting side and are not verified from this repository.
- The script ran to `PASS` on Node 24.21.0 and Node 22.14.0 (the CI pin). Other Node releases, webpack and Rollup are not verified.
- A run whose scanner, registry or OSV is unavailable reports `NOT-VERIFIED` or `NOT-CLEARED`, not a pass.
