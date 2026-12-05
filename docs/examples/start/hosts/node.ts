import { isDataverseError, type SafeDiagnosticEvent } from 'dataverse-weave';
import { clientCredentialsAuth, fromTokenCredential, type TokenCredentialLike } from 'dataverse-weave/node';
import { Account, createClient } from '../../../dataverse.generated/server.js';

// #region node-client
/** Reads DATAVERSE_CONNECTION at call time, acquires tokens lazily on the first request, and caches them for the client lifetime. */
export const client = createClient();

/** Optional runtime settings combine cleanly with the environment connection variable. */
export const tunedTimeoutClient = createClient({ timeoutMs: 30_000 });
// #endregion node-client

// #region node-request-options
export async function namesWithinDeadline(appClient: ReturnType<typeof createClient>, signal: AbortSignal) {
  const page = await appClient.entity(Account).query((q) => q.select('name').pageSize(50), { signal, timeoutMs: 8_000 });
  return page.items.map((row) => row.name);
}
// #endregion node-request-options

// #region node-failure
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
// #endregion node-failure

// #region node-settings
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
// #endregion node-settings

// #region node-managed-identity
export function createManagedIdentityClient(url: string, credential: TokenCredentialLike) {
  return createClient({ url, auth: fromTokenCredential(credential) });
}
// #endregion node-managed-identity
