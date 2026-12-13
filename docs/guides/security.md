# Security and token handling

The SDK is built so that the secure path is also the short one. Credentials stay inside a provider, tokens never appear in errors or diagnostics, the request URL is validated before a token is requested, and the headers that carry identity are not yours to set. This guide explains what to use, what the SDK protects, and what remains your responsibility.

## What to use, and why

On a server, use `clientCredentialsAuth` from `dataverse-weave/node`. It keeps the secret in a closure, caches the token in memory only, refreshes it before expiry, shares one acquisition between concurrent callers, and never retries a credential failure on its own. It is server-only: a client secret does not belong in browser code, and `dataverse-weave/node` is unavailable in browser builds. Its `browser` export condition resolves to a module listed in `sideEffects` that throws `dataverse-weave/node is unavailable in browser builds`, with empty browser declarations, so esbuild, Rolldown, Vite 8, Rollup, and webpack block or reject browser imports of `/node` (see the [browser and Vite guide](../hosts/browser-vite.md)).

In a browser app, supply a bearer provider backed by your own sign-in library, or use the host's session when the code runs on the Dataverse origin. The SDK asks the provider for a token for one validated organization origin and nothing else. It never passes a record URL, a body or an impersonated user to a provider, and the client has no public method that returns a token.

Treat your application as the owner of secrets. The runtime package never reads `process.env`, with one exception: `dataverse-weave/node` `resolveServerConnection` reads exactly one named connection variable, at call time, when a generated server `createClient` receives neither `url` nor `auth`. Otherwise you read your own configuration or secret store and pass values in. (The `dvwe` command line reads only the environment variables its configuration file names; see [codegen](codegen.md).) See [authentication](authentication.md) for each mode in full, and the [Node.js host guide](../hosts/node.md) for setup.

## Success

<!-- snippet: examples/platform/security.ts#imports -->
```ts
import { entraObjectId, isDataverseError, type SafeDiagnosticEvent } from 'dataverse-weave';
import { clientCredentialsAuth } from 'dataverse-weave/node';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
```

On a server:

<!-- snippet: examples/platform/security.ts#server-auth -->
```ts
export interface ServerConfig {
  readonly url: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
}
// The application reads its own configuration or secret store and passes the values in. The SDK never reads process.env, except resolveServerConnection in dataverse-weave/node for a generated server createClient given neither url nor auth.
export function createServerClient(config: ServerConfig): Client {
  return createClient({
    url: config.url,
    auth: clientCredentialsAuth({ tenantId: config.tenantId, clientId: config.clientId, clientSecret: config.clientSecret }),
  });
}
```

In a browser, the provider belongs to your application:

<!-- snippet: examples/platform/security.ts#browser-auth -->
```ts
export function createBrowserClient(url: string, acquireToken: (signal: AbortSignal | undefined) => Promise<string>): Client {
  return createClient({
    url,
    // Delegated sign-in belongs to your application. The SDK only asks for a token for this origin, and only after the request URL is validated.
    auth: { kind: 'bearer', getToken: async ({ signal }) => acquireToken(signal) },
  });
}
```

To act as another user, bind a caller. This is impersonation, and it is separate from authentication: the original client is unchanged, and the token is shared. The user's object id is validated by `entraObjectId`, and the SDK sends the caller header itself.

<!-- snippet: examples/platform/security.ts#act-on-behalf-of -->
```ts
export async function listAsUser(client: Client, userObjectId: string) {
  // Impersonation is separate from authentication: the original client is unchanged, and the token is shared.
  const asUser = client.withCaller({ entraObjectId: entraObjectId(userObjectId) });
  return asUser.entity(Account).query((q) => q.select('name').pageSize(25));
}
```

## What the SDK refuses

The organization URL must be an HTTPS origin and nothing more, so a path, a query or an insecure scheme is rejected with `CONFIG_INVALID_URL` before any token is requested. A response that ends on a different origin than the configured organization (for example, after a redirect to a sign-in page) is rejected with `TRANSPORT_REDIRECT_REJECTED`, and its outcome is `unknown` for a write because the request was sent. A raw request path is appended to the Web API root and cannot walk out of it: `..` segments are rejected.

