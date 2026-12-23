/**
 * Receipt mapping for minimal mutations. A receipt confirms the observed success response only: identity comes from the
 * documented entity-id header, a missing post-write ETag stays absent, and nothing is fabricated or read back. Every
 * failure here follows an already-successful HTTP response, so its outcome is `succeeded` (kind `mapping`).
 */
import type { Etag, Guid } from '../index.js';
import type { ReadResponse } from '../internal/read-context.js';
import type { DescriptorView } from '../read/descriptor.js';
import { mappingError, queryError } from '../read/errors.js';
import { resolveAddress } from './alternate-key.js';
import type { AlternateKeyAddress, CreateReceipt, EntityAddress, UpdateReceipt, UpsertReceipt, DeleteReceipt } from './types.js';

/**
 * The caller-assigned record id of a create (`create(input, { id })`): `undefined` when not given, otherwise the GUID lower-cased. Any other value, including an
 * alternate-key address, is `ADDRESS_INVALID` (kind `query`, outcome `not-submitted`), the same rule and code every record id uses.
 */
export function createIdOf(descriptor: DescriptorView, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const resolved = typeof value === 'string' ? resolveAddress(descriptor, value) : undefined;
  if (resolved?.kind !== 'id') throw queryError('ADDRESS_INVALID', 'An entity identifier is required.', ['id']);
  return resolved.address as string;
}

const ENTITY_ID_PATH = /^\/api\/data\/v\d+\.\d+\/([A-Za-z_][A-Za-z0-9_]*)\(([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\)$/i;
const ANY_KEY_PATH = /^\/api\/data\/v\d+\.\d+\/([A-Za-z_][A-Za-z0-9_]*)\(.+\)$/;

export type Expected = 'create' | 'create-representation' | 'update' | 'update-representation' | 'delete' | 'upsert' | 'relationship';
const STATUSES: Readonly<Record<Expected, readonly number[]>> = {
  create: [204, 201], 'create-representation': [201, 200], update: [204, 200], 'update-representation': [200], delete: [204, 200], upsert: [204, 200, 201], relationship: [204, 200],
};

/** An unexpected 2xx cannot be mapped truthfully; the mutation itself succeeded. */
export function expectStatus(response: ReadResponse, expected: Expected): void {
  if (!STATUSES[expected].includes(response.status)) throw mappingError('RESPONSE_STATUS_UNEXPECTED', 'The success response status is not one this operation maps.', response.status);
}

export function entityIdHeader(origin: string, descriptor: DescriptorView, response: ReadResponse): string | undefined {
  const values = ['odata-entityid', 'location'].map((name) => response.headers[name]).filter((value): value is string => typeof value === 'string' && value.length > 0);
  let found: string | undefined;
  for (const value of values) {
    let url: URL;
    let path: string;
    try { url = new URL(value); path = decodeURIComponent(url.pathname); } catch { throw mappingError('MUTATION_IDENTITY_INVALID', 'The entity identity header is not a valid URL.', response.status); }
    if (url.origin !== origin || url.search || url.hash || url.username || url.password) throw mappingError('MUTATION_IDENTITY_INVALID', 'The entity identity header is outside the organization.', response.status);
    const match = ENTITY_ID_PATH.exec(path);
    if (!match) {
      // An alternate-key form identifies the record by key, not by Guid: no id can be derived and none is invented.
      if (ANY_KEY_PATH.exec(path)?.[1] === descriptor.header.entitySetName) continue;
      throw mappingError('MUTATION_IDENTITY_INVALID', 'The entity identity header does not identify a record.', response.status);
    }
    if (match[1] !== descriptor.header.entitySetName) throw mappingError('MUTATION_IDENTITY_INVALID', 'The entity identity header names a different entity.', response.status);
    const id = (match[2] as string).toLowerCase();
    if (found !== undefined && found !== id) throw mappingError('MUTATION_IDENTITY_INVALID', 'The identity headers disagree.', response.status);
    found = id;
  }
  return found;
}

function etagOf(response: ReadResponse): Etag | undefined {
  const value = response.headers.etag;
  return typeof value === 'string' && value.length > 0 && value.length <= 512 ? (value as Etag) : undefined;
}

export function createdId(origin: string, descriptor: DescriptorView, response: ReadResponse): string {
  const id = entityIdHeader(origin, descriptor, response);
  if (id === undefined) throw mappingError('MISSING_ENTITY_ID', 'The create response did not identify the created record.', response.status);
  return id;
}

/** `requested` is the caller-assigned id of the create, lower-cased; a different identity in the response is `MUTATION_IDENTITY_INVALID` (the write succeeded). */
export function createReceipt(origin: string, descriptor: DescriptorView, response: ReadResponse, requested?: string): CreateReceipt<string> {
  const id = createdId(origin, descriptor, response) as Guid<string>;
  if (requested !== undefined && id !== requested) throw mappingError('MUTATION_IDENTITY_INVALID', 'The created record is not the one requested.', response.status);
  const etag = etagOf(response);
  return Object.freeze({ kind: 'created' as const, id, ref: Object.freeze({ entity: descriptor.header.logicalName, id }), status: response.status, ...(etag === undefined ? {} : { etag }) });
}
export function updateReceipt(address: EntityAddress<string>, response: ReadResponse): UpdateReceipt<string> {
  const etag = etagOf(response);
  return Object.freeze({ kind: 'updated' as const, address, status: response.status, ...(etag === undefined ? {} : { etag }) });
}
export function deleteReceipt(address: EntityAddress<string>, response: ReadResponse): DeleteReceipt<string> {
  return Object.freeze({ kind: 'deleted' as const, address, status: response.status });
}
/**
 * `created` for HTTP 201 and for a keyed create-only POST (`posted`), which can only create. A PATCH answered 204 or 200
 * never proves which branch ran, so it stays `unknown`; nothing else (intent, payload, reads) is consulted.
 */
export function upsertReceipt(origin: string, descriptor: DescriptorView, address: AlternateKeyAddress<string>, response: ReadResponse, posted: boolean): UpsertReceipt<string> {
  const id = entityIdHeader(origin, descriptor, response) as Guid<string> | undefined;
  const etag = etagOf(response);
  return Object.freeze({
    kind: 'upserted' as const, address, ...(id === undefined ? {} : { id }), status: response.status,
    operation: posted || response.status === 201 ? ('created' as const) : ('unknown' as const), ...(etag === undefined ? {} : { etag }),
  });
}
