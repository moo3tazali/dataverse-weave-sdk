import { dataGraph } from '../schema/validate.js';
/**
 * `defineForm`: the checked constructor of a form descriptor. Generated form files and hand-authored descriptors both come through here, so
 * a descriptor the host wrapper accepts has always been validated against its entity descriptor. The descriptor is frozen, carries only
 * statically known membership and is recognized by identity (a literal that never passed through `defineForm` is rejected).
 */
import type { AnyEntityDescriptorShape } from '../schema/types.js';
import type { DefineForm, AnyFormDescriptor, HostFieldKind } from './descriptor-types.js';
import { xrmError } from './errors.js';
import { guidOf, isText, onlyKeys, safeKey } from './values.js';

export const HOST_FIELD_KINDS: ReadonlySet<string> = new Set<HostFieldKind>(['string', 'memo', 'boolean', 'integer', 'double', 'decimal', 'money', 'datetime', 'choice', 'multichoice', 'lookup']);
/** Documented host fact, independent of Web API write flags: `statecode.setValue` is unsupported. */
export const HOST_READONLY_ATTRIBUTES: ReadonlySet<string> = new Set(['statecode']);
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const MAX_MEMBERS = 2_000;
const OP = 'defineForm';
const known = new WeakSet<object>();

const invalid = (...path: string[]) => xrmError('FORM_DESCRIPTOR_INVALID', OP, path);
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const isFormDescriptor = (value: unknown): value is AnyFormDescriptor => typeof value === 'object' && value !== null && known.has(value);

/** The registered entity descriptor shape the SDK needs: a header, a plain fields map and the generated relationship and key maps. */
export type EntityShape = AnyEntityDescriptorShape & { readonly fields: Readonly<Record<string, { readonly kind?: string; readonly lookup?: unknown }>> };
function isEntityShape(value: unknown): value is EntityShape {
  return isRecord(value) && isRecord(value.header) && isText(value.header.logicalName, 128) && isRecord(value.fields) && isRecord(value.relationships) && isRecord(value.keys);
}
export function entityShape(value: unknown, ...path: string[]): EntityShape {
  if (!isEntityShape(value)) throw invalid(...path);
  return value;
}

/** The logical name of a descriptor that belongs to this context's schema. */
export function registered(entities: Readonly<Record<string, unknown>>, descriptor: unknown, operation: string): string {
  const name = entityShape(descriptor).header.logicalName;
  if (entities[name] !== descriptor) throw xrmError('FORM_SCHEMA_MISMATCH', operation);
  return name;
}

/** Own entries of a plain member map: bounded, no prototype keys, valid names. */
function entries(value: unknown, section: string): [string, unknown][] {
  if (value === undefined) return [];
  if (!isRecord(value)) throw invalid(section);
  const keys = Object.keys(value);
  if (keys.length > MAX_MEMBERS) throw invalid(section);
  for (const key of keys) if (!NAME.test(key) || !safeKey(key)) throw invalid(section, key);
  return keys.map((key) => [key, value[key]]);
}

function hostField(entity: EntityShape, name: string, ...path: string[]): void {
  const kind = Object.hasOwn(entity.fields, name) ? entity.fields[name]?.kind : undefined;
  if (typeof kind !== 'string' || !HOST_FIELD_KINDS.has(kind)) throw invalid(...path, name);
}

function frozen<Value extends object>(value: Value): Value { return Object.freeze(value); }

