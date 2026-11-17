import type { AuthProvider, BearerAuthProvider, ClientConnectionOptions, DataverseError, TokenInvalidationContext, TokenRequestContext } from './index.js';
import { DataverseError as WeaveError } from './index.js';
import { exactNumberText, parseExactJson } from './internal/exact-json.js';
import { readBoundedText } from './internal/bounded-response.js';
import { registerAuthDiagnosticSource, type AuthDiagnosticSink } from './internal/auth-diagnostics.js';
import { parseConnectionString } from './internal/connection-string.js';

/** The token shape an external credential returns, compatible with Azure Identity's `AccessToken`. */
export interface AccessTokenLike {
  /** The access token text. It must be header-safe (printable ASCII, at most 65,536 characters), otherwise the call fails with `AUTH_TOKEN_RESPONSE_INVALID`. It is never logged or placed in an error. */
  readonly token: string;
  /** Expiry as epoch milliseconds, the same scale as `Date.now()`. A token that is not finite or already expired is rejected with `AUTH_TOKEN_RESPONSE_INVALID`. */
  readonly expiresOnTimestamp: number }
/** The minimal shape of an external credential such as managed identity, a certificate or workload identity from a maintained identity library, structurally compatible with Azure Identity's `TokenCredential`. */
export interface TokenCredentialLike {
  /**
   * Acquires a token for the given scopes. The SDK always passes an array holding exactly one scope, and an `abortSignal` when the request has one.
   *
   * @param scopes - The scope to request, for example `https://example.crm.dynamics.com/.default`.
   * @param options - Carries the `abortSignal` of the request, when there is one. The name follows Azure Identity's `TokenCredential` on purpose, so a credential from that library works unchanged; it is the one intentional exception to the SDK's `signal` spelling.
   * @returns The token, or `null` when none is available (reported as `AUTH_TOKEN_RESPONSE_INVALID`).
   */
  getToken(scopes: string | readonly string[], options?: { readonly abortSignal?: AbortSignal }): Promise<AccessTokenLike | null>;
}
/** Options for {@link clientCredentialsAuth}. Unknown keys are rejected with `AUTH_CONFIG_INVALID`. */
export interface ClientCredentialsAuthOptions {
  /** Tenant id (GUID) or a verified domain name such as `contoso.onmicrosoft.com`. The multi-tenant aliases `common`, `organizations` and `consumers` are rejected, because client credentials need a specific tenant. */
  readonly tenantId: string;
  /** Application (client) id of the app registration, as GUID text. It is compared case-insensitively. */
  readonly clientId: string;
  /** The client secret. It stays in the provider's closure and is never logged, serialized or put in an error. It must be non-empty, at most 16 KiB as UTF-8 and free of NUL, CR and LF. Read it from your own secret store: `clientCredentialsAuth` never reads environment variables (`resolveServerConnection` is the single runtime exception). */
  readonly clientSecret: string;
  /** Identity authority, as an HTTPS origin with no port, path, query, fragment or credentials. Default `https://login.microsoftonline.com`; set it for a sovereign cloud. */
  readonly authorityHost?: string;
  /** Resource scope to request: an HTTPS origin followed by `/.default`. Default: the organization origin of each request plus `/.default`. */
  readonly scope?: string;
  /** Time limit in milliseconds for one token request to the authority, an integer from 1 to 120,000. Default 10,000. When it elapses the call fails with `AUTH_TOKEN_TIMEOUT`. */
  readonly timeoutMs?: number;
  /** How long before expiry, in milliseconds, a cached token is refreshed, an integer from 0 to 300,000. Default 60,000. It is capped at half of the token's lifetime. */
  readonly refreshBeforeExpiryMs?: number;
  /** The Fetch used for token requests. Default: the global `fetch`. Token requests always omit credentials and refuse redirects. */
  readonly fetch?: typeof globalThis.fetch;
}
interface CachedToken { readonly token: string; readonly expiresAt: number; readonly refreshAt: number }
interface ProviderState {
  readonly config: ValidatedConfig;
  readonly cache: Map<string, CachedToken>;
  readonly flights: Map<string, Promise<CachedToken>>;
  readonly cooldowns: Map<string, number>;
}
interface TokenRequest {
  readonly provider: ProviderState;
  readonly origin: string;
  readonly key: string;
  readonly started: number;
  readonly signal: AbortSignal;
  readonly onResponseStatus: (status: number) => void;
}
interface TokenReply { readonly access_token: string; readonly token_type: string; readonly expires_in: number; readonly error?: string; readonly error_codes?: readonly number[] }
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const TOKEN_LIMIT = 1024 * 1024;
const ACCESS_TOKEN_LIMIT = 64 * 1024;
const SAFE_TOKEN = /^[\x21-\x7e]+$/;
const cacheCapacity = 64;

