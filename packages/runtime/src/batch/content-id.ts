/**
 * Content-ID and staged-reference capabilities. A Content-ID is an internal protocol value: the operation's one-based flattened
 * staging ordinal as a decimal string, never constructed by a caller. A staged reference is branded to its entity and scoped to one
 * changeset (one `GroupState`); the registry below is the runtime proof of that scope, because TypeScript alone cannot express an
 * invocation lifetime. A closed builder revokes every capability it issued, even one captured by a closure.
 */
import type { StagedResolver } from '../write/payload.js';
import { failure } from './errors.js';

export interface GroupState {
  readonly id: string;
  /** Identity of the batch client (context) the group belongs to. */
  readonly owner: object;
  active: boolean;
}
interface Stage { readonly group: GroupState; readonly ordinal: number; readonly entity: string }
const handles = new WeakMap<object, Stage>();
const references = new WeakMap<object, Stage>();

export const contentId = (ordinal: number): string => String(ordinal);

export function issueHandle(group: GroupState, ordinal: number, entity: string): object {
  const handle = Object.freeze({ kind: 'create-handle', entity });
  handles.set(handle, { group, ordinal, entity });
  return handle;
}

/** `tx.ref(handle)`: only a create of this very changeset, while its builder is open. */
export function issueReference(group: GroupState, handle: unknown): object {
  const stage = typeof handle === 'object' && handle !== null ? handles.get(handle) : undefined;
  if (stage === undefined) return failure('BATCH_REF_INVALID', 'ref accepts only the handle of a staged create.');
  if (stage.group !== group) return failure('BATCH_REF_FOREIGN', 'A staged reference is valid only inside the changeset that staged the create.');
  if (!group.active) return failure('BATCH_BUILDER_CLOSED', 'The changeset builder is closed.');
  const reference = Object.freeze({ kind: 'staged-ref', entity: stage.entity });
  references.set(reference, stage);
  return reference;
}

/**
 * Payload resolver of one staged operation. It accepts only a reference issued for this changeset, still open, and strictly earlier
 * than the operation that uses it (`ordinal`). Anything else that looks like a staged reference is refused with a specific code.
 */
export function referenceResolver(group: GroupState, ordinal: number): StagedResolver {
  return (value) => {
    if (typeof value !== 'object' || value === null) return undefined;
    const stage = references.get(value);
    if (stage === undefined) {
      if ((value as { readonly kind?: unknown }).kind === 'staged-ref') failure('BATCH_REF_FOREIGN', 'The staged reference was not issued by this batch client.');
      return undefined;
    }
    if (stage.group !== group) return failure('BATCH_REF_FOREIGN', 'A staged reference is valid only inside the changeset that staged the create.');
    if (!group.active) return failure('BATCH_BUILDER_CLOSED', 'The changeset builder is closed.');
    if (stage.ordinal >= ordinal) return failure('BATCH_REF_FORWARD', 'A staged reference must point to an earlier create.');
    return { entity: stage.entity, ref: `$${contentId(stage.ordinal)}` };
  };
}

export interface TargetReference {
  readonly ordinal: number;
  readonly id: string;
  readonly ref: string;
}

/**
 * Resolves a staged reference used as the target of an `update`. Returns `undefined` when `value` is not a staged-reference or
 * create-handle object (so ordinary Guid/address validation runs). Throws a `batch` error (`not-submitted`) for any forged,
 * foreign, closed, forward, wrong-entity, or top-level staged target, or when a raw create handle is passed instead of `tx.ref(handle)`.
 */
export function resolveTargetReference(group: GroupState | undefined, ordinal: number, entity: string, value: unknown): TargetReference | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const stage = references.get(value);
  if (stage === undefined) {
    const kind = (value as { readonly kind?: unknown }).kind;
    if (kind === 'staged-ref') return failure('BATCH_REF_FOREIGN', 'The staged reference was not issued by this batch client.');
    if (handles.has(value) || kind === 'create-handle') return failure('BATCH_REF_INVALID', 'Pass tx.ref(handle) to reference a staged create.');
    return undefined;
  }
  if (group === undefined || stage.group !== group) return failure('BATCH_REF_FOREIGN', 'A staged reference is valid only inside the changeset that staged the create.');
  if (!group.active) return failure('BATCH_BUILDER_CLOSED', 'The changeset builder is closed.');
  if (stage.ordinal >= ordinal) return failure('BATCH_REF_FORWARD', 'A staged reference must point to an earlier create.');
  if (stage.entity !== entity) return failure('BATCH_REF_ENTITY_MISMATCH', 'The staged reference targets a different entity than the update descriptor.');
  const id = contentId(stage.ordinal);
  return { ordinal: stage.ordinal, id, ref: `$${id}` };
}
