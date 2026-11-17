import { isDataverseError, type BearerAuthProvider, type TokenInvalidationContext, type TokenRequestContext } from 'dataverse-weave';
import { Account, createClient } from '../../../dataverse.generated/index.js';

// #region browser-provider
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
// #endregion browser-provider

// #region browser-client
export function createBrowserClient(dataverseUrl: string, session: LoginSession) {
  return createClient({ url: dataverseUrl, auth: bearerFrom(session) });
}
// #endregion browser-client

// #region browser-failure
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
// #endregion browser-failure
