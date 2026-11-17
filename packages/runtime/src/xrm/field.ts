/**
 * Typed field handles over one host attribute. A handle is specialized by the generated descriptor kind: the SDK validates every value
 * category, range, choice domain and lookup target before the host sees it, and validates what the host returns before the caller does.
 * `setValue` never fires OnChange unless the caller opts in, and a failed set never fires it.
 */
import { applied, call, disposer, has, isObject, part, read, type Disposer } from './host.js';
import { xrmError, invalidArgument, invalidResult, capabilityUnavailable } from './errors.js';
import { guidOf, hostGuid, hostLookup, isNativeDate, isText, onlyKeys, refOf } from './values.js';
import type { EntityShape } from './descriptor.js';
import { HOST_READONLY_ATTRIBUTES } from './descriptor.js';
import type { ControlNotification, NotificationResult } from './types.js';

type Rec = Readonly<Record<string, unknown>>;
const LEVELS = ['none', 'required', 'recommended'];
const SUBMIT = ['always', 'dirty', 'never'];
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
/** Host attribute type reported by `getAttributeType()` for each descriptor kind; a contradiction means the descriptor does not describe this form. */
const HOST_TYPES: Readonly<Record<string, string>> = { text: 'string|memo', boolean: 'boolean', integer: 'integer', number: 'double', money: 'money', decimal: 'decimal', datetime: 'datetime', choice: 'optionset', multichoice: 'multiselectoptionset', lookup: 'lookup', 'polymorphic-lookup': 'lookup', partylist: 'lookup' };

export interface FieldSpecInfo {
  /** The descriptor key (the name the caller uses). */
  readonly name: string;
  /** The host logical name: what the host form, controls and quick views are addressed by. Party lists use their name. */
  readonly host: string;
  readonly kind: string;
  /** Host-settable: false for `statecode` and for descriptors that record `settable: false`. */
  readonly settable: boolean;
  readonly field?: Rec;
  readonly targets?: readonly string[];
}

/** Resolves the descriptor facts of one field name (entity field or form-only party list) into the handle category. */
export function fieldInfo(form: { readonly entity: EntityShape; readonly attributes: object; readonly partyLists: object }, name: string): FieldSpecInfo | undefined {
  const parties = form.partyLists as Readonly<Record<string, { readonly targets: readonly EntityShape[] }>>;
  if (Object.hasOwn(parties, name)) return { name, host: name, kind: 'partylist', settable: true, targets: parties[name]!.targets.map((target) => target.header.logicalName) };
  const attributes = form.attributes as Readonly<Record<string, true | { readonly settable?: false }>>;
  if (!Object.hasOwn(attributes, name)) return undefined;
  const field = form.entity.fields[name] as Rec;
  const host = field.logicalName as string;
  const spec = attributes[name];
  const settable = !HOST_READONLY_ATTRIBUTES.has(host) && !(typeof spec === 'object' && spec.settable === false);
  const entityKind = field.kind as string;
  if (entityKind === 'lookup') {
    const header = field.lookup as { readonly kind: string; readonly target?: { readonly logicalName: string }; readonly targets?: Rec };
    return header.kind === 'single'
      ? { name, host, kind: 'lookup', settable, field, targets: [header.target!.logicalName] }
      : { name, host, kind: 'polymorphic-lookup', settable, field, targets: Object.keys(header.targets!) };
  }
  const kind = entityKind === 'string' || entityKind === 'memo' ? 'text' : entityKind === 'double' ? 'number' : entityKind;
  return { name, host, kind, settable, field };
}

const XML_DECLARATION = /<!(?:DOCTYPE|ENTITY)/i;
/** Lookup view input validated before any host call; the view GUID goes to the host in its documented braced form. */
function checkCustomView(info: FieldSpecInfo, value: unknown) {
  const operation = 'field.addCustomView';
  if (!isObject(value)) throw invalidArgument(operation, [info.name]);
  onlyKeys(value, ['viewId', 'entityName', 'viewDisplayName', 'fetchXml', 'layoutXml', 'isDefault'], operation);
  const view = value as Rec;
  const viewId = guidOf(view.viewId);
  if (viewId === undefined || !isText(view.viewDisplayName, 1_024) || !isText(view.fetchXml, 16_384) || !isText(view.layoutXml, 16_384) || typeof view.isDefault !== 'boolean' || XML_DECLARATION.test(view.fetchXml as string) || XML_DECLARATION.test(view.layoutXml as string)) throw invalidArgument(operation, [info.name]);
  if (typeof view.entityName !== 'string' || !info.targets!.includes(view.entityName)) throw xrmError('LOOKUP_TARGET_INVALID', operation, [info.name]);
  return { viewId: hostGuid(viewId), entityName: view.entityName, viewDisplayName: view.viewDisplayName as string, fetchXml: view.fetchXml as string, layoutXml: view.layoutXml as string, isDefault: view.isDefault };
}

