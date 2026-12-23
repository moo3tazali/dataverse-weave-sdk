/**
 * The write engine: create, update, delete and upsert. It is loaded on first use and reuses the P3 stack end to end
 * (descriptor, address resolution, projection compiler, row mapper) and the client's single execution path through
 * `WriteContext.executeWrite`. There is no hidden read: each call sends exactly one request (plus only explicit replays).
 */
import type { WriteContext, ReadResponse, WriteRequest } from '../internal/read-context.js';
import { compileQuery, preferHeader } from '../read/compile.js';
import { emptyRegistry, type DescriptorView } from '../read/descriptor.js';
import { mappingError, queryError } from '../read/errors.js';
import { mapRow } from '../read/mapping.js';
import { QueryBuilderImpl } from '../read/plan.js';
import { resolveAddress } from './alternate-key.js';
import { parseOptions, type Parsed } from './conditions.js';
import { serializePayload } from './payload.js';
import { executeWrite, guarded } from './execute.js';
import { requireTable, requireVersionCondition } from './admission.js';
import { createIdOf, createdId, createReceipt, deleteReceipt, expectStatus, updateReceipt, upsertReceipt } from './receipts.js';
import type { AlternateKeyAddress, EntityAddress } from './types.js';

type Method = WriteRequest['method'];
interface Prepared {
  readonly request: WriteRequest;
  readonly projection: { readonly codec: ReturnType<typeof compileQuery>['codec']; readonly formatted: boolean } | undefined;
}

function prepare(context: WriteContext, descriptor: DescriptorView, method: Method, segment: string, parsed: Parsed, bodyText: string | undefined): Prepared {
  let query: string | undefined;
  let projection: Prepared['projection'];
  const headers: Record<string, string> = { ...parsed.headers };
  if (parsed.projection !== undefined) {
    // The return callback is scalar selection only: an empty registry makes expansion impossible, and there is no where/orderBy on a record.
    const returned = (parsed.projection as (builder: unknown) => unknown)(QueryBuilderImpl.root(descriptor, emptyRegistry(), 'record'));
    if (!(returned instanceof QueryBuilderImpl)) throw queryError('QUERY_BUILDER_INVALID', 'The return callback must return its builder.', ['return']);
    const formatted = parsed.formatted ?? context.formatted;
    const compiled = compileQuery(returned.build(), formatted, 'record');
    const prefer = preferHeader(compiled.annotations, undefined);
    headers.Prefer = prefer === undefined ? 'return=representation' : `return=representation,${prefer}`;
    query = compiled.query;
    projection = { codec: compiled.codec, formatted };
  }
  return {
    projection,
    request: {
      method, url: context.webApiUrl(segment, query), headers,
      ...(parsed.ifMatch === undefined ? {} : { ifMatch: parsed.ifMatch }),
      ...(bodyText === undefined ? {} : { bodyText }),
      options: parsed.execution, replay: parsed.replay, feature: 'odata',
    },
  };
}

/** The representation maps through the P3 row mapper: exactly the selected projection, never receipt-plus-row. */
function representation(prepared: Prepared, response: ReadResponse): Record<string, unknown> {
  if (response.body === undefined) throw mappingError('RESPONSE_SHAPE_INVALID', 'The response has no entity body.', response.status);
  return mapRow((prepared.projection as NonNullable<Prepared['projection']>).codec, response.body, { status: response.status, ...(response.requestId === undefined ? {} : { requestId: response.requestId }) });
}

