/**
 * Staging: the immutable plan model and its builders. `atomic(build)` stages exactly one changeset; `plan(build)` stages ordered top-level
 * requests and explicit changesets. Staging is synchronous and performs no I/O. Every operation is validated and serialized into its
 * embedded request at the moment it is staged (so a failure names the call), through the same descriptor, address, option and payload
 * code the ordinary mutations use; nothing here duplicates a serializer. A builder is sealed when its callback returns, which revokes
 * every handle and reference it issued, and the finished plan is bound to the one client that created it.
 */
import type { WriteContext, ReadResponse } from '../internal/read-context.js';
import { webApiUrl } from '../protocol/url.js';
import { compileQuery, preferHeader } from '../read/compile.js';
import { asDescriptor, emptyRegistry, type DescriptorView, type RelationshipView } from '../read/descriptor.js';
import { queryError } from '../read/errors.js';
import { failure as fail } from './errors.js';
import { mapRow } from '../read/mapping.js';
import { QueryBuilderImpl } from '../read/plan.js';
import { refRequest, relationshipReceipt, targetIdOf } from '../relationships/wire.js';
import { resolveAddress } from '../write/alternate-key.js';
import { requireTable, requireVersionCondition } from '../write/admission.js';
import { parseOptions } from '../write/conditions.js';
import { serializePayload } from '../write/payload.js';
import { createIdOf, createReceipt, deleteReceipt, entityIdHeader, expectStatus, updateReceipt } from '../write/receipts.js';
import { contentId, issueHandle, issueReference, referenceResolver, resolveTargetReference, type GroupState, type TargetReference } from './content-id.js';
import { mappingError } from '../read/errors.js';
import { MAX_OPERATIONS, type WireOperation } from './mime-writer.js';
import type { OperationKind } from './types.js';
import { LONG_URL_CHARS } from '../internal/long-query.js';

/** Record ids of the creates a committed changeset reported, by staging ordinal. Built per execution; a plan never holds one. */
export type CreatedIds = ReadonlyMap<number, string>;

export interface PlannedOperation {
  readonly ordinal: number;
  readonly id: string;
  readonly index: number;
  readonly groupId: string | undefined;
  readonly kind: OperationKind;
  /** The entity the request operates on (the parent entity for a relationship operation). */
  readonly entity: string;
  readonly wire: Omit<WireOperation, 'contentId'>;
  /** Maps a 2xx response to its receipt (or read result). Throws a DataverseError when the success response cannot be mapped truthfully. */
  readonly map: (response: ReadResponse, createdIds: CreatedIds) => unknown;
}
export interface PlannedGroup { readonly id: string; readonly operations: readonly PlannedOperation[] }
export type PlannedItem =
  | { readonly kind: 'request'; readonly operation: PlannedOperation }
  | { readonly kind: 'changeset'; readonly group: PlannedGroup };
export interface PlanData { readonly context: WriteContext; readonly items: readonly PlannedItem[]; readonly operations: readonly PlannedOperation[] }

const plans = new WeakMap<object, PlanData>();
/** The data of a plan this module built, or undefined for anything else. */
export function planOf(value: unknown): PlanData | undefined { return typeof value === 'object' && value !== null ? plans.get(value) : undefined; }

class Staging {
  readonly items: PlannedItem[] = [];
  readonly operations: PlannedOperation[] = [];
  groups = 0;
  open: GroupState | undefined;
  sealed = false;
  constructor(readonly context: WriteContext) {}
}

function descriptorOf(context: WriteContext, value: unknown): DescriptorView {
  const name = typeof value === 'object' && value !== null ? (value as { readonly header?: { readonly logicalName?: unknown } }).header?.logicalName : undefined;
  if (typeof name !== 'string' || !Object.hasOwn(context.entities, name)) return fail('ENTITY_UNKNOWN', 'The entity is not part of the registered schema.');
  if (value !== context.entities[name]) return fail('ENTITY_DESCRIPTOR_MISMATCH', 'The descriptor is not the registered descriptor of this schema.');
  if ((value as { header: { referenceOnly?: unknown } }).header.referenceOnly === true) return fail('ENTITY_UNKNOWN', 'A lookup reference is not a root table.');
  return asDescriptor(value);
}

