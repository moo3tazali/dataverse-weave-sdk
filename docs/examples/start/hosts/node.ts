import { isDataverseError, type SafeDiagnosticEvent } from 'dataverse-weave';
import { clientCredentialsAuth } from 'dataverse-weave/node';
import { Account, createClient } from '../../../dataverse.generated/index.js';

// #region node-settings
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
// #endregion node-settings

// #region node-client
export function createNodeClient(settings: DataverseSettings) {
  const auth = clientCredentialsAuth({
    tenantId: settings.tenantId,
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
  });
  return createClient({ url: settings.url, auth });
}
// #endregion node-client

// #region node-tuned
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
// #endregion node-tuned

// #region node-request-options
export async function namesWithinDeadline(client: ReturnType<typeof createNodeClient>, signal: AbortSignal) {
  const page = await client.entity(Account).query((q) => q.select('name').pageSize(50), { signal, timeoutMs: 8_000 });
  return page.items.map((row) => row.name);
}
// #endregion node-request-options

// #region node-failure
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
// #endregion node-failure