const invalidValue = (name: string, operation = 'field.setValue') => xrmError('FIELD_VALUE_INVALID', operation, [name]);

function checkChoice(info: FieldSpecInfo, value: unknown): number {
  const domain = info.field?.domain as { readonly id: string; readonly values: readonly number[] };
  if (typeof value === 'object' && value !== null) {
    const write = value as { readonly kind?: unknown; readonly domain?: unknown; readonly value?: unknown };
    if (write.kind === 'choice-write' && write.domain === domain.id && typeof write.value === 'number' && Number.isSafeInteger(write.value)) return write.value;
    throw xrmError('CHOICE_DOMAIN_INVALID', 'field.setValue', [info.name]);
  }
  if (typeof value !== 'number' || !domain.values.includes(value)) throw xrmError('CHOICE_DOMAIN_INVALID', 'field.setValue', [info.name]);
  return value;
}

function readChoice(info: FieldSpecInfo, raw: unknown): unknown {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) throw invalidResult('field.getValue', [info.name]);
  return (info.field?.domain as { readonly values: readonly number[] }).values.includes(raw) ? raw : Object.freeze({ kind: 'unknown-choice', value: raw });
}

function lookupEntry(info: FieldSpecInfo, entity: string, id: unknown, name: string | undefined): Rec {
  const entry = hostLookup(id, entity, name);
  if (entry === undefined) throw invalidValue(info.name);
  if (!info.targets!.includes(entity)) throw xrmError('LOOKUP_TARGET_INVALID', 'field.setValue', [info.name]);
  return entry;
}

function refValue(info: FieldSpecInfo, value: unknown): { readonly entity: string; readonly id: unknown } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidValue(info.name);
  const { entity, id } = value as { readonly entity?: unknown; readonly id?: unknown };
  if (typeof entity !== 'string') throw invalidValue(info.name);
  return { entity, id };
}

/** Encodes one validated caller value into the documented native host representation. `null` is the clear value for every category. */
function encode(info: FieldSpecInfo, value: unknown, options: Rec): unknown {
  if (value === null) return null;
  const name = info.name;
  switch (info.kind) {
    case 'text': {
      const max = info.field?.maxLength;
      if (typeof value !== 'string' || (typeof max === 'number' && value.length > max)) throw invalidValue(name);
      return value;
    }
    case 'boolean': if (typeof value !== 'boolean') throw invalidValue(name); return value;
    case 'integer': if (typeof value !== 'number' || !Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) throw invalidValue(name); return value;
    case 'number': case 'money': case 'decimal': if (typeof value !== 'number' || !Number.isFinite(value)) throw invalidValue(name); return value;
    case 'datetime': if (!isNativeDate(value)) throw invalidValue(name); return value;
    case 'choice': return checkChoice(info, value);
    case 'multichoice': {
      const domain = info.field?.domain as { readonly values: readonly number[] };
      if (!Array.isArray(value) || value.length === 0 || value.length > domain.values.length + 64) throw invalidValue(name);
      const numbers = value.map((entry) => checkChoice(info, entry));
      if (new Set(numbers).size !== numbers.length) throw invalidValue(name);
      return numbers;
    }
    case 'lookup': {
      if (typeof value !== 'string') throw invalidValue(name);
      return [lookupEntry(info, info.targets![0]!, value, options.name as string | undefined)];
    }
    case 'polymorphic-lookup': { const { entity, id } = refValue(info, value); return [lookupEntry(info, entity, id, options.name as string | undefined)]; }
    default: {
      if (!Array.isArray(value) || value.length === 0 || value.length > 1_000) throw invalidValue(name);
      const names = options.names as readonly unknown[] | undefined;
      return value.map((entry, index) => { const { entity, id } = refValue(info, entry); return lookupEntry(info, entity, id, names?.[index] as string | undefined); });
    }
  }
}

