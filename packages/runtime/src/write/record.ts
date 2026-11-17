/**
 * Record handles: immutable identity and capability binding of one record to the client (and caller) that created them.
 * They carry no version evidence. Binding is synchronous and validated against the generated descriptor; the methods of a
 * File, Image or relationship handle load their engine on first use, so a record that is only addressed costs nothing extra.
 */
import type { WriteContext } from '../internal/read-context.js';
import { loadEngine } from '../internal/lazy.js';
import type { DescriptorView, FieldView } from '../read/descriptor.js';
import { queryError } from '../read/errors.js';
import { resolveAddress } from './alternate-key.js';

const contexts = new WeakMap<object, WriteContext>();

/** The client context a handle was created from. Internal: engines use it to execute record-scoped operations. */
export function contextOfHandle(handle: object): WriteContext | undefined { return contexts.get(handle); }

type Engine = Readonly<Record<string, (handle: object, ...args: unknown[]) => unknown>>;

/** Freezes `base` plus one lazy method per name; every method calls the engine export of the same name with the handle itself. */
function bind(context: WriteContext, base: object, names: readonly string[], load: () => Promise<Engine>): object {
  const handle: Record<string, unknown> = { ...base };
  for (const name of names) handle[name] = (...args: unknown[]) => load().then((engine) => (engine[name] as (target: object, ...rest: unknown[]) => unknown)(handle, ...args));
  contexts.set(Object.freeze(handle), context);
  return handle;
}
const binaryEngine = (feature: 'file' | 'image') => () => loadEngine(() => import('../files/engine.js'), feature) as Promise<Engine>;
const relationshipEngine = () => loadEngine(() => import('../relationships/engine.js'), 'odata') as Promise<Engine>;
const operationEngine = () => loadEngine(() => import('../operations/engine.js'), 'operation') as unknown as Promise<Engine>;
const BINARY_METHODS = ['getInfo', 'download', 'upload', 'delete'] as const;

/** A binary column is selected by its property KEY or its generated descriptor object; `field` on the handle is that KEY; the engine maps it to the column logical name for the wire. */
function column(context: WriteContext, kind: 'file' | 'image', descriptor: DescriptorView, id: string, selector: unknown): object {
  const binary = descriptor.binary ?? {};
  const key = typeof selector === 'string' ? selector : Object.keys(binary).find((candidate) => binary[candidate] === selector);
  if (typeof selector === 'object' && selector !== null && key === undefined) {
    // A copy of one of this entity's binary columns (same column name, different object) is foreign; any other object is unknown.
    const wire = (selector as { readonly logicalName?: unknown }).logicalName;
    if (typeof wire === 'string' && Object.values(binary).some((column) => column.logicalName === wire)) throw queryError('BINARY_COLUMN_FOREIGN', 'The column descriptor belongs to another entity.', []);
  }
  const found = key !== undefined && Object.hasOwn(binary, key) ? binary[key] : undefined;
  if (found?.kind !== kind) throw queryError('BINARY_COLUMN_UNKNOWN', `Not a generated ${kind} column of this entity.`, [String(key)]);
  return bind(context, { kind, entity: descriptor.header.logicalName, id, field: key }, BINARY_METHODS, binaryEngine(kind));
}

/** A relationship is selected by its generated descriptor (or navigation key) and must be one this entity owns. */
function relationship(context: WriteContext, descriptor: DescriptorView, id: string, selector: unknown): object {
  const relationships = descriptor.relationships;
  const navigation = typeof selector === 'string' ? selector : Object.keys(relationships).find((key) => relationships[key] === selector);
  const found = typeof navigation === 'string' && Object.hasOwn(relationships, navigation) ? relationships[navigation] : undefined;
  if (found === undefined) throw queryError('RELATIONSHIP_UNKNOWN', 'Not a generated relationship of this entity.', [String(navigation)]);
  const single = found.kind === 'many-to-one';
  return bind(context, { kind: 'relationship', cardinality: single ? 'single' : 'collection', entity: descriptor.header.logicalName, id, navigation }, single ? ['get', 'set'] : ['query', 'associate', 'disassociate'], relationshipEngine);
}

export function createRecordHandle(context: WriteContext, descriptor: DescriptorView, id: unknown): object {
  const resolved = typeof id === 'string' ? resolveAddress(descriptor, id) : undefined;
  if (resolved?.kind !== 'id') throw queryError('ADDRESS_INVALID', 'record requires an entity identifier.', ['id']);
  const lower = resolved.address as string;
  return bind(context, {
    kind: 'record', entity: descriptor.header.logicalName, id: lower,
    file: (field: unknown) => column(context, 'file', descriptor, lower, field),
    image: (field: unknown) => column(context, 'image', descriptor, lower, field),
    relationship: (selector: unknown) => relationship(context, descriptor, lower, selector),
  }, ['calculateRollup'], operationEngine);
}
