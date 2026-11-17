import { pathToFileURL } from 'node:url';
import { realpath } from 'node:fs/promises';
import { createDataverseClient, isDataverseError, type AuthProvider, type BearerAuthProvider } from 'dataverse-weave';
import { CONNECTION_STRING_EXAMPLE, parseConnectionString } from '../cli/connection-string.js';
import type { ConnectionAuth, ConnectionConfig } from '../cli/config.js';
import { fail } from '../errors.js';
import { isInside } from '../fs/safety.js';
import { nextLinkTarget, type MetadataSource } from './client.js';
import { assertOrganizationUrl } from './origin.js';
import { fetchCsdlText, fetchMetadataText } from './csdl-source.js';
import { METADATA_LIMITS } from './wire.js';
import { parseMetadataJson } from './json.js';

/** The Web API version the runtime client addresses (`/api/data/v9.2/`); continuation links must name exactly this version. */
export const METADATA_API_VERSION = 'v9.2';

type EnvironmentView = Readonly<Record<string, string | undefined>>;

/**
 * Resolves the connection config into the organization URL and a lazy auth provider. Only live commands call this.
 * Every check that needs no network runs here: the connection string is parsed and the URL validated before any
 * request. Values live in memory for this call only and are never echoed.
 */
export function resolveConnection(connection: ConnectionConfig, workspaceRoot: string, env: EnvironmentView, fetchImpl?: typeof fetch): { readonly url: string; readonly auth: () => Promise<BearerAuthProvider> } {
  if ('fromEnv' in connection) {
    const name = connection.fromEnv;
    const text = env[name];
    if (!text) throw fail('configuration', 'CODEGEN_CONNECTION_MISSING', `Environment variable ${name} is not set. Set it to a connection string such as ${CONNECTION_STRING_EXAMPLE}`);
    const { url, auth } = parseConnectionString(text, name, fetchImpl);
    return { url, auth: async () => auth };
  }
  const url = resolveUrl(connection, env);
  return { url, auth: () => loadProviderModule(connection.auth, workspaceRoot) };
}

/** The literal `url`, or the organization origin named by `urlEnv`; the value is validated and never stored. */
function resolveUrl(connection: Extract<ConnectionConfig, { auth: ConnectionAuth }>, env: EnvironmentView): string {
  if (connection.url !== undefined) return connection.url;
  const name = connection.urlEnv as string;
  const value = env[name];
  if (!value) throw fail('configuration', 'CODEGEN_CONNECTION_MISSING', `Environment variable ${name} is not set.`);
  try { assertOrganizationUrl(value, 'the organization URL'); }
  catch { throw fail('configuration', 'CODEGEN_CONFIG_INVALID', `Environment variable ${name} does not hold an https organization origin without path, query, fragment or credentials.`); }
  return value;
}

/** Loads a trusted local auth-provider module named in config. Only live commands call this. */
export async function loadProviderModule(auth: ConnectionAuth, workspaceRoot: string): Promise<BearerAuthProvider> {
  // Outside the workspace is a path-safety refusal (the module is present; only its location is not allowed).
  if (!isInside(workspaceRoot, auth.module)) throw fail('filesystem', 'CODEGEN_PATH_UNSAFE', 'The auth provider module is outside the workspace root. Move it inside the workspace.');
  let module: string;
  let workspace: string;
  try { [workspace, module] = await Promise.all([realpath(workspaceRoot), realpath(auth.module)]); }
  catch { throw fail('auth', 'CODEGEN_AUTH_FAILED', 'The configured auth provider module could not be loaded.'); }
  if (!isInside(workspace, module)) throw fail('filesystem', 'CODEGEN_PATH_UNSAFE', 'The auth provider module resolves outside the workspace root (through a link). Move the real file inside the workspace.');
  let loaded: Record<string, unknown>;
  try { loaded = await import(pathToFileURL(module).href) as Record<string, unknown>; }
  catch { throw fail('auth', 'CODEGEN_AUTH_FAILED', 'The configured auth provider module could not be loaded.'); }
  const candidate = loaded[auth.export] as Partial<AuthProvider> | undefined;
  if (!candidate || candidate.kind !== 'bearer' || typeof (candidate as BearerAuthProvider).getToken !== 'function') throw fail('auth', 'CODEGEN_AUTH_FAILED', 'The configured auth provider export must be a bearer auth provider.');
  return candidate as BearerAuthProvider;
}