/** `create(input, { id })` names the record: validated before anything is sent, written into the POST body, and the response must answer with that identity. */
export function create(context: WriteContext, descriptor: DescriptorView, input: unknown, options: unknown): Promise<unknown> {
  return guarded(context, async () => {
    const parsed = parseOptions('create', options);
    const requested = createIdOf(descriptor, parsed.id);
    const prepared = prepare(context, descriptor, 'POST', descriptor.header.entitySetName, parsed, serializePayload(descriptor, input, { operation: 'create', ...(requested === undefined ? {} : { primaryId: requested }) }));
    const response = await executeWrite(context, prepared.request);
    if (prepared.projection === undefined) {
      expectStatus(response, 'create');
      return createReceipt(context.origin, descriptor, response, requested);
    }
    expectStatus(response, 'create-representation');
    const row = representation(prepared, response);
    if (requested !== undefined && (typeof row.id !== 'string' || row.id.toLowerCase() !== requested)) throw mappingError('MUTATION_IDENTITY_INVALID', 'The representation describes a different record than the one requested.', response.status);
    // When the response also names the record it must be the one the body describes.
    if (response.headers['odata-entityid'] !== undefined && createdId(context.origin, descriptor, response) !== row.id) throw mappingError('MUTATION_IDENTITY_INVALID', 'The identity header and the representation disagree.', response.status);
    return row;
  });
}

export function update(context: WriteContext, descriptor: DescriptorView, target: unknown, patch: unknown, options: unknown): Promise<unknown> {
  return guarded(context, async () => {
    const resolved = resolveAddress(descriptor, target);
    const parsed = parseOptions('update', options, resolved.kind === 'key');
    requireVersionCondition(descriptor, parsed.ifMatch, 'odata');
    const body = serializePayload(descriptor, patch, { operation: 'update', ...(resolved.members ? { address: resolved.members } : {}) });
    const prepared = prepare(context, descriptor, 'PATCH', resolved.segment, parsed, body);
    const response = await executeWrite(context, prepared.request);
    if (prepared.projection === undefined) {
      expectStatus(response, 'update');
      return updateReceipt(resolved.address as EntityAddress<string>, response);
    }
    expectStatus(response, 'update-representation');
    const row = representation(prepared, response);
    if (resolved.kind === 'id' && row.id !== resolved.address) throw mappingError('MUTATION_IDENTITY_INVALID', 'The representation describes a different record.', response.status);
    return row;
  });
}

export function remove(context: WriteContext, descriptor: DescriptorView, target: unknown, options: unknown): Promise<unknown> {
  return guarded(context, async () => {
    const resolved = resolveAddress(descriptor, target);
    const parsed = parseOptions('delete', options);
    requireVersionCondition(descriptor, parsed.ifMatch, 'odata');
    const response = await executeWrite(context, prepare(context, descriptor, 'DELETE', resolved.segment, parsed, undefined).request);
    expectStatus(response, 'delete');
    return deleteReceipt(resolved.address as EntityAddress<string>, response);
  });
}

export function upsert(context: WriteContext, descriptor: DescriptorView, target: unknown, input: unknown, options: unknown): Promise<unknown> {
  return guarded(context, async () => {
    const resolved = resolveAddress(descriptor, target);
    if (resolved.kind !== 'key') throw queryError('KEY_ADDRESS_REQUIRED', 'upsert requires an alternate-key address from byKey.', ['address']);
    const parsed = parseOptions('upsert', options);
    requireTable(descriptor, 'upsert', 'odata');
    // Safe: the guard above admits only resolved.kind === 'key', so the address is an AlternateKeyAddress.
    const address = resolved.address as AlternateKeyAddress<string>;
    const members = resolved.members as readonly string[];
    if (parsed.mode === 'create-only') {
      // A keyed PATCH with If-None-Match cannot create (404 0x80060891 when absent), so the create is a POST carrying the
      // key values. Dataverse enforces key uniqueness and refuses a duplicate with 412 0x80060892 (or 0x80040237).
      const body = serializePayload(descriptor, input, { operation: 'create-only', address: members, keyValues: address.values });
      const response = await executeWrite(context, prepare(context, descriptor, 'POST', descriptor.header.entitySetName, parsed, body).request);
      expectStatus(response, 'create');
      return upsertReceipt(context.origin, descriptor, address, response, true);
    }
    const body = serializePayload(descriptor, input, { operation: parsed.mode, address: members });
    const response = await executeWrite(context, prepare(context, descriptor, 'PATCH', resolved.segment, parsed, body).request);
    expectStatus(response, 'upsert');
    return upsertReceipt(context.origin, descriptor, address, response, false);
  });
}
