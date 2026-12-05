import { entraObjectId, getServerErrorDetails, isDataverseError, type Guid } from 'dataverse-weave';
import { clientCredentialsAuth, fromConnectionString } from 'dataverse-weave/node';
import { createScriptedTransport, type ScriptedResponse } from 'dataverse-weave/testing';
import { Account, createClient } from '../../../dataverse.generated/server.js';

// #region nest-providers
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
// #endregion nest-providers

// #region nest-service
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
// #endregion nest-service

// #region nest-health
/** Optional OnModuleInit check: verifies credentials and permissions against Dataverse before accepting traffic. */
export class DataverseHealthCheck {
  constructor(private readonly client: DataverseWeaveClient) {}
  async onModuleInit(): Promise<void> {
    await this.client.operations.whoAmI();
  }
}
// #endregion nest-health

// #region nest-advanced-providers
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
// #endregion nest-advanced-providers

// #region nest-failure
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
// #endregion nest-failure

// #region nest-shutdown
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
// #endregion nest-shutdown

// #region nest-testing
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
// #endregion nest-testing

// #region nest-error-boundary
import { HttpException } from '@nestjs/common';
/** Application-owned policy: only approved text can cross the API boundary. */
export function mapErrorForHttp(error: unknown, approved: ReadonlySet<string>): { status: number; message: string } {
  // Log only verified SDK-safe fields; do not log arbitrary exceptions or server evidence.
  if (isDataverseError(error) && error.details.outcome === 'failed') {
    const message = getServerErrorDetails(error)?.message;
    if (message !== undefined && approved.has(message)) return { status: 400, message };
  }
  return { status: 500, message: 'The request could not be completed.' };
}
/** Call from a Nest exception filter after writing any safe diagnostic. */
export function throwMappedHttpError(error: unknown, approved: ReadonlySet<string>): never {
  const body = mapErrorForHttp(error, approved);
  throw new HttpException(body.message, body.status);
}
// #endregion nest-error-boundary