function guidOf(descriptor: DescriptorView, id: unknown): string {
  const resolved = typeof id === 'string' ? resolveAddress(descriptor, id) : undefined;
  if (resolved?.kind !== 'id') return fail('ADDRESS_INVALID', 'A batch update or delete addresses a record by its identifier.', ['id']);
  return resolved.address as string;
}

/** Supplied options of an operation that supports none (relationship operations) are refused, including the duplicate-detection option by name. */
function refuseOptions(raw: unknown): void {
  if (raw === undefined) return;
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw) && Object.hasOwn(raw, 'duplicateDetection')) return fail('DUPLICATE_DETECTION_UNSUPPORTED', 'duplicateDetection is supported only on create and on update by identifier.', ['duplicateDetection']);
  return fail('BATCH_OPTION_INVALID', 'This operation takes no options inside a batch.');
}

const OPTION_KEYS: Readonly<Record<string, readonly string[]>> = { create: ['duplicateDetection', 'id'], update: ['ifMatch', 'duplicateDetection'], delete: ['ifMatch'], get: [], associate: [], disassociate: [] };
/** Only the options an operation supports are accepted; version conditions and the duplicate header are then built by the one shared option parser. */
function parseBatchOptions(kind: 'create' | 'update' | 'delete', raw: unknown): ReturnType<typeof parseOptions> {
  if (raw !== undefined) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('BATCH_OPTION_INVALID', 'Operation options must be an object.');
    for (const key of Reflect.ownKeys(raw)) {
      if (key === 'duplicateDetection' && !(OPTION_KEYS[kind] as readonly string[]).includes('duplicateDetection')) return fail('DUPLICATE_DETECTION_UNSUPPORTED', 'duplicateDetection is supported only on create and on update by identifier.', ['duplicateDetection']);
      if (typeof key !== 'string' || !(OPTION_KEYS[kind] as readonly string[]).includes(key)) return fail('BATCH_OPTION_INVALID', 'An operation option is not supported inside a batch.', [String(key)]);
    }
  }
  return parseOptions(kind, raw);
}

