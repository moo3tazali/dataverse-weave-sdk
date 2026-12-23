# Troubleshooting

This page works backwards from what you see to what caused it and what to do. Every `DataverseError` has a stable `details.code`, a `kind`, and an `outcome` that says whether the server may have acted. Start from the code, and use the outcome to decide how careful to be: `not-submitted` means nothing reached Dataverse, and `unknown` means you must look before you write again.

The entries are grouped by where the problem appears. Each gives the cause and the fix, and points to the guide that owns the topic.

## Start with the evidence

The first step is always to capture what the SDK already knows. The `diagnostics` callback receives safe events (counts, durations, statuses and stable codes), and a caught error carries a safe set of details. Both can be shared with a colleague or with Microsoft support, because neither can contain a token, a URL, a request body or a record value. Keep `requestIds`, since they are what support asks for. For `TRANSPORT_FAILURE` or `RESPONSE_LIMIT_EXCEEDED` investigations where you need the underlying Fetch or stream exception locally, call `getTransportErrorCause(error)` explicitly and treat the returned value as untrusted and potentially sensitive.

<!-- snippet: examples/platform/troubleshooting.ts#imports -->
```ts
import { isDataverseError, type SafeDiagnosticEvent } from 'dataverse-weave';
import { Account, createClient } from '../../dataverse.generated/index.js';
```

<!-- snippet: examples/platform/troubleshooting.ts#support-bundle -->
```ts
export interface SupportBundle {
  readonly events: readonly SafeDiagnosticEvent[];
  readonly failure?: { readonly kind: string; readonly code: string; readonly outcome: string; readonly status?: number; readonly requestIds?: Readonly<Record<string, string>> };
}
// Collects what is safe to share with a colleague or with Microsoft support: no tokens, URLs, bodies or record values.
export async function captureSupportBundle(): Promise<SupportBundle> {
  const events: SafeDiagnosticEvent[] = [];
  const client = createClient({
    url: 'https://example.crm.dynamics.com',
    auth: { kind: 'session' },
    diagnostics: (event) => {
      if (events.length < 100) events.push(event);
    },
  });
  try {
    await client.entity(Account).query((q) => q.select('name').pageSize(5));
    return { events };
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    const { kind, code, outcome, status, requestIds } = error.details;
    return { events, failure: { kind, code, outcome, ...(status === undefined ? {} : { status }), ...(requestIds === undefined ? {} : { requestIds }) } };
  }
}
```

The code tells you which part of the pipeline raised the error. Codes in a family share a prefix, so you can often place a code you have not seen before:

<!-- snippet: examples/platform/troubleshooting.ts#read-the-code -->
```ts
export function whereToLook(code: string): string {
  // The code, not the message, is the stable discriminator. Families share a prefix.
  if (code.startsWith('CONFIG_') || code === 'SCHEMA_ABI_UNSUPPORTED') return 'client or schema configuration: nothing was sent';
  if (code.startsWith('AUTH_')) return 'token acquisition: nothing was sent to Dataverse';
  if (code.startsWith('MAPPING_') || code === 'MISSING_ENTITY_ID' || code === 'RESPONSE_JSON_INVALID') return 'the response did not match the generated schema: the server accepted the request';
  if (code.startsWith('BATCH_')) return 'batch protocol: read getBatchReport(error) before replaying anything';
  if (code === 'HTTP_REJECTED' || code === 'RATE_LIMITED' || code === 'PRECONDITION_FAILED') return 'Dataverse answered with an error status: see details.status and details.odataCode';
  return 'see the troubleshooting guide for this code';
}
```

## Setup and configuration

### `CONFIG_INVALID` from a generated server client (`DATAVERSE_CONNECTION`)

Cause: one of three configuration mistakes occurred when calling `createClient()` from `./dataverse.generated/server.js`:
1. The environment variable configured in `connection.fromEnv` (`DATAVERSE_CONNECTION` by default) is unset or empty—often because a `.env` file was not loaded into `process.env` before `createClient()` ran (the SDK never reads `.env` files automatically).
2. The connection string violates the grammar (missing `Url`, `AuthType=ClientSecret`, `TenantId`, `ClientId`, or `ClientSecret`, duplicate/unknown keys, or invalid quoting).
3. You passed a partial explicit connection: `{ url }` without `auth`, or `{ auth }` without `url`. Explicit overrides must provide both `url` and `auth` so environment credentials are never mixed silently.

Fix: set the full `DATAVERSE_CONNECTION` value before startup (for example `node --env-file=.env app.js`, NestJS `ConfigModule` loaded before `DataverseModule`, or your platform secret store), pass `{ timeoutMs }` without `url`/`auth`, or pass both `url` and `auth` together. See [Node.js](../hosts/node.md) and [Authentication](authentication.md).

