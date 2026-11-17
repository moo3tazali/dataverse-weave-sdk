# Node.js

Use this guide for any long-running or short-lived Node.js process that talks to Dataverse with its own identity: a service, a job, a script or a serverless function. The pattern is the same in all of them. Your application reads its configuration, `clientCredentialsAuth` from `dataverse-weave/node` turns an app registration into bearer tokens, and the generated `createClient` binds those tokens to your typed schema.

## What to use and why

Use `clientCredentialsAuth` for the normal backend case. It posts the OAuth 2.0 client-credentials request with the platform's native `fetch`, keeps tokens in private memory, renews them before they expire, and shares one in-flight acquisition between concurrent callers. You do not need MSAL or any Azure library for this flow. The [Microsoft identity platform describes the protocol](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow) and recommends MSAL where possible. This SDK implements only this narrow flow itself, and keeps other credentials (managed identity, certificates, federated identity) behind [`fromTokenCredential`](../guides/authentication.md).

Dataverse needs two things before the first call works. The app registration needs a client secret, and an application user for that registration must exist in the environment with a security role. Microsoft's [server-to-server authentication guide](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/build-web-applications-server-server-s2s-authentication) and [application user guide](https://learn.microsoft.com/en-us/power-platform/admin/manage-application-users) walk through both.

## Configuration stays in your application

The runtime package never reads `process.env`, with one exception: `resolveServerConnection` in `dataverse-weave/node` reads exactly one named connection variable, at call time, when a generated server `createClient` receives neither `url` nor `auth`. Generated code never contains tenant, client or secret values, only that variable's name. (The `dvwe` command line reads only the environment variables its configuration names, at development time.) Read your own configuration, validate it, and pass plain values in.

<!-- snippet: examples/start/hosts/node.ts#node-settings -->
```ts
export interface DataverseSettings {
  readonly url: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
}
/** Configuration belongs to the application. The SDK never reads process.env, except resolveServerConnection in dataverse-weave/node for a generated server createClient given neither url nor auth. */
export function readSettings(env: Readonly<Record<string, string | undefined>>): DataverseSettings {
  const required = (name: string): string => {
    const value = env[name];
    if (value === undefined || value === '') throw new Error(`Set ${name} before starting the service.`);
    return value;
  };
  return {
    url: required('DATAVERSE_URL'),
    tenantId: required('AZURE_TENANT_ID'),
    clientId: required('AZURE_CLIENT_ID'),
    clientSecret: required('AZURE_CLIENT_SECRET'),
  };
}
```

Load the values from your secret manager or your platform's secret store rather than from a committed file. The secret is copied privately into the provider closure and never appears in errors, diagnostics or the client object.

## Create the client once

<!-- snippet: examples/start/hosts/node.ts#node-client -->
```ts
export function createNodeClient(settings: DataverseSettings) {
  const auth = clientCredentialsAuth({
    tenantId: settings.tenantId,
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
  });
  return createClient({ url: settings.url, auth });
}
```

`clientCredentialsAuth` validates its input immediately. A malformed tenant, a client id that is not a GUID, an empty secret, or an authority that is not a plain HTTPS origin throws a `DataverseError` with code `AUTH_CONFIG_INVALID` before any network use. The tenant must be a GUID or a domain name; `common`, `organizations` and `consumers` are rejected. Treat the provider and the client as application singletons: the token cache and the single-flight state live inside the provider instance, so creating one per request defeats both.

Create one long-lived client per application or process and reuse it for every request. Each server `createClient` call builds its own token provider and cache, including the generated form that reads the connection variable, so calling it per request discards the token cache and sends a token request for every call. Do not add a credential cache of your own around it.

The package works from ES modules and from CommonJS (`require('dataverse-weave/node')`). The generated folder is plain TypeScript that your own build compiles. A CommonJS application can compile it to CommonJS, and an ES module application should keep the `.js` import specifiers the generator writes.

## Tuning and per-request options

Defaults suit most services: a 30 second request timeout, a 10 second token deadline, a 16 MiB response limit and up to three attempts for safe reads. Lower them when your own deadlines are shorter. `refreshBeforeExpiryMs` and `timeoutMs` on the provider are validated integers, and `authorityHost` and `scope` exist for sovereign or alias deployments; an explicit `scope` must be a single HTTPS `/.default` resource and replaces the default rather than adding to it.

<!-- snippet: examples/start/hosts/node.ts#node-tuned -->
```ts
export function createTunedClient(settings: DataverseSettings, log: (event: SafeDiagnosticEvent) => void) {
  const auth = clientCredentialsAuth({
    tenantId: settings.tenantId,
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    timeoutMs: 5_000, // token endpoint deadline, 1 to 120000
    refreshBeforeExpiryMs: 120_000, // renew early, 0 to 300000
  });
  return createClient({
    url: settings.url,
    auth,
    timeoutMs: 20_000, // per Dataverse request
    retry: { maxAttempts: 2 }, // safe reads only; writes are never retried by the SDK
    diagnostics: log, // redacted events: no tokens, bodies, URLs or identifiers
  });
}
```

Individual calls take a standard `AbortSignal` and their own timeout. Cancelling stops your wait. If the request had already been sent, the outcome is `unknown`, because cancelling locally does not undo a write on the server. See [cancellation](../guides/cancellation.md).

<!-- snippet: examples/start/hosts/node.ts#node-request-options -->
```ts
export async function namesWithinDeadline(client: ReturnType<typeof createNodeClient>, signal: AbortSignal) {
  const page = await client.entity(Account).query((q) => q.select('name').pageSize(50), { signal, timeoutMs: 8_000 });
  return page.items.map((row) => row.name);
}
```

The `diagnostics` callback receives redacted events only: method, duration, status, request ids, retry attempts and token cache hits. It never receives tokens, bodies, full URLs, record ids or caller identities, and an exception thrown inside it is suppressed.

## Failure and recovery

A connection check at startup is the cheapest way to separate configuration problems from outages. `whoAmI` is a generated operation, so it needs no table. The function below turns each class of failure into an action instead of a stack trace.

<!-- snippet: examples/start/hosts/node.ts#node-failure -->
```ts
export type StartupCheck =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly action: 'fix-configuration' | 'wait-then-retry' | 'check-permissions' | 'investigate'; readonly detail: string };
export async function checkConnection(settings: DataverseSettings): Promise<StartupCheck> {
  try {
    const client = createNodeClient(settings); // throws AUTH_CONFIG_INVALID before any network use
    const who = await client.operations.whoAmI();
    return { ok: true, userId: who.UserId };
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    const { kind, code, status, retryAfterMs } = error.details;
    if (code === 'AUTH_CONFIG_INVALID' || code === 'CONFIG_INVALID_URL') {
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
