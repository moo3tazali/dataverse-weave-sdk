# Security policy

## Reporting a vulnerability

Do not open a public issue, pull request, or discussion for a suspected vulnerability, and do not include real credentials, bearer tokens, client secrets, connection strings, tenant IDs, environment URLs, or tenant/customer data in any report.

The selected public disclosure channel is **GitHub Private Vulnerability Reporting** (GitHub Security Advisories) on the `dataverse-weave-sdk` repository. Notice that the public `dataverse-weave-sdk` repository has not been created yet and the offline Beta candidate packages (`0.1.0-beta.1`, intended future npm dist-tag `next`) are not yet published to npm, so external GitHub Private Vulnerability Reporting is not active yet.

Once the public `dataverse-weave-sdk` repository is live and Private Vulnerability Reporting is enabled, submit suspected vulnerabilities privately via **Security -> Report a vulnerability** on that repository. If Private Vulnerability Reporting is unavailable at the time you discover an issue, do not disclose exploit details, reproduction payloads, or unpatched vulnerability reports in public issues, pull requests, or discussions; hold public disclosure until the repository's Private Vulnerability Reporting channel is enabled. No separate security email address or response-time SLA is published here.

Include the following in any report:

- The affected package (`dataverse-weave` or `dataverse-weave-codegen`) and exact version or commit SHA
- The affected entry point (`dataverse-weave`, `/node`, `/query`, `/batch`, `/fetchxml`, `/operations`, `/xrm`, `/testing`, `/testing/xrm`) or `dvwe` CLI command
- What an attacker can achieve (security impact and trust boundary crossed)
- The smallest synthetic reproduction using placeholder URLs, fake identifiers, and dummy tokens only

## Supported versions

While the project is in prerelease only the newest prerelease receives fixes. After a stable release, the current minor line and the previous minor line of the current major receive security fixes, and an end-of-life Node.js major stops receiving fixes after an announced notice. The [versioning policy](docs/project/versioning-and-deprecation.md) governs how fixes are released; a security flaw can justify an earlier major release with a written reason and migration steps.

## What the library is designed to guarantee

The runtime never reads environment variables and never writes secrets into generated code; credentials are supplied by the application. (The code generator reads only the environment variables that its own configuration names, to find a token or secret you point it at.) Client-secret acquisition exists only in the Node.js entry point, which a browser build resolves to a stub that throws when evaluated. Tokens are held in private memory and are never logged or placed in SDK-authored errors and diagnostics (an error message that a custom token provider writes itself is passed through unchanged). Requests built by the SDK are restricted to the configured Dataverse origin (a custom transport is trusted to reject redirects and bound responses), protected headers cannot be overridden, responses and parsed metadata are bounded, duplicate JSON keys and prototype keys are rejected, and unsafe writes are not retried automatically. The code generator parses metadata XML and FormXML with a hardened parser that has no DTD or entity support and enforces size and depth limits. Neither package runs install scripts. The full model is in [Security and token handling](docs/guides/security.md).

## Supply chain

Dependencies are admitted only after a recorded review. The release gates run `npm audit` over the lockfile and a secret and private-data scan over the packed tarballs, and a shipped runtime graph may not contain a known vulnerability at any severity. The release pipeline (clean checkout, hashed artifacts, npm provenance, no stored token) is designed in the [release process](docs/project/release-process.md) but has not been run yet, and publishing is not configured, so treat those properties as planned, not demonstrated.
