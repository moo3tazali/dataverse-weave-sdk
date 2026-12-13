/**
 * Failure interpretation of one HTTP attempt: how a transport failure, a response head, an error status and a rejected token become the SDK's stable errors. It runs only after something
 * has gone wrong, so it is a lazily loaded module: the request primitives import it dynamically and the success path (and the root bundle) never carries it.
 */
import {
  DataverseError,
  isDataverseError,
  type AuthProvider,
  type ErrorFeature,
  type SafeErrorDetails,
  type TokenInvalidationContext,
  type TransportFailure,
} from '../index.js';
import type { HttpResponse } from '../transport.js';
import type { ServerErrorDetails } from '../server-error.js';
import { attachServerError, hasServerCode, markSensitiveCode } from './server-evidence.js';
import { attachTransportErrorCause, copyTransportErrorCause } from './transport-cause.js';
import { validateFinalUrl } from '../protocol/url.js';
import { abortedError, type RequestLifetime, type SendRequest } from './request.js';

const isDataverseFailure = (value: unknown): value is DataverseError => isDataverseError(value);

export function normalizeSendFailure(error: unknown, context: SendRequest, lifetime: RequestLifetime, token?: string): unknown {
  // A response head that arrived is evidence of what the server did, even if the caller then aborted or the deadline passed while the body was being read.
  if (context.state.isTransportFailure(error) && error.responseHead) return normalizeTransportFailure(error, context.state.origin, context.profile === 'batch', token);
  if (context.input.signal?.aborted) return abortedError(lifetime.dispatchStarted ? 'unknown' : 'not-submitted');
  if (lifetime.controller.signal.aborted) return new DataverseError('Request timed out.', { kind: 'transport', code: 'REQUEST_TIMEOUT', outcome: lifetime.dispatchStarted ? 'unknown' : 'not-submitted' });
  if (isDataverseFailure(error)) return error;
  if (context.state.isTransportFailure(error)) return normalizeTransportFailure(error, context.state.origin, false, token);
  // A failure before dispatch started (for example a throwing token provider) sent nothing, so claiming an unknown outcome would only mislead reconciliation.
  const result = new DataverseError('Request transport failed.', { kind: 'transport', code: 'TRANSPORT_FAILURE', outcome: lifetime.dispatchStarted ? 'unknown' : 'not-submitted' });
  return lifetime.dispatchStarted ? attachTransportErrorCause(result, error) : result;
}

/** `batch`: the head belongs to the outer envelope, whose status is never proof of an embedded operation, so a 2xx head with a lost body is `unknown`, not `succeeded`. */
export function normalizeTransportFailure(failure: TransportFailure, origin: string, batch = false, token?: string): DataverseError {
  const head = failure.responseHead;
  if (!head) return copyTransportErrorCause(new DataverseError('Request transport failed.', { kind: 'transport', code: 'TRANSPORT_FAILURE', outcome: failure.phase === 'before-send' ? 'not-submitted' : failure.outcome }), failure);
  try { validateFinalUrl(origin, head.finalUrl); }
  catch { return copyTransportErrorCause(new DataverseError('Transport response left the configured organization.', { kind: 'transport', code: 'TRANSPORT_REDIRECT_REJECTED', outcome: 'unknown' }), failure); }
  const response: HttpResponse = { status: head.status, headers: head.headers, bodyText: '', finalUrl: head.finalUrl };
  if (head.status < 200 || head.status >= 300) return copyTransportErrorCause(httpError(response, undefined, undefined, true, token), failure);
  const code = 'code' in failure && failure.code === 'RESPONSE_LIMIT_EXCEEDED' ? 'RESPONSE_LIMIT_EXCEEDED' : 'TRANSPORT_FAILURE';
  return copyTransportErrorCause(new DataverseError('The response body could not be read after a successful response.', { kind: 'transport', code, outcome: batch ? 'unknown' : 'succeeded', status: head.status }), failure);
}