function build(definition: unknown): AnyFormDescriptor {
  try { dataGraph(definition); } catch { throw invalid(); }
  if (!isRecord(definition)) throw invalid();
  onlyKeys(definition, ['entity', 'id', 'attributes', 'partyLists', 'controls', 'tabs', 'quickViews', 'subgrids'], OP);
  const entity = entityShape(definition.entity, 'entity');
  const attributes: Record<string, unknown> = {};
  for (const [name, spec] of entries(definition.attributes, 'attributes')) {
    hostField(entity, name, 'attributes');
    if (spec !== true && !(isRecord(spec) && Object.keys(spec).every((key) => key === 'settable') && (spec.settable === undefined || spec.settable === false))) throw invalid('attributes', name);
    attributes[name] = spec === true ? true : frozen({ ...spec });
  }
  const partyLists: Record<string, unknown> = {};
  for (const [name, spec] of entries(definition.partyLists, 'partyLists')) {
    if (Object.hasOwn(attributes, name) || Object.hasOwn(entity.fields, name) || !isRecord(spec) || !Array.isArray(spec.targets) || spec.targets.length === 0 || spec.targets.length > 64) throw invalid('partyLists', name);
    onlyKeys(spec, ['targets'], OP);
    partyLists[name] = frozen({ targets: frozen(spec.targets.map((target: unknown) => entityShape(target, 'partyLists', name))) });
  }
  const attributeNames = new Set([...Object.keys(attributes), ...Object.keys(partyLists)]);
  const controls: Record<string, unknown> = {};
  for (const [name, spec] of entries(definition.controls, 'controls')) {
    if (!isRecord(spec) || Object.keys(spec).some((key) => key !== 'attribute') || (spec.attribute !== undefined && !(typeof spec.attribute === 'string' && attributeNames.has(spec.attribute)))) throw invalid('controls', name);
    controls[name] = frozen({ ...spec });
  }
  const tabs: Record<string, unknown> = {};
  for (const [tabName, tab] of entries(definition.tabs, 'tabs')) {
    if (!isRecord(tab)) throw invalid('tabs', tabName);
    onlyKeys(tab, ['sections'], OP);
    const sections: Record<string, unknown> = {};
    for (const [sectionName, section] of entries(tab.sections, 'sections')) {
      if (!isRecord(section)) throw invalid('tabs', tabName, sectionName);
      onlyKeys(section, ['controls'], OP);
      const members = section.controls ?? [];
      if (!Array.isArray(members) || members.length > MAX_MEMBERS || members.some((control) => typeof control !== 'string' || !Object.hasOwn(controls, control))) throw invalid('tabs', tabName, sectionName);
      sections[sectionName] = frozen({ controls: frozen([...members] as string[]) });
    }
    tabs[tabName] = frozen({ sections: frozen(sections) });
  }
  const quickViews: Record<string, unknown> = {};
  for (const [name, view] of entries(definition.quickViews, 'quickViews')) {
    if (!isRecord(view) || !Array.isArray(view.fields) || view.fields.length === 0 || view.fields.length > MAX_MEMBERS) throw invalid('quickViews', name);
    onlyKeys(view, ['entity', 'fields'], OP);
    const target = entityShape(view.entity, 'quickViews', name);
    for (const field of view.fields) { if (typeof field !== 'string') throw invalid('quickViews', name); hostField(target, field, 'quickViews', name); }
    quickViews[name] = frozen({ entity: target, fields: frozen([...view.fields] as string[]) });
  }
  const subgrids: Record<string, unknown> = {};
  for (const [name, grid] of entries(definition.subgrids, 'subgrids')) {
    if (!isRecord(grid)) throw invalid('subgrids', name);
    onlyKeys(grid, ['target'], OP);
    subgrids[name] = frozen(grid.target === undefined ? {} : { target: entityShape(grid.target, 'subgrids', name) });
  }
  let id: string | undefined;
  if (definition.id !== undefined) { id = guidOf(definition.id); if (id === undefined) throw invalid('id'); }
  const descriptor = frozen({ kind: 'form' as const, entity, ...(id === undefined ? {} : { id }), attributes: frozen(attributes), partyLists: frozen(partyLists), controls: frozen(controls), tabs: frozen(tabs), quickViews: frozen(quickViews), subgrids: frozen(subgrids) });
  dataGraph(descriptor, true);
  known.add(descriptor);
  return descriptor;
}

/** Checked manual form configuration: member names are keyed and correlated with the entity descriptor, and every access is host-validated again at runtime. */
export const defineForm = build as DefineForm;
