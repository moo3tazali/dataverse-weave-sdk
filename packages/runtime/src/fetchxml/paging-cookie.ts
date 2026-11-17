/**
 * The FetchXML paging cookie (planning/26: "cookie double-decode + XML escape"). The service returns it as an annotation holding a `<cookie>`
 * element whose `pagingcookie` attribute is URL-encoded twice; the next request carries the decoded cookie XML, XML-escaped, in the `paging-cookie`
 * attribute of the fetch root with `page` set to the cookie's `pagenumber`. The cookie is an opaque, bounded, provenance-checked value: it must
 * come from the response of the previous page, name exactly the next page number, decode to a well-formed `<cookie>` document and stay within
 * size bounds. A cookie that fails any check is a mapping error; the runtime never repairs, truncates or fabricates one.
 */
import { mappingError } from '../read/errors.js';
import { scanXml, type ScanFailure } from './root-editor.js';

export const COOKIE_LIMITS = Object.freeze({ maxAnnotationChars: 65_536, maxDecodedChars: 32_768, maxPageNumber: 1_000_000 });
export const COOKIE_ANNOTATION = '@Microsoft.Dynamics.CRM.fetchxmlpagingcookie';

/** Absent cookie data (the service returned `morerecords` without a usable cookie) is not an error; it selects bounded simple paging. */
export interface ParsedCookie { readonly page: number; readonly cookie: string | undefined }

const reject = (status: number): ((kind: ScanFailure) => never) => () => {
  throw mappingError('FETCHXML_COOKIE_INVALID', 'The paging cookie returned by the service is not acceptable.', status, undefined, 'fetchxml');
};

/** Parses the annotation value for the page that follows page `current`. */
export function parsePagingCookie(annotation: unknown, current: number, status: number): ParsedCookie {
  const fail = reject(status);
  if (typeof annotation !== 'string' || annotation.length === 0 || annotation.length > COOKIE_LIMITS.maxAnnotationChars) return fail('invalid');
  const element = scanXml(annotation, fail).root;
  if (element.name !== 'cookie' || !element.selfClosing) return fail('invalid');
  const attribute = (name: string): string | undefined => element.attributes.find((candidate) => candidate.name === name)?.value;
  const numberText = attribute('pagenumber');
  const page = numberText !== undefined && /^[1-9][0-9]{0,6}$/.test(numberText) ? Number(numberText) : 0;
  // Provenance: the cookie must continue exactly the page just served.
  if (page !== current + 1 || page > COOKIE_LIMITS.maxPageNumber) return fail('invalid');
  const encoded = attribute('pagingcookie');
  if (encoded === undefined || encoded.length === 0) return { page, cookie: undefined };
  let decoded: string;
  try { decoded = decodeURIComponent(decodeURIComponent(encoded)); } catch { return fail('invalid'); }
  if (decoded.length === 0 || decoded.length > COOKIE_LIMITS.maxDecodedChars) return fail('invalid');
  const inner = scanXml(decoded, fail);
  if (inner.root.name !== 'cookie') return fail('invalid');
  return { page, cookie: decoded };
}
