# Authentication

Dataverse Weave separates three questions that are easy to blur. Who supplies the credentials (authentication)? On whose behalf does a request run (impersonation, with `withCaller`)? And does the host already hold a signed-in session? Each has its own mechanism, so you never configure one by abusing another.

## What to use where

| Situation | Use | Entry |
| --- | --- | --- |
| Server or job with an app registration and client secret | `./dataverse.generated/server.js` `createClient()` with `DATAVERSE_CONNECTION` (or explicit `clientCredentialsAuth`) | `./dataverse.generated/server.js`, `dataverse-weave/node` |
| Managed identity, certificate or federated credential | `fromTokenCredential(credential)` | `dataverse-weave/node` |
| Standalone browser app | A custom bearer provider backed by your login library | `dataverse-weave` |
| Page on the Dataverse origin, or a model-driven form | `{ kind: 'session' }` or `createXrmContext` | `dataverse-weave`, `dataverse-weave/xrm` |
| Act as another user | `client.withCaller(...)`, on top of any of the above | `dataverse-weave` |

Choosing the built-in provider for the backend case is deliberate. It needs no extra library, keeps the secret inside a closure, caches the token in memory, refreshes it before expiry, and shares one acquisition between concurrent callers: twenty simultaneous cache misses cause a single token request. It performs one attempt per acquisition and never retries a credential error by itself. Setup is covered in the [Node.js host guide](../hosts/node.md).

Every `AuthProvider` has the same two possible shapes: `{ kind: 'bearer', getToken, invalidate? }` or `{ kind: 'session' }`. The SDK calls `getToken` with only the organization origin, the request intent and an `AbortSignal`. It never passes a record URL, a body or the impersonated user to a provider, and it never exposes a public `getToken` on the client.

## Connection strings

For a Node.js server or job that receives its settings as one string, `fromConnectionString(value)` from `dataverse-weave/node` turns a `Url=...;AuthType=ClientSecret;TenantId=...;ClientId=...;ClientSecret=...` value into `{ url, auth }`, ready to spread into `createClient`. The application reads its own environment variable (for example `DATAVERSE_CONNECTION`) and passes the value in; `fromConnectionString` never reads `process.env`, and `value` may be `undefined`. The grammar is the same one codegen uses for its `connection.fromEnv` default, so one string works for both. Keys are case-insensitive and accept the aliases `serviceuri` (for `Url`), `appid` (for `ClientId`) and `secret` (for `ClientSecret`). Values may be quoted with single or double quotes, with a doubled quote as the escape.

Only `AuthType=ClientSecret` is accepted, because other credentials are not read from a string: use `fromTokenCredential` for managed identity or certificates. `TenantId` and `ClientId` must be GUIDs, `Url` must be an `https` origin with no path other than `/`, query, fragment or user information (a user name or password, including an empty one such as `https://@host`), and duplicate or unknown keys are rejected. Nothing is requested from the network at creation time. Failures throw a `DataverseError` of kind `configuration` with code `CONFIG_INVALID` and outcome `not-submitted`, and the message names the field but never a value, so a secret cannot leak through logs or `JSON.stringify`.

## Generated server client

Codegen writes `server.ts` next to `index.ts`. Its `createClient` takes the same options as the runtime client, and resolves the connection in one of two ways:

- Pass `url` and `auth` together. They are used exactly as given, and the environment is never read. Passing only one is a type error and a `CONFIG_INVALID` configuration error.
- Pass neither. The generated function reads the one environment variable named by `connection.fromEnv` (default `DATAVERSE_CONNECTION`) when it is called, never at import, and parses it with `fromConnectionString`. An unset or empty variable, or a malformed value, fails with a configuration error that names the variable and never prints the value.

For example, `createClient()` in application code reads `DATAVERSE_CONNECTION` when it runs, and `createClient({ url, auth })` never reads it.

Create one client per application or process, at startup, and reuse it. Each server `createClient` call, with or without `url` and `auth`, builds its own token provider and in-memory token cache. A client created per request discards that cache, so every request acquires a new token, and no credential cache of your own is needed around it.

