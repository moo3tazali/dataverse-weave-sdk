# Quickstart

This page takes a Node.js project from nothing to a typed read, a typed write and a safe answer to the question every write eventually raises: what if the connection dropped after the request left? You will generate typed source for two tables, create a client with `createClient`, read, write and handle failure.

Dataverse Weave is built around generated code. You describe which tables you use, the generator reads their metadata once at development time, and the output is reviewed source code in your repository. Your application never fetches metadata at startup, so a deployment cannot silently change what your code means.

## 1. Install

Install the [public Beta](installation.md).

```sh
npm install dataverse-weave@next
npm install --save-dev dataverse-weave-codegen@next
```

## 2. Generate

Create a configuration file next to your `package.json`, then edit the table list. `init` writes a template, never overwrites an existing file, and never writes credentials.

```sh
npx dvwe init
```

```json
{
  "output": "./src/dataverse.generated",
  "entities": ["account", "contact"],
  "connection": { "fromEnv": "DATAVERSE_CONNECTION" }
}
```

The `connection` block names one environment variable, `DATAVERSE_CONNECTION`, which holds a connection string. The config file holds no secret values: the connection string, which contains the client secret, lives only in that variable. A config field whose name looks like a credential (`secret`, `password`, `token` and similar) is rejected. Export `DATAVERSE_CONNECTION` in your shell with a connection string in the form `Url=https://<org>.crm.dynamics.com;AuthType=ClientSecret;TenantId=<tenant-guid>;ClientId=<client-guid>;ClientSecret=<client-secret>`, then generate:

```sh
npx dvwe generate
```

Once generated, committed `./.dataverse/schema.snapshot.json` lets your team and CI regenerate offline (`npx dvwe generate --offline`) without network access or credentials.

Generation writes two folders. The output folder holds the source your application imports: `server.ts` (for Node.js and NestJS backends using `DATAVERSE_CONNECTION`), portable `index.ts` and `client.ts` (for browsers or explicit `{ url, auth }` wiring), `schema.ts`, one file per table under `entities/`, and `choices/` for option sets. A hidden `.manifest.json` records which files the generator owns. The state folder (`./.dataverse` by default) holds `schema.snapshot.json` and `generation.json`. Commit both folders and review them like application code, but do not edit them by hand. [Codegen](../guides/codegen.md) explains ownership, drift checks and recovery.

