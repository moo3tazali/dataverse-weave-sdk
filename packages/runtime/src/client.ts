/** The complete client: every engine is installed, and each one loads on first use. */
import type { Capability } from './capability.js';
import { createClient, type ClientConnectionOptions, type DataverseClient } from './client-core.js';
import { activitiesEngine, fetchXmlEngine, operationsEngine, searchEngine, sqlEngine, viewsEngine } from './engines.js';

/**
 * Creates a client for one Dataverse organization. Nothing is sent here: the options are validated synchronously and the first token is requested with the first call.
 * Applications normally use the generated `createClient`, which passes the generated `schema` for you.
 *
 * @example
 * ```ts
 * const client = createDataverseClient({
 *   url: 'https://example.crm.dynamics.com',
 *   auth: clientCredentialsAuth({ tenantId, clientId, clientSecret }),
 *   schema,
 * });
 * ```
 * @param options - The connection options plus the sealed `schema` produced by the generated code or by `createSchema`.
 * @returns A frozen client.
 * @throws `DataverseError` of kind `configuration` (outcome `not-submitted`): `CONFIG_INVALID` for malformed options, `auth`, `limits`, `annotations` or `timeoutMs`; `SCHEMA_ABI_UNSUPPORTED` for a schema that is not sealed or has another ABI; `CONFIG_INVALID_URL` for a bad organization URL; `RETRY_POLICY_INVALID`; `HEADER_INVALID` or `HEADER_PROTECTED` for `defaultHeaders`; `TRANSPORT_CAPABILITY_INVALID`; `LONG_QUERY_EXECUTOR_INVALID`.
 */
export function createDataverseClient<Schema, const Caps extends readonly Capability[] = []>(options: ClientConnectionOptions & { readonly schema: Schema; readonly capabilities?: Caps }): DataverseClient<Schema, Caps> {
  return createClient(options, [searchEngine, sqlEngine, viewsEngine, operationsEngine, fetchXmlEngine, activitiesEngine]) as DataverseClient<Schema, Caps>;
}