/**
 * Creates a bearer provider that acquires tokens with the OAuth client credentials flow. It is server-only: a client secret does not belong in browser code.
 * Tokens are cached in memory per organization origin and scope (at most 64 entries) and refreshed before they expire, and concurrent callers share one acquisition: twenty simultaneous cache misses cause one token request.
 * The provider's `getToken` rejects with kind `auth` and outcome `not-submitted`: `AUTH_TOKEN_TIMEOUT`, `AUTH_TOKEN_TRANSPORT`, `AUTH_TOKEN_RESPONSE_INVALID`, `AUTH_TOKEN_RESPONSE_LIMIT`, `AUTH_TOKEN_THROTTLED` (with `retryAfterMs`), `AUTH_CREDENTIALS_REJECTED`, `AUTH_AUTHORITY_REJECTED`, `AUTH_CONFIG_INVALID` (a rejected scope) or `AUTH_TOKEN_REJECTED` (with `authErrorCode` and `authErrorNumbers` when the authority gave them), or with kind `cancelled` and code `REQUEST_ABORTED` when the caller's signal fired.
 * It makes one attempt per acquisition and never retries a credential failure. After a 429 or 503 with `Retry-After` it fails fast until that delay has passed. When Dataverse answers 401, the rejected token is dropped from the cache.
 *
 * @example
 * ```ts
 * const auth = clientCredentialsAuth({ tenantId, clientId, clientSecret });
 * const client = createClient({ url: 'https://example.crm.dynamics.com', auth }); // the generated client factory
 * ```
 * @param options - Tenant, client id and secret, plus optional authority, scope, timeout, refresh margin and `fetch`.
 * @returns A frozen bearer provider.
 * @throws `DataverseError` of kind `auth` with code `AUTH_CONFIG_INVALID` (outcome `not-submitted`) when an option is missing, invalid or unknown.
 */
export function clientCredentialsAuth(options: ClientCredentialsAuthOptions): BearerAuthProvider {
  const provider: ProviderState = {
    config: validateOptions(options),
    cache: new Map<string, CachedToken>(),
    flights: new Map<string, Promise<CachedToken>>(),
    cooldowns: new Map<string, number>(),
  };
  const providerAdapter: BearerAuthProvider = Object.freeze({
    kind: 'bearer' as const,
    getToken: (context: TokenRequestContext) => getCachedToken(provider, context),
    invalidate: (context: TokenInvalidationContext) => invalidateToken(provider, context),
  });
  registerAuthDiagnosticSource(providerAdapter, (context, sink) => getCachedToken(provider, context, sink));
  return providerAdapter;
}

