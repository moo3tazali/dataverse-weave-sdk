/**
 * The one description of a `$ref` relationship request and its receipt, shared by `record.relationship(...)` and the batch engine so
 * their URLs, bodies and receipts can never diverge. The navigation comes from the generated descriptor; the `$ref` suffix is always
 * present, so an unlink can never delete the target row.
 */
import type { Guid } from '../index.js';
import type { RelationshipView } from '../read/descriptor.js';
import { queryError } from '../read/errors.js';

export type RelationshipKind = 'set' | 'associated' | 'disassociated';
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export interface RefRequest {
  readonly method: 'PUT' | 'POST' | 'DELETE';
  /** Path relative to the Web API root. */
  readonly path: string;
  readonly bodyText?: string;
}

/** `ref(target, id)` of exactly the entity the relationship targets. A bare identifier, a staged reference and a foreign entity are all refused. */
export function targetIdOf(rel: RelationshipView, value: unknown): string {
  const record = typeof value === 'object' && value !== null && !Array.isArray(value) ? value as { readonly entity?: unknown; readonly id?: unknown } : undefined;
  if (!record || Reflect.ownKeys(record).length !== 2 || typeof record.entity !== 'string' || typeof record.id !== 'string' || !GUID.test(record.id)) throw queryError('RELATIONSHIP_TARGET_INVALID', 'The target must be ref(target, id) for the relationship target.', ['target']);
  if (record.entity !== rel.target.logicalName) throw queryError('RELATIONSHIP_TARGET_MISMATCH', 'The target is not an entity this relationship targets.', ['target']);
  return record.id.toLowerCase();
}

/**
 * `parent` is the record path `set(id)`, or a staged `$N` in a batch changeset; `target` is the target GUID, or a staged `$N` (only for an
 * association in a batch, where it becomes the `@odata.id` reference). `clear` is the single-valued `set(null)`: it deletes the navigation `$ref`
 * and carries no target.
 */
export function refRequest(kind: RelationshipKind, origin: string, parent: string, navigation: string, rel: RelationshipView, target: string | undefined): RefRequest {
  const root = `${parent}/${navigation}`;
  const body = target === undefined ? undefined : JSON.stringify({ '@odata.id': target[0] === '$' ? target : `${origin}/api/data/v9.2/${rel.target.entitySetName}(${target})` });
  if (kind === 'set') return target === undefined ? { method: 'DELETE', path: `${root}/$ref` } : { method: 'PUT', path: `${root}/$ref`, bodyText: body as string };
  if (kind === 'associated') return { method: 'POST', path: `${root}/$ref`, bodyText: body as string };
  return { method: 'DELETE', path: `${root}(${target as string})/$ref` };
}

export function relationshipReceipt(kind: RelationshipKind, parentEntity: string, parentId: string, rel: RelationshipView, targetId: string | undefined, status: number): unknown {
  return Object.freeze({
    kind,
    parent: Object.freeze({ entity: parentEntity, id: parentId as Guid<string> }),
    relationship: rel,
    ...(targetId === undefined ? {} : { target: Object.freeze({ entity: rel.target.logicalName, id: targetId as Guid<string> }) }),
    status,
  });
}
