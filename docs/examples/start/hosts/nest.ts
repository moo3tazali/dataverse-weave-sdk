import { entraObjectId, isDataverseError, type DataverseClient, type Guid } from 'dataverse-weave';
import { clientCredentialsAuth } from 'dataverse-weave/node';
import { createScriptedTransport, type ScriptedResponse } from 'dataverse-weave/testing';
import { Account, createClient, type Schema } from '../../../dataverse.generated/index.js';

// #region nest-providers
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
// #endregion nest-providers

// #region nest-service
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
// #endregion nest-service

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
