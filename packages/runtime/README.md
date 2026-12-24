# dataverse-weave

A typed, tree-shakeable client for the Microsoft Dataverse Web API. It covers reads (query builder, paging, counts, FetchXML, Search, SQL, saved views), writes
(create, update, delete, upsert, alternate keys, ETags, relationships, files and images), batch and atomic changesets, actions, functions and custom APIs,
email, and a typed layer over the Power Apps model-driven form client API ("XRM"). Exact numbers (`decimal`, `money`, `int64`) and every kind of date stay
exact, and a write whose outcome is unknown is reported as unknown instead of being retried blindly.

**Public Beta:** `dataverse-weave@0.1.0-beta.6` is available under the npm dist-tag `next`. Automated live Dataverse Web API & custom-operations suites and `34/34` automated read-only model-driven XRM browser cases have been validated against a non-production Dataverse environment, alongside local Windows offline certification. Five manual XRM cases (`XRM-003`, `XRM-004`, `XRM-023`, `XRM-024`, `XRM-034`) and live Mobile Offline host end-to-end validation remain `NOT_RUN` (deferred for the current prerelease scope), `331/453` XRM catalog members carry the contract-test-only flag (`H` / `r`) outside the `34` live browser cases.

## Install

```sh
npm install dataverse-weave@next
npm install --save-dev dataverse-weave-codegen@next
```

Requires Node.js 22.14 or later for the code generator and for `dataverse-weave/node`. The runtime uses `fetch`, `URL` and `AbortSignal` and has one production
dependency (`lossless-json`). ES module and CommonJS builds are included, and no install scripts run. `@types/xrm` is an optional peer, needed only for
`dataverse-weave/xrm` and `dataverse-weave/testing/xrm`.

## A first query

Generate typed definitions once with `dvwe init` and `dvwe generate` in `dataverse-weave-codegen`, set `DATAVERSE_CONNECTION` in your server environment, and call `createClient()` from `./dataverse.generated/server.js`. The sample below uses a generated `Account` table.

<!-- snippet: examples/start/quickstart.ts#quickstart-client -->
```ts
export type AppClient = ReturnType<typeof createClient>;
/** Reads DATAVERSE_CONNECTION from the Node.js environment when called; keep one singleton client per process. */
export function connect(): AppClient {
  return createClient();
}
```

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

## Small bundles

Engines such as Search, SQL and batch load on first use when your bundler splits code. For a single file, such as a form script or an HTML web resource, generate a
scope with only the tables, columns and engines of that feature, or call `createCoreClient`. See `docs/guides/feature-scopes.md` in the repository.

## Entry points

`dataverse-weave` (portable core), `dataverse-weave/node` (server auth and `fromConnectionString`), `dataverse-weave/query`, `dataverse-weave/batch`, `dataverse-weave/fetchxml`,
`dataverse-weave/operations`, `dataverse-weave/testing`, `dataverse-weave/xrm` and `dataverse-weave/testing/xrm`. Import only these subpaths.

Your generated folder provides host-appropriate client entry points:

- `./dataverse.generated/server.js` — Node.js and NestJS default: `createClient()` reads `DATAVERSE_CONNECTION` (or your configured `connection.fromEnv` variable) and wires token caching automatically.
- `./dataverse.generated/client.js` (and `index.js`) — Portable core client for browsers, Dataverse Web Resources (`auth: { kind: 'session' }`), Vite dev proxy transports, or explicit server credentials (`createClient({ url, auth })`).
- `./dataverse.generated/xrm.js` — Typed form/host helpers for Power Apps model-driven apps (`@types/xrm` required).

## Documentation

The guides (installation, authentication, queries, writes, batch, errors, XRM, testing, security, release and deprecation policy) live in the `docs/` folder of the
source repository, starting at `docs/index.md`. A short index for tools and coding agents is `llms.txt` in the repository.

## License

Copyright 2026 Moataz Ali. Licensed under Apache-2.0; see `LICENSE`.

Dataverse Weave is an independent open-source project and is not affiliated with or endorsed by Microsoft.