The account used for generation must be an application user in your Dataverse environment with permission to read metadata. Microsoft documents how to [create an application user](https://learn.microsoft.com/en-us/power-platform/admin/manage-application-users) and the [server-to-server authentication model](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/build-web-applications-server-server-s2s-authentication).

## 3. Create a client

For Node.js and NestJS backends, import `createClient` and your generated table descriptors from `./dataverse.generated/server.js`. With no arguments, `createClient()` calls `resolveServerConnection` to read `DATAVERSE_CONNECTION` (the `connection.fromEnv` variable in `dataverse.config.json`) from `process.env`, parses the connection string via `fromConnectionString`, and configures `clientCredentialsAuth` automatically.

The SDK never loads `.env` files by itself. Your shell, Node (`node --env-file=.env app.js`), NestJS `ConfigModule`, or deployment secret store must place `DATAVERSE_CONNECTION` into `process.env` before calling `createClient()`.

<!-- snippet: examples/start/quickstart.ts#quickstart-client -->
```ts
export type AppClient = ReturnType<typeof createClient>;
/** Reads DATAVERSE_CONNECTION from the Node.js environment when called; keep one singleton client per process. */
export function connect(): AppClient {
  return createClient();
}
```

Creating the client performs no network work: the first request acquires a token lazily, and subsequent requests reuse and refresh the cached token inside that client's auth provider. Create one singleton client per process and reuse it rather than calling `createClient()` per HTTP request. You can also pass optional runtime settings (`createClient({ timeoutMs: 30_000 })`) or override environment resolution with an explicit pair (`createClient({ url, auth })`). Partial explicit configuration (`createClient({ url })` or `createClient({ auth })`) is rejected so explicit and environment credentials are never mixed silently.

For browser apps, Dataverse Web Resources, Vite dev proxies, or other runtimes where `process.env` is unavailable, import from `./dataverse.generated/client.js` (or `index.js`) instead; see [Browser and Vite](../hosts/browser-vite.md) and [Generated client](../guides/generated-client.md).

## 4. Read

`client.entity(Account)` is typed from the generated `Account` descriptor, so field names, filter values and result types come from your metadata. Projecting `name` and `revenue` gives rows that contain exactly those fields plus `id` and `$meta`. `revenue` is `DecimalString | null`, because money must not pass through a floating-point number.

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

A result is a page, not the whole table. `hasNext` says more rows exist and `next()` fetches them, so code that treats the first page as complete silently misses data. A count has the same kind of caveat: Dataverse stops counting at a platform limit, and the SDK reports that instead of returning a misleading number.

<!-- snippet: examples/start/quickstart.ts#quickstart-count -->
```ts
export function describeCount(count: CountResult): string {
  switch (count.certainty) {
    case 'exact':
      return `exactly ${count.value}`;
    case 'capped':
      return `at least ${count.value} (the platform stops counting at ${count.limit})`;
    case 'unknown':
      return `unknown (${count.reason})`;
  }
}
```

The reading guides cover [projection and `get`](../guides/reading-data.md), [filters](../guides/filters.md) and [paging and counts](../guides/paging.md).

## 5. Write

`create` returns a receipt with the new `id`, and `update` takes that typed id. Money is written with `money('1250.25')`, never a number. An ordinary update sends `If-Match: *`, so it can only change a record that exists and never creates one by accident. Writes are never retried automatically. The synthetic schema used in this example requires the custom `newExternalref` field. Use the fields required by your generated Account descriptor and omit this field if your table lacks it.

<!-- snippet: examples/start/quickstart.ts#quickstart-write -->
```ts
export async function createAndRename(client: AppClient) {
  const accounts = client.entity(Account);
  const created = await accounts.create({
    newExternalref: 'EXT-1001', // This example's generated schema requires this custom field.
    name: 'Example Account',
    revenue: money('1250.25'),
  });
  const updated = await accounts.update(created.id, { name: 'Example Account (renamed)' });
  return { createdId: created.id, updateStatus: updated.status };
}
```

See [writing data](../guides/writing-data.md) for lookups, choices, upsert by alternate key and optimistic concurrency with ETags.

## Failure and recovery

Every SDK failure is a `DataverseError` with `details.kind`, `details.code` and `details.outcome`. The outcome is the part that matters for writes.

| Outcome | Meaning | What you may do |
| --- | --- | --- |
| `not-submitted` | The request was never sent: validation, token acquisition or an abort before dispatch. | Fix the cause and repeat. |
| `failed` | The service answered with an error. | Treat the write as not applied and report the reason. |
| `unknown` | The request may have reached the service, for example after a timeout or a dropped connection. | Do not blindly retry. Read the state back first. |
| `succeeded` | The service accepted the request, but the SDK could not deliver the result (for example a mapping error on a returned row). | Do not repeat the write. |

Retrying an `unknown` create can produce a duplicate row, so the example below reads the record back by its alternate key instead. This example requires a custom `newExternalref` field and an active alternate key on it. Regenerate your descriptors after adding the field and key, or substitute an existing business key you control. A missing row or failed reconciling read leaves the outcome `still-unknown`. A `succeeded` outcome confirms the write even if its response could not be read.

<!-- snippet: examples/start/quickstart.ts#quickstart-failure -->
```ts
export type CreateOutcome = 'created' | 'found-after-unknown-outcome' | 'still-unknown' | 'not-created';
export async function createAccountOnce(client: AppClient, externalRef: string, name: string): Promise<CreateOutcome> {
  const accounts = client.entity(Account);
  try {
    await accounts.create({ newExternalref: externalRef, name });
    return 'created';
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    switch (error.details.outcome) {
      case 'succeeded': return 'created';
      case 'not-submitted':
      case 'failed': return 'not-created';
      case 'unknown':
        try {
          const existing = await accounts.get(accounts.byKey({ newExternalref: externalRef }), (q) => q.select('name'));
          return existing === null ? 'still-unknown' : 'found-after-unknown-outcome';
        } catch {
          return 'still-unknown';
        }
    }
  }
}
```

[Errors](../guides/errors.md), [retry](../guides/retry.md) and [cancellation](../guides/cancellation.md) cover the full contract, and [Troubleshooting](../guides/troubleshooting.md) lists common symptoms.

## Next

Pick a host guide for your runtime: [Node.js](../hosts/node.md), [browser with Vite](../hosts/browser-vite.md) or [NestJS](../hosts/nestjs.md). Read [authentication](../guides/authentication.md) before you impersonate users, and the [generated client](../guides/generated-client.md) guide to see what the folder you just generated contains.