/**
 * Adapts an external credential (managed identity, certificate or federated credentials from a maintained identity library) to a bearer provider.
 * The provider's `getToken` rejects with kind `auth` and outcome `not-submitted`: `AUTH_TOKEN_TRANSPORT` when the credential throws and `AUTH_TOKEN_RESPONSE_INVALID` when it returns no usable token; the credential's own error text is not kept. It rejects with kind `cancelled` (`REQUEST_ABORTED`) when the signal is already aborted.
 * The adapter does no caching or refresh of its own, so the credential should cache. It validates each result (a header-safe token with a future expiry) and has no `invalidate` hook: a 401 does not force the credential to refresh.
 *
 * @param credential - Any object with a `getToken(scopes, { abortSignal })` method.
 * @param scopes - Optionally exactly one HTTPS resource scope ending in `/.default`, for sovereign or alias deployments. Default: `<organization origin>/.default` of each request.
 * @returns A frozen bearer provider.
 * @throws `DataverseError` of kind `auth` with code `AUTH_CONFIG_INVALID` (outcome `not-submitted`) when `credential` has no `getToken` function or `scopes` is not exactly one valid resource scope.
 */
export function fromTokenCredential(credential: TokenCredentialLike, scopes?: readonly string[]): BearerAuthProvider {
  if (!credential || typeof credential.getToken !== 'function') throw authConfigError();
  if (scopes !== undefined && (!Array.isArray(scopes) || scopes.length !== 1 || !isResourceScope(scopes[0]))) throw authConfigError();
  const fixedScope = scopes?.[0];
  return Object.freeze({
    kind: 'bearer' as const,
    async getToken(context: TokenRequestContext): Promise<string | null> {
      if (context.signal?.aborted) throw abortedError();
      const scope = fixedScope ?? `${canonicalOrigin(context.origin)}/.default`;
      let token: AccessTokenLike | null;
      try { token = await credential.getToken([scope], context.signal ? { abortSignal: context.signal } : undefined); }
      catch {
        if (context.signal?.aborted) throw abortedError();
        throw authError('AUTH_TOKEN_TRANSPORT', 'Token acquisition failed.', 'not-submitted');
      }
      if (!token || typeof token.token !== 'string' || !isSafeBearerToken(token.token) || !Number.isFinite(token.expiresOnTimestamp) || token.expiresOnTimestamp <= Date.now()) {
        throw authError('AUTH_TOKEN_RESPONSE_INVALID', 'The token provider returned an invalid token.', 'not-submitted');
      }
      return token.token;
    },
  });
}

/**
 * Turns a `DATAVERSE_CONNECTION`-style connection string into client options. The application reads its own environment variable and passes the value here: the SDK never reads the environment.
 * The grammar is the one codegen uses: `Url=https://<org>.crm.dynamics.com;AuthType=ClientSecret;TenantId=<guid>;ClientId=<guid>;ClientSecret=<secret>`, with the aliases, quoting and
 * validation of `parseConnectionString`. Only `AuthType=ClientSecret` is accepted; other credentials use {@link fromTokenCredential} or a custom provider.
 * `url` is the normalized https organization origin and `auth` is {@link clientCredentialsAuth} built from the other values. Nothing is requested from the network here.
 * Error messages name the field and never a value.
 *
 * @example
 * ```ts
 * const client = createClient({ ...fromConnectionString(connectionValue) }); // connectionValue is read by the app from its own environment variable
 * ```
 * @param value - The connection string text, or `undefined` when the variable is not set.
 * @param options - `fetch` replaces the global Fetch for token requests (used by codegen and tests); it is not part of the connection string.
 * @returns A frozen object with the organization `url` and a frozen bearer `auth` provider.
 * @throws `DataverseError` of kind `configuration` with code `CONFIG_INVALID` (outcome `not-submitted`) when the value is missing or invalid.
 */
export function fromConnectionString(value: string | undefined, options: { readonly fetch?: typeof globalThis.fetch } = {}): { readonly url: string; readonly auth: BearerAuthProvider } {
  if (typeof value !== 'string') throw new WeaveError('The connection string is missing. Pass the value of the variable that holds it; the SDK does not read the environment.', { kind: 'configuration', code: 'CONFIG_INVALID', outcome: 'not-submitted' });
  const values = parseConnectionString(value);
  let auth: BearerAuthProvider;
  try { auth = clientCredentialsAuth({ tenantId: values.tenantId, clientId: values.clientId, clientSecret: values.clientSecret, ...(options.fetch ? { fetch: options.fetch } : {}) }); }
  catch { throw new WeaveError('The connection string values were rejected by the client credential provider. Check ClientId and ClientSecret; no value is shown here.', { kind: 'configuration', code: 'CONFIG_INVALID', outcome: 'not-submitted' }); }
  return Object.freeze({ url: values.url, auth });
}

