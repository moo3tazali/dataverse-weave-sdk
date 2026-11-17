/**
 * Alternate-key addressing. `byKey` validates once and returns a frozen address; every consumer (get, update, delete,
 * upsert) rebuilds the OData key predicate from the descriptor and the address values, so a forged address object cannot
 * smuggle syntax. Callers never assemble key syntax: all literals pass the one canonical literal serializer.
 */
import type { DescriptorView, FieldView } from '../read/descriptor.js';
import { queryError } from '../read/errors.js';
import { serializeLiteral } from '../read/literal.js';
import { isPlainRecord } from '../read/mapping.js';

const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** Wire forms of these kinds are documented; lookup, multi-select and the other kinds are not certified key members. */
const KEY_KINDS = new Set(['string', 'integer', 'bigint', 'decimal', 'guid', 'datetime', 'choice']);
/** Characters Dataverse documents as unsupported in an alternate-key string value (percent-encoding does not make them valid), plus `#`, which the request-path guard never accepts. */
const UNSUPPORTED_KEY_TEXT = /[/<>*%&:\\?+#\u0000-\u001f\u007f]/;
const MESSAGES: Readonly<Record<string, string>> = {
  KEY_VALUE_INVALID: 'Invalid alternate-key value.',
  KEY_MEMBER_UNSUPPORTED: 'No certified address form for this key member category.',
  KEY_VALUE_CHARACTER_UNSUPPORTED: 'Key text is empty or has a character Dataverse does not support in keys.',
  KEY_UNKNOWN: 'No generated alternate key matches.',
  KEY_MEMBER_UNKNOWN: 'The member is not part of the key.',
  KEY_MEMBER_MISSING: 'Every key member is required; a partial key is not an address.',
  KEY_DESCRIPTOR_FOREIGN: 'The key descriptor belongs to another entity.',
  KEY_AMBIGUOUS: 'Several keys have these members; pass the key descriptor.',
  ADDRESS_INVALID: 'An entity identifier or alternate-key address is required.',
};
const fail = (code: string, ...path: string[]) => queryError(code, MESSAGES[code] as string, path);

export interface ResolvedAddress {
  readonly kind: 'id' | 'key';
  readonly address: unknown;
  readonly segment: string;
  /** Key members of a key address; excluded from keyed payloads. */
  readonly members?: readonly string[];
}

function build(descriptor: DescriptorView, name: string, raw: unknown): ResolvedAddress {
  const key = Object.hasOwn(descriptor.keys, name) ? descriptor.keys[name] : undefined;
  if (!key) throw fail('KEY_UNKNOWN', 'key');
  if (!isPlainRecord(raw)) throw fail('KEY_VALUE_INVALID', 'key');
  if (Reflect.ownKeys(raw).some((member) => typeof member !== 'string' || !key.fields.includes(member))) throw fail('KEY_MEMBER_UNKNOWN', 'key');
  const values: Record<string, unknown> = {};
  const parts: string[] = [];
  for (const member of key.fields) {
    const own = Object.getOwnPropertyDescriptor(raw, member);
    if (!own) throw fail('KEY_MEMBER_MISSING', 'key', member);
    const field = descriptor.fields[member] as FieldView | undefined;
    const value: unknown = own.value;
    if (!field || !('value' in own) || value === undefined || value === null) throw fail('KEY_VALUE_INVALID', 'key', member);
    if (!KEY_KINDS.has(field.kind)) throw fail('KEY_MEMBER_UNSUPPORTED', 'key', member);
    let literal: string;
    try { literal = serializeLiteral(field, value).text; } catch { throw fail('KEY_VALUE_INVALID', 'key', member); }
    if (field.kind === 'string' && (value === '' || UNSUPPORTED_KEY_TEXT.test(value as string))) throw fail('KEY_VALUE_CHARACTER_UNSUPPORTED', 'key', member);
    values[member] = field.kind === 'guid' ? (value as string).toLowerCase() : field.kind === 'choice' ? Number(literal) : value;
    // The URL carries the column logical name; `member` is the property key that the address values are keyed by.
    parts.push(`${field.logicalName}=${encodeURIComponent(literal)}`);
  }
  return { kind: 'key', address: Object.freeze({ kind: 'alternate-key', entity: descriptor.header.logicalName, key: name, values: Object.freeze(values) }), segment: `${descriptor.header.entitySetName}(${parts.join(',')})`, members: key.fields };
}

/** `byKey(keyDescriptor, values)` or `byKey(values)`. A values-only call must match exactly one generated key; it never guesses. */
export function createKeyAddress(descriptor: DescriptorView, first: unknown, second?: unknown): unknown {
  if (second !== undefined) {
    const name = Object.keys(descriptor.keys).find((candidate) => descriptor.keys[candidate] === first);
    if (name === undefined) throw fail('KEY_DESCRIPTOR_FOREIGN', 'key');
    return build(descriptor, name, second).address;
  }
  if (!isPlainRecord(first)) throw fail('KEY_VALUE_INVALID', 'key');
  const supplied = Reflect.ownKeys(first);
  const matches = Object.keys(descriptor.keys).filter((name) => {
    const fields = (descriptor.keys[name] as { readonly fields: readonly string[] }).fields;
    return fields.length === supplied.length && fields.every((member) => supplied.includes(member));
  });
  if (matches.length !== 1) throw fail(matches.length === 0 ? 'KEY_UNKNOWN' : 'KEY_AMBIGUOUS', 'key');
  return build(descriptor, matches[0] as string, first).address;
}

/** Resolves a Guid or an alternate-key address to the validated path segment `entitySet(<id | key predicate>)`. */
export function resolveAddress(descriptor: DescriptorView, address: unknown): ResolvedAddress {
  if (typeof address === 'string') {
    if (!GUID.test(address)) throw fail('ADDRESS_INVALID', 'address');
    const id = address.toLowerCase();
    return { kind: 'id', address: id, segment: `${descriptor.header.entitySetName}(${id})` };
  }
  if (!isPlainRecord(address) || address.kind !== 'alternate-key' || address.entity !== descriptor.header.logicalName || typeof address.key !== 'string') throw fail('ADDRESS_INVALID', 'address');
  return build(descriptor, address.key, address.values);
}
