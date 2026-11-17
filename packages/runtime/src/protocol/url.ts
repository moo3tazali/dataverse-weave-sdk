import { DataverseError } from '../index.js';

const VERSION = /^v\d+\.\d+$/;
const ENCODED_SEPARATOR = /%(?:2f|5c|2e)/i;

export function organizationOrigin(input: string, allowLoopbackHttp = false): string {
  try {
    if (typeof input !== 'string' || /@|%(?:40|2f|5c|2e)/i.test(input)) throw new Error();
    const url = new URL(input);
    if ((url.protocol !== 'https:' && !(allowLoopbackHttp && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.protocol === 'http:')) || url.search || url.hash || url.pathname !== '/') throw new Error();
    return url.origin;
  } catch {
    throw invalidOrganizationOrigin();
  }
}

function invalidOrganizationOrigin(): DataverseError {
  return new DataverseError('A valid organization origin is required.', { kind: 'configuration', code: 'CONFIG_INVALID_URL', outcome: 'not-submitted' });
}

export function webApiUrl(origin: string, apiVersion: string, path: string, query?: URLSearchParams | string): URL {
  if (!VERSION.test(apiVersion) || typeof path !== 'string' || path.length === 0 || path.startsWith('/') || path.startsWith('\\') || /[?#\\\0]/.test(path)) throw invalidRequestUrl();
  if (path.split('/').some(isUnsafePathPart)) throw invalidRequestUrl();
  const url = new URL(`/api/data/${apiVersion}/${path}`, origin);
  if (url.origin !== origin) throw invalidRequestUrl();
  if (query) url.search = encodedQuery(query);
  return url;
}

/**
 * Web API URL for a caller-supplied raw path. On top of {@link webApiUrl} it rejects an absolute-URL-looking path (`https://other.test/x`) and empty path
 * segments (`a//b`, a trailing slash): neither can change the origin, but both are ambiguous to proxies and servers and are never a valid Web API path.
 */
export function rawWebApiUrl(origin: string, apiVersion: string, path: string, query?: URLSearchParams | string): URL {
  if (typeof path === 'string' && (/^[a-z][a-z\d+.-]*:/i.test(path.split('/')[0] ?? '') && path.includes('//') || path.split('/').some((part) => part === ''))) throw invalidRequestUrl();
  return webApiUrl(origin, apiVersion, path, query);
}

/** Callers pass either URLSearchParams (raw escape hatch) or an SDK-built, already percent-encoded query string. */
function encodedQuery(query: URLSearchParams | string): string {
  if (typeof query !== 'string') return query.toString();
  if (/[#\s\0\\]/.test(query)) throw invalidRequestUrl();
  return query;
}

const SEARCH_ROOT = '/api/search/v2.0/';
const SEARCH_ENDPOINTS = new Set(['query', 'suggest', 'autocomplete', 'status', 'statistics']);

/** Separately allowlisted Dataverse Search service root on the validated organization origin; it never widens raw Web API paths. */
export function searchServiceUrl(origin: string, endpoint: string): URL {
  if (!SEARCH_ENDPOINTS.has(endpoint)) throw invalidRequestUrl();
  const url = new URL(`${SEARCH_ROOT}${endpoint}`, origin);
  if (url.origin !== origin || !url.pathname.startsWith(SEARCH_ROOT)) throw invalidRequestUrl();
  return url;
}

function isUnsafePathPart(part: string): boolean {
  let decoded = part;
  for (let depth = 0; depth < 3; depth += 1) {
    if (decoded === '.' || decoded === '..' || /[/\\\0?#]/.test(decoded)) return true;
    if (!decoded.includes('%')) return false;
    try { decoded = decodeURIComponent(decoded); }
    catch { return true; }
  }
  return decoded.includes('%') || ENCODED_SEPARATOR.test(part);
}

export function validateFinalUrl(expectedOrigin: string, finalUrl: string): void {
  let actual: URL;
  try { actual = new URL(finalUrl); }
  catch { throw invalidRequestUrl(); }
  if (actual.origin !== expectedOrigin || actual.username || actual.password || actual.hash) throw invalidRequestUrl();
}

function invalidRequestUrl(): DataverseError {
  return new DataverseError('Request URL is invalid or outside the configured organization.', { kind: 'configuration', code: 'CONFIG_INVALID_URL', outcome: 'not-submitted' });
}