/** The environment-variable name rule codegen also applies: letters, digits and underscore, not starting with a digit. */
const CONNECTION_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/**
 * Resolves the connection of a generated server `createClient` (the `server.ts` entry). Explicit wins and is never mixed with the environment:
 * when both `url` and `auth` are given, `options` is returned unchanged and the environment is not read. Giving only one of them is a configuration error.
 * When neither is given, the named variable is read from `globalThis.process?.env` at call time, once, and parsed with {@link fromConnectionString}; the result is merged over `options`.
 * No other variable, file or default identity is consulted, and nothing is logged. Only the ClientSecret connection string is read this way.
 *
 * @example
 * ```ts
 * const options = resolveServerConnection(undefined, 'DATAVERSE_CONNECTION'); // { url, auth } from the variable
 * ```
 * @param options - Client options, or `undefined`. May contain `url` and `auth` together, or neither.
 * @param variable - The environment variable that holds the connection string, a portable name such as `DATAVERSE_CONNECTION`.
 * @returns The options with `url` and `auth` present.
 * @throws `DataverseError` of kind `configuration` with code `CONFIG_INVALID` (outcome `not-submitted`) when the variable name is invalid, only one of `url` and `auth` is given, the variable is not set, or its value is not a valid connection string. Messages name the variable and never a value.
 */
export function resolveServerConnection<const Options extends { readonly url?: string | undefined; readonly auth?: AuthProvider | undefined } | undefined>(options: Options, variable: string): Omit<NonNullable<Options>, 'url' | 'auth'> & { readonly url: string; readonly auth: AuthProvider } {
  const configError = (message: string) => new WeaveError(message, { kind: 'configuration', code: 'CONFIG_INVALID', outcome: 'not-submitted' });
  if (typeof variable !== 'string' || !CONNECTION_VARIABLE.test(variable)) throw configError('The connection variable name is invalid. Pass the name of an environment variable such as DATAVERSE_CONNECTION.');
  const given = options as { readonly url?: unknown; readonly auth?: unknown } | undefined;
  const hasUrl = given?.url !== undefined;
  const hasAuth = given?.auth !== undefined;
  if (hasUrl && hasAuth) return options as Omit<NonNullable<Options>, 'url' | 'auth'> & { readonly url: string; readonly auth: AuthProvider };
  if (hasUrl || hasAuth) throw configError('url and auth must be given together. Pass both, or neither to read the connection from the environment.');
  const environment = (globalThis as { readonly process?: { readonly env?: Readonly<Record<string, string | undefined>> } }).process?.env;
  const value = environment?.[variable];
  if (typeof value !== 'string' || value === '') throw configError(`${variable} is not set. Set it to a connection string, or pass url and auth explicitly.`);
  let connection: { readonly url: string; readonly auth: BearerAuthProvider };
  try { connection = fromConnectionString(value); }
  catch (error) { throw configError(`${variable} does not hold a valid connection string. ${(error as Error).message}`); }
  return { ...options, url: connection.url, auth: connection.auth } as Omit<NonNullable<Options>, 'url' | 'auth'> & { readonly url: string; readonly auth: AuthProvider };
}

interface ValidatedConfig {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly authorityHost: string;
  readonly scope?: string;
  readonly timeoutMs: number;
  readonly refreshBeforeExpiryMs: number;
  readonly fetch: typeof globalThis.fetch;
}

