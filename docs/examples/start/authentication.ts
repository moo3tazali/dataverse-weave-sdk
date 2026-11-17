import { entraObjectId, guid, isDataverseError, type DataverseClient, type SafeDiagnosticEvent } from 'dataverse-weave';
import { fromTokenCredential, type TokenCredentialLike } from 'dataverse-weave/node';
import { createScriptedTransport } from 'dataverse-weave/testing';
import { Account, createClient, type Schema } from '../../dataverse.generated/index.js';

// #region auth-external-credential
/** Any object with this getToken shape works: managed identity, certificate or federated credentials from a maintained identity library. */
export function createClientFromCredential(url: string, credential: TokenCredentialLike) {
  // With no scopes argument the SDK asks for `${origin}/.default` of the validated organization origin.
  return createClient({ url, auth: fromTokenCredential(credential) });
}
// #endregion auth-external-credential

// #region auth-session
/** Same-origin hosts only: the browser session already carries the user's sign-in, so no token is ever handled. */
export function createSameOriginClient(origin: string) {
  return createClient({ url: origin, auth: { kind: 'session' } });
}
// #endregion auth-session

// #region auth-with-caller
export async function renameOnBehalfOf(client: DataverseClient<Schema>, entraId: string, accountId: string) {
  // Canonical form: the user's Microsoft Entra object id.
  const asEntraUser = client.withCaller({ entraObjectId: entraObjectId(entraId) });
  const receipt = await asEntraUser.entity(Account).update(guid(Account, accountId), { name: 'Renamed on behalf of a user' });
  // Secondary form: a Dataverse systemuser id. withCaller always replaces the caller; it never merges.
  const asSystemUser = asEntraUser.withCaller({ systemUserId: guid<'systemuser'>('00000000-0000-0000-0000-000000000003') });
  // `client` itself is unchanged and still runs as the authenticated principal.
  return { receipt, derived: asSystemUser };
}
// #endregion auth-with-caller

// #region auth-diagnostics
export function authDiagnostics(sink: (line: string) => void): (event: SafeDiagnosticEvent) => void {
  return (event) => {
    if (event.type === 'auth') {
      const failed = event.phase === 'acquisition-end' && event.errorCode !== undefined;
      sink(`auth ${event.phase}${failed ? ` ${event.errorCode}` : ''}`);
    }
    if (event.type === 'request-start') sink(`request ${event.method} callerContextApplied=${event.callerContextApplied}`);
  };
}
// #endregion auth-diagnostics

// #region auth-failure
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
// #endregion auth-failure