function checkSetOptions(info: FieldSpecInfo, options: unknown): Rec {
  if (options === undefined) return {};
  if (!isObject(options) || Array.isArray(options)) throw invalidValue(info.name);
  const allowed = info.kind === 'lookup' || info.kind === 'polymorphic-lookup' ? ['fireOnChange', 'name'] : info.kind === 'partylist' ? ['fireOnChange', 'names'] : ['fireOnChange'];
  onlyKeys(options, allowed, 'field.setValue');
  const record = options as Rec;
  if ((record.fireOnChange !== undefined && typeof record.fireOnChange !== 'boolean') || (record.name !== undefined && !isText(record.name, 1_024))) throw invalidValue(info.name);
  const names = record.names;
  if (names !== undefined && (!Array.isArray(names) || names.length > 1_000 || names.some((entry) => entry !== undefined && !isText(entry, 1_024)))) throw invalidValue(info.name);
  return record;
}

function decode(info: FieldSpecInfo, raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  const name = info.name;
  const bad = () => invalidResult('field.getValue', [name]);
  switch (info.kind) {
    case 'text': if (typeof raw !== 'string') throw bad(); return raw;
    case 'boolean': if (typeof raw !== 'boolean') throw bad(); return raw;
    case 'datetime': if (!isNativeDate(raw)) throw bad(); return raw;
    case 'choice': return readChoice(info, raw);
    case 'multichoice': if (!Array.isArray(raw)) throw bad(); return raw.length === 0 ? null : Object.freeze(raw.map((entry) => readChoice(info, entry)));
    case 'lookup': case 'polymorphic-lookup': case 'partylist': {
      if (!Array.isArray(raw)) throw bad();
      const refs = raw.map((entry) => {
        const found = refOf(entry);
        if (found === undefined || !info.targets!.includes(found.entity)) throw bad();
        return found;
      });
      if (refs.length === 0) return null;
      if (info.kind === 'partylist') return Object.freeze(refs);
      if (refs.length !== 1) throw bad();
      return info.kind === 'lookup' ? refs[0]!.id : refs[0];
    }
    default: if (typeof raw !== 'number' || !Number.isFinite(raw)) throw bad(); return raw;
  }
}

const checked = (value: unknown, allowed: readonly string[], info: FieldSpecInfo, operation: string): string => {
  if (typeof value !== 'string' || !allowed.includes(value)) throw invalidArgument(operation, [info.name]);
  return value;
};
const handler = (value: unknown, info: FieldSpecInfo, operation: string): ((...args: never[]) => unknown) => {
  if (typeof value !== 'function') throw invalidArgument(operation, [info.name]);
  return value as (...args: never[]) => unknown;
};

/** Host controls bound to the attribute (`attribute.controls.get()`); the field never invents a control. */
function controlsOf(attribute: unknown, operation: string): readonly unknown[] {
  const found = call<unknown>(part(attribute, 'controls'), 'get');
  if (!Array.isArray(found)) throw invalidResult(operation);
  return found;
}

/** Control and field notification input, validated before any host call. */
export function checkNotification(value: unknown, operation: string): ControlNotification {
  if (typeof value !== 'object' || value === null) throw invalidArgument(operation);
  onlyKeys(value, ['id', 'level', 'message', 'actions'], operation);
  const { id, level, message, actions } = value as { readonly id?: unknown; readonly level?: unknown; readonly message?: unknown; readonly actions?: unknown };
  const validActions = actions === undefined || (level === 'RECOMMENDATION' && Array.isArray(actions) && actions.length <= 16 && actions.every((action) => typeof action === 'object' && action !== null && isText((action as Rec).message, 1_024) && Array.isArray((action as Rec).actions) && ((action as Rec).actions as unknown[]).length <= 16 && ((action as Rec).actions as unknown[]).every((callback) => typeof callback === 'function')));
  if (!isText(id, 256) || (level !== 'ERROR' && level !== 'RECOMMENDATION') || !isText(message, 5_000) || !validActions) throw invalidArgument(operation);
  return value as ControlNotification;
}

