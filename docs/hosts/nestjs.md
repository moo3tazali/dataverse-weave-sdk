# NestJS

Use this guide to expose a Dataverse client to a NestJS application. There is no Nest package, decorator or module in V1, and none is needed. A Nest provider is an application-owned object that builds the client once, and the SDK stays framework-free. The pattern is the same as the [Node.js](node.md) host: `clientCredentialsAuth` supplies tokens and the generated `createClient` supplies the typed client.

## What to use and why

Register the client as a factory provider under an injection token. Nest builds it once at startup, so a bad configuration fails the application's bootstrap instead of the first request. Because the token cache lives inside the auth provider, a singleton-scoped client is also the efficient choice. A Nest `Module` that provides and exports the token lets any feature module inject the client.

The objects below are plain values in the shape Nest calls a factory provider (`provide`, `useFactory`, `inject`). Using plain objects keeps these examples compilable without installing Nest. Pass `dataverseModuleMetadata` to the `@Module(...)` decorator, and put `@Inject(DATAVERSE_CLIENT)` on the constructor parameter of any class that needs the client. Nest's own documentation covers [custom providers](https://docs.nestjs.com/fundamentals/custom-providers) and [modules](https://docs.nestjs.com/modules).

<!-- snippet: examples/start/hosts/nest.ts#nest-providers -->
```ts
export interface DataverseSettings {
  readonly url: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
}
export type AppClient = DataverseClient<Schema>;
export const DATAVERSE_SETTINGS = Symbol('DATAVERSE_SETTINGS');
export const DATAVERSE_CLIENT = Symbol('DATAVERSE_CLIENT');
/** Plain objects in the shape Nest calls a factory provider: { provide, useFactory, inject }. */
export const dataverseSettingsProvider = {
  provide: DATAVERSE_SETTINGS,
  useFactory: (): DataverseSettings => ({
    url: process.env.DATAVERSE_URL ?? '',
    tenantId: process.env.AZURE_TENANT_ID ?? '',
    clientId: process.env.AZURE_CLIENT_ID ?? '',
    clientSecret: process.env.AZURE_CLIENT_SECRET ?? '',
  }),
};
export const dataverseClientProvider = {
  provide: DATAVERSE_CLIENT,
  inject: [DATAVERSE_SETTINGS],
  useFactory: (settings: DataverseSettings): AppClient =>
    createClient({
      url: settings.url,
      auth: clientCredentialsAuth({
        tenantId: settings.tenantId,
        clientId: settings.clientId,
        clientSecret: settings.clientSecret,
      }),
    }),
};
/** The object you pass to Nest's @Module(...) decorator. */
export const dataverseModuleMetadata = {
  providers: [dataverseSettingsProvider, dataverseClientProvider],
  exports: [DATAVERSE_CLIENT],
};
```

In a real application, read the settings through your configuration module and validate them there. The factory above deliberately turns missing values into empty strings so that the SDK's own validation (`AUTH_CONFIG_INVALID`, `CONFIG_INVALID_URL`) stops startup with a precise code.

The SDK's packed consumer checks compile a decorated `@Injectable()` service against `@nestjs/common` under NodeNext with `experimentalDecorators`, so the decorator-based wiring is covered even though these snippets stay framework-free.

## Use it in a service

<!-- snippet: examples/start/hosts/nest.ts#nest-service -->
```ts
/** In Nest, mark the constructor parameter with @Inject(DATAVERSE_CLIENT). */
export class AccountsService {
  constructor(private readonly client: AppClient) {}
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
export async function renameUnlessStopping(client: AppClient, shutdown: DataverseShutdown, id: Guid<'account'>) {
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
