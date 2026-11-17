# dataverse-weave

A typed, tree-shakeable client for the Microsoft Dataverse Web API. It covers reads (query builder, paging, counts, FetchXML, Search, SQL, saved views), writes
(create, update, delete, upsert, alternate keys, ETags, relationships, files and images), batch and atomic changesets, actions, functions and custom APIs,
email, and a typed layer over the Power Apps model-driven form client API ("XRM"). Exact numbers (`decimal`, `money`, `int64`) and every kind of date stay
exact, and a write whose outcome is unknown is reported as unknown instead of being retried blindly.

**Status (offline Beta candidate, not yet published to npm):** `dataverse-weave` is staged at `0.1.0-beta.1` (intended future npm dist-tag `next`). Automated live Dataverse Web API & custom-operations suites and `34/34` automated read-only model-driven XRM browser cases have been validated against a non-production Dataverse environment, alongside local Windows canonical compiler and offline certification. Five manual XRM cases (`XRM-003`, `XRM-004`, `XRM-023`, `XRM-024`, `XRM-034`) and live Mobile Offline host end-to-end validation remain `NOT_RUN` (deferred for the current prerelease scope), `331/453` XRM catalog members carry the contract-test-only flag (`H` / `r`) outside the `34` live browser cases, and remote public-repository release gates have not yet been executed.

## Install

```sh
npm install dataverse-weave
npm install --save-dev dataverse-weave-codegen
```

Requires Node.js 22.14 or later for the code generator and for `dataverse-weave/node`. The runtime uses `fetch`, `URL` and `AbortSignal` and has one production
dependency (`lossless-json`). ES module and CommonJS builds are included, and no install scripts run. `@types/xrm` is an optional peer, needed only for
`dataverse-weave/xrm` and `dataverse-weave/testing/xrm`.

## A first query

The client is created from generated, typed table definitions (see `dvwe` in `dataverse-weave-codegen`). The sample below uses a generated `Account` table.

<!-- snippet: examples/start/quickstart.ts#quickstart-client -->
```ts
export interface ConnectionSettings {
  readonly url: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
}
export type AppClient = ReturnType<typeof createClient>;
export function connect(settings: ConnectionSettings): AppClient {
  return createClient({
    url: settings.url,
    auth: clientCredentialsAuth({
      tenantId: settings.tenantId,
      clientId: settings.clientId,
      clientSecret: settings.clientSecret,
    }),
  });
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

## Entry points

`dataverse-weave` (portable core), `dataverse-weave/node` (server auth), `dataverse-weave/query`, `dataverse-weave/batch`, `dataverse-weave/fetchxml`,
`dataverse-weave/operations`, `dataverse-weave/testing`, `dataverse-weave/xrm` and `dataverse-weave/testing/xrm`. Import only these subpaths.

## Documentation

The guides (installation, authentication, queries, writes, batch, errors, XRM, testing, security, release and deprecation policy) live in the `docs/` folder of the
source repository, starting at `docs/index.md`. A short index for tools and coding agents is `llms.txt` in the repository.

## License

Apache-2.0. See `LICENSE`.