/**
 * Sets one notification on one host control and reports the host's boolean evidence. The two levels use the two documented host calls and never
 * each other's: `ERROR` is `setNotification`, which the host documents as blocking the form save; `RECOMMENDATION` is `addNotification` with the
 * recommendation level, with action buttons only when the caller supplied them, and is advisory. `applied` is `true` only when the host answered `true`.
 */
export function controlNotification(control: unknown, notification: ControlNotification): NotificationResult {
  if (notification.level === 'ERROR') return { applied: applied(call(control, 'setNotification', notification.message, notification.id), 'setNotification') };
  const actions = notification.actions;
  return {
    applied: applied(call(control, 'addNotification', {
      messages: [notification.message], notificationLevel: 'RECOMMENDATION', uniqueId: notification.id,
      ...(actions === undefined ? {} : { actions: actions.map((action) => ({ message: action.message, actions: [...action.actions] })) }),
    }), 'addNotification'),
  };
}
export const clearControlNotification = (control: unknown, id: string): NotificationResult => ({ applied: applied(call(control, 'clearNotification', id), 'clearNotification') });

/**
 * The runtime field handle. `attribute` is the host Attribute. The public `FieldHandleOf` type decides which members exist for a kind
 * (a read-only field has no `setValue`); the runtime keeps a rejecting `setValue` so a JavaScript caller gets a stable error, not a TypeError.
 */
export function createField(info: FieldSpecInfo, attribute: unknown): Rec {
  const name = info.name;
  const fanout = (operation: string, each: (control: unknown) => NotificationResult): readonly NotificationResult[] => controlsOf(attribute, operation).map(each);
  const lookupControls = (operation: string): readonly unknown[] => {
    const controls = controlsOf(attribute, operation).filter((control) => has(control, 'addPreSearch'));
    if (controls.length === 0) throw capabilityUnavailable(operation, [name]);
    return controls;
  };
  const handle: Record<string, unknown> = {
    kind: info.kind,
    getValue: () => decode(info, call(attribute, 'getValue')),
    setValue(value: unknown, options?: unknown) {
      if (!info.settable) throw xrmError('FIELD_READONLY', 'field.setValue', [name]);
      const checkedOptions = checkSetOptions(info, options);
      const encoded = encode(info, value, checkedOptions);
      call(attribute, 'setValue', encoded);
      if (checkedOptions.fireOnChange === true) call(attribute, 'fireOnChange');
    },
    isDirty: () => call<unknown>(attribute, 'getIsDirty') === true,
    getRequiredLevel: () => checked(call(attribute, 'getRequiredLevel'), LEVELS, info, 'field.getRequiredLevel'),
    setRequiredLevel: (level: unknown) => { call(attribute, 'setRequiredLevel', checked(level, LEVELS, info, 'field.setRequiredLevel')); },
    getSubmitMode: () => checked(call(attribute, 'getSubmitMode'), SUBMIT, info, 'field.getSubmitMode'),
    setSubmitMode: (mode: unknown) => { call(attribute, 'setSubmitMode', checked(mode, SUBMIT, info, 'field.setSubmitMode')); },
    onChange(callback: unknown): Disposer {
      const registered = handler(callback, info, 'field.onChange');
      call(attribute, 'addOnChange', registered);
      return disposer(() => { call(attribute, 'removeOnChange', registered); });
    },
    fireOnChange: () => { call(attribute, 'fireOnChange'); },
    notifications: Object.freeze({
      set: (notification: unknown) => { const input = checkNotification(notification, 'field.notifications.set'); return fanout('field.notifications.set', (control) => controlNotification(control, input)); },
      clear: (id: unknown) => { if (!isText(id, 256)) throw invalidArgument('field.notifications.clear', [name]); return fanout('field.notifications.clear', (control) => clearControlNotification(control, id)); },
    }),
  };
  if (info.kind === 'datetime') handle.behavior = info.field?.behavior;
  if (info.targets) {
    handle.preSearch = (callback: unknown): Disposer => {
      const registered = handler(callback, info, 'field.preSearch');
      const controls = lookupControls('field.preSearch');
      const added: unknown[] = [];
      try { for (const control of controls) { call(control, 'addPreSearch', registered); added.push(control); } }
      catch (error) { for (const control of added) call(control, 'removePreSearch', registered); throw error; }
      return disposer(() => { for (const control of added) call(control, 'removePreSearch', registered); });
    };
    handle.addCustomFilter = (filter: unknown, entity?: unknown): void => {
      if (!isText(filter, 16_384) || /<!(?:DOCTYPE|ENTITY)/i.test(filter) || (entity !== undefined && (typeof entity !== 'string' || !info.targets!.includes(entity)))) throw invalidArgument('field.addCustomFilter', [name]);
      const target = entity ?? (info.targets!.length === 1 ? info.targets![0] : undefined);
      for (const control of lookupControls('field.addCustomFilter')) call(control, 'addCustomFilter', filter, target);
    };
    handle.addCustomView = (view: unknown): void => {
      const input = checkCustomView(info, view);
      for (const control of lookupControls('field.addCustomView')) call(control, 'addCustomView', input.viewId, input.entityName, input.viewDisplayName, input.fetchXml, input.layoutXml, input.isDefault);
    };
    handle.getDefaultView = (): string | null => guidOf(call(lookupControls('field.getDefaultView')[0], 'getDefaultView')) ?? null;
    handle.setDefaultView = (viewId: unknown): void => {
      const id = guidOf(viewId);
      if (id === undefined) throw invalidArgument('field.setDefaultView', [name]);
      for (const control of lookupControls('field.setDefaultView')) call(control, 'setDefaultView', hostGuid(id));
    };
  }
  attributeMembers(info, attribute, handle);
  return Object.freeze(handle);
}