The generated files contain only the variable name. `index.ts` and `xrm.ts` never import `dataverse-weave/node`, so browser builds that use them stay free of Node-only code.

## External credentials

Managed identity and certificate or federated credentials come from a maintained identity library, not from this SDK. `fromTokenCredential` adapts any object with the small `getToken(scopes, { abortSignal })` shape. With no `scopes` argument it requests `${origin}/.default` for the validated organization origin. You may pass exactly one explicit HTTPS `/.default` resource scope for sovereign or alias deployments.

<!-- snippet: examples/start/authentication.ts#auth-external-credential -->
```ts
/** Any object with this getToken shape works: managed identity, certificate or federated credentials from a maintained identity library. */
export function createClientFromCredential(url: string, credential: TokenCredentialLike) {
  // With no scopes argument the SDK asks for `${origin}/.default` of the validated organization origin.
  return createClient({ url, auth: fromTokenCredential(credential) });
}
```

The external library owns caching, refresh and cancellation here. The adapter validates the result (a non-empty, header-safe token with a future expiry) and cannot force a refresh. If you need to react when Dataverse rejects a token, write a custom bearer provider with an `invalidate` hook instead, as the [browser guide](../hosts/browser-vite.md) shows.

## Sessions

`{ kind: 'session' }` sends the browser's existing sign-in to the Dataverse origin with same-origin credentials and handles no token. It is for code already running on that origin. Do not use it as a general browser setup, because a standalone app on another origin has no session to share. See [Browser and Vite](../hosts/browser-vite.md) and the [XRM host guide](../xrm/host-guide.md).

<!-- snippet: examples/start/authentication.ts#auth-session -->
```ts
/** Same-origin hosts only: the browser session already carries the user's sign-in, so no token is ever handled. */
export function createSameOriginClient(origin: string) {
  return createClient({ url: origin, auth: { kind: 'session' } });
}
```

## Impersonation with withCaller

Authentication proves who is calling. `withCaller` changes on whose behalf Dataverse executes an eligible request. It adds Dataverse's caller header, so the authenticated principal must hold the `prvActOnBehalfOfAnotherUser` privilege, and the effective permissions are the intersection of both users' privileges. Microsoft documents the rules in [Impersonate another user using the Web API](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/impersonate-another-user-web-api).

The canonical identity is a Microsoft Entra object id, built with `entraObjectId(raw)`, which validates its shape and returns a branded string. The secondary form is a Dataverse `systemuser` id. The type accepts exactly one of the two. The SDK performs no directory lookup and no network call to resolve either.

<!-- snippet: examples/start/authentication.ts#auth-with-caller -->
```ts
export async function renameOnBehalfOf(client: DataverseClient<Schema>, entraId: string, accountId: string) {
  // Canonical form: the user's Microsoft Entra object id.
  const asEntraUser = client.withCaller({ entraObjectId: entraObjectId(entraId) });
  const receipt = await asEntraUser.entity(Account).update(guid(Account, accountId), { name: 'Renamed on behalf of a user' });
  // Secondary form: a Dataverse systemuser id. withCaller always replaces the caller; it never merges.
  const asSystemUser = asEntraUser.withCaller({ systemUserId: guid<'systemuser'>('00000000-0000-0000-0000-000000000003') });
  // `client` itself is unchanged and still runs as the authenticated principal.
  return { receipt, derived: asSystemUser };
}
```

Three properties matter. First, `withCaller` never mutates: the original client keeps running as the authenticated principal, and every derived handle captures the derived client. Second, it replaces rather than merges, so rebinding discards the previous caller. Third, derived clients share the base client's token cache, so many impersonated users do not mean many token requests, and tokens are never keyed by the impersonated user.

