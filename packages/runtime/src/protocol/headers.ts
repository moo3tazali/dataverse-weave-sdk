import { DataverseError } from '../index.js';

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const PROTECTED = new Set([
  'authorization', 'cookie', 'host', 'content-length', 'transfer-encoding',
  'callerobjectid', 'mscrmcallerid', 'mscrm.suppressduplicatedetection',
  'if-match', 'if-none-match', 'prefer', 'content-type', 'accept', 'odata-version', 'odata-maxversion',
  // Hop-by-hop, proxy-credential and method-override headers change request semantics outside the typed contract.
  'proxy-authorization', 'connection', 'te', 'upgrade', 'content-encoding', 'x-http-method', 'x-http-method-override',
]);

export function userHeaders(source: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const headers: Record<string, string> = Object.create(null) as Record<string, string>;
  if (!source) return headers;
  for (const [name, value] of Object.entries(source)) {
    validateHeader(name, value);
    if (PROTECTED.has(name.toLowerCase())) throw protectedHeaderError();
    headers[name] = value;
  }
  return headers;
}

export function validateHeader(name: string, value: string): void {
  if (!HEADER_NAME.test(name) || /[\r\n\0]/.test(name) || typeof value !== 'string' || /[\r\n\0]/.test(value)) {
    throw new DataverseError('Request header is invalid.', { kind: 'configuration', code: 'HEADER_INVALID', outcome: 'not-submitted' });
  }
}

export function protectedHeaderError(): DataverseError {
  return new DataverseError('A request header is owned by the SDK and cannot be overridden.', { kind: 'configuration', code: 'HEADER_PROTECTED', outcome: 'not-submitted' });
}
