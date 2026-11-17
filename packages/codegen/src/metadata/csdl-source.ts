/**
 * The one bounded text GET of `$metadata` (CSDL). The runtime `raw` module decodes every successful body as JSON, so it cannot carry an XML
 * document; this read therefore uses the same `HttpTransport` contract (the injected one in tests) and the same bearer provider contract, and
 * adds only the checks a metadata fetch needs: origin-pinned URL, redirect refusal, status gate and a hard byte bound. Nothing is retried,
 * cached or logged, and no body or header is ever echoed in an error.
 */
import type { BearerAuthProvider, HttpTransport } from 'dataverse-weave';
import { fail } from '../errors.js';
import { XML_LIMITS } from '../csdl/xml.js';

const TIMEOUT_MS = 120_000;
const TOKEN = /^[\x21-\x7e]{1,65536}$/;

export const CSDL_PATH = '$metadata';

function failure(reason: string): never {
  throw fail('network', 'CODEGEN_ACQUISITION_FAILED', `CSDL retrieval failed (${reason}). Check network access to the organization URL and retry.`);
}

async function defaultSend(url: string, headers: Readonly<Record<string, string>>, signal: AbortSignal, maxBytes: number): Promise<{ readonly status: number; readonly finalUrl: string; readonly bodyText: string }> {
  let response: Response;
  try { response = await fetch(url, { method: 'GET', headers, redirect: 'manual', credentials: 'omit', signal }); }
  catch { return failure('transport'); }
  if (response.status >= 300 && response.status < 400) return failure('redirect rejected');
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) try {
    for (;;) {
      const next = await reader.read().catch(() => failure('body read'));
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) { await reader.cancel().catch(() => undefined); return failure('response too large'); }
      chunks.push(next.value);
    }
  } finally { try { reader.releaseLock(); } catch { /* cleanup cannot replace the primary outcome */ } }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let bodyText: string;
  try { bodyText = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return failure('invalid UTF-8'); }
  return { status: response.status, finalUrl: response.url || url, bodyText };
}

/** Fetches the organization's CSDL document as bounded text. The caller parses it with `parseCsdl`; this function never interprets it. */
export async function fetchCsdlText(origin: string, auth: BearerAuthProvider, transport?: HttpTransport): Promise<string> {
  const url = `${origin}/api/data/v9.2/${CSDL_PATH}`;
  return fetchMetadataText(origin, url, auth, transport, XML_LIMITS.maxChars, 'application/xml');
}

/** Private metadata text transport shared with opaque JSON continuations. The caller admits the URL before acquisition; no query is rebuilt. */
export async function fetchMetadataText(origin: string, url: string, auth: BearerAuthProvider, transport: HttpTransport | undefined, maxBytes: number, accept: 'application/json' | 'application/xml'): Promise<string> {
  const controller = new AbortController();
  // JSON metadata retains the runtime client's 30-second default; CSDL keeps its existing long-document profile.
  const timer = setTimeout(() => controller.abort(), accept === 'application/xml' ? TIMEOUT_MS : 30_000);
  const expired = new Promise<never>((_, reject) => { controller.signal.addEventListener('abort', () => reject(fail('network', 'CODEGEN_ACQUISITION_FAILED', 'Metadata retrieval exceeded its deadline.')), { once: true }); });
  try {
    return await Promise.race([expired, (async () => {
      let token: string | null;
      try { token = await auth.getToken({ origin, intent: 'read', signal: controller.signal }); }
      catch { throw fail('auth', 'CODEGEN_AUTH_FAILED', 'Authentication failed for the CSDL request. Check the connection values and the auth provider; no value is shown here.'); }
      if (typeof token !== 'string' || !TOKEN.test(token)) throw fail('auth', 'CODEGEN_AUTH_FAILED', 'The auth provider did not return a usable bearer token. Check the connection values and the auth provider.');
      if (controller.signal.aborted) return failure('deadline');
      const headers = Object.freeze({ Accept: accept, 'OData-Version': '4.0', 'OData-MaxVersion': '4.0', Authorization: `Bearer ${token}` });
      let result: { readonly status: number; readonly finalUrl: string; readonly bodyText: string };
      if (transport) {
        try { result = await transport.send({ method: 'GET', url, headers, signal: controller.signal, intent: 'read', maxResponseBytes: maxBytes }); }
        catch { return failure('transport'); }
      } else result = await defaultSend(url, headers, controller.signal, maxBytes);
      let finalOrigin: string;
      try { finalOrigin = new URL(result.finalUrl).origin; } catch { return failure('response origin'); }
      if (finalOrigin !== origin) return failure('response left the organization');
      if (new URL(result.finalUrl).href !== new URL(url).href) return failure('response target changed');
      if (result.status === 401) try { auth.invalidate?.({ origin, rejectedToken: token, reason: 'unauthorized' }); } catch { /* secondary provider failure never replays the request */ }
      if (result.status !== 200) return failure(`HTTP ${result.status}`);
      if (typeof result.bodyText !== 'string' || result.bodyText.length === 0 || Buffer.byteLength(result.bodyText, 'utf8') > maxBytes) return failure('empty or oversized document');
      return result.bodyText;
    })()]);
  } finally { clearTimeout(timer); }
}
