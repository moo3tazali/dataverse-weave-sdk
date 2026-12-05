# Node.js

Use this guide for any long-running or short-lived Node.js process that talks to Dataverse with its own identity: a service, a job, a script or a serverless function. Import `createClient` from your generated `./dataverse.generated/server.js` entry point, provide one connection string environment variable (`DATAVERSE_CONNECTION` by default), and the SDK handles URL parsing, `clientCredentialsAuth`, lazy token acquisition, caching, and renewal for you.

## What to use and why

For the standard Node.js path, use `./dataverse.generated/server.js`. With no arguments, `createClient()` calls `resolveServerConnection` from `dataverse-weave/node` against the variable named in `dataverse.config.json` (`connection.fromEnv`, defaulting to `DATAVERSE_CONNECTION`), parses it with `fromConnectionString`, and wires `clientCredentialsAuth` automatically. You do not need MSAL, four separate Azure variables, or manual auth wiring.

Under the hood, `clientCredentialsAuth` posts the OAuth 2.0 client-credentials request with the platform's native `fetch`, keeps tokens in private memory, renews them before they expire, and shares one in-flight acquisition between concurrent callers. The [Microsoft identity platform describes the protocol](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow) and recommends MSAL where possible. This SDK implements only this narrow flow itself, and keeps other credentials (managed identity, certificates, federated identity) behind [`fromTokenCredential`](../guides/authentication.md).

Dataverse needs two things before the first call works. The app registration needs a client secret, and an application user for that registration must exist in the environment with a security role. Microsoft's [server-to-server authentication guide](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/build-web-applications-server-server-s2s-authentication) and [application user guide](https://learn.microsoft.com/en-us/power-platform/admin/manage-application-users) walk through both.

## One connection variable (`DATAVERSE_CONNECTION`)

Generated code never embeds tenant, client, or secret values—only the environment variable name configured by `connection.fromEnv` in `dataverse.config.json` (default: `"DATAVERSE_CONNECTION"`). To use a custom variable name (for example `"CRM_PRIMARY_CONNECTION"`), set `"connection": { "fromEnv": "CRM_PRIMARY_CONNECTION" }` in `dataverse.config.json` and re-run `dvwe generate`.

The runtime package never reads `process.env`, except `resolveServerConnection` in `dataverse-weave/node` reading that single connection variable at call time when generated `server.ts` `createClient` receives neither `url` nor `auth`. Likewise, the SDK does **not** load `.env` files automatically. Your runtime environment, framework, deployment secret store, or Node's `--env-file` flag must populate `process.env` before `createClient()` runs:

```sh
# Local development with Node.js 22+
node --env-file=.env ./dist/server.js
```

In production, bind `DATAVERSE_CONNECTION` from your deployment secret store (Kubernetes secret, Azure Key Vault reference, Cloud Run/Container App secret, or systemd `EnvironmentFile`). Never commit `.env` files containing real secrets.

## Create one singleton client per process

<!-- snippet: examples/start/hosts/node.ts#node-client -->
```ts
/** Reads DATAVERSE_CONNECTION at call time, acquires tokens lazily on the first request, and caches them for the client lifetime. */
export const client = createClient();

/** Optional runtime settings combine cleanly with the environment connection variable. */
export const tunedTimeoutClient = createClient({ timeoutMs: 30_000 });
```

Calling `createClient()` performs no network calls. It reads `process.env[envVarName]` synchronously and prepares the client:

- **Lazy token acquisition:** The first Dataverse request acquires an access token; startup succeeds offline once config validates.
- **Token caching and refresh:** Each client instance owns a single token cache and single-flight refresh state inside its `clientCredentialsAuth` closure, renewing tokens automatically before expiry. Keep one singleton client per process—calling `createClient()` inside a request handler discards the token cache on every request.
- **Runtime options:** Passing non-connection options such as `createClient({ timeoutMs: 30_000 })`, `retry`, or `diagnostics` still resolves `url` and `auth` from `DATAVERSE_CONNECTION`.
- **Partial override rejection:** Passing `{ url }` without `auth`, or `{ auth }` without `url`, throws `CONFIG_INVALID` synchronously. Explicit and environment-derived credentials are never mixed silently.

The package works from ES modules and from CommonJS (`require('./dataverse.generated/server.cjs')` or transpiled output, and `require('dataverse-weave/node')`). Generated files use `.js` specifiers compatible with NodeNext TypeScript and ESM.

## Tuning and per-request options

Defaults suit most services: a 30 second request timeout, a 10 second token deadline, a 16 MiB response limit and up to three attempts for safe reads. Lower them when your own deadlines are shorter. Pass per-request options such as `AbortSignal` and `timeoutMs` directly on entity or operation calls. Cancelling stops your wait; if the request had already been sent, the outcome is `unknown`, because cancelling locally does not undo a write on the server. See [cancellation](../guides/cancellation.md).

<!-- snippet: examples/start/hosts/node.ts#node-request-options -->
```ts
export async function namesWithinDeadline(appClient: ReturnType<typeof createClient>, signal: AbortSignal) {
  const page = await appClient.entity(Account).query((q) => q.select('name').pageSize(50), { signal, timeoutMs: 8_000 });
  return page.items.map((row) => row.name);
}
```

The `diagnostics` callback receives redacted events only: method, duration, status, request ids, retry attempts and token cache hits. It never receives tokens, bodies, full URLs, record ids or caller identities, and an exception thrown inside it is suppressed.

## Failure and recovery

A missing or malformed `DATAVERSE_CONNECTION` throws a synchronous `DataverseError` with `code: 'CONFIG_INVALID'` at `createClient()` time. For live readiness diagnostics after startup, `whoAmI` is a generated operation that checks credentials and Dataverse application user roles without touching a table:

