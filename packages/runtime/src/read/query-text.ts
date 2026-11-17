import type { ErrorFeature } from '../index.js';
import { queryError } from './errors.js';

// Kept out of ./errors.ts on purpose: errors.ts is part of every read closure, while only the lazily loaded SQL and FetchXML engines need this check (bundle budget).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Authored query text (raw SQL, FetchXML) with an unpaired UTF-16 surrogate cannot be percent-encoded; reject it as a query error before any request instead of leaking a URIError. */
export function rejectLoneSurrogate(text: string, feature: ErrorFeature): void {
  if (LONE_SURROGATE.test(text)) throw queryError('QUERY_TEXT_INVALID', 'Query text contains an unpaired UTF-16 surrogate and cannot be encoded.', undefined, feature);
}
