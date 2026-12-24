import { copyServerError } from './server-evidence.js';
/**
 * `client.raw.request`: the explicit escape hatch for validated relative Web API requests. It is its own chunk (loaded on first call) so
 * ordinary applications do not carry its validation in the startup graph; every request still runs the one `runRequest` pipeline.
 */
import { DataverseError, isDataverseError } from '../base.js';
import type { RawRequest, RawResponse } from '../client-core.js';
import { abortedError, configurationError, runRequest, type ClientState } from './request.js';
import { deliverDiagnostic } from './diagnostics.js';
import { protectedHeaderError, userHeaders, validateHeader } from '../protocol/headers.js';
import { invalidRequestUrl, webApiUrl } from '../protocol/url.js';
import { uncertainStatus } from '../write/execute.js';

interface PreparedRawRequest { readonly url: URL; readonly headers: Readonly<Record<string, string>> }

export async function executeRaw<Decoded = unknown>(state: ClientState, input: RawRequest<Decoded>): Promise<RawResponse<Decoded>> {
  let prepared: PreparedRawRequest;
  try { prepared = prepareRawRequest(state, input); }
  catch (error) {
    if (isDataverseError(error)) deliverDiagnostic(state.diagnostics, { type: 'validation', errorKind: error.details.kind, errorCode: error.details.code });
    throw error;
  }
  try { return await runRequest(state, input, prepared.url, prepared.headers, { intent: 'unknown', profile: 'raw' }); }
  catch (error) { throw uncertainRawOutcome(input.method, error); }
}

/** A non-read raw request answered 408, 502 or 504 may have been committed, so its outcome is `unknown`, the same rule typed writes apply (see write/execute.ts). */
function uncertainRawOutcome(method: RawRequest['method'], error: unknown): unknown {
  if (method === 'GET' || method === 'HEAD' || !isDataverseError(error) || error.details.outcome !== 'failed' || !uncertainStatus(error.details.status)) return error;
  return copyServerError(new DataverseError(error.message, { ...error.details, outcome: 'unknown' }), error);
}

/**
 * Web API URL for a caller-supplied raw path. On top of {@link webApiUrl} it rejects an absolute-URL-looking path (`https://other.test/x`) and empty path
 * segments (`a//b`, a trailing slash): neither can change the origin, but both are ambiguous to proxies and servers and are never a valid Web API path.
 */
export function rawWebApiUrl(origin: string, apiVersion: string, path: string, query?: URLSearchParams | string): URL {
  if (typeof path === 'string' && (/^[a-z][a-z\d+.-]*:/i.test(path.split('/')[0] ?? '') && path.includes('//') || path.split('/').some((part) => part === ''))) throw invalidRequestUrl();
  return webApiUrl(origin, apiVersion, path, query);
}

function prepareRawRequest(state: ClientState, input: RawRequest): PreparedRawRequest {
  const url = buildRawUrl(state, input);
  if (input.signal?.aborted) throw abortedError();
  const headers = userHeaders(input.headers);
  if (input.ifMatch && Object.keys(headers).some((name) => name.toLowerCase() === 'if-match')) throw protectedHeaderError();
  if (input.ifNoneMatch && Object.keys(headers).some((name) => name.toLowerCase() === 'if-none-match')) throw protectedHeaderError();
  if (input.ifMatch !== undefined) validateConditionalHeader('If-Match', input.ifMatch);
  if (input.ifNoneMatch !== undefined) validateConditionalHeader('If-None-Match', input.ifNoneMatch);
  rejectRawBatchBypass(url, headers);
  return { url, headers };
}

function validateConditionalHeader(name: string, value: string): void {
  validateHeader(name, value);
  if (value.length === 0) throw new DataverseError('A conditional request value cannot be empty.', { kind: 'configuration', code: 'HEADER_INVALID', outcome: 'not-submitted' });
}

function buildRawUrl(state: ClientState, input: RawRequest): URL {
  if (!input || typeof input !== 'object' || !['GET', 'POST', 'PATCH', 'DELETE', 'PUT', 'HEAD'].includes(input.method)) throw configurationError('CONFIG_INVALID');
  if ((input.method === 'GET' || input.method === 'HEAD') && input.body !== undefined) throw configurationError('RAW_BODY_INVALID');
  const query = serializeRawQuery(input.query);
  const url = rawWebApiUrl(state.origin, 'v9.2', input.path, query);
  if (url.href.length > state.maxUrlChars) throw new DataverseError('Request URL exceeds the configured limit.', { kind: 'configuration', code: 'QUERY_URL_TOO_LONG', outcome: 'not-submitted' });
  return url;
}

function serializeRawQuery(queryValues: RawRequest['query']): URLSearchParams {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(queryValues ?? {})) {
    if (value === undefined || value === null) continue;
    if ((typeof value === 'number' && !Number.isFinite(value)) || !['string', 'number', 'boolean'].includes(typeof value)) throw configurationError('CONFIG_INVALID');
    query.set(key, String(value));
  }
  return query;
}

/** Compares the built URL, so a percent-encoded `%24batch` names the same endpoint as `$batch`. Path validation has already decoded every segment safely. */
function rejectRawBatchBypass(url: URL, headers: Readonly<Record<string, string>>): void {
  const finalSegment = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf('/') + 1));
  if (finalSegment.toLowerCase() === '$batch' || Object.entries(headers).some(([name, value]) => name.toLowerCase() === 'content-type' && value.toLowerCase().startsWith('multipart/mixed'))) {
    throw new DataverseError('Raw requests cannot submit MIME batch payloads.', { kind: 'configuration', code: 'RAW_BATCH_UNSUPPORTED', outcome: 'not-submitted' });
  }
}