function validateOptions(options: ClientCredentialsAuthOptions): ValidatedConfig {
  if (!options || typeof options !== 'object') throw authConfigError();
  const allowed = new Set(['tenantId', 'clientId', 'clientSecret', 'authorityHost', 'scope', 'timeoutMs', 'refreshBeforeExpiryMs', 'fetch']);
  if (Reflect.ownKeys(options).some((key) => typeof key !== 'string' || !allowed.has(key))) throw authConfigError();
  const { tenantId, clientId, clientSecret } = options;
  if (!validTenant(tenantId) || typeof clientId !== 'string' || !GUID.test(clientId) || !validSecret(clientSecret)) throw authConfigError();
  const authorityHost = options.authorityHost === undefined ? 'https://login.microsoftonline.com' : trustedAuthority(options.authorityHost);
  if (!authorityHost) throw authConfigError();
  if (options.scope !== undefined && !isResourceScope(options.scope)) throw authConfigError();
  const timeoutMs = options.timeoutMs ?? 10_000;
  const refreshBeforeExpiryMs = options.refreshBeforeExpiryMs ?? 60_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw authConfigError();
  if (!Number.isSafeInteger(refreshBeforeExpiryMs) || refreshBeforeExpiryMs < 0 || refreshBeforeExpiryMs > 300_000) throw authConfigError();
  const fetcher = options.fetch ?? globalThis.fetch;
  if (typeof fetcher !== 'function') throw authConfigError();
  return Object.freeze({ tenantId, clientId: clientId.toLowerCase(), clientSecret, authorityHost, ...(options.scope ? { scope: options.scope } : {}), timeoutMs, refreshBeforeExpiryMs, fetch: fetcher });
}

function validTenant(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 253 || /[\s/?#%\\]/.test(value)) return false;
  if (GUID.test(value)) return true;
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(value) && !/^(common|organizations|consumers)$/i.test(value);
}

function validSecret(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && new TextEncoder().encode(value).byteLength <= 16 * 1024 && !/[\0\r\n]/.test(value);
}

function trustedAuthority(value: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/' || parsed.port) return undefined;
    if (parsed.hostname.includes('%') || /[\r\n\0]/.test(value)) return undefined;
    // Empty user information (`https://@host`) parses as no credentials, so any `@` or encoded `@` is rejected.
    if (value.includes('@') || /%40/i.test(value)) return undefined;
    return parsed.origin;
  } catch { return undefined; }
}

function isResourceScope(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048 || /\s/.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash && parsed.pathname === '/.default' && parsed.origin === value.slice(0, -'/.default'.length);
  } catch { return false; }
}

function canonicalOrigin(value: string): string {
  if (typeof value !== 'string') throw new WeaveError('Invalid organization origin.', { kind: 'configuration', code: 'CONFIG_INVALID_URL', outcome: 'not-submitted' });
  try {
    const parsed = new URL(value);
    if (value.includes('@') || /%40/i.test(value)) throw new Error();
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') throw new Error();
    return parsed.origin;
  } catch { throw new WeaveError('Invalid organization origin.', { kind: 'configuration', code: 'CONFIG_INVALID_URL', outcome: 'not-submitted' }); }
}

function tokenKey(config: ValidatedConfig, origin: string): string {
  return `${origin}\u0000${config.scope ?? `${origin}/.default`}`;
}

async function getCachedToken(provider: ProviderState, context: TokenRequestContext, diagnostics?: AuthDiagnosticSink): Promise<string> {
  const { config, cache, flights, cooldowns } = provider;
  if (context.signal?.aborted) throw abortedError();
  const origin = canonicalOrigin(context.origin);
  const key = tokenKey(config, origin);
  purgeExpiredTokens(cache);
  const current = cache.get(key);
  if (current && current.refreshAt > performance.now()) {
    cache.delete(key);
    cache.set(key, current);
    reportAuthDiagnostic(diagnostics, { type: 'auth', phase: 'cache-hit' });
    return current.token;
  }
  cache.delete(key);
  reportAuthDiagnostic(diagnostics, { type: 'auth', phase: 'cache-miss' });
  const notBefore = cooldowns.get(key) ?? 0;
  if (notBefore <= Date.now()) cooldowns.delete(key);
  if (notBefore > Date.now()) throw throttledError(notBefore - Date.now());
  let flight = flights.get(key);
  if (!flight) {
    flight = acquireToken(provider, origin, key, diagnostics);
    flights.set(key, flight);
    void flight.then(() => { if (flights.get(key) === flight) flights.delete(key); }, () => { if (flights.get(key) === flight) flights.delete(key); });
  }
  return (await waitForCaller(flight, context.signal)).token;
}

