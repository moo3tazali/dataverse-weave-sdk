# Dataverse Weave

A typed, tree-shakeable TypeScript client for the Microsoft Dataverse Web API. Exact numbers (`decimal`, `money`, `int64`) and three kinds of dates stay exact, writes whose outcome is unknown are reported as unknown instead of retried blindly, and a typed layer covers model-driven form scripts (XRM). The same package serves Node.js backends (including NestJS), browser applications and model-driven app web resources.

> **Status (2026-11-16, prerelease preparation):** `dataverse-weave` and `dataverse-weave-codegen` are staged as an offline Beta release candidate (`0.1.0-beta.1`, intended future npm dist-tag `next`) and are not yet published to npm. Against a non-production Dataverse environment, automated live Dataverse Web API and custom-operations suites (queries, Dataverse Search, CRUD, alternate keys, optimistic concurrency ETags, `$batch` changesets, relationships, files and images, custom actions, draft and live email delivery, caller impersonation enforcement, and packed-consumer `dvwe` CLI workflows) and `34/34` automated read-only model-driven XRM browser cases have passed, alongside local Windows canonical 500-entity compiler and offline certification (packed-consumer suites across Node.js ESM/CommonJS, browser bundlers, NestJS, and XRM, 4-version TypeScript matrix, bundle budgets, and static/supply-chain admission checks). Five manual model-driven XRM cases (`XRM-003`, `XRM-004`, `XRM-023`, `XRM-024`, `XRM-034`) and live Mobile Offline host end-to-end validation remain `NOT_RUN` (deferred for the current prerelease scope), `331/453` XRM catalog members carry the contract-test-only flag (`H` / `r`) outside the `34` live browser cases, and remote public-repository CI and release gates have not yet been executed.

## What is here

| Path | Contents |
| --- | --- |
| `packages/runtime` | `dataverse-weave`, the runtime library (ESM and CommonJS) |
| `packages/codegen` | `dataverse-weave-codegen` (binary `dvwe`), the code generator for typed tables, choices, operations and forms |
| `docs/` | the documentation: start at [docs/index.md](docs/index.md) |
| `docs/examples/` | every code sample in the documentation, compiled against the packed package |
| `api/` | reviewed public API reports for every entry point |
| `packages/codegen/test/`, `probes/`, `scripts/` | standalone codegen and security/transport unit suites, plus the standalone build, typecheck, and API Extractor scripts (`scripts/build.mjs`, `scripts/build-codegen.mjs`, `scripts/api-extractor.mjs`) |

## A first query

The client is created from generated, typed table definitions. This sample uses a generated `Account` table; the [Quickstart](docs/getting-started/quickstart.md) walks through generating one.

<!-- snippet: examples/start/quickstart.ts#quickstart-read -->
```ts
export async function listActiveAccounts(client: AppClient) {
  const accounts = client.entity(Account);
  const page = await accounts.query((q) =>
    q
      .select('name', 'revenue')
      .where((f) => f.eq('statecode', AccountState.Active))
      .orderBy('name')
      .pageSize(25),
  );
  for (const row of page.items) {
    // revenue is exact decimal text or null, never a lossy number
    console.log(row.id, row.name, row.revenue);
  }
  return page.hasNext ? await page.next() : undefined;
}
```

## Documentation

[Installation](docs/getting-started/installation.md), [Quickstart](docs/getting-started/quickstart.md), the hosts ([Node.js](docs/hosts/node.md), [Browser and Vite](docs/hosts/browser-vite.md), [NestJS](docs/hosts/nestjs.md), [XRM](docs/xrm/host-guide.md)), the data guides, [errors and outcomes](docs/guides/errors.md), [security](docs/guides/security.md), [testing](docs/guides/testing.md), and the project pages for [contributing](docs/project/contributing.md), [releases](docs/project/release-process.md), and [versioning and deprecation](docs/project/versioning-and-deprecation.md). Coding agents and tools can start from [`llms.txt`](llms.txt).

## Working in this repository

Node.js 22.14 or later. `npm ci --ignore-scripts`, then the scripts listed in [Contributing](docs/project/contributing.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Support the Project

Dataverse Weave is free and open source under Apache-2.0.

If it makes your development experience easier, consider supporting its creator, Moataz Ali, and helping more ideas come to life:

- [Buy Me a Coffee](https://ko-fi.com/moo3tazali)

Support is completely voluntary. Contributions, issues, and feedback are welcome regardless of sponsorship, and sponsorship grants no special license, priority support, or feature guarantees.

## License

Apache License 2.0, see [LICENSE](LICENSE).
