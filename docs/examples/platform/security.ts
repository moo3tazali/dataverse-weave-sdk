// #region imports
import { entraObjectId, isDataverseError, type SafeDiagnosticEvent } from 'dataverse-weave';
import { clientCredentialsAuth } from 'dataverse-weave/node';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
// #endregion imports

// #region server-auth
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
// #endregion server-auth

// #region browser-auth
export function createBrowserClient(url: string, acquireToken: (signal: AbortSignal | undefined) => Promise<string>): Client {
  return createClient({
    url,
    // Delegated sign-in belongs to your application. The SDK only asks for a token for this origin, and only after the request URL is validated.
    auth: { kind: 'bearer', getToken: async ({ signal }) => acquireToken(signal) },
  });
}
// #endregion browser-auth

// #region act-on-behalf-of
export async function listAsUser(client: Client, userObjectId: string) {
  // Impersonation is separate from authentication: the original client is unchanged, and the token is shared.
  const asUser = client.withCaller({ entraObjectId: entraObjectId(userObjectId) });
  return asUser.entity(Account).query((q) => q.select('name').pageSize(25));
}
// #endregion act-on-behalf-of

// #region guarded-configuration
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
// #endregion guarded-configuration

// #region bounded-responses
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
// #endregion bounded-responses

// #region safe-diagnostics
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
// #endregion safe-diagnostics

// #region caller-unsupported-for-search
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
// #endregion caller-unsupported-for-search