function purgeExpiredTokens(cache: Map<string, CachedToken>): void {
  const now = performance.now();
  for (const [key, token] of cache) if (token.refreshAt <= now) cache.delete(key);
}

async function acquireToken(provider: ProviderState, origin: string, key: string, diagnostics?: AuthDiagnosticSink): Promise<CachedToken> {
  const { config, cache, cooldowns } = provider;
  const controller = new AbortController();
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let status: number | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(authError('AUTH_TOKEN_TIMEOUT', 'Token acquisition timed out.', 'not-submitted'));
    }, config.timeoutMs);
  });
  reportAuthDiagnostic(diagnostics, { type: 'auth', phase: 'acquisition-start' });
  try {
    const token = await Promise.race([requestToken({ provider, origin, key, started, signal: controller.signal, onResponseStatus: (responseStatus) => { status = responseStatus; } }), timeout]);
    reportAuthDiagnostic(diagnostics, { type: 'auth', phase: 'acquisition-end', durationMs: safeDuration(started), ...(status === undefined ? {} : { status }) });
    cache.set(key, token);
    if (cache.size > cacheCapacity) cache.delete(cache.keys().next().value as string);
    return token;
  } catch (error) {
    reportAuthDiagnostic(diagnostics, { type: 'auth', phase: 'acquisition-end', durationMs: safeDuration(started), ...(status === undefined ? {} : { status }), ...(error instanceof WeaveError ? { errorCode: error.details.code } : {}) });
    throw error;
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

async function requestToken(request: TokenRequest): Promise<CachedToken> {
  const { provider, origin, key, started, signal, onResponseStatus } = request;
  const { config, cooldowns } = provider;
  const response = await fetchTokenResponse(config, origin, signal);
  onResponseStatus(response.status);
  recordCooldown(response, cooldowns, key);
  const bodyText = await readTokenBody(response, signal);
  let reply: TokenReply;
  try { reply = parseTokenReply(bodyText); }
  catch (error) {
    if (!response.ok) throw normalizeTokenRejection(response, {}, provider, key);
    throw error;
  }
  if (!response.ok) throw normalizeTokenRejection(response, reply, provider, key);
  return validateTokenReply(reply, started, config.refreshBeforeExpiryMs);
}

async function fetchTokenResponse(config: ValidatedConfig, origin: string, signal: AbortSignal): Promise<Response> {
  const endpoint = new URL(`${config.authorityHost}/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`);
  const body = new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, scope: config.scope ?? `${origin}/.default`, grant_type: 'client_credentials' });
  try {
    return await config.fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, redirect: 'error', credentials: 'omit', cache: 'no-store', signal });
  } catch {
    if (signal.aborted) throw authError('AUTH_TOKEN_TIMEOUT', 'Token acquisition timed out.', 'not-submitted');
    throw authError('AUTH_TOKEN_TRANSPORT', 'Token acquisition failed.', 'not-submitted');
  }
}

async function readTokenBody(response: Response, signal: AbortSignal): Promise<string> {
  const advertised = Number(response.headers.get('content-length'));
  if (Number.isFinite(advertised) && advertised > TOKEN_LIMIT) {
    // Releasing the unread body is best effort: a failed cancel must not replace the limit error below.
    try { await response.body?.cancel(); } catch { /* ignored: the limit error is the caller-visible result */ }
    throw authError('AUTH_TOKEN_RESPONSE_LIMIT', 'Token response exceeded the configured limit.', 'not-submitted');
  }
  try { return await readBoundedText(response, TOKEN_LIMIT); }
  catch (error) {
    if (signal.aborted) throw authError('AUTH_TOKEN_TIMEOUT', 'Token acquisition timed out.', 'not-submitted');
    if (error instanceof RangeError) throw authError('AUTH_TOKEN_RESPONSE_LIMIT', 'Token response exceeded the configured limit.', 'not-submitted');
    throw authError('AUTH_TOKEN_RESPONSE_INVALID', 'Token response was not valid UTF-8.', 'not-submitted');
  }
}

