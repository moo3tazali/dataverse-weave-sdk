/**
 * Selected row of an editable grid: the documented GridAttribute and GridCell members, read through the event's form context. A row is
 * editable only once selected, so these members are valid only for the selected row. Microsoft deprecates the editable grid in favour of the
 * Power Apps grid control; this module does not change that.
 */
import { applied, call, has, isObject, part } from './host.js';
import { xrmError, invalidArgument, invalidResult } from './errors.js';
import { hostLookup, isNativeDate, isText, refOf } from './values.js';
import { isFormDescriptor } from './descriptor.js';
import type { EditableGridLookupValue, EditableGridValue } from './types.js';

type Rec = Readonly<Record<string, unknown>>;
const LEVELS = ['none', 'required', 'recommended'];

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const primitive = (value: unknown): value is string | number | boolean | null => value === null || typeof value === 'string' || typeof value === 'boolean' || finite(value);

/** A host lookup entry (`{ id, name, entityType }`) as the public value, or undefined when it is not one. */
function lookupOf(entry: unknown): EditableGridLookupValue | undefined {
  const ref = refOf(entry);
  if (ref === undefined) return undefined;
  const { name } = entry as { readonly name?: unknown };
  return typeof name !== 'string' ? undefined : Object.freeze({ id: ref.id, name, entityType: ref.entity });
}
/** A public lookup entry as the host takes it (`hostLookup`): braced id, table and name. Undefined when the entry is not a valid lookup. */
function hostLookupOf(entry: unknown): Rec | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined;
  const { id, name, entityType } = entry as { readonly id?: unknown; readonly name?: unknown; readonly entityType?: unknown };
  return typeof name !== 'string' || !isText(entityType) ? undefined : hostLookup(id, entityType, name);
}
/** The public value of a host answer: primitive, Date, multi-choice numbers, or lookup entries. Anything else is a malformed host answer. */
function valueOf(raw: unknown, operation: string): EditableGridValue {
  if (raw === undefined || raw === null) return null;
  if (primitive(raw) || isNativeDate(raw)) return raw;
  if (Array.isArray(raw)) {
    // Array.from turns holes into undefined, so a sparse array fails both shapes below.
    const items = Array.from(raw);
    if (items.every(finite)) return Object.freeze(items);
    const lookups = items.map(lookupOf);
    if (lookups.every((entry): entry is EditableGridLookupValue => entry !== undefined)) return Object.freeze(lookups);
  }
  throw invalidResult(operation);
}
/** The host value of a caller's value. Invalid input is `FIELD_VALUE_INVALID` and never reaches the host. */
function hostValueOf(value: unknown, operation: string): unknown {
  if (primitive(value) || isNativeDate(value)) return value;
  if (Array.isArray(value)) {
    const items = Array.from(value);
    if (items.every(finite)) return items;
    const entries = items.map(hostLookupOf);
    if (entries.every((entry) => entry !== undefined)) return entries;
  }
  throw xrmError('FIELD_VALUE_INVALID', operation);
}
const levelOf = (value: unknown, operation: string): string => {
  if (typeof value !== 'string' || !LEVELS.includes(value)) throw invalidArgument(operation);
  return value;
};

function cellOf(cell: unknown): Rec {
  return Object.freeze({
    getLabel: () => {
      const label = call<unknown>(cell, 'getLabel');
      if (typeof label !== 'string') throw invalidResult('editableGridRow.cell.getLabel');
      return label;
    },
    getDisabled: () => applied(call<unknown>(cell, 'getDisabled'), 'editableGridRow.cell.getDisabled'),
    setDisabled: (disabled: unknown) => {
      if (typeof disabled !== 'boolean') throw invalidArgument('editableGridRow.cell.setDisabled');
      call(cell, 'setDisabled', disabled);
    },
    setNotification: (message: unknown, id: unknown) => {
      if (!isText(message, 5_000) || !isText(id, 256)) throw invalidArgument('editableGridRow.cell.setNotification');
      call(cell, 'setNotification', message, id);
    },
    clearNotification: (id: unknown) => {
      if (!isText(id, 256)) throw invalidArgument('editableGridRow.cell.clearNotification');
      call(cell, 'clearNotification', id);
    },
  });
}

/** A column of the selected row. Values are the documented host shapes: primitive, Date, number arrays (multi-choice) and lookup arrays. */
function attributeOf(attribute: object): Rec {
  return Object.freeze({
    getName: () => {
      const name = call<unknown>(attribute, 'getName');
      if (typeof name !== 'string' || name === '') throw invalidResult('editableGridRow.attribute.getName');
      return name;
    },
    getValue: () => valueOf(call<unknown>(attribute, 'getValue'), 'editableGridRow.attribute.getValue'),
    setValue: (value: unknown) => {
      call(attribute, 'setValue', hostValueOf(value, 'editableGridRow.attribute.setValue'));
    },
    getRequiredLevel: () => levelOf(call(attribute, 'getRequiredLevel'), 'editableGridRow.attribute.getRequiredLevel'),
    setRequiredLevel: (level: unknown) => { call(attribute, 'setRequiredLevel', levelOf(level, 'editableGridRow.attribute.setRequiredLevel')); },
    cells: () => {
      const found = call<unknown>(part(attribute, 'controls'), 'get');
      if (!Array.isArray(found)) throw invalidResult('editableGridRow.attribute.cells');
      return Object.freeze(found.map(cellOf));
    },
  });
}

/**
 * The selected row of an editable grid, from the event's form context. With a form descriptor, a column name must be one of its attributes (`FORM_MEMBER_UNKNOWN`
 * otherwise), and the descriptor must be one made by `defineForm` (`FORM_DESCRIPTOR_INVALID`). A context without `getFormContext` is `HOST_CONTEXT_INVALID`.
 */
export function editableGridRow(context: unknown, descriptor?: unknown): Rec {
  if (descriptor !== undefined && !isFormDescriptor(descriptor)) throw xrmError('FORM_DESCRIPTOR_INVALID', 'editableGridRow');
  if (!has(context, 'getFormContext')) throw xrmError('HOST_CONTEXT_INVALID', 'editableGridRow');
  const formContext = call<unknown>(context, 'getFormContext');
  if (!has(formContext, 'getAttribute')) throw xrmError('HOST_CONTEXT_INVALID', 'editableGridRow');
  return Object.freeze({
    attribute: (name: unknown) => {
      if (!isText(name, 256)) throw invalidArgument('editableGridRow.attribute');
      if (descriptor !== undefined && !Object.hasOwn((descriptor as { readonly attributes: object }).attributes, name)) throw xrmError('FORM_MEMBER_UNKNOWN', 'editableGridRow.attribute');
      const found = call<unknown>(formContext, 'getAttribute', name);
      if (!isObject(found)) throw xrmError('FORM_ATTRIBUTE_MISSING', 'editableGridRow.attribute', [name]);
      return attributeOf(found);
    },
  });
}
