import type { HttpRequest, HttpResponse, HttpTransport } from './transport.js';

/** One canned response for `createScriptedTransport`. */
export interface ScriptedResponse {
  /** HTTP status code to return, an integer from 100 to 599. */
  readonly status: number;
  /** Response headers; default none. Add `retry-after` or `req_id` to script throttling or correlation ids. */
  readonly headers?: Readonly<Record<string, string>>;
  /** The exact response body text: `JSON.stringify(...)` output, or an empty string for no content. Its UTF-8 size must not exceed the request's `maxResponseBytes`. */
  readonly bodyText: string;
  /** URL reported as the final URL; default the request URL. A URL on another origin scripts a redirect, which the client rejects with `TRANSPORT_REDIRECT_REJECTED`. */
  readonly finalUrl?: string }
/**
 * Creates a transport that replays the responses you list, in order, one per request, so tests run the real client code with no network, credentials or Dataverse environment.
 * It ignores what was requested (method, URL and body are not checked; wrap it in a recorder to assert on requests), simulates no latency and follows no redirects. The list is copied at creation, and each transport has its own position.
 * When the script runs out, `send` rejects with a `RangeError` (`Scripted transport exhausted`), which the client reports as a `transport` error; a response larger than the request's `maxResponseBytes` rejects the same way.
 *
 * @example
 * ```ts
 * const transport = createScriptedTransport([
 *   { status: 200, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify({ accountid: '00000000-0000-0000-0000-000000000001', name: 'Example Account' }) },
 * ]);
 * const client = createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' }, transport, retry: { maxAttempts: 1 } });
 * ```
 * @param responses - The responses to hand out, one for each request the code under test sends.
 * @returns A frozen transport to pass as `transport` when creating a client.
 */
export function createScriptedTransport(responses: readonly ScriptedResponse[]): HttpTransport {
  const script = [...responses];
  let nextResponse = 0;
  return Object.freeze({
    capabilities: Object.freeze({ rawText: true, abort: true, headers: true, redirects: 'reject' as const }),
    async send(request: HttpRequest): Promise<HttpResponse> {
      const response = script[nextResponse++];
      if (!response) throw new RangeError('Scripted transport exhausted');
      if (new TextEncoder().encode(response.bodyText).byteLength > request.maxResponseBytes) throw new RangeError('Response exceeds maxResponseBytes');
      return { status: response.status, headers: response.headers ?? {}, bodyText: response.bodyText, finalUrl: response.finalUrl ?? request.url };
    }
  });
}