// C1: attribute members. Each member exists only for the kinds its documentation covers; every host result is validated before it is returned.
const C1_FORMATS = ['date', 'datetime', 'duration', 'email', 'language', 'none', 'phone', 'text', 'textarea', 'tickersymbol', 'timezone', 'url'];
const C1_NUMERIC = ['integer', 'number', 'decimal'];
const C1_LOOKUP = ['lookup', 'polymorphic-lookup', 'partylist'];
const C1_CHOICE = ['choice', 'multichoice'];
function optionOf(info: FieldSpecInfo, raw: unknown, operation: string): { readonly text: string; readonly value: number } {
  const text = read(raw, 'text', operation);
  const value = read(raw, 'value', operation);
  const domain = info.field?.domain as { readonly values: readonly number[] } | undefined;
  if (typeof text !== 'string' || typeof value !== 'number' || !Number.isSafeInteger(value) || (domain !== undefined && !domain.values.includes(value))) throw invalidResult(operation, [info.name]);
  return Object.freeze({ text, value });
}

/** Attribute members of the typed handle. Each is added only for the descriptor kinds the host documents it for; the rest are not on the handle at all. */
function attributeMembers(info: FieldSpecInfo, attribute: unknown, handle: Record<string, unknown>): void {
  const name = info.name;
  const op = (member: string) => `field.${member}`;
  handle.getFormat = () => {
    const raw = call(attribute, 'getFormat');
    if (raw !== null && (typeof raw !== 'string' || !C1_FORMATS.includes(raw))) throw invalidResult(op('getFormat'), [name]);
    return raw;
  };
  handle.getName = () => {
    const raw = call(attribute, 'getName');
    if (typeof raw !== 'string' || raw === '') throw invalidResult(op('getName'), [name]);
    return raw;
  };
  handle.getUserPrivilege = () => {
    const privilege = call(attribute, 'getUserPrivilege');
    const canRead = read(privilege, 'canRead', op('getUserPrivilege'));
    const canUpdate = read(privilege, 'canUpdate', op('getUserPrivilege'));
    const canCreate = read(privilege, 'canCreate', op('getUserPrivilege'));
    if (typeof canRead !== 'boolean' || typeof canUpdate !== 'boolean' || typeof canCreate !== 'boolean') throw invalidResult(op('getUserPrivilege'), [name]);
    return Object.freeze({ canRead, canUpdate, canCreate });
  };
  handle.isValid = () => applied(call(attribute, 'isValid'), op('isValid'));
  handle.setIsValid = (valid: unknown, message?: unknown): void => {
    if (typeof valid !== 'boolean' || (message !== undefined && !isText(message, 1_024))) throw invalidArgument(op('setIsValid'), [name]);
    if (message === undefined) call(attribute, 'setIsValid', valid);
    else call(attribute, 'setIsValid', valid, message);
  };
  if (info.kind === 'boolean' || info.kind === 'choice') {
    handle.getInitialValue = () => {
      const raw = call(attribute, 'getInitialValue');
      if (typeof raw !== 'number' || !Number.isFinite(raw)) throw invalidResult(op('getInitialValue'), [name]);
      return raw;
    };
  }
  if (C1_LOOKUP.includes(info.kind)) handle.getIsPartyList = () => applied(call(attribute, 'getIsPartyList'), op('getIsPartyList'));
  if (C1_NUMERIC.includes(info.kind)) {
    const optionalNumber = (member: string, raw: unknown, integer: boolean): number | null => {
      if (raw === null) return null;
      if (typeof raw !== 'number' || !Number.isFinite(raw) || (integer && (!Number.isInteger(raw) || raw < 0))) throw invalidResult(op(member), [name]);
      return raw;
    };
    handle.getMax = () => optionalNumber('getMax', call(attribute, 'getMax'), false);
    handle.getMin = () => optionalNumber('getMin', call(attribute, 'getMin'), false);
    handle.getPrecision = () => optionalNumber('getPrecision', call(attribute, 'getPrecision'), true);
    handle.setPrecision = (precision: unknown): void => {
      if (typeof precision !== 'number' || !Number.isSafeInteger(precision) || precision < 0) throw invalidArgument(op('setPrecision'), [name]);
      call(attribute, 'setPrecision', precision);
    };
  }
  if (info.kind === 'text') {
    handle.getMaxLength = () => {
      const raw = call(attribute, 'getMaxLength');
      if (raw === null) return null;
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) throw invalidResult(op('getMaxLength'), [name]);
      return raw;
    };
  }
  if (C1_CHOICE.includes(info.kind)) {
    const domain = info.field?.domain as { readonly values: readonly number[] };
    const isMulti = info.kind === 'multichoice';
    handle.getOptions = () => {
      const raw = call(attribute, 'getOptions');
      if (!Array.isArray(raw)) throw invalidResult(op('getOptions'), [name]);
      return Object.freeze(raw.map((entry) => optionOf(info, entry, op('getOptions'))));
    };
    handle.getOption = (valueOrText: unknown) => {
      if (typeof valueOrText === 'number' && !domain.values.includes(valueOrText)) throw xrmError('CHOICE_DOMAIN_INVALID', op('getOption'), [name]);
      if (typeof valueOrText !== 'number' && !isText(valueOrText, 1_024)) throw invalidArgument(op('getOption'), [name]);
      const raw = call(attribute, 'getOption', valueOrText);
      return raw === null ? null : optionOf(info, raw, op('getOption'));
    };
    handle.getSelectedOption = () => {
      const raw = call(attribute, 'getSelectedOption');
      if (raw === null) return null;
      if (!isMulti) return optionOf(info, raw, op('getSelectedOption'));
      if (!Array.isArray(raw)) throw invalidResult(op('getSelectedOption'), [name]);
      return raw.length === 0 ? null : Object.freeze(raw.map((entry) => optionOf(info, entry, op('getSelectedOption'))));
    };
    handle.getText = () => {
      const raw = call(attribute, 'getText');
      if (raw !== null && typeof raw !== 'string') throw invalidResult(op('getText'), [name]);
      return raw;
    };
  }
}

/** The host attribute for a descriptor member, or undefined when the host form has none. A type contradiction is descriptor drift, not absence. */
export function hostAttribute(formContext: unknown, info: FieldSpecInfo): unknown {
  const attribute = call<unknown>(formContext, 'getAttribute', info.host);
  if (attribute === null || attribute === undefined) return undefined;
  if (has(attribute, 'getAttributeType') && !(HOST_TYPES[info.kind] ?? '').split('|').includes(call<unknown>(attribute, 'getAttributeType') as string)) throw xrmError('FORM_ATTRIBUTE_MISMATCH', 'form.field', [info.name]);
  return attribute;
}

/** A read-only value view (quick-view fields): the typed getter and the kind, never a setter. */
export function createReader(info: FieldSpecInfo, attribute: unknown): Rec {
  return Object.freeze({ kind: info.kind, getValue: () => decode(info, call(attribute, 'getValue')) });
}
