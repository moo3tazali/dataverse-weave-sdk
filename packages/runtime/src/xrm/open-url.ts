/** Open a URL using the documented host navigation capability. */
import { call, part } from './host.js';
import { invalidArgument } from './errors.js';
import { defined, isText, optionalNumber, record } from './values.js';
import type { DialogSize } from './types.js';

/** The documented host capability required to open a URL. */
export interface XrmNavigationHost {
  /** The host's `Xrm.Navigation`; only `openUrl` is used. */
  readonly Navigation: {
    openUrl(url: string, options?: DialogSize): void;
  };
}

const URL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/**
 * Opens a validated URL. This is a synchronous host call and returns no result.
 *
 * @param host - The host object, normally `Xrm`. Only `Navigation` is used.
 * @param url - An absolute `http`, `https`, `mailto` or `tel` URL, or a root-relative path.
 * @param options - Width and height of the new window, in pixels.
 * @throws `DataverseError` when the URL or the size is invalid, or the host does not provide the function; nothing is opened.
 */
export function openUrl(host: XrmNavigationHost, url: string, options?: DialogSize): void {
  openHostUrl(host, url, options);
}

/** Shared implementation for the full context and the independent function. */
export function openHostUrl(host: unknown, url: unknown, options?: unknown): void {
  const operation = 'navigation.openUrl';
  let protocol: string | undefined;
  if (isText(url, 8_192) && !/[\u0000-\u001f\u007f\s]/.test(url)) {
    try { protocol = new URL(url).protocol; } catch { protocol = url.startsWith('/') && !url.startsWith('//') ? 'http:' : undefined; }
  }
  if (protocol === undefined || !URL_SCHEMES.has(protocol)) throw invalidArgument(operation);
  const given = options === undefined ? undefined : record(options, ['height', 'width'], operation);
  const size = given && defined({ height: optionalNumber(given.height, operation), width: optionalNumber(given.width, operation) });
  call(part(host, 'Navigation'), 'openUrl', url, ...(size === undefined ? [] : [size]));
}
