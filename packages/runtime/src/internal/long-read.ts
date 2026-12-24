/**
 * Runs one oversized ordinary GET as a read-only batch (planning/08, ADR-0014). Nothing here knows MIME: the explicitly configured
 * executor encodes the request and extracts the single embedded response, and everything after that is the ordinary read decode, so
 * projection, mapping, ETag, count, paging and errors are those of a direct GET. The outer request is a safe-read POST, so the
 * ordinary read retry policy applies around it exactly as it does around a direct read; it carries no caller header.
 */
import type { RawRequest, RawResponse } from '../client-core.js';
import { decodeOrThrow, runRequest, type AttemptOptions, type ClientState } from './request.js';
import { callerHeaders } from '../protocol/caller.js';
import { webApiUrl } from '../protocol/url.js';
import type { HttpResponse } from '../transport.js';
import { isEnvelope } from './send-outer.js';
import { MimeText } from './json-body.js';
import type { LongQueryCapability } from './long-query.js';
import type { ReadRequest } from './read-context.js';

export function runLongRead(state: ClientState, capability: LongQueryCapability, request: ReadRequest, input: RawRequest, attempt: AttemptOptions): Promise<RawResponse> {
  const encoded = capability.encode({ url: request.url.href, headers: request.headers ?? {}, callerHeaders: callerHeaders(state.caller, 'web-api') });
  const outer: RawRequest = { method: 'POST', path: '', body: new MimeText(encoded.text, encoded.boundary), ...(input.signal ? { signal: input.signal } : {}) };
  return runRequest(state, outer, webApiUrl(state.origin, 'v9.2', '$batch'), {}, {
    intent: 'read',
    profile: 'batch',
    feature: attempt.feature ?? 'odata',
    decode: (response: HttpResponse, token) => {
      const inner = isEnvelope(response) ? { ...capability.decode(response, { maxResponseBytes: state.maxResponseBytes }), finalUrl: response.finalUrl } : response;
      const headers = { ...inner.headers };
      if (token) for (const name of ['req_id', 'x-ms-service-request-id']) if (headers[name]?.includes(token)) delete headers[name];
      return decodeOrThrow(state, { ...inner, headers }, attempt, token);
    },
  });
}