Eligible requests are ordinary Web API calls: queries, reads, writes, relationships, rollups, FetchXML, SQL, views, operations and Email. Batch puts the caller header on every embedded request rather than relying on the outer envelope. You cannot set `CallerObjectId`, `MSCRMCallerID` or the duplicate-detection header yourself in `defaultHeaders`, raw requests or batch headers, even with matching values, because one place owns that policy. Impersonation does not change the user a model-driven form shows, nor the sender on an Email.

To see that a caller is applied without exposing who, use diagnostics. `request-start` events carry `callerContextApplied` and never the identifier.

<!-- snippet: examples/start/authentication.ts#auth-diagnostics -->
```ts
export function authDiagnostics(sink: (line: string) => void): (event: SafeDiagnosticEvent) => void {
  return (event) => {
    if (event.type === 'auth') {
      const failed = event.phase === 'acquisition-end' && event.errorCode !== undefined;
      sink(`auth ${event.phase}${failed ? ` ${event.errorCode}` : ''}`);
    }
    if (event.type === 'request-start') sink(`request ${event.method} callerContextApplied=${event.callerContextApplied}`);
  };
}
```

## Failure and recovery

Search is the one request family that does not support a bound caller, because the Dataverse Search endpoint does not document impersonation. A bound client rejects Search before authentication and before any network call, with `CALLER_CONTEXT_UNSUPPORTED` and outcome `not-submitted`. It never quietly runs the search as the authenticated principal. Run the search on the original, unbound client if that is what you intend.

Token problems all have `kind: 'auth'` and outcome `not-submitted`, so no Dataverse request was sent. Branch on `code`:

<!-- snippet: examples/start/authentication.ts#auth-failure -->
```ts
export async function searchWithBoundCaller(): Promise<string> {
  // An empty script proves nothing is sent: a transport call would throw "Scripted transport exhausted".
  const client = createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' }, transport: createScriptedTransport([]) });
  const asUser = client.withCaller({ systemUserId: guid<'systemuser'>('00000000-0000-0000-0000-000000000003') });
  try {
    await asUser.search.query({ text: 'example', entities: [{ entity: Account }] });
    return 'unexpectedly accepted';
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    // CALLER_CONTEXT_UNSUPPORTED, outcome not-submitted: run Search on the original, unbound client instead.
    return `${error.details.code} (${error.details.outcome})`;
  }
}
export function describeAuthFailure(error: unknown): string {
  if (!isDataverseError(error, 'auth')) return 'not an authentication failure';
  switch (error.details.code) {
    case 'AUTH_CONFIG_INVALID':
      return 'fix tenant, client, secret, authority or scope values; nothing was requested';
    case 'AUTH_CREDENTIALS_REJECTED':
    case 'AUTH_AUTHORITY_REJECTED':
      return 'the identity provider refused the app registration or tenant; rotating the secret may be needed';
    case 'AUTH_TOKEN_THROTTLED':
      return `the token endpoint asked to wait ${error.details.retryAfterMs ?? 'an unspecified time'} ms`;
    case 'AUTH_TOKEN_UNAVAILABLE':
      return 'the token provider returned no usable token; sign in again, then repeat the call';
    default:
      return `token acquisition failed (${error.details.code}); no Dataverse request was sent`;
  }
}
```

Three details are easy to miss. Invalid input to `withCaller` throws immediately: a malformed `systemUserId` raises a `DataverseError` with `CALLER_IDENTITY_INVALID`, while `entraObjectId('not-a-guid')` throws a plain `TypeError` before the SDK is involved. A Dataverse `401` clears only the rejected token from the cache and is reported as an HTTP error; the SDK never replays the request, so your code decides whether to repeat it. A `403` on an impersonated call usually means the authenticated principal lacks the act-on-behalf privilege or the target user is not valid in the environment, and the normalized HTTP evidence is preserved.

Next, read [security](security.md) for credential handling, [errors](errors.md) for the full vocabulary and [testing](testing.md) for running these paths without a tenant. Microsoft's [OAuth guide for Dataverse](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/authenticate-oauth) and the [client credentials flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow) describe the platform side.
