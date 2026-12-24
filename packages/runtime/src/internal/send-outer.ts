import { loadEngine } from './lazy.js';
/**
 * The one outer `$batch` request of a multipart batch: authentication, the SDK-owned content negotiation and continue-on-error
 * preference only. It never carries a caller or duplicate-detection header (those belong to each embedded request, planning/39).
 * An envelope answer is returned unjudged: the batch engine decides, per operation, what the response proves.
 */
import type { RawRequest } from '../client-core.js';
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
  const scanner = state.auth.kind === 'bearer' ? await loadEngine(() => import('./batch-sensitive.js'), request.feature) : undefined;
  let sensitiveSpans: import('./batch-sensitive.js').SensitiveSpan[] | undefined;
  let requestId: string | undefined;
  const raw = await runRequest(effective, input, webApiUrl(state.origin, 'v9.2', '$batch'), request.continueOnError ? { Prefer: 'odata.continue-on-error' } : {}, {
    intent: request.intent,
    profile: 'batch',
    feature: request.feature,
    decode: (response, token) => {
      requestId = diagnosticCorrelation(response.headers.req_id, 'requestId', token).requestId ?? diagnosticCorrelation(response.headers['x-ms-service-request-id'], 'serviceRequestId', token).serviceRequestId;
      if (isEnvelope(response)) {
        if (token && scanner) sensitiveSpans = [...scanner.findSensitiveSpans(response.bodyText, token)];
        return Object.freeze({ status: response.status, headers: response.headers, text: response.bodyText, body: undefined });
      }
      return decodeOrThrow(effective, response, { feature: request.feature }, token);
    },
  });
  return Object.freeze({ status: raw.status, headers: raw.headers, text: raw.text, ...(sensitiveSpans?.length ? { sensitiveSpans } : {}), ...(requestId === undefined ? {} : { requestId }) });
}