### `CONFIG_INVALID_URL` when creating the client

Cause: the organization URL must be an HTTPS origin and nothing more. A path (`/api/data`), a query string, a user name or an insecure scheme is rejected before anything is sent.

Fix: pass `https://example.crm.dynamics.com` and nothing after the host. The SDK adds the Web API path itself. See the [Node.js host guide](../hosts/node.md).

### `HEADER_PROTECTED`

Cause: you passed `Authorization`, a cookie, the caller impersonation header or the duplicate-detection header in `defaultHeaders` or in a per-call or raw request. The SDK owns those so that identity cannot be set by accident.

Fix: use the auth provider for credentials, `withCaller` to act as a user, and the duplicate-detection option on the write. See [security and token handling](security.md).

### `SCHEMA_ABI_UNSUPPORTED`

Cause: the generated client and the installed package are out of step, so the runtime does not understand the descriptor the generator produced. It is also raised for a `schema` option that was not built by `createSchema` (an object with entries but no seal), because an unvalidated schema is never used. A client without a generated schema is created with `schema: {}`.

Fix: regenerate with the same package version you run, or build the schema with `createSchema`. See [codegen](codegen.md) and [generated client](generated-client.md).

### `SCHEMA_FACET_UNSUPPORTED`

Cause: the generated schema carries a capability facet (for example `activities.email`) in a version or of a kind this package does not know. Nothing was sent.

Fix: upgrade the package, or regenerate with the package version you run.

### `TABLE_ATOMIC_UNSUPPORTED`, `TABLE_UPSERT_UNSUPPORTED` or `TABLE_VERSION_CHECK_UNSUPPORTED`

Cause: the operation promises something the table cannot keep. Atomic changesets and `upsert` need a table the schema records as standard; an explicit ETag needs a table whose concurrency is on. The table is elastic, virtual, has concurrency off, or its kind is not recorded. Nothing was sent (kind `configuration`, outcome `not-submitted`).

Fix: use a plain request instead of the changeset or upsert, or regenerate so the schema records the table's kind. See [batch](batch.md), [alternate keys](alternate-keys.md) and [concurrency](concurrency-etags.md).

### `MODULE_LOAD_FAILED`

Cause: a lazily loaded engine (Search, SQL, files and others) could not be downloaded. Nothing was sent.

Fix: reload the page, and check that your bundler emits separate chunks and that your policy allows them. See [performance and bundles](performance-and-bundles.md).

### `dataverse-weave/node` does not resolve in a browser build

Cause: the `/node` entry point is server-only. It holds client secrets and uses the Node runtime. In a browser build its `browser` condition resolves to a module that throws `dataverse-weave/node is unavailable in browser builds`, and a named import fails the build.

Fix: in a browser, use a bearer provider backed by your sign-in library, or the session on the Dataverse origin. See the [browser and Vite guide](../hosts/browser-vite.md).

## Codegen and bulk writes

### Codegen errors from `dvwe`