/**
 * `MinValue` and `MaxValue` are kept as their exact source token (`{ exactNumber }`): a double cannot hold every Int64 or Decimal bound, and the digits are a safety fact. Every other value parses as usual.
 * The reviver reads the token through `context.source` (Node 22+, the supported floor).
 */
function exactBounds(this: unknown, key: string, value: unknown, context?: { readonly source?: string }): unknown {
  return (key === 'MinValue' || key === 'MaxValue') && typeof value === 'number' && context?.source !== undefined ? { exactNumber: context.source } : value;
}

/** Read-only metadata source over the P1 runtime transport and auth boundary. */
export function runtimeMetadataSource(url: string, auth: AuthProvider, transport?: Parameters<typeof createDataverseClient>[0]['transport'], maxResponseBytes: number = METADATA_LIMITS.maxResponseBytes): MetadataSource {
  const client = createDataverseClient({ schema: {}, url, auth, ...(transport ? { transport } : {}), limits: { maxResponseBytes } });
  return {
    endpoint: { origin: new URL(url).origin, apiVersion: METADATA_API_VERSION },
    async getContinuation(link) {
      const origin = new URL(url).origin;
      nextLinkTarget(link, { origin, apiVersion: METADATA_API_VERSION });
      if (auth.kind !== 'bearer') throw fail('auth', 'CODEGEN_AUTH_FAILED', 'Metadata continuation retrieval needs a bearer auth provider.');
      const text = await fetchMetadataText(origin, link, auth, transport, maxResponseBytes, 'application/json');
      try { return parseMetadataJson(text, maxResponseBytes, exactBounds); }
      catch { throw fail('network', 'CODEGEN_ACQUISITION_FAILED', 'Metadata retrieval failed (invalid JSON).'); }
    },
    async getCsdlText() {
      if (auth.kind !== 'bearer') throw fail('auth', 'CODEGEN_AUTH_FAILED', 'CSDL retrieval needs a bearer auth provider.');
      return fetchCsdlText(new URL(url).origin, auth, transport);
    },
    async getJson(path, query) {
      try {
        const response = await client.raw.request({ method: 'GET', path, ...(query ? { query } : {}), decode: (raw) => raw.text });
        try { return JSON.parse(response.body, exactBounds as never) as unknown; } catch { throw fail('metadata', 'CODEGEN_METADATA_INVALID', 'A metadata response was not valid JSON.'); }
      } catch (error) {
        if (!isDataverseError(error)) throw error;
        if (error.details.kind === 'http' && error.details.status === 404) throw error;
        // Only safe, structured detail is surfaced: never headers, bodies or tokens.
        const detail = `${error.details.kind}${error.details.status === undefined ? '' : ` ${error.details.status}`}, ${error.details.code}`;
        if (error.details.kind === 'auth') throw fail('auth', 'CODEGEN_AUTH_FAILED', `Authentication was refused (${detail}). Check that ClientSecret has not expired, that TenantId and ClientId belong to the same app registration, and that the app is registered as an application user in the environment.`);
        // A 2xx body that is not JSON is a content problem, not a network problem: same message as continuation pages.
        if (error.details.kind === 'mapping' && error.details.code === 'RESPONSE_JSON_INVALID') throw fail('network', 'CODEGEN_ACQUISITION_FAILED', 'Metadata retrieval failed (invalid JSON).');
        throw fail('network', 'CODEGEN_ACQUISITION_FAILED', `Metadata retrieval failed (${detail}). Check network access to the organization URL and retry.`);
      }
    },
  };
}