function parseTokenReply(source: string): TokenReply {
  let parsed: unknown;
  try { parsed = parseExactJson(source, { maxSourceBytes: TOKEN_LIMIT, maxDepth: 16, maxNumericTokenLength: 32, maxExponent: 0 }); }
  catch { throw authError('AUTH_TOKEN_RESPONSE_INVALID', 'Token response was invalid.', 'not-submitted'); }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw authError('AUTH_TOKEN_RESPONSE_INVALID', 'Token response was invalid.', 'not-submitted');
  const fields = parsed as Record<string, unknown>;
  const expiry = fields.expires_in;
  if (expiry !== undefined) {
    try { fields.expires_in = Number(exactNumberText(expiry)); }
    catch { fields.expires_in = Number.NaN; }
  }
  if (Array.isArray(fields.error_codes)) fields.error_codes = fields.error_codes.map((entry) => {
    try { return Number(exactNumberText(entry)); } catch { return Number.NaN; }
  });
  return fields as unknown as TokenReply;
}

function validateTokenReply(reply: TokenReply, started: number, refreshMargin: number): CachedToken {
  const token = reply.access_token;
  const seconds = reply.expires_in;
  if (typeof token !== 'string' || token.length === 0 || new TextEncoder().encode(token).byteLength > ACCESS_TOKEN_LIMIT || !isSafeBearerToken(token)) throw authError('AUTH_TOKEN_RESPONSE_INVALID', 'Token response contained an invalid access token.', 'not-submitted');
  if (typeof reply.token_type !== 'string' || reply.token_type.toLowerCase() !== 'bearer') throw authError('AUTH_TOKEN_RESPONSE_INVALID', 'Token response did not contain a Bearer token.', 'not-submitted');
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds * 1000 > Number.MAX_SAFE_INTEGER) throw authError('AUTH_TOKEN_RESPONSE_INVALID', 'Token response contained an invalid expiry.', 'not-submitted');
  const lifetime = seconds * 1000;
  const margin = Math.min(refreshMargin, Math.floor(lifetime / 2));
  const expiresAt = started + lifetime;
  if (!Number.isFinite(expiresAt) || !Number.isSafeInteger(Math.floor(expiresAt)) || expiresAt - performance.now() <= margin) throw authError('AUTH_TOKEN_RESPONSE_INVALID', 'Token response returned an unusable token lifetime.', 'not-submitted');
  return Object.freeze({ token, expiresAt, refreshAt: expiresAt - margin });
}

function normalizeTokenRejection(response: Response, reply: Partial<TokenReply>, provider: ProviderState, key: string): DataverseError {
  const { cooldowns } = provider;
  const retryAfterMs = retryDelay(response.headers.get('retry-after'));
  recordCooldown(response, cooldowns, key);
  const allowedError = ['invalid_client', 'invalid_grant', 'invalid_request', 'invalid_scope', 'unauthorized_client', 'temporarily_unavailable', 'server_error'].includes(reply.error ?? '') ? reply.error : undefined;
  const numbers = Array.isArray(reply.error_codes) ? reply.error_codes.filter((item): item is number => Number.isSafeInteger(item) && item >= 0).slice(0, 8) : [];
  const code = tokenRejectionCode(response.status, allowedError, numbers, retryAfterMs);
  return authError(code, code === 'AUTH_TOKEN_THROTTLED' ? 'Token service is temporarily throttling requests.' : code === 'AUTH_CONFIG_INVALID' ? 'Token service rejected the requested scope.' : 'Token service rejected the credentials or request.', 'not-submitted', { ...(retryAfterMs === undefined ? {} : { retryAfterMs }), ...(allowedError ? { authErrorCode: allowedError } : {}), ...(numbers.length ? { authErrorNumbers: numbers } : {}), status: response.status });
}

