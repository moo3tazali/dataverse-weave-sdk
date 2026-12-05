# NestJS

Use this guide to expose a Dataverse client to a NestJS application. There is no Nest package, decorator or module in V1, and none is needed: the SDK stays framework-free, and a three-line factory provider around your generated `./dataverse.generated/server.js` reads `DATAVERSE_CONNECTION` and manages token acquisition, caching, and renewal automatically.

## What to use and why

Register `createClient()` from `./dataverse.generated/server.js` as a default singleton factory provider under an injection token (`Symbol('DATAVERSE_CLIENT')`). Nest invokes `useFactory` once at bootstrap, validating `DATAVERSE_CONNECTION` at startup instead of failing on the first request, and shares one token cache across every injected service. Export the token from a `DataverseModule` so feature modules can inject it cleanly.

The objects below are plain values matching Nest's factory provider shape (`provide`, `useFactory`, `exports`). Using plain objects keeps these examples compilable without installing Nest. Pass `dataverseModuleMetadata` to `@Module(...)` (or mark `DataverseModule` `@Global()`), and inject the typed client with `@Inject(DATAVERSE_CLIENT)`. Nest's own documentation covers [custom providers](https://docs.nestjs.com/fundamentals/custom-providers) and [modules](https://docs.nestjs.com/modules).

<!-- snippet: examples/start/hosts/nest.ts#nest-providers -->
```ts
export const DATAVERSE_CLIENT = Symbol('DATAVERSE_CLIENT');
export type DataverseWeaveClient = ReturnType<typeof createClient>;

/** Plain factory provider compatible with NestJS @Module({ providers: [...], exports: [...] }). */
export const dataverseClientProvider = {
  provide: DATAVERSE_CLIENT,
  // Runs once for the default singleton scope; reads DATAVERSE_CONNECTION from process.env at startup.
  useFactory: (): DataverseWeaveClient => createClient(),
};

/** The object you pass to Nest's @Module(...) decorator. */
export const dataverseModuleMetadata = {
  providers: [dataverseClientProvider],
  exports: [DATAVERSE_CLIENT],
};
```

### `ConfigModule` order and environment availability

Because `createClient()` reads `process.env.DATAVERSE_CONNECTION` synchronously when Nest runs `useFactory`, `DATAVERSE_CONNECTION` must already be present in `process.env` before `dataverseClientProvider` initializes:

- Import `ConfigModule.forRoot({ isGlobal: true })` (if you load local `.env` files with `@nestjs/config`) before `DataverseModule` in `AppModule`, or start Node with `node --env-file=.env`.
- Do **not** switch the provider to `Scope.REQUEST` unless you pass a shared client instance—a request-scoped `createClient()` discards the OAuth token cache on every HTTP request.
- If `DATAVERSE_CONNECTION` is missing or malformed, `createClient()` throws `CONFIG_INVALID` synchronously during `NestFactory.create(...)`, stopping bootstrap before traffic arrives.

The SDK's packed consumer checks compile and boot a real `@Module` and `@Injectable()` service against `@nestjs/core` and `@nestjs/common` under NodeNext with `experimentalDecorators`, verifying singleton injection and token caching end to end.

## Use it in a service

<!-- snippet: examples/start/hosts/nest.ts#nest-service -->
```ts
/** In Nest, mark the constructor parameter with @Inject(DATAVERSE_CLIENT). */
export class AccountsService {
  constructor(private readonly client: DataverseWeaveClient) {}
  async names(): Promise<readonly (string | null)[]> {
    const page = await this.client.entity(Account).query((q) => q.select('name').orderBy('name').pageSize(50));
    return page.items.map((row) => row.name);
  }
  /** withCaller returns a derived client that shares the base client's token cache; the base client is unchanged. */
  async renameAs(userObjectId: string, id: Guid<'account'>, name: string) {
    const asUser = this.client.withCaller({ entraObjectId: entraObjectId(userObjectId) });
    return asUser.entity(Account).update(id, { name });
  }
}
```

`withCaller` is the way to act on behalf of a user in a request-handling service. It returns a derived client that shares the base client's transport and token cache and leaves the base client unchanged, so you can derive one per request without multiplying token acquisitions. The token itself never carries the impersonated user. [Authentication](../guides/authentication.md) explains the two identity forms and which request families support it.

## Optional startup health check

`createClient()` validates configuration synchronously without making a network request. If you also want startup to fail fast when credentials are revoked or the application user lacks roles, run `whoAmI()` in an `OnModuleInit` hook (only use this if Dataverse reachability is guaranteed at boot):

<!-- snippet: examples/start/hosts/nest.ts#nest-health -->
```ts
/** Optional OnModuleInit check: verifies credentials and permissions against Dataverse before accepting traffic. */
export class DataverseHealthCheck {
  constructor(private readonly client: DataverseWeaveClient) {}
  async onModuleInit(): Promise<void> {
    await this.client.operations.whoAmI();
  }
}
```

## Advanced: multiple environments and explicit credentials

When your NestJS service connects to multiple Dataverse environments, injects secrets from an async `ConfigService` factory under custom keys, or binds a managed identity via `fromTokenCredential`, pass `{ url, auth }` explicitly or parse a connection string explicitly with `fromConnectionString` from `dataverse-weave/node`:

<!-- snippet: examples/start/hosts/nest.ts#nest-advanced-providers -->
```ts
export interface DataverseSettings {
  readonly url: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
}
/** Advanced override when connecting to multiple environments or passing values from a custom ConfigService. */
export function createExplicitNestProvider(token: symbol, settings: DataverseSettings) {
  return {
    provide: token,
    useFactory: (): DataverseWeaveClient =>
      createClient({
        url: settings.url,
        auth: clientCredentialsAuth({
          tenantId: settings.tenantId,
          clientId: settings.clientId,
          clientSecret: settings.clientSecret,
        }),
      }),
  };
}
/** Alternative when reading a connection string from Nest ConfigService under a custom key. */
export function createConnectionStringProvider(token: symbol, connectionString: string | undefined) {
  return {
    provide: token,
    useFactory: (): DataverseWeaveClient => createClient({ ...fromConnectionString(connectionString) }),
  };
}
```

When using explicit overrides, supply both `url` and `auth` together (passing only one throws `CONFIG_INVALID`).

## Lifecycle and cancellation

The client holds no sockets, so there is nothing to close. What you may want at shutdown is to stop waiting for in-flight calls. Keep one `AbortController`, abort it from Nest's `OnModuleDestroy` hook, and pass its signal to calls.

<!-- snippet: examples/start/hosts/nest.ts#nest-shutdown -->
```ts
/** One controller per application: abort it from Nest's OnModuleDestroy hook so in-flight calls stop waiting. */
export class DataverseShutdown {
  private readonly controller = new AbortController();
  get signal(): AbortSignal {
    return this.controller.signal;
  }
  onModuleDestroy(): void {
    this.controller.abort();
  }
}
export async function renameUnlessStopping(client: DataverseWeaveClient, shutdown: DataverseShutdown, id: Guid<'account'>) {
  try {
    return await client.entity(Account).update(id, { name: 'Renamed' }, { signal: shutdown.signal });
  } catch (error) {
    if (isDataverseError(error, 'cancelled') && error.details.outcome === 'unknown') {
      // Aborting after the request was sent does not undo it. Reconcile this record before reporting a result.
      return undefined;
    }
    throw error;
  }
}
```

Aborting is not rollback. A call aborted before it was sent has outcome `not-submitted`. A call aborted afterwards has outcome `unknown`, because the server may still complete it. See [cancellation](../guides/cancellation.md).

## Testing

Override the provider in a testing module with a client over `createScriptedTransport`. No credentials, tenant or network are involved, and the same public calls run as in production. More patterns are in [testing](../guides/testing.md).

<!-- snippet: examples/start/hosts/nest.ts#nest-testing -->
```ts
/** A test module replaces the real provider with a client over a scripted transport. */
export function scriptedClientProvider(responses: readonly ScriptedResponse[]) {
  return {
    provide: DATAVERSE_CLIENT,
    useValue: createClient({
      url: 'https://example.crm.dynamics.com',
      auth: { kind: 'session' },
      transport: createScriptedTransport(responses),
    }),
  };
}
```

## Failure and recovery

Decide once how a `DataverseError` becomes an HTTP response. The mapping below is application policy, shown to make the important rule concrete: an `unknown` outcome is never reported as a plain failure and never silently retried. Callers need to know the write may have happened.

<!-- snippet: examples/start/hosts/nest.ts#nest-failure -->
```ts
export interface HttpFailure {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;
}
/** Application policy, not SDK policy: translate a DataverseError into the response your API promises. */
export function toHttpFailure(error: unknown): HttpFailure {
  if (!isDataverseError(error)) return { status: 500, code: 'INTERNAL_ERROR' };
  const { kind, code, outcome, status, retryAfterMs } = error.details;
  if (outcome === 'unknown') return { status: 504, code: 'OUTCOME_UNKNOWN' }; // reconcile before any retry
  if (kind === 'concurrency') return { status: 409, code };
  if (kind === 'throttled') {
    return retryAfterMs === undefined
      ? { status: 429, code }
      : { status: 429, code, retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
  }
  if (kind === 'cancelled') return { status: 499, code };
  if (kind === 'auth' || kind === 'configuration') return { status: 503, code };
  if (status === 404) return { status: 404, code };
  return { status: 502, code };
}
```

In a Nest exception filter, call this function and set the status, a `Retry-After` header when present, and a body containing only the `code`. Keep `message` and `details` out of public responses unless you have reviewed them, and never log request bodies or tokens. Errors from the SDK are already redacted, but your own logging is not. For the full list of kinds and codes read [errors](../guides/errors.md), and for retry rules [retry](../guides/retry.md).

If the application fails at startup with an `AUTH_*` or `CONFIG_*` code, the provider factory rejected your settings before any request. Fix the configuration, since retrying will not help. See [Node.js](node.md) for the token failure table and [troubleshooting](../guides/troubleshooting.md) for symptoms.
