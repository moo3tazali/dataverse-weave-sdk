/** Internal, runtime-shaped view of a generated descriptor. The public types stay literal; the runtime reads this shape. */
import type { DataverseError, ErrorFeature } from '../index.js';
import { queryError } from './errors.js';
import type { FieldLike } from './literal.js';

export interface HeaderView { readonly logicalName: string; readonly entitySetName: string; readonly primaryIdField: string; readonly primaryNameField?: string; readonly navigation?: string }
export interface FieldView extends FieldLike {
  readonly read?: true; readonly create?: true; readonly update?: true; readonly filter?: true;
  readonly required?: true; readonly clearable?: true; readonly precision?: number; readonly maxLength?: number;
  /** Capability facts (schema/facts.ts validates them where they are enforced). */
  readonly min?: number | string; readonly max?: number | string; readonly precisionSource?: string;
  readonly lookup?: { readonly kind: 'single' | 'polymorphic'; readonly target?: HeaderView; readonly targets?: Readonly<Record<string, HeaderView>> };
}
export interface RelationshipView { readonly kind: 'many-to-one' | 'one-to-many' | 'many-to-many'; readonly schemaName: string; readonly target: HeaderView; readonly referencingAttribute?: string }
export interface DescriptorView {
  readonly header: HeaderView;
  readonly fields: Readonly<Record<string, FieldView>>;
  readonly relationships: Readonly<Record<string, RelationshipView>>;
  readonly keys: Readonly<Record<string, { readonly fields: readonly string[] }>>;
  readonly binary?: Readonly<Record<string, { readonly kind: 'file' | 'image'; readonly logicalName: string; readonly full?: unknown; readonly primary?: unknown }>>;
}
export interface Registry { descriptor(name: string): DescriptorView | undefined }

export function asDescriptor(value: unknown): DescriptorView {
  if (typeof value !== 'object' || value === null) throw queryError('ENTITY_DESCRIPTOR_INVALID', 'An entity descriptor is required.');
  const candidate = value as Partial<DescriptorView>;
  if (typeof candidate.header?.logicalName !== 'string' || typeof candidate.header.entitySetName !== 'string' || typeof candidate.header.primaryIdField !== 'string' || typeof candidate.fields !== 'object' || candidate.fields === null || typeof candidate.relationships !== 'object' || candidate.relationships === null) {
    throw queryError('ENTITY_DESCRIPTOR_INVALID', 'An entity descriptor is required.');
  }
  return candidate as DescriptorView;
}

export function emptyRegistry(): Registry { return { descriptor: () => undefined }; }
export function registryOf(entities: Readonly<Record<string, unknown>>): Registry {
  return { descriptor: (name) => (Object.hasOwn(entities, name) ? asDescriptor(entities[name]) : undefined) };
}
export function singleEntityRegistry(descriptor: DescriptorView): Registry {
  return { descriptor: (name) => (name === descriptor.header.logicalName ? descriptor : undefined) };
}

export type FieldAccess = 'read' | 'filter';

/**
 * Lazy per-descriptor indexes. The descriptor is frozen generated data, so these live in a side table keyed by the descriptor object.
 * `byWire` maps a column logical name (and a lookup's `_name_value` read name) to the property KEY that owns it.
 */
interface KeyIndex { readonly byField: Map<FieldView, string>; readonly byWire: Map<string, string> }
const indexes = new WeakMap<DescriptorView, KeyIndex>();

function indexOf(descriptor: DescriptorView): KeyIndex {
  const cached = indexes.get(descriptor);
  if (cached) return cached;
  const byField = new Map<FieldView, string>();
  const byWire = new Map<string, string>();
  for (const key of Object.keys(descriptor.fields)) {
    const field = descriptor.fields[key] as FieldView;
    byField.set(field, key);
    byWire.set(field.logicalName, key);
    if (field.kind === 'lookup') byWire.set(`_${field.logicalName}_value`, key);
  }
  const built = { byField, byWire };
  indexes.set(descriptor, built);
  return built;
}

/** The property key that owns a wire name (a column logical name or a lookup's read name). Undefined when no field owns it. */
export function keyOfWire(descriptor: DescriptorView, wire: string): string | undefined {
  return indexOf(descriptor).byWire.get(wire);
}
/** The field that owns a wire name. */
export function fieldByWire(descriptor: DescriptorView, wire: string): FieldView | undefined {
  const key = keyOfWire(descriptor, wire);
  return key === undefined ? undefined : descriptor.fields[key];
}
/** The property key of one generated field descriptor object of this entity. */
export function keyOfField(descriptor: DescriptorView, field: FieldView): string | undefined {
  return indexOf(descriptor).byField.get(field);
}

/**
 * Resolves a property KEY (a string) or the generated field descriptor object itself, enforcing ownership and capability flags.
 * Logical names are not selectors: they are wire identifiers, so a logical name that differs from its key is FIELD_UNKNOWN.
 */
export function resolveFieldKey(descriptor: DescriptorView, selector: unknown, access: FieldAccess, path: readonly string[], feature?: ErrorFeature): { readonly key: string; readonly field: FieldView } {
  let key: string | undefined;
  if (typeof selector === 'string') {
    if (Object.hasOwn(descriptor.fields, selector)) key = selector;
  } else if (typeof selector === 'object' && selector !== null) {
    key = keyOfField(descriptor, selector as FieldView);
    if (key === undefined) {
      // A copy of one of this entity's fields (same column name, different object) is a foreign descriptor; any other object is unknown.
      const wire = (selector as { readonly logicalName?: unknown }).logicalName;
      if (typeof wire === 'string' && keyOfWire(descriptor, wire) !== undefined) throw queryError('FIELD_DESCRIPTOR_FOREIGN', 'The field descriptor does not belong to this entity.', [...path, wire], feature);
    }
  }
  if (key === undefined) throw queryError('FIELD_UNKNOWN', 'The field is not part of the generated entity.', [...path, typeof selector === 'string' ? selector : '?'], feature);
  const field = descriptor.fields[key] as FieldView;
  if (access === 'read' && field.read !== true) throw queryError('FIELD_NOT_READABLE', 'The field is not readable.', [...path, key], feature);
  if (access === 'filter' && field.filter !== true) throw queryError('FIELD_NOT_FILTERABLE', 'The field is not filterable.', [...path, key], feature);
  return { key, field };
}

/** Resolves a property key or field descriptor object; see resolveFieldKey. */
export function resolveField(descriptor: DescriptorView, selector: unknown, access: FieldAccess, path: readonly string[], feature?: ErrorFeature): FieldView {
  return resolveFieldKey(descriptor, selector, access, path, feature).field;
}

export function fieldFailure(error: unknown, code: string, path: readonly string[]): DataverseError {
  const reason = error instanceof Error ? error.message : 'invalid value';
  return queryError(code, `Invalid value for the field: ${reason}.`, path);
}