/** The headers every embedded request carries: content negotiation plus the client's caller header. Authorization never appears in a part. */
function headersFor(context: WriteContext, extra: Readonly<Record<string, string | undefined>>): Readonly<Record<string, string>> {
  const headers: Record<string, string> = { Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0', ...context.innerHeaders };
  for (const [name, value] of Object.entries(extra)) if (value !== undefined) headers[name] = value;
  return headers;
}

/** An embedded URL may be as long as the platform's batch budget; it is still built by the one validated URL builder. */
function innerUrl(context: WriteContext, path: string, query?: string): string {
  const url = webApiUrl(context.origin, 'v9.2', path, query);
  if (url.href.length > LONG_URL_CHARS) return fail('QUERY_URL_TOO_LONG', 'The request URL exceeds the batch URL budget.');
  return url.href;
}

type Spec = Pick<PlannedOperation, 'kind' | 'entity' | 'wire' | 'map'>;
type Stager = (descriptor: DescriptorView, ordinal: number) => Spec;

interface Stagers {
  create(descriptor: unknown, input: unknown, options?: unknown): unknown;
  update(descriptor: unknown, id: unknown, patch: unknown, options?: unknown): unknown;
  delete(descriptor: unknown, id: unknown, options?: unknown): unknown;
  associate(parent: unknown, relationship: unknown, target: unknown, options?: unknown): unknown;
  disassociate(parent: unknown, relationship: unknown, target: unknown, options?: unknown): unknown;
  get(descriptor: unknown, id: unknown, build?: unknown): unknown;
}

/** Inside a changeset every table must keep the atomic guarantee; an explicit row version needs a table that enforces it. */
function admit(descriptor: DescriptorView, atomic: boolean, ifMatch?: string): void {
  if (atomic) requireTable(descriptor, 'atomic', 'batch');
  requireVersionCondition(descriptor, ifMatch, 'batch');
}

function operationHandle(): object { return Object.freeze({ kind: 'operation-handle' }); }

/** The id the referenced create reported in this execution. Never fabricated: without one, the committed operation is reported with an unavailable result. */
function createdId(reference: TargetReference, createdIds: CreatedIds, response: ReadResponse): string {
  const id = createdIds.get(reference.ordinal);
  if (id === undefined) throw mappingError('MISSING_ENTITY_ID', 'The referenced create did not provide a valid record identity.', response.status);
  return id;
}

/** The staging methods of one builder. `group` is set inside a changeset; at top level, staged references do not exist. */
function stagers(staging: Staging, group: GroupState | undefined, groupOperations: PlannedOperation[] | undefined): Stagers {
  const context = staging.context;
  const place = (build: (ordinal: number) => Spec): PlannedOperation => {
    if (staging.sealed || (group !== undefined && !group.active)) return fail('BATCH_BUILDER_CLOSED', 'The builder is closed; operations can only be staged while its callback runs.');
    if (staging.open !== group) return fail('BATCH_BUILDER_BUSY', 'A changeset is being staged; stage into its builder, not the enclosing plan.');
    if (staging.operations.length >= MAX_OPERATIONS) return fail('BATCH_TOO_MANY_OPERATIONS', `A batch holds at most ${MAX_OPERATIONS} operations.`);
    const ordinal = staging.operations.length + 1;
    const operation: PlannedOperation = Object.freeze({ ordinal, id: contentId(ordinal), index: ordinal - 1, groupId: group?.id, ...build(ordinal) });
    staging.operations.push(operation);
    groupOperations?.push(operation);
    if (group === undefined) staging.items.push({ kind: 'request', operation });
    return operation;
  };
  const resolverFor = (ordinal: number) => (group === undefined ? undefined : referenceResolver(group, ordinal));

  /** Either endpoint may name an earlier create of this changeset, except the target of `disassociate`: its reference would sit in a navigation key, which has no documented form. */
  const relationship = (kind: 'associate' | 'disassociate') => (parent: unknown, selector: unknown, target: unknown, options?: unknown): unknown => {
    refuseOptions(options);
    place((ordinal) => {
      const stagedParent = resolveTargetReference(group, ordinal, undefined, parent);
      const owner = stagedParent ?? (typeof parent === 'object' && parent !== null ? parent as { readonly entity?: unknown; readonly id?: unknown } : undefined);
      if (!owner || typeof owner.entity !== 'string' || !Object.hasOwn(context.entities, owner.entity)) return fail('BATCH_RELATIONSHIP_PARENT_INVALID', 'The parent must be ref(entity, id) of a registered entity.', ['parent']);
      const descriptor = asDescriptor(context.entities[owner.entity]);
      admit(descriptor, group !== undefined);
      const parentId = stagedParent ? undefined : guidOf(descriptor, owner.id);
      const navigation = Object.keys(descriptor.relationships).find((key) => descriptor.relationships[key] === selector);
      const rel = navigation === undefined ? undefined : descriptor.relationships[navigation] as RelationshipView;
      if (rel === undefined) return fail('RELATIONSHIP_UNKNOWN', 'Not a generated relationship of the parent entity.', ['relationship']);
      if (rel.kind === 'many-to-one') return fail('RELATIONSHIP_CARDINALITY_INVALID', 'A single-valued navigation is staged as a lookup field of an update, not as associate/disassociate.', [navigation as string]);
      const stagedTarget = resolveTargetReference(group, ordinal, rel.target.logicalName, target);
      if (stagedTarget && kind === 'disassociate') return fail('BATCH_REF_UNSUPPORTED', 'A staged create cannot be the target of disassociate; disassociate it by its Guid after the commit.', ['target']);
      const targetId = stagedTarget ? undefined : targetIdOf(rel, target);
      const wire = refRequest(`${kind}d`, context.origin, stagedParent?.ref ?? `${descriptor.header.entitySetName}(${parentId})`, navigation as string, rel, stagedTarget?.ref ?? targetId);
      return {
        kind, entity: descriptor.header.logicalName,
        wire: {
          method: wire.method, url: stagedParent ? wire.path : innerUrl(context, wire.path), headers: headersFor(context, wire.bodyText === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(wire.bodyText === undefined ? {} : { bodyText: wire.bodyText }), ...(stagedParent && { targetContentId: stagedParent.id }), ...(stagedTarget && { bodyContentId: stagedTarget.id }),
        },
        map: (response, createdIds) => {
          expectStatus(response, 'relationship');
          return relationshipReceipt(`${kind}d`, descriptor.header.logicalName, parentId ?? createdId(stagedParent as TargetReference, createdIds, response), rel, targetId ?? createdId(stagedTarget as TargetReference, createdIds, response), response.status);
        },
      };
    });
    return operationHandle();
  };

  return {
    create(descriptorValue, input, options) {
      const descriptor = descriptorOf(context, descriptorValue);
      const parsed = parseBatchOptions('create', options);
      const requested = createIdOf(descriptor, parsed.id);
      admit(descriptor, group !== undefined);
      let handle: object | undefined;
      place((ordinal) => {
        const body = serializePayload(descriptor, input, { operation: 'create', ...(requested === undefined ? {} : { primaryId: requested }), ...(resolverFor(ordinal) ? { staged: resolverFor(ordinal) as never } : {}) });
        if (group !== undefined) handle = issueHandle(group, ordinal, descriptor.header.logicalName);
        return {
          kind: 'create', entity: descriptor.header.logicalName,
          wire: { method: 'POST', url: innerUrl(context, descriptor.header.entitySetName), headers: headersFor(context, { 'Content-Type': 'application/json;type=entry', ...parsed.headers }), bodyText: body, createsRecord: true },
          map: (response) => { expectStatus(response, 'create'); return createReceipt(context.origin, descriptor, response, requested); },
        };
      });
      return handle ?? operationHandle();
    },
    update(descriptorValue, id, patch, options) {
      const descriptor = descriptorOf(context, descriptorValue);
      place((ordinal) => {
        const stagedTarget = resolveTargetReference(group, ordinal, descriptor.header.logicalName, id);
        if (stagedTarget !== undefined) {
          refuseOptions(options);
          admit(descriptor, true, '*');
          const bodyText = serializePayload(descriptor, patch, { operation: 'update', ...(resolverFor(ordinal) ? { staged: resolverFor(ordinal) as never } : {}) });
          return {
            kind: 'update', entity: descriptor.header.logicalName,
            wire: {
              method: 'PATCH', url: stagedTarget.ref, targetContentId: stagedTarget.id,
              headers: headersFor(context, { 'Content-Type': 'application/json;type=entry', 'If-Match': '*' }),
              bodyText,
            },
            map: (response, createdIds) => {
              expectStatus(response, 'update');
              const echoedId = entityIdHeader(context.origin, descriptor, response);
              const address = createdId(stagedTarget, createdIds, response);
              if (echoedId !== undefined && echoedId !== address) throw mappingError('MUTATION_IDENTITY_INVALID', 'The update response identity disagrees with the referenced create.', response.status);
              return updateReceipt(address as never, response);
            },
          };
        }
        const recordId = guidOf(descriptor, id);
        const parsed = parseBatchOptions('update', options);
        admit(descriptor, group !== undefined, parsed.ifMatch);
        return {
          kind: 'update', entity: descriptor.header.logicalName,
          wire: {
            method: 'PATCH', url: innerUrl(context, `${descriptor.header.entitySetName}(${recordId})`),
            headers: headersFor(context, { 'Content-Type': 'application/json;type=entry', 'If-Match': parsed.ifMatch, ...parsed.headers }),
            bodyText: serializePayload(descriptor, patch, { operation: 'update', ...(resolverFor(ordinal) ? { staged: resolverFor(ordinal) as never } : {}) }),
          },
          map: (response) => { expectStatus(response, 'update'); return updateReceipt(recordId as never, response); },
        };
      });
      return operationHandle();
    },
    delete(descriptorValue, id, options) {
      const descriptor = descriptorOf(context, descriptorValue);
      const recordId = guidOf(descriptor, id);
      const parsed = parseBatchOptions('delete', options);
      admit(descriptor, group !== undefined, parsed.ifMatch);
      place(() => ({
        kind: 'delete', entity: descriptor.header.logicalName,
        wire: { method: 'DELETE', url: innerUrl(context, `${descriptor.header.entitySetName}(${recordId})`), headers: headersFor(context, { 'If-Match': parsed.ifMatch }) },
        map: (response) => { expectStatus(response, 'delete'); return deleteReceipt(recordId as never, response); },
      }));
      return operationHandle();
    },
    associate: relationship('associate'),
    disassociate: relationship('disassociate'),
    get(descriptorValue, id, build) {
      if (group !== undefined) return fail('BATCH_GET_IN_CHANGESET', 'A GET cannot be part of a changeset.');
      const descriptor = descriptorOf(context, descriptorValue);
      const recordId = guidOf(descriptor, id);
      // Scalar selection only: an empty registry makes expansion impossible, exactly as for a mutation's return projection.
      let builder = QueryBuilderImpl.root(descriptor, emptyRegistry(), 'record');
      if (build !== undefined) {
        if (typeof build !== 'function') return fail('QUERY_BUILDER_INVALID', 'A query callback is required.');
        const returned = (build as (query: unknown) => unknown)(builder);
        if (!(returned instanceof QueryBuilderImpl)) return fail('QUERY_BUILDER_INVALID', 'The query callback must return its builder.');
        builder = returned;
      }
      const compiled = compileQuery(builder.build(), context.formatted, 'record');
      const prefer = preferHeader(compiled.annotations, undefined);
      place(() => ({
        kind: 'get', entity: descriptor.header.logicalName,
        wire: { method: 'GET', url: innerUrl(context, `${descriptor.header.entitySetName}(${recordId})`, compiled.query), headers: headersFor(context, { 'If-None-Match': 'null', Prefer: prefer }) },
        map: (response) => {
          if (response.body === undefined) throw queryError('RESPONSE_SHAPE_INVALID', 'The response has no entity body.', undefined, 'batch');
          return mapRow(compiled.codec, response.body, { status: response.status, ...(response.requestId === undefined ? {} : { requestId: response.requestId }) });
        },
      }));
      return operationHandle();
    },
  };
}

type Callback = (builder: object) => unknown;

/** Runs one staging callback: it must return exactly undefined (no Promise, handle or reference), and the builder is sealed even when it throws. */
function run(callback: unknown, builder: object, seal: () => void): void {
  if (typeof callback !== 'function') return fail('BATCH_BUILDER_INVALID', 'A synchronous builder callback is required.');
  try {
    const returned = (callback as Callback)(builder);
    if (returned !== undefined) fail('BATCH_BUILDER_RETURN_INVALID', 'The builder callback must return undefined: staging is synchronous and returns no promise, handle or reference.');
  } finally { seal(); }
}

function changesetBuilder(staging: Staging, group: GroupState, operations: PlannedOperation[]): object {
  const { create, update, delete: remove, associate, disassociate } = stagers(staging, group, operations);
  return Object.freeze({
    create, update, delete: remove, associate, disassociate,
    ref: (handle: unknown) => issueReference(group, handle),
  });
}

function stageChangeset(staging: Staging, callback: unknown): void {
  if (staging.sealed) return fail('BATCH_BUILDER_CLOSED', 'The builder is closed.');
  if (staging.open !== undefined) return fail('BATCH_BUILDER_BUSY', 'A changeset cannot be nested inside another changeset.');
  staging.groups += 1;
  const group: GroupState = { id: `group-${staging.groups}`, owner: staging.context, active: true };
  staging.open = group;
  const operations: PlannedOperation[] = [];
  run(callback, changesetBuilder(staging, group, operations), () => { group.active = false; staging.open = undefined; });
  if (operations.length === 0) return fail('BATCH_CHANGESET_EMPTY', 'A changeset needs at least one operation.');
  staging.items.push({ kind: 'changeset', group: Object.freeze({ id: group.id, operations: Object.freeze([...operations]) }) });
}

function finish(staging: Staging): object {
  staging.sealed = true;
  if (staging.operations.length === 0) return fail('BATCH_EMPTY', 'A batch needs at least one operation.');
  const plan = Object.freeze({ kind: 'batch-plan' });
  plans.set(plan, Object.freeze({ context: staging.context, items: Object.freeze([...staging.items]), operations: Object.freeze([...staging.operations]) }));
  return plan;
}

/** `atomic(build)`: exactly one changeset. */
export function buildAtomic(context: WriteContext, callback: unknown): object {
  const staging = new Staging(context);
  stageChangeset(staging, callback);
  return finish(staging);
}

/** `plan(build)`: ordered top-level requests and explicit changesets. */
export function buildPlan(context: WriteContext, callback: unknown): object {
  const staging = new Staging(context);
  const top = stagers(staging, undefined, undefined);
  const builder = Object.freeze({
    create: top.create, update: top.update, delete: top.delete, associate: top.associate, disassociate: top.disassociate, get: top.get,
    changeset: (build: unknown) => stageChangeset(staging, build),
  });
  try { run(callback, builder, () => { staging.sealed = true; }); }
  finally { staging.sealed = true; }
  return finish(staging);
}
