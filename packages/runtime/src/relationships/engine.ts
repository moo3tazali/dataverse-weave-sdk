/**
 * Record relationships: `$ref` writes and typed related reads. Loaded on first use. The navigation property always comes from the
 * generated relationship descriptor, the target from its metadata, and every write is one mutation through the write engine's single
 * dispatch path (no safe-read retry, no replay unless the caller asserted it; a lost response stays outcome `unknown`).
 */
import type { WriteContext, WriteRequest } from '../internal/read-context.js';
import { asDescriptor, fieldByWire, registryOf, type DescriptorView, type RelationshipView } from '../read/descriptor.js';
import { getAt, planFrom, runPlan } from '../read/run.js';
import { queryError } from '../read/errors.js';
import { parseOptions } from '../write/conditions.js';
import { executeWrite, guarded } from '../write/execute.js';
import { expectStatus } from '../write/receipts.js';
import { contextOfHandle } from '../internal/context-key.js';
import { refRequest, relationshipReceipt, targetIdOf } from './wire.js';

type Kind = 'set' | 'associated' | 'disassociated';

interface Bound {
  readonly context: WriteContext;
  readonly parent: DescriptorView;
  readonly rel: RelationshipView;
  readonly navigation: string;
  readonly id: string;
}
function bound(handle: object): Bound {
  const context = contextOfHandle(handle) as WriteContext;
  const { entity, id, navigation } = handle as unknown as { readonly entity: string; readonly id: string; readonly navigation: string };
  const parent = asDescriptor(context.entities[entity]);
  return { context, parent, rel: parent.relationships[navigation] as RelationshipView, navigation, id };
}

function write(kind: Kind, clear = false) {
  return (handle: object, target: unknown, options: unknown): Promise<unknown> => {
    const b = bound(handle);
    return guarded(b.context, async () => {
      const single = b.rel.kind === 'many-to-one';
      if ((kind === 'set') !== single) throw queryError('RELATIONSHIP_CARDINALITY_INVALID', 'This operation is not valid for the relationship cardinality.', [b.navigation]);
      const parsed = parseOptions('relationship', options);
      let targetId: string | undefined;
      if (clear) {
        // referencingAttribute is a wire (logical) name; the field that owns it is found by wire, not by key.
        const field = b.rel.referencingAttribute === undefined ? undefined : fieldByWire(b.parent, b.rel.referencingAttribute);
        if (field?.clearable !== true || field.lookup?.kind !== 'single') throw queryError('RELATIONSHIP_CLEAR_UNSUPPORTED', 'Only an ordinary nullable single-target lookup relationship can be cleared; owner, customer and other polymorphic clears are not certified.', [b.navigation]);
      } else targetId = targetIdOf(b.rel, target);
      const wire = refRequest(kind, b.context.origin, `${b.parent.header.entitySetName}(${b.id})`, b.navigation, b.rel, targetId);
      const request: WriteRequest = { method: wire.method, url: b.context.webApiUrl(wire.path), ...(wire.bodyText === undefined ? {} : { bodyText: wire.bodyText }), headers: parsed.headers, options: parsed.execution, replay: parsed.replay, feature: 'odata' };
      const response = await executeWrite(b.context, request);
      expectStatus(response, 'relationship');
      return relationshipReceipt(kind, b.parent.header.logicalName, b.id, b.rel, targetId, response.status);
    });
  };
}
const assign = /* @__PURE__ */ write('set');
const clearing = /* @__PURE__ */ write('set', true);
export const set = (handle: object, target: unknown, options?: unknown): Promise<unknown> => (target === null ? clearing : assign)(handle, target, options);
export const associate = /* @__PURE__ */ write('associated');
export const disassociate = /* @__PURE__ */ write('disassociated');

const root = (b: Bound): string => `${b.parent.header.entitySetName}(${b.id})/${b.navigation}`;

function related(b: Bound): DescriptorView {
  const registered = b.context.entities[b.rel.target.logicalName];
  if (registered === undefined) throw queryError('RELATIONSHIP_TARGET_UNREGISTERED', 'The relationship target is not part of the registered schema, so its rows cannot be typed.', [b.navigation]);
  return asDescriptor(registered);
}

/** A single-valued navigation: one row, or `null` when the navigation is empty. */
export function get(handle: object, second?: unknown, third?: unknown): Promise<unknown> {
  const b = bound(handle);
  return guarded(b.context, () => getAt(b.context, related(b), registryOf(b.context.entities), root(b), second, third, true));
}

/** A collection navigation: the ordinary typed query over the related entity, continuing only on the same `parent(id)/navigation` resource. */
export function query(handle: object, input: unknown, execution?: unknown): Promise<unknown> {
  const b = bound(handle);
  return guarded(b.context, () => runPlan(b.context, planFrom(related(b), registryOf(b.context.entities), input), execution, root(b)));
}
