import { createClient } from '../../../dataverse.generated/index.js';

// #region session-client
/** A page served from the Dataverse origin (for example a web resource) can use the signed-in browser session. */
export function createSessionClient() {
  return createClient({ url: location.origin, auth: { kind: 'session' } });
}
// #endregion session-client
