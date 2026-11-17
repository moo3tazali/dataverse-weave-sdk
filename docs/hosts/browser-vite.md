# Browser and Vite

Use this guide for a single-page application built with Vite, or any bundler-based browser app that talks to Dataverse directly. The browser build of the SDK is the same portable core the server uses. It differs only in how authentication is supplied, because a browser must never hold a client secret.

## What to use and why

Two authentication shapes cover browsers. A standalone app signs the user in with its own identity library and hands the SDK a bearer provider that returns an access token. A page that is itself served from the Dataverse origin, such as a web resource, can use `{ kind: 'session' }` and rely on the browser's existing sign-in, so no token is handled at all. Delegated sign-in, consent and account selection stay in your application on purpose. Dataverse Weave never opens a login window.

`dataverse-weave/node` is not available in browsers, and a browser build cannot include it by accident. Its `browser` export condition points to a module that only throws, the package lists that module in `sideEffects` so no bundler drops it, and the browser declarations are empty. In esbuild, Rolldown, Vite 8, Rollup 4.63.5 and webpack 5.111.1 (the versions the package gate builds with) a named import that is used (`import { clientCredentialsAuth } from 'dataverse-weave/node'`) fails the build (Rollup checks an import only when the binding is used, so an unused named import is tree-shaken away instead, still with no secret-capable code), TypeScript with the `browser` condition rejects it, and any other import form (side effect, namespace, dynamic) keeps the throwing module, which raises `dataverse-weave/node is unavailable in browser builds` as soon as it loads. No secret-capable code reaches the browser output. This is intentional: a client secret in a browser bundle is public. Server, SSR and Node builds still resolve the real adapter. Other bundlers and other versions are not covered by the package gate; if you use one, check that a browser build that imports `/node` fails or throws, and search your bundle for `client_credentials`. For webpack, set `module.parser.javascript.exportsPresence` to `'error'`, otherwise a missing export is only a warning.

## Wire a bearer provider

The provider is a small object with a `getToken` method. It receives the validated organization origin, the request intent and an `AbortSignal`, and it returns a token string or `null`. The optional `invalidate` hook is called, synchronously and once, when Dataverse answers `401` for a token you supplied, so your login library can drop its cached copy. The SDK does not replay the request afterwards.

<!-- snippet: examples/start/hosts/browser.ts#browser-provider -->
```ts
/** What your login library (MSAL, an OIDC client, a backend-for-frontend) exposes to the app. */
export interface LoginSession {
  /** Returns an access token for the Dataverse origin, or null when a user interaction is required. */
  acquire(origin: string, signal: AbortSignal | undefined): Promise<string | null>;
  /** Drops a cached token that Dataverse rejected with 401. */
  forget(origin: string, rejectedToken: string): void;
}
export function bearerFrom(session: LoginSession): BearerAuthProvider {
  return {
    kind: 'bearer',
    getToken: (context: TokenRequestContext) => session.acquire(context.origin, context.signal),
    invalidate: (context: TokenInvalidationContext) => {
      session.forget(context.origin, context.rejectedToken);
      return undefined;
    },
  };
}
```

The `LoginSession` type above stands in for MSAL, an OpenID Connect client or a call to your own backend. Microsoft's [MSAL overview](https://learn.microsoft.com/en-us/entra/identity-platform/msal-overview) describes the library options, and [OAuth with Dataverse](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/authenticate-oauth) explains the resource and permission model. Return `null` when your library needs an interactive step, instead of throwing, and handle the result as shown in the failure section.

Create the client once and share it across your components.

<!-- snippet: examples/start/hosts/browser.ts#browser-client -->
```ts
export function createBrowserClient(dataverseUrl: string, session: LoginSession) {
  return createClient({ url: dataverseUrl, auth: bearerFrom(session) });
}
```

For a same-origin page, the session form needs only the origin. It sends the browser's cookies to the Dataverse origin and nowhere else, and redirects are rejected.