export function httpError(response: HttpResponse, body: unknown, feature?: ErrorFeature, evidenceComplete = true, token?: string, sensitive?: { readonly code: boolean; readonly message: boolean; readonly subErrorCode: boolean }): DataverseError {
  const record = typeof body === 'object' && body !== null ? body as Record<string, unknown> : undefined;
  const nested = typeof record?.error === 'object' && record.error !== null ? record.error as Record<string, unknown> : undefined;
  const extractedCode = safeOdataCode(nested?.code ?? record?.['odata.error']);
  const codeIsSensitive = sensitive?.code || Boolean(token && extractedCode?.includes(token));
  const code = codeIsSensitive ? undefined : extractedCode;
  const ids: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const name of ['req_id', 'x-ms-service-request-id']) {
    const value = response.headers[name];
    if (value && !(token && value.includes(token)) && /^[0-9a-f-]{16,64}$/i.test(value)) ids[name] = value;
  }
  const retryAfter = response.headers['retry-after'];
  const retryAfterMs = token && retryAfter?.includes(token) ? undefined : retryDelay(retryAfter);
  const details: SafeErrorDetails = { ...(feature ? { feature } : {}), kind: response.status === 412 ? 'concurrency' : response.status === 429 ? 'throttled' : 'http', code: response.status === 412 ? 'PRECONDITION_FAILED' : response.status === 429 ? 'RATE_LIMITED' : 'HTTP_REJECTED', status: response.status, outcome: 'failed', ...(code ? { odataCode: code } : {}), ...(Object.keys(ids).length ? { requestIds: ids } : {}), ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
  const error = new DataverseError('Dataverse rejected the request.', details);
  if (codeIsSensitive) markSensitiveCode(error, extractedCode);
  return attachServerError(error, evidenceComplete ? serverEvidence(nested, token, sensitive) : undefined);
}

function serverEvidence(nested: Record<string, unknown> | undefined, token?: string, sensitive?: { readonly code: boolean; readonly message: boolean; readonly subErrorCode: boolean }): ServerErrorDetails | undefined {
  if (!nested) return undefined;
  const safeCode = safeOdataCode(nested.code);
  const code = safeCode && !sensitive?.code && !(token && safeCode.includes(token)) ? safeCode : undefined;
  const message = typeof nested.message === 'string' && nested.message.length <= 4096 && !sensitive?.message && !(token && nested.message.includes(token)) && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(nested.message) ? nested.message : undefined;
  const rawSubError = nested['@Microsoft.PowerApps.CDS.ErrorDetails.SubErrorCode'];
  const parsed = typeof rawSubError === 'string' && !sensitive?.subErrorCode && !(token && rawSubError.includes(token)) && /^-?\d{1,10}$/.test(rawSubError) ? Number(rawSubError) : NaN;
  const subErrorCode = Number.isInteger(parsed) && parsed >= -2147483648 && parsed <= 2147483647 ? parsed : undefined;
  if (code === undefined && message === undefined && subErrorCode === undefined) return undefined;
  return Object.freeze({ ...(code === undefined ? {} : { code }), ...(message === undefined ? {} : { message }), ...(subErrorCode === undefined ? {} : { subErrorCode }) });
}

export function isMissingRecord(error: unknown, keyed: boolean): boolean {
  return isDataverseError(error) && error.details.status === 404 && (hasServerCode(error, '0x80040217') || (keyed && hasServerCode(error, '0x80060891')));
}

function safeOdataCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return /^[A-Za-z0-9_.-]{1,128}$/.test(value) ? value : undefined;
}

export function invalidateRejectedToken(auth: Extract<AuthProvider, { kind: 'bearer' }>, origin: string, rejectedToken: string): void {
  const invalidate = auth.invalidate;
  if (!invalidate) return;
  try {
    const result = invalidate({ origin, rejectedToken, reason: 'unauthorized' } satisfies TokenInvalidationContext);
    if (result && typeof (result as unknown as { then?: unknown }).then === 'function') void Promise.resolve(result).catch(() => undefined);
  } catch { /* The authoritative HTTP response remains the caller-visible evidence. */ }
}

function retryDelay(value: string | undefined): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) { const delay = Number(value) * 1000; return Number.isSafeInteger(delay) ? delay : undefined; }
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}
