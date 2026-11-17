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
| `npm audit` | the npm that runs the script | The production graph (`--omit=dev`) and the full graph, from the lockfile |
| OSV | `POST https://api.osv.dev/v1/querybatch`, then one `GET /v1/vulns/<id>` per reported advisory | Every locked third-party package at its locked version |
| Clean install | `npm install --ignore-scripts --omit=dev` of the two packed tarballs into an empty project, then `npm audit --omit=dev` | The exact artifacts that would ship, as a consumer receives them |

Before any Gitleaks result is believed, the script scans a synthetic token it assembles at run time and requires it to be detected under the production configuration. If it is not detected, every Gitleaks check is `NOT-VERIFIED`. The scanner runs locally; nothing from the repository is uploaded. Only public npm package names and versions are sent to OSV, and first-party packages are never sent.

### The OSV coverage decision

OSV is **included**, not omitted as redundant. It aggregates GitHub Security Advisories and other databases and is queried per exact version, so it is a second view over the same lockfile rather than a copy of `npm audit`. The admission rules treat OSV cleanly within its scope: it uses the OSV REST API rather than an offline mirror, it reports what OSV knows on the day of the run, and an outage or a malformed response is `NOT-CLEARED`.

## Continuous integration

Public CI and release workflows for `dataverse-weave-sdk` have not been enabled or run on GitHub yet. Once public CI is configured, it must fetch history and run the same pinned admission checks:

- **Gitleaks** downloaded and verified against the pinned release archive and binary SHA-256 checksums before execution (a mismatch unpacks nothing and fails as `NOT-VERIFIED`).
- **OSV** queried over HTTPS against `api.osv.dev` (`NOT-CLEARED` on unreachable or malformed responses).
- **npm audit** run against the standalone lockfile (`--omit=dev` and full graph).

The pinned Gitleaks download, checksum refusal, and full admission checks passed locally on Node 22.14.0 and Node 24.21.0; whether a hosted runner reaches every upstream endpoint is established only by the first real CI run.

## Policy

- No known vulnerability, at any severity, is allowed in the shipped runtime graph. A production-scope finding is `FAIL` and cannot be excepted.
- A development or build finding of high or critical severity, or of unknown severity, is `FAIL`.
- A lower-severity development finding passes only through a reviewed exception record naming the advisory, the packages, the scope, the risk, the resolution, an owner, the review date, and an expiry. An expired exception no longer applies, and an exception for a production-scope finding is rejected as malformed.
- Every third-party package in the shipped graph needs an admission record (purpose, native alternative, license, install scripts, maintenance, targets, pin rationale, decision). A shipped package without one, or a record for a package that no longer ships, is `FAIL`.
- Pending evidence defers; it is never presumed safe.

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

### The one development advisory

`GHSA-hp3w-g68c-fv3c` (sprintf-js, moderate, denial of service through unbounded precision specifiers) reaches the build only through `@microsoft/api-extractor` → `@rushstack/ts-command-line` → `argparse@1.0.10` → `sprintf-js@1.0.3`. It is not in either shipped package's graph or tarball. No patched release exists (1.1.3 is the latest and is inside the affected range), and the fix that `npm audit` offers is a downgrade of API Extractor across about fifty minor versions, which is rejected. It is recorded as a reviewed exception with owner review due 2027-01-09.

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