<!-- snippet: examples/start/dom/web-resource.ts#session-client -->
```ts
/** A page served from the Dataverse origin (for example a web resource) can use the signed-in browser session. */
export function createSessionClient() {
  return createClient({ url: location.origin, auth: { kind: 'session' } });
}
```

Model-driven form scripts do not use either form. They use the generated `createXrmContext` from `dataverse-weave/xrm`, which reads the host's own context. See the [XRM host guide](../xrm/host-guide.md) and the [Client API reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference).

## Vite specifics

The generated folder is plain TypeScript with `.js` import specifiers, and Vite resolves them to the `.ts` sources. No plugin is required. Use `"moduleResolution": "Bundler"` in your `tsconfig.json`, and keep `build.target` at ES2022 or higher, because the runtime is compiled for ES2022 and uses `Object.hasOwn`.

Keep only non-secret values in Vite's `import.meta.env`. Vite exposes every variable with the `VITE_` prefix to client code, so the Dataverse URL and your public client id are fine, while a client secret is never acceptable. Vite documents this in [Env Variables and Modes](https://vite.dev/guide/env-and-mode).

```sh
# .env (public values only)
VITE_DATAVERSE_URL=https://example.crm.dynamics.com
VITE_ENTRA_CLIENT_ID=00000000-0000-0000-0000-000000000001
```

The root import stays small because feature code loads on demand. Search, SQL, saved views, FetchXML, operations, Email, relationships and file or image transfers are separate chunks fetched by dynamic `import()` the first time you call them. The batch engine lives behind `dataverse-weave/batch` and is bundled only if you import it. The packed Vite build in the SDK's own consumer checks asserts that none of those engines appear in the entry chunk, and that no Node.js builtin, codegen code or secret adapter reaches a browser bundle. See [performance and bundles](../guides/performance-and-bundles.md).

## Failure and recovery

The most useful browser distinction is between "nothing was sent" and "it may have been sent". When your provider returns `null`, the SDK throws `AUTH_TOKEN_UNAVAILABLE` with outcome `not-submitted`, so you can start an interactive sign-in and repeat the call safely. A `403` means the signed-in user lacks a Dataverse role, and no amount of re-authentication fixes it.

<!-- snippet: examples/start/hosts/browser.ts#browser-failure -->
```ts
export type LoadResult =
  | { readonly state: 'ready'; readonly names: readonly (string | null)[] }
  | { readonly state: 'sign-in-required' }
  | { readonly state: 'forbidden' }
  | { readonly state: 'error'; readonly code: string };
export async function loadAccountNames(client: ReturnType<typeof createBrowserClient>): Promise<LoadResult> {
  try {
    const page = await client.entity(Account).query((q) => q.select('name').pageSize(20));
    return { state: 'ready', names: page.items.map((row) => row.name) };
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    // The provider returned null: nothing was sent, so the call can be repeated after an interactive sign-in.
    if (error.details.code === 'AUTH_TOKEN_UNAVAILABLE') return { state: 'sign-in-required' };
    if (error.details.status === 403) return { state: 'forbidden' };
    // A 401 already told the provider to forget the rejected token; the SDK never replays the request itself.
    return { state: 'error', code: error.details.code };
  }
}
```

Two browser-specific failures look alike and deserve care. A call that the browser blocks, for example for cross-origin policy, and a connection that drops mid-request both surface as `TRANSPORT_FAILURE` with outcome `unknown`, because the page cannot see the difference. For reads that is harmless. For a write, read the record back before repeating it, as the [quickstart](../getting-started/quickstart.md) shows. Cross-origin access, token audience and consent are controlled by your app registration and the platform, not by the SDK.

Also avoid throwing from `getToken`. An exception that is not a `DataverseError` is reported as `TRANSPORT_FAILURE` with outcome `unknown`, even though no request was sent. Catch your login library's errors and return `null`, or throw a `DataverseError` with `kind: 'auth'` and outcome `not-submitted`.

Continue with [authentication](../guides/authentication.md) for impersonation, [errors](../guides/errors.md) for the full vocabulary and [security](../guides/security.md) for the token handling rules.