The headers that carry identity (`Authorization`, cookies, the caller impersonation header, and the duplicate-detection header) are owned by the SDK. Supplying them in `defaultHeaders`, or in the headers of the escape hatch `client.raw.request` (the typed calls take no per-call headers), fails with `HEADER_PROTECTED`. The protected set also covers the content negotiation and concurrency headers the SDK writes itself (`Prefer`, `Accept`, `Content-Type`, `If-Match`, `If-None-Match`, the OData version headers) and the hop-by-hop, proxy-credential and method-override headers (`Proxy-Authorization`, `Connection`, `TE`, `Upgrade`, `Content-Encoding`, `X-HTTP-Method`, `X-HTTP-Method-Override`). Other behaviour headers are not blocked, for example Dataverse's own plug-in bypass headers; setting those on `client.raw.request` is a deliberate, privileged choice that you own.

<!-- snippet: examples/platform/security.ts#guarded-configuration -->
```ts
export function tryToOverrideAuthorization(): 'rejected' | 'accepted' {
  try {
    createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' }, defaultHeaders: { Authorization: 'Bearer example-token' } });
    return 'accepted';
  } catch (error) {
    // Authorization, cookies, caller impersonation and duplicate-detection headers are owned by the SDK and cannot be supplied by hand.
    if (isDataverseError(error, 'configuration') && error.details.code === 'HEADER_PROTECTED') return 'rejected';
    throw error;
  }
}
```

Responses are bounded. The default ceiling is 16 MiB of decoded bytes, and a larger body fails with `RESPONSE_LIMIT_EXCEEDED` instead of being buffered without limit. Raise the ceiling deliberately for a call that needs it. Together with `timeoutMs` (see [cancellation](cancellation.md)), this keeps one bad response from taking a process down.

<!-- snippet: examples/platform/security.ts#bounded-responses -->
```ts
export function createBoundedClient(): Client {
  return createClient({
    url: 'https://example.crm.dynamics.com',
    auth: { kind: 'session' },
    // The default ceiling is 16 MiB of decoded response bytes. Raise it deliberately, per client or per call, never to silence an error.
    limits: { maxResponseBytes: 4 * 1024 * 1024 },
    timeoutMs: 15_000,
  });
}
export async function readLargeExport(client: Client) {
  return client.entity(Account).list({ maxResponseBytes: 32 * 1024 * 1024 });
}
```

## Failure and recovery

Token failures from the built-in provider, and from any provider that rejects with a `DataverseError` of kind `auth`, are reported as kind `auth` with outcome `not-submitted`, because no Dataverse request was sent. A custom provider that throws any other value produces kind `auth`, code `AUTH_TOKEN_UNAVAILABLE`, outcome `not-submitted` (before this change it was reported as `transport` / `TRANSPORT_FAILURE`); the thrown message is not copied into the error. A failed token acquisition is never replayed by the SDK's HTTP retry, whatever it is: the provider is asked once per call. A `DataverseError` that a custom provider throws itself passes through unchanged, so keep secrets out of the messages you write. `AUTH_CONFIG_INVALID` means the provider options are wrong (for example, a tenant value that is not a specific tenant). `AUTH_CREDENTIALS_REJECTED` means the identity provider refused the credentials, with `authErrorCode` carrying the provider's code, such as `invalid_client`. Neither is retried, because repeating a rejected secret is both useless and a path to account lockout. Fix the credentials or the app registration.

A 401 from Dataverse is different. It is an `http` error, the rejected token is invalidated in your provider, and the next separate call can obtain a new one. The request that received it is not replayed. A 403 means the identity is valid but not permitted: the fix is a role or an application user in the environment, not new code. See [troubleshooting](troubleshooting.md).

Logging is where leaks usually happen. A `DataverseError` carries a closed set of safe details, and the `diagnostics` callback receives a closed union of counts, durations, statuses and stable codes. Neither has a field that could hold a token, a URL, a body or a record value, so logging them whole is safe. Log those, not the raw cause of an error you wrapped. Original transport exceptions are excluded from safe error fields, `Error.cause`, `JSON.stringify`, `util.inspect`, and diagnostics; if you explicitly call `getTransportErrorCause(error)` for local debugging or diagnostic triage, treat the returned value as untrusted and potentially sensitive and apply your application's disclosure policy before logging it.

