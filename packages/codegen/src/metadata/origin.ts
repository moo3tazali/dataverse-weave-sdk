import { createDataverseClient } from 'dataverse-weave';
import { fail } from '../errors.js';

/**
 * Validates an organization URL with the P1 runtime semantics (https origin only: no path, query,
 * fragment or userinfo). Client construction performs no I/O and no token request: the provider below is
 * never called, and the session transport is not used because it is not valid outside the Dataverse origin.
 */
export function assertOrganizationUrl(url: string, subject: string): void {
  try { createDataverseClient({ schema: {}, url, auth: { kind: 'bearer', getToken: async () => null } }); }
  catch { throw fail('configuration', 'CODEGEN_CONFIG_INVALID', `Config is invalid at ${subject}: expected an https organization origin without path, query, fragment or credentials.`); }
}
