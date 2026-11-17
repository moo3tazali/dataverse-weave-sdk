/**
 * The one outer `$batch` request of a multipart batch: authentication, the SDK-owned content negotiation and continue-on-error
 * preference only. It never carries a caller or duplicate-detection header (those belong to each embedded request, planning/39).
 * An envelope answer is returned unjudged: the batch engine decides, per operation, what the response proves.
 */
import type { RawRequest } from '../client.js';
import { abortedError, decodeOrThrow, diagnosticCorrelation, runRequest, type ClientState } from './request.js';
import { webApiUrl } from '../protocol/url.js';
import { validateExecutionOptions } from '../read/execution.js';
import type { HttpResponse } from '../transport.js';
import type { OuterRequest, OuterResult } from './read-context.js';

export function isEnvelope(response: HttpResponse): boolean {
  return (response.status >= 200 && response.status < 300) || /^multipart\/mixed\s*;/i.test(response.headers['content-type'] ?? '');
}

export async function sendOuter(state: ClientState, request: OuterRequest): Promise<OuterResult> {
  const options = validateExecutionOptions(request.options);
  if (options.signal?.aborted) throw abortedError();
  const effective: ClientState = Object.freeze({ ...state, timeoutMs: options.timeoutMs ?? state.timeoutMs, maxResponseBytes: options.maxResponseBytes ?? state.maxResponseBytes });
  const input: RawRequest = { method: 'POST', path: '', body: request.body, ...(options.signal ? { signal: options.signal } : {}) };
  const raw = await runRequest(effective, input, webApiUrl(state.origin, 'v9.2', '$batch'), request.continueOnError ? { Prefer: 'odata.continue-on-error' } : {}, {
    intent: request.intent,
    profile: 'batch',
    feature: request.feature,
    decode: (response) => isEnvelope(response) ? Object.freeze({ status: response.status, headers: response.headers, text: response.bodyText, body: undefined }) : decodeOrThrow(effective, response, { feature: request.feature }),
  });
  const requestId = diagnosticCorrelation(raw.headers.req_id, 'requestId').requestId ?? diagnosticCorrelation(raw.headers['x-ms-service-request-id'], 'serviceRequestId').serviceRequestId;
  return Object.freeze({ status: raw.status, headers: raw.headers, text: raw.text, ...(requestId === undefined ? {} : { requestId }) });
}