- `CODEGEN_NAMING_COLLISION`: two columns or alternate keys of one table map to the same property key (compared case-insensitively), or a name collides with a reserved key. Generation stops and writes nothing, and no suffix is added silently. Rename the custom column or key in Dataverse, or change `naming.publisherPrefix`; see [codegen naming](codegen.md#naming).
- `CODEGEN_CONNECTION_MISSING`: the variable named by `connection.fromEnv` is not set. Live commands need it; `--offline` does not.
- `CODEGEN_CONNECTION_INVALID`: the connection string breaks a rule of the grammar, such as a missing or repeated key, an `AuthType` other than `ClientSecret`, a `TenantId` or `ClientId` that is not a GUID, or a `Url` that is not a bare https origin. The message names the rule and never the value.
- `CODEGEN_CONFIG_INVALID`: `naming.publisherPrefix` holds a value other than `"strip"` or `"preserve"`.
- `CODEGEN_ENTITY_NOT_CONFIGURED`: `generate --entity` named a table that is not in `entities`. Add it to the configuration first; `--entity` never changes the configuration.
- `CODEGEN_TARGET_STALE_DEPENDENTS` (warning, printed as `note:`): a `generate --entity` run kept tables that reference the target, so they may be stale. Run `dvwe generate` without `--entity` to refresh every table.

### `BULK_*` errors from bulk writes

Bulk calls validate everything before the first request, so these throw with nothing sent:

- `BULK_EMPTY` or `BULK_TOO_MANY_ITEMS`: the call has no items, or more than 1000.
- `BULK_ID_INVALID` or `BULK_DUPLICATE_ID`: an identifier is empty or repeated.
- `BULK_OPTION_INVALID`: an option is unsupported, or a required acknowledgement is missing. A best-effort call needs `acknowledge: 'chunks-are-not-atomic'`. `deleteWhere` needs `acknowledge: 'non-atomic-discovery'` and `maxRecords`, and in best-effort mode also `acknowledgeChunks: 'chunks-are-not-atomic'`.
- `BULK_FILTER_INVALID`: `deleteWhere` was called without a filter.
- `BULK_SCOPE_EXCEEDED`: the filter matched more than `maxRecords` records. Nothing was deleted; narrow the filter or raise `maxRecords` within its 1000 limit.
- `BULK_ETAG_MISSING`: a matched record came back without its identifier or ETag. Nothing was deleted.

## Authentication and permission

### `AUTH_TOKEN_UNAVAILABLE`

Cause: your bearer provider returned no token (it returned `null`, usually because nobody is signed in) or threw something other than a `DataverseError`. No request was sent and the provider was asked once.

Fix: start your sign-in flow and call again. See the [browser and Vite guide](../hosts/browser-vite.md).

### Other `AUTH_*` codes from `clientCredentialsAuth`

Cause: the provider rejected its options or the requested scope (`AUTH_CONFIG_INVALID`), the identity provider refused the client (`AUTH_CREDENTIALS_REJECTED`), the tenant or cloud is not valid for the authority (`AUTH_AUTHORITY_REJECTED`), the endpoint refused for another reason (`AUTH_TOKEN_REJECTED`), or it was unreachable, slow or throttled.

Fix: the [Node.js host guide](../hosts/node.md) lists each code with its cause and fix. Credential failures are never retried, because repeating a bad secret does not help.

### HTTP 401 (`kind: 'http'`, status 401)

Cause: Dataverse refused the token: it expired, belongs to another tenant or was issued for another resource.

Fix: check that the token's audience matches the organization URL. The SDK invalidates the rejected token in your provider so the next call can get a fresh one, but it does not replay the request that failed.

### HTTP 403 (`kind: 'http'`, status 403)

Cause: the identity is valid but lacks a privilege in this environment. `details.odataCode` carries Dataverse's own code.

Fix: grant a security role to the user or the application user. Retrying cannot help. See the [application user reference](https://learn.microsoft.com/en-us/power-platform/admin/manage-application-users).

## Reading

### `ENTITY_UNKNOWN` or `FIELD_UNKNOWN`

Cause: the name is not in the generated schema. It is a typo, a column that was added after you generated, or a name written as a display name and not as the logical name. Nothing was sent.

Fix: use the logical name from the generated client, and regenerate if the column is new. See [generated client](generated-client.md).

### Rows have only the id and the name

Cause: `list()` returns the identifier, the primary name column and `$meta` by default. This is on purpose, so a read never over-fetches.

Fix: select what you need: `list({ select: [...] })` or `.select(...)` in a query. See [reading data](reading-data.md) and [migration](migration.md).

### `QUERY_URL_TOO_LONG`

Cause: the query (usually a long `in` list) would make a request URL longer than the configured limit, and nothing was sent.

Fix: shorten the query, or enable the long-query fallback. See [long query fallback](long-query-fallback.md).

### `MAPPING_FIELD_MISSING`

Cause: you selected a column and the response did not contain it. This is not the same as `null`. A `null` means the column is empty; a missing column means the server's schema no longer matches yours, usually because it was removed or renamed. The server accepted the request (`outcome: 'succeeded'`).

Fix: regenerate and review the diff, or handle the drift deliberately. See [schema drift](schema-drift.md).

### `RESPONSE_JSON_INVALID` or `RESPONSE_SHAPE_INVALID`

Cause: Dataverse (or something in front of it) answered with a success status but not with the JSON the SDK expected. A corporate proxy or a sign-in page is the usual reason.

Fix: check the organization URL and the network path. If the call was a write, it may have been applied: look before repeating. See [errors and outcomes](errors.md).

### A count is exactly 5,000, or a list looks short

Cause: a capped count is a lower bound: Dataverse stops counting at its documented limit. A list that ended because you set `maxItems`, or because `hasNext` is still true, is partial.

Fix: read `count.certainty` and `hasNext`, and say "at least" when it is capped. See [paging](paging.md).

### `RESPONSE_LIMIT_EXCEEDED`

Cause: a response was larger than `maxResponseBytes` (16 MiB by default).

Fix: select fewer columns or a smaller page. Raise the limit only for a call that needs it. See [security](security.md).

### `TRANSPORT_REDIRECT_REJECTED`

Cause: the response ended on a different origin than the one you configured, typically a redirect to a sign-in page or a proxy. The SDK refuses it so that credentials are not sent elsewhere. For a write, the outcome is `unknown`.

Fix: check the organization URL, and that the session or token is valid for it.

### `FILTER_TOO_MANY_CONDITIONS`

Cause: the query, counting its filter and every expansion filter, holds more than 500 conditions. Nothing was sent and no token was requested.

Fix: narrow the filter, use one `in` list instead of many `eq` conditions on the same field (a list is one condition), or split the work into several queries. Predicates you built and discarded do not count; see [filters](filters.md).

### `CONTINUATION_INVALID` on an expanded collection

Cause: the service returned a link for an expanded collection that does not name that row's own collection on your organization (another resource, another row, another origin, or an unexpected query option). The SDK refuses it rather than send an authenticated request to it.

Fix: nothing to retry with that response; report the response if it persists. Links that are valid follow the shapes in [expands](expands.md).

### `SEARCH_SERVICE_ERROR`

Cause: Dataverse Search answered 200 but its payload carried an `Error` member. `details.odataCode` holds the service's code when it is a safe token; its message is never copied.

Fix: use `client.search.status()` to check provisioning and the indexed tables, then retry; a Search read changes nothing. See [search](search.md).

## Writing

### `PAYLOAD_FIELD_READONLY`, `PAYLOAD_EMPTY`, `PAYLOAD_REQUIRED_MISSING`

Cause: local validation against your schema rejected the payload before it was sent: a column that cannot be written, an update with no fields, or a create that omits a required column. `details.fieldPath` names the field.

Fix: correct the payload. See [writing data](writing-data.md).

### `PAYLOAD_PRECISION_EXCEEDED` or `PAYLOAD_VALUE_INVALID`

Cause: a number has more decimal places than the column allows, or a value is the wrong kind (a date for a wall-clock column, for example).

Fix: round with your own rule and write again, or use the correct helper. See [exact numerics](exact-numerics.md) and [dates and time](dates-and-time.md).

### `PRECONDITION_FAILED`

Cause: Dataverse answered 412 (kind `concurrency`) and nothing was written. On an update or delete with `ifMatch`, the row changed since you read it. On a create or a create-only upsert, a record with the same id or alternate key exists. `getDuplicateKind(error)` returns `'record'`, `'alternate-key'`, or `undefined` for a stale ETag.

Fix: for a stale ETag, read again, decide how to merge, and try with the new ETag; see [concurrency and ETags](concurrency-etags.md). For a duplicate, read the existing record and decide whether it is the one you meant; see [errors](errors.md#a-duplicate-or-a-stale-etag).

### `DUPLICATE_DETECTED`

Cause: a duplicate-detection rule matched, and Dataverse rejected the write.

Fix: find the existing record and update it, or write with the duplicate-detection option your rules allow. See [duplicate detection](duplicate-detection.md).

### `MISSING_ENTITY_ID` after a create

Cause: the server accepted the create but the response carried no id. The write succeeded, and the SDK cannot say which row it made.

Fix: look the row up by a business key, such as an [alternate key](alternate-keys.md), and do not create again. See [errors and outcomes](errors.md).

### A write failed with outcome `unknown`

Cause: the request left the process and the answer was lost, or a gateway failed after the server may have acted.

Fix: reconcile by reading, then decide. This is the central pattern in [errors and outcomes](errors.md), and [retry](retry.md) explains why the SDK will not repeat it for you.

## Time limits and throttling

### `REQUEST_TIMEOUT`

Cause: one attempt took longer than `timeoutMs` (30 seconds by default). Kind `transport`; the outcome is `unknown` if the request had been sent.

Fix: for a read, narrow the query or raise the timeout deliberately. For a write, treat it like a lost response. See [cancellation](cancellation.md).

### `REQUEST_ABORTED`

Cause: your `AbortSignal` fired. Kind `cancelled`.

Fix: nothing, if you meant it. For a write, check the outcome before deciding. See [cancellation](cancellation.md).

### `RATE_LIMITED` (kind `throttled`)

Cause: Dataverse is applying its service protection limits, and `Retry-After` did not fit in the retry budget.

Fix: wait for `details.retryAfterMs`, and reduce concurrency or batch the work. See [retry](retry.md).

### `CALLER_CONTEXT_UNSUPPORTED`

Cause: you called a feature through `withCaller` that does not support impersonation (Search). It was refused before any network access.

Fix: do not fall back to the unbound client silently. See [security](security.md).

## Platform references

- [Troubleshoot Web API client errors](https://learn.microsoft.com/en-us/troubleshoot/power-platform/dataverse/dataverse-web-api-and-sdk/web-api-client-errors) covers errors that come from the service itself.
- [Compose HTTP requests and handle errors](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors) describes the error body and status codes.
- [Service protection API limits](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/api-limits) explains the throttling responses.

## Related guides

[FAQ](faq.md) answers the questions behind these symptoms in a sentence or two. [Errors and outcomes](errors.md) defines the kinds and outcomes. [Testing](testing.md) reproduces most of these errors without a network.