<!-- snippet: examples/platform/security.ts#safe-diagnostics -->
```ts
export function createAuditedClient(sink: (line: string) => void): Client {
  return createClient({
    url: 'https://example.crm.dynamics.com',
    auth: { kind: 'session' },
    diagnostics: (event: SafeDiagnosticEvent) => {
      // The event type is a closed union of counts, durations, statuses and stable codes. There is no field that could carry a token or a URL.
      if (event.type === 'request-end') sink(JSON.stringify({ status: event.status, ms: Math.round(event.durationMs), code: event.errorCode, requestId: event.requestId }));
    },
  });
}
```

Impersonation has one sharp edge. `withCaller` is not supported for Search, and the call is refused before any network access with `CALLER_CONTEXT_UNSUPPORTED`. Falling back to the unbound client would show the user what the service principal can see. Make that a deliberate decision rather than a catch block:

<!-- snippet: examples/platform/security.ts#caller-unsupported-for-search -->
```ts
export async function searchAsUser(client: Client, userObjectId: string) {
  const asUser = client.withCaller({ entraObjectId: entraObjectId(userObjectId) });
  try {
    return await asUser.search.query({ text: 'example', entities: [{ entity: Account }] });
  } catch (error) {
    // Search is not documented to honor impersonation, so the call is refused before any network access instead of silently running as the service principal.
    // Falling back to the unbound client would show the user what the service principal can see: make that a deliberate decision, not a catch block.
    if (isDataverseError(error, 'configuration') && error.details.code === 'CALLER_CONTEXT_UNSUPPORTED') throw new Error('Search cannot run on behalf of a user in this SDK version.');
    throw error;
  }
}
```

## Authored query text

The query builder escapes every value it is given. The text-based seams do not: raw SQL (`client.sql.raw`) and authored FetchXML are checked for structure only (for example, no DTD or entity declarations in FetchXML, one statement in SQL), and the SDK offers no escaping helper for them. Never concatenate untrusted input into that text. Build the query with the typed builder when a value comes from a user, or validate the value against an allowlist first. Text that cannot be encoded for the request, such as a string with an unpaired UTF-16 surrogate, is rejected with `QUERY_TEXT_INVALID` before anything is sent.

## Custom transports

The built-in transports reject redirects and bound how much of a response they read. The SDK trusts a custom transport to do the same: it checks the capability the transport declares, and it enforces the response limit only after the transport has returned the body. If you supply your own transport, make it refuse redirects and stop reading at `maxResponseBytes`.

## What stays your responsibility

The SDK does not decide who may call your service. Authenticate and authorize your own callers before you use a server-side client on their behalf, and use `withCaller` when Dataverse should enforce that user's privileges. A browser app should request only the access it needs. A content security policy on a hosted page has to allow the organization origin; see the Microsoft reference below. Rotate client secrets as your organization requires and prefer a managed identity or a certificate (through `fromTokenCredential`) where the platform offers one.

Test your own error handling with the scripted transport in [testing](testing.md). It never contacts a real organization, so credentials do not belong in tests.

## Platform references

- [Authenticate with OAuth](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/authenticate-oauth) describes the delegated flows for client applications.
- [Server-to-server authentication](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/build-web-applications-server-server-s2s-authentication) describes application users and the client credentials flow.
- [Manage application users](https://learn.microsoft.com/en-us/power-platform/admin/manage-application-users) shows how to grant a service principal access to an environment.
- [OAuth 2.0 client credentials flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow) explains the token request the built-in provider makes.
- [Content security policy](https://learn.microsoft.com/en-us/power-platform/admin/content-security-policy) covers the policy that applies to model-driven apps.

## Related guides

[Authentication](authentication.md) is the full reference for the providers. [Errors and outcomes](errors.md) defines the safe error details. [Concurrency and ETags](concurrency-etags.md) explains optimistic updates. [Performance and bundles](performance-and-bundles.md) explains why the Node-only code never reaches a browser bundle.