/**
 * The frozen taxonomy (planning/39): 429 is throttling, 503 only with a valid Retry-After (otherwise a plain rejection, no guessed cooldown); `invalid_scope` is a configuration problem;
 * `invalid_client`, `invalid_grant` and `unauthorized_client` are credential rejections; Microsoft Entra codes that say the tenant or cloud was not found (AADSTS90002, AADSTS90038) are
 * authority rejections; everything else, including generic server errors, is a plain rejection.
 */
const AUTHORITY_NUMBERS = [90002, 90038];
function tokenRejectionCode(status: number, error: string | undefined, numbers: readonly number[], retryAfterMs: number | undefined): string {
  if (status === 429 || (status === 503 && retryAfterMs !== undefined)) return 'AUTH_TOKEN_THROTTLED';
  if (numbers.some((number) => AUTHORITY_NUMBERS.includes(number))) return 'AUTH_AUTHORITY_REJECTED';
  if (error === 'invalid_scope') return 'AUTH_CONFIG_INVALID';
  return error === 'invalid_client' || error === 'invalid_grant' || error === 'unauthorized_client' ? 'AUTH_CREDENTIALS_REJECTED' : 'AUTH_TOKEN_REJECTED';
}

function recordCooldown(response: Response, cooldowns: Map<string, number>, key: string): void {
  if (response.status !== 429 && response.status !== 503) return;
  const delay = retryDelay(response.headers.get('retry-after'));
  if (delay === undefined) return;
  cooldowns.set(key, Date.now() + delay);
  if (cooldowns.size > cacheCapacity) cooldowns.delete(cooldowns.keys().next().value as string);
}

function retryDelay(value: string | null): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) { const milliseconds = Number(value) * 1000; return Number.isSafeInteger(milliseconds) ? milliseconds : undefined; }
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

function waitForCaller(flight: Promise<CachedToken>, signal?: AbortSignal): Promise<CachedToken> {
  if (!signal) return flight;
  if (signal.aborted) return Promise.reject(abortedError());
  return new Promise((resolve, reject) => {
    const onAbort = () => { cleanup(); reject(abortedError()); };
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
    void flight.then((token) => { cleanup(); resolve(token); }, (error: unknown) => { cleanup(); reject(error); });
  });
}

function invalidateToken(provider: ProviderState, context: { readonly origin: string; readonly rejectedToken: string }): undefined {
  const key = tokenKey(provider.config, canonicalOrigin(context.origin));
  if (provider.cache.get(key)?.token === context.rejectedToken) provider.cache.delete(key);
  return undefined;
}

function isSafeBearerToken(token: string): boolean { return token.length <= ACCESS_TOKEN_LIMIT && SAFE_TOKEN.test(token); }
function safeDuration(started: number): number {
  const elapsed = performance.now() - started;
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
}
function reportAuthDiagnostic(sink: AuthDiagnosticSink | undefined, event: Parameters<AuthDiagnosticSink>[0]): void {
  try { sink?.(event); } catch { /* Diagnostics must not affect authentication. */ }
}
function authConfigError(): WeaveError { return authError('AUTH_CONFIG_INVALID', 'Client credentials configuration is invalid.', 'not-submitted'); }
function abortedError(): WeaveError { return new WeaveError('Request was aborted.', { kind: 'cancelled', code: 'REQUEST_ABORTED', outcome: 'not-submitted' }); }
function throttledError(retryAfterMs: number): WeaveError { return authError('AUTH_TOKEN_THROTTLED', 'Token service is temporarily throttling requests.', 'not-submitted', { retryAfterMs }); }
function authError(code: string, message: string, outcome: 'not-submitted' | 'unknown', extra: Record<string, unknown> = {}): WeaveError {
  return new WeaveError(message, { kind: 'auth', code, outcome, ...extra } as ConstructorParameters<typeof WeaveError>[1]);
}
