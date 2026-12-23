# FAQ

Short answers to the questions people ask first, each pointing to the guide that owns the topic. For a specific error code, use the [troubleshooting guide](troubleshooting.md).

## Errors and writes

### Why did my failed create not retry?

Because repeating a write that might have been applied can create a duplicate. The SDK retries reads and sends every write once. When a write fails, `details.outcome` says whether it was `not-submitted`, `failed`, `succeeded` or `unknown`, and you decide what follows. See [retry](retry.md) and [errors and outcomes](errors.md).

### The call threw and I do not know whether the record was created. What now?

Treat it as unknown, not as a failure to repeat. Look the record up by a business key (an [alternate key](alternate-keys.md) is ideal) or by an [identifier you chose](writing-data.md#choose-the-identifier-yourself), and create only if it is not there. Catching the error and calling again is the one thing to avoid.

### Can I make a write retry?

Only for one call, and only when you can assert it is idempotent: pass `replay: 'caller-asserted-idempotent'`. An upsert on an alternate key is the usual case. Actions, batches and file transfers are never replayed. See [retry](retry.md).

### Is a missing column the same as `null`?

No. `null` means the column is empty. A column you selected that is absent from the response is a `mapping` error (`MAPPING_FIELD_MISSING`), which is how schema drift shows up. See [schema drift](schema-drift.md).

### How do I know who changed a row first?

Read the row, keep its ETag, and update with `ifMatch`. A stale ETag fails with `PRECONDITION_FAILED` and nothing is written. See [concurrency and ETags](concurrency-etags.md).

## Reading

### Why does `list()` return only the id and the primary name?

So a read never fetches more than you asked for. With no `select`, a read returns the identity and the table's primary name when it is readable. Select the columns you need. See [reading data](reading-data.md).

### Why is my property called `primaryContactId` when Dataverse says `primarycontactid`?

Property keys are the camelCase of the column's SchemaName, and the Web API, FetchXML, SQL and search always use the logical name on the wire. A custom column also loses its publisher prefix in the default `strip` mode. Relationship keys are the lowercase navigation names. See [codegen naming](codegen.md#naming).

### Can the SDK read my connection string or secret from environment variables?

Only the `dvwe` generator reads the variable named by `connection.fromEnv` (default `DATAVERSE_CONNECTION`), and only when it needs live metadata. The SDK never reads `process.env`, with one exception: `dataverse-weave/node` `resolveServerConnection` reads exactly one named connection variable, at call time, when a generated server `createClient` receives neither `url` nor `auth`. An application passes its own credentials to `clientCredentialsAuth`. See [codegen configuration](codegen.md#configuration) and [security](security.md).

### How do I write many records without one request per record?

Pass `bulkOperations` from `dataverse-weave/batch` in `capabilities` when creating the client, then call `client.entity(Account).createMany`, `updateMany` or `deleteMany`. `createMany`, `updateMany` and `deleteMany` are atomic by default and send at most 1000 operations. `mode: 'bestEffort'` needs `acknowledge: 'chunks-are-not-atomic'`. `deleteWhere` needs `acknowledge: 'non-atomic-discovery'` and a `maxRecords` limit, and there is no `deleteAll`. See [batch](batch.md#bulk-methods) and [writing data](writing-data.md).

### Does a paged read return everything?

Only if you walk every page. A loop that stops early, or that hits `maxItems` or `maxPages`, has a partial result, and `hasNext` tells you so. See [paging](paging.md).

### Why is my count 5,000?

A count can be capped, because Dataverse stops counting at a documented limit. The `CountResult` says `capped`, and the value is "at least". See [paging](paging.md).

### Can I run a query that is too long for a URL?

Yes, with the long-query fallback, which has to be configured. See [long query fallback](long-query-fallback.md).

## Values

### Why are money and decimal values strings?

A JavaScript number cannot hold every decimal exactly, and cannot hold every 64-bit integer. The SDK uses branded strings (`DecimalString`, `Int64String`) so nothing is rounded between Dataverse and your code. See [exact numerics](exact-numerics.md).

### Can I pass a `Date`?

No. A `Date` does not say whether you mean a calendar date, a moment, or a wall-clock time. Use `dateOnly`, `instant` or `wallClock`. See [dates and time](dates-and-time.md).

## Setup and security

### What is the simplest setup for Node.js or NestJS?

Run `npx dvwe init` and `npx dvwe generate`, set the single `DATAVERSE_CONNECTION` environment variable, import `createClient` from `./dataverse.generated/server.js`, and call `createClient()` once per process (or inside a NestJS singleton factory provider). You do not need four Azure variables or manual `clientCredentialsAuth` wiring unless you customize tokens or connect to multiple environments. See [Node.js](../hosts/node.md) and [NestJS](../hosts/nestjs.md).

### Which authentication do I use?

On Node.js and NestJS servers, import from `./dataverse.generated/server.js` and call `createClient()` with `DATAVERSE_CONNECTION` (which wires `clientCredentialsAuth` from `dataverse-weave/node`), or pass explicit `clientCredentialsAuth` / `fromTokenCredential`. In browsers, always import from `./dataverse.generated/client.js`: Dataverse Web Resources use `{ url: window.location.origin, auth: { kind: 'session' } }` (paired with a Node dev-server middleware during `vite dev`), standalone web apps use a `bearer` provider backed by MSAL/OIDC/BFF, and model-driven forms use `dataverse-weave/xrm`. See [Browser and Vite](../hosts/browser-vite.md), [authentication](authentication.md), and [security](security.md).

### Why can I not set an `Authorization` header?

The SDK owns the headers that carry identity, so a stray header cannot override your provider. Passing one raises `HEADER_PROTECTED`.

### How do I act as another user?

Use `client.withCaller({ entraObjectId })`. It is not supported for Search. See [security](security.md).

### Can I use it in a model-driven app form?

Yes, through `dataverse-weave/xrm`. See the [XRM host guide](../xrm/host-guide.md).

## Testing and operations

### How do I test without Dataverse?

Use the scripted transport from `dataverse-weave/testing`, and assert on the typed results and the errors. See [testing](testing.md).

### How do I cancel a call?

Pass an `AbortSignal`. Use `AbortSignal.timeout(ms)` for a deadline over the whole call, and `timeoutMs` for each attempt. See [cancellation](cancellation.md).

### How large is the package in my bundle?

It depends on what you import, and the numbers are measured. See [performance and bundles](performance-and-bundles.md).

### Does it support change tracking or offline data?

Not in this release. See [migration](migration.md).

### How do I move from a hand-written layer?

One feature at a time, behind an adapter, with reads before writes. See [migration](migration.md).

## Platform references

- [Web API overview](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/overview) describes the service behind the SDK.
- [Service protection API limits](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/api-limits) explains throttling.

## Related guides

[Troubleshooting](troubleshooting.md) starts from a symptom or an error code. [Errors and outcomes](errors.md) is the reference for kinds and outcomes.
