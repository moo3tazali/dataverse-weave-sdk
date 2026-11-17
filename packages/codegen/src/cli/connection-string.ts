import { isDataverseError, type BearerAuthProvider } from 'dataverse-weave';
import { fromConnectionString } from 'dataverse-weave/node';
import { fail } from '../errors.js';

/** The environment variable a `connection.fromEnv` default names. */
export const DEFAULT_CONNECTION_VARIABLE = 'DATAVERSE_CONNECTION';

/** Placeholder-only shape of a connection string, shown in codegen messages; never holds a real value. */
export const CONNECTION_STRING_EXAMPLE = 'Url=https://<org>.crm.dynamics.com;AuthType=ClientSecret;TenantId=<tenant-guid>;ClientId=<client-guid>;ClientSecret=<client-secret>';

const RUNTIME_PREFIX = 'Connection string is invalid: ';
const RUNTIME_SUFFIX = `. Expected ${CONNECTION_STRING_EXAMPLE}`;

/** The runtime reason between its fixed prefix and suffix; a fixed fallback when the runtime message has another shape. */
function reasonOf(message: string): string {
  if (message.startsWith(RUNTIME_PREFIX) && message.endsWith(RUNTIME_SUFFIX)) return message.slice(RUNTIME_PREFIX.length, -RUNTIME_SUFFIX.length);
  return 'the values were rejected by the client-credential provider';
}

/**
 * Builds the organization URL and bearer provider from text read from `variable`, through the runtime's `fromConnectionString`
 * (the one grammar). A configuration error becomes `CODEGEN_CONNECTION_INVALID`, naming the variable and never a value.
 */
export function parseConnectionString(text: string, variable: string, fetchImpl?: typeof fetch): { readonly url: string; readonly auth: BearerAuthProvider } {
  try { return fromConnectionString(text, fetchImpl ? { fetch: fetchImpl } : {}); }
  catch (error) {
    if (isDataverseError(error, 'configuration')) throw fail('configuration', 'CODEGEN_CONNECTION_INVALID', `Connection string in ${variable} is invalid: ${reasonOf(error.message)}. Expected ${CONNECTION_STRING_EXAMPLE}`);
    throw error;
  }
}