<!-- snippet: examples/start/hosts/node.ts#node-failure -->
```ts
export type StartupCheck =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly action: 'fix-configuration' | 'wait-then-retry' | 'check-permissions' | 'investigate'; readonly detail: string };
export async function checkConnection(): Promise<StartupCheck> {
  try {
    // Throws CONFIG_INVALID synchronously when the connection variable is missing or malformed.
    const appClient = createClient();
    const who = await appClient.operations.whoAmI();
    return { ok: true, userId: who.UserId };
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    const { kind, code, status, retryAfterMs } = error.details;
    if (code === 'CONFIG_INVALID' || code === 'AUTH_CONFIG_INVALID' || code === 'CONFIG_INVALID_URL') {
      return { ok: false, action: 'fix-configuration', detail: code };
    }
    if (code === 'AUTH_CREDENTIALS_REJECTED' || code === 'AUTH_AUTHORITY_REJECTED') {
      return { ok: false, action: 'fix-configuration', detail: `${code}: the identity provider refused the app registration` };
    }
    if (code === 'AUTH_TOKEN_THROTTLED') {
      return { ok: false, action: 'wait-then-retry', detail: `retry in ${retryAfterMs ?? 'an unknown number of'} ms` };
    }
    if (kind === 'auth' || kind === 'throttled') {
      return { ok: false, action: 'wait-then-retry', detail: code };
    }
    if (status === 401 || status === 403) {
      return { ok: false, action: 'check-permissions', detail: `HTTP ${status}: is the application user created and assigned a security role?` };
    }
    return { ok: false, action: 'investigate', detail: `${kind}/${code}` };
  }
}
```

## Advanced: explicit overrides, tuning, and managed identity

When you load individual settings from a secret SDK, target multiple Dataverse environments, or customize `timeoutMs`/`refreshBeforeExpiryMs` on `clientCredentialsAuth`, supply both `url` and `auth` together (either to `server.js` or portable `client.js`). When both are supplied, environment variables are never consulted:

<!-- snippet: examples/start/hosts/node.ts#node-settings -->
```ts
export interface DataverseSettings {
  readonly url: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
}
/** Explicit overrides stay available when you load secrets from a secret manager or connect to multiple environments. */
export function createExplicitNodeClient(settings: DataverseSettings, log?: (event: SafeDiagnosticEvent) => void) {
  const auth = clientCredentialsAuth({
    tenantId: settings.tenantId,
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    timeoutMs: 5_000, // token endpoint deadline, 1 to 120000
    refreshBeforeExpiryMs: 120_000, // renew early, 0 to 300000
  });
  return createClient({
    url: settings.url,
    auth, // url and auth are passed together; environment variables are never read
    timeoutMs: 20_000, // per Dataverse request
    retry: { maxAttempts: 2 }, // safe reads only; writes are never retried by the SDK
    ...(log ? { diagnostics: log } : {}), // redacted events: no tokens, bodies, URLs or identifiers
  });
}
```

`clientCredentialsAuth` validates its input immediately (`AUTH_CONFIG_INVALID` for non-GUID client IDs, invalid tenants such as `common`, empty secrets, or non-HTTPS authorities). For Azure Managed Identity or `@azure/identity` credentials, wrap them with `fromTokenCredential`:

<!-- snippet: examples/start/hosts/node.ts#node-managed-identity -->
```ts
export function createManagedIdentityClient(url: string, credential: TokenCredentialLike) {
  return createClient({ url, auth: fromTokenCredential(credential) });
}
```

Token failures all have `kind: 'auth'` and outcome `not-submitted`, so no Dataverse request was sent and repeating the call later is safe.

| Code | Meaning | Action |
| --- | --- | --- |
| `AUTH_CONFIG_INVALID` | Local option validation failed (thrown at construction), or the token endpoint answered `invalid_scope`. | Fix the values, or the `scope` override. |
| `AUTH_CREDENTIALS_REJECTED` | The token endpoint refused the client: `invalid_client`, `invalid_grant` or `unauthorized_client`. | Check the secret, its expiry and the app registration. |
| `AUTH_AUTHORITY_REJECTED` | The endpoint reported that the tenant or cloud is not valid for this authority (Entra codes `AADSTS90002` and `AADSTS90038`). | Check the tenant and the authority host. |
| `AUTH_TOKEN_REJECTED` | Any other non-success answer from the token endpoint, including generic server errors and a `503` without a valid `Retry-After`. Read `status` and `authErrorCode`. | Investigate; a later call acquires again. |
| `AUTH_TOKEN_THROTTLED` | A `429`, or a `503` with a valid `Retry-After`. Calls inside a cooldown fail fast with the remaining `retryAfterMs`. | Back off for that long. |
| `AUTH_TOKEN_TIMEOUT`, `AUTH_TOKEN_TRANSPORT` | The token request timed out or the network failed. | Retry later; a new call acquires again. |
| `AUTH_TOKEN_RESPONSE_INVALID`, `AUTH_TOKEN_RESPONSE_LIMIT` | The token response was malformed or too large. | Investigate the authority. |

Token acquisition makes one attempt and is not retried automatically, and a failed acquisition is never replayed by the SDK's own HTTP retry of a read or an asserted-idempotent write: the provider is asked once. A Dataverse `401` or `403` after a token was issued is an HTTP error (`kind: 'http'`) and usually means the application user is missing or lacks a role. A `401` also clears only the rejected token from the cache, and the SDK never replays the request on its own.

For the complete error vocabulary see [errors](../guides/errors.md) and [retry](../guides/retry.md). Credential handling rules are collected in [security](../guides/security.md), and testing without a tenant is covered in [testing](../guides/testing.md). Node.js module resolution rules are described in the [Node.js packages documentation](https://nodejs.org/api/packages.html).
