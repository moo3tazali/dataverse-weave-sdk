/** `Xrm.Encoding`: five synchronous string-to-string helpers. The host owns the encoding rules; the SDK checks argument and result types only. */
import { call, part } from './host.js';
import { invalidArgument, invalidResult } from './errors.js';
import type { EncodingModule } from './types-app-services.js';

/** A generous bound on one encoding input. Encoding is linear, so an unbounded string is refused rather than encoded. */
const MAX_INPUT = 1_048_576;

/** Wraps one host encoding member: the host is read at call time, the argument is checked, and the result must be a string. */
function encoder(host: unknown, name: keyof EncodingModule): (value: string) => string {
  const operation = `encoding.${name}`;
  return (value: string): string => {
    if (typeof value !== 'string' || value.length > MAX_INPUT) throw invalidArgument(operation);
    const encoded = call<unknown>(part(host, 'Encoding'), name, value);
    if (typeof encoded !== 'string') throw invalidResult(operation);
    return encoded;
  };
}

/** The encoding module over the injected host. Nothing is read from the host until a member is called. */
export function createEncoding(host: unknown): EncodingModule {
  return Object.freeze({
    htmlAttributeEncode: encoder(host, 'htmlAttributeEncode'),
    htmlDecode: encoder(host, 'htmlDecode'),
    htmlEncode: encoder(host, 'htmlEncode'),
    xmlAttributeEncode: encoder(host, 'xmlAttributeEncode'),
    xmlEncode: encoder(host, 'xmlEncode'),
  });
}
