/**
 * The form handle: descriptor-correlated access to host fields, controls, tabs, sections, quick views and subgrids, plus the form lifecycle.
 * Membership is the descriptor's, presence is the host's: a required member the host does not have fails with a stable FORM_* error, and the
 * `try*` variants return `undefined` for it. Nothing is cached; every call reads the host form context it was bound to.
 */
import { applied, call, callAsync, checkSignal, has, isObject, part, registration } from './host.js';
import { xrmError, type XrmErrorCode, invalidResult, invalidArgument, capabilityUnavailable } from './errors.js';
import { guidOf, isText, onlyKeys, refOf } from './values.js';
import { isFormDescriptor, type EntityShape } from './descriptor.js';
import { checkNotification, clearControlNotification, controlNotification, createField, createReader, fieldInfo, hostAttribute } from './field.js';
import { createGrid } from './grid.js';
import { controlExtension } from './control-ext.js';
import { createProcess } from './process.js';
import type { AnyFormDescriptor } from './descriptor-types.js';
import type { FormType } from './types.js';
import type { FormRecordEntity } from './types-form-ui.js';

type Rec = Readonly<Record<string, unknown>>;
type Members = Readonly<Record<string, unknown>>;
const FORM_LEVELS = ['ERROR', 'WARNING', 'INFO'];
/** `ui.getFormType()` integers, as the Client API documents them. Any other integer is kept as `UnrecognizedValue`. */
const FORM_TYPES = new Map<number, FormType>([[0, 'undefined'], [1, 'create'], [2, 'update'], [3, 'readOnly'], [4, 'disabled'], [6, 'bulkEdit']]);

function formTypeOf(raw: unknown): FormType {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) throw invalidResult('form.getFormType');
  return FORM_TYPES.get(raw) ?? { kind: 'unrecognized', value: raw };
}

/** A viewport measurement from `ui.getViewPortHeight()` or `ui.getViewPortWidth()`: a non-negative finite number, else HOST_RESULT_INVALID. */
function viewPortOf(ui: unknown, name: 'getViewPortHeight' | 'getViewPortWidth'): number {
  const size = call<unknown>(ui, name);
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) throw invalidResult(`form.${name}`);
  return size;
}

/** The FormContext behind an execution context, or the FormContext itself. */
export function resolveFormContext(context: unknown): unknown {
  const formContext = has(context, 'getFormContext') ? call<unknown>(context, 'getFormContext') : context;
  if (!isObject(formContext) || !isObject(Reflect.get(formContext, 'data')) || !isObject(Reflect.get(formContext, 'ui'))) throw xrmError('HOST_CONTEXT_INVALID', 'form');
  return formContext;
}

function owns(members: object, name: unknown): name is string {
  return typeof name === 'string' && Object.hasOwn(members, name);
}
function member(members: object, name: unknown, operation: string): string {
  if (!owns(members, name)) throw xrmError('FORM_MEMBER_UNKNOWN', operation);
  return name;
}

/** An absent host member: `required` throws the stable code, otherwise `undefined`. */
function present<Value>(value: Value | null | undefined, required: boolean, code: XrmErrorCode, operation: string, name: string): Value | undefined {
  if (value === null || value === undefined) {
    if (required) throw xrmError(code, operation, [name]);
    return undefined;
  }
  return value;
}

/** A collection get-by-name (`ui.tabs.get(name)`): the host may answer null/undefined for an absent member. */
function lookup(owner: unknown, collection: string, name: string): unknown {
  return call<unknown>(part(owner, collection), 'get', name);
}

/** A text host answer (a name or label): anything but a string is HOST_RESULT_INVALID. */
function textOf(value: unknown, operation: string): string {
  if (typeof value !== 'string') throw invalidResult(operation);
  return value;
}

/** A label argument: a string of at most 4,096 characters, otherwise XRM_ARGUMENT_INVALID. */
function labelOf(value: unknown, operation: string): string {
  if (typeof value !== 'string' || value.length > 4_096) throw invalidArgument(operation);
  return value;
}

function booleanOf(value: unknown, operation: string): boolean {
  if (typeof value !== 'boolean') throw invalidArgument(operation);
  return value;
}

const CONTENT_TYPES: readonly string[] = ['cardSections', 'singleComponent'];

/** A tab content type from `getContentType()`: only the two documented values are accepted. */
function contentTypeOf(value: unknown, operation: string): string {
  const type = textOf(value, operation);
  if (!CONTENT_TYPES.includes(type)) throw invalidResult(operation);
  return type;
}

/** A navigation item (`formContext.ui.navigation.items`): the documented members, each host answer validated. */
function navigationItemOf(item: unknown, name: string): Rec {
  return Object.freeze({
    name,
    getId: () => textOf(call(item, 'getId'), 'navigation.item.getId'),
    getLabel: () => textOf(call(item, 'getLabel'), 'navigation.item.getLabel'),
    setLabel: (label: unknown) => { call(item, 'setLabel', labelOf(label, 'navigation.item.setLabel')); },
    getVisible: () => call<unknown>(item, 'getVisible') === true,
    setVisible: (visible: unknown) => { call(item, 'setVisible', booleanOf(visible, 'navigation.item.setVisible')); },
    setFocus: () => { call(item, 'setFocus'); },
  });
}

/** A form selector item (`formSelector.getCurrentItem()` or `formSelector.items.get(name)`): the documented read members and setVisible. */
function formItemOf(item: unknown): Rec {
  return Object.freeze({
    getId: () => textOf(call(item, 'getId'), 'formSelector.item.getId'),
    getLabel: () => textOf(call(item, 'getLabel'), 'formSelector.item.getLabel'),
    getVisible: () => call<unknown>(item, 'getVisible') === true,
    setVisible: (visible: unknown) => { call(item, 'setVisible', booleanOf(visible, 'formSelector.item.setVisible')); },
    /* Microsoft documents `formItem.navigate()` with no parameters and no return value; the host method must exist. */
    navigate: () => {
      if (!has(item, 'navigate')) throw capabilityUnavailable('formSelector.item.navigate');
      call(item, 'navigate');
    },
  });
}

/** `formContext.ui.navigation.items.get(name)`. The required form throws for an absent item; the try form answers undefined. */
function navigationItemLookup(ui: unknown, name: unknown, required: boolean): Rec | undefined {
  if (!isText(name, 256)) throw invalidArgument('form.navigationItem');
  const navigation = required ? part(ui, 'navigation') : Reflect.get(ui as object, 'navigation');
  if (!isObject(navigation)) {
    if (required) throw xrmError('FORM_NAVIGATION_ITEM_MISSING', 'form.navigationItem', [name]);
    return undefined;
  }
  const item = present(call<unknown>(part(navigation, 'items'), 'get', name), required, 'FORM_NAVIGATION_ITEM_MISSING', 'form.navigationItem', name);
  return item === undefined ? undefined : navigationItemOf(item, name);
}

/** `formContext.ui.formSelector`: getCurrentItem answers undefined when the host answers null (one form only). */
function formSelectorOf(ui: unknown): Rec {
  const selector = (): unknown => part(ui, 'formSelector');
  return Object.freeze({
    getCurrentItem: () => {
      const item = call<unknown>(selector(), 'getCurrentItem');
      if (item === null || item === undefined) return undefined;
      if (!isObject(item)) throw invalidResult('formSelector.getCurrentItem');
      return formItemOf(item);
    },
    items: Object.freeze({
      get: (name: unknown) => {
        if (!isText(name, 256)) throw invalidArgument('formSelector.items.get');
        const item = call<unknown>(part(selector(), 'items'), 'get', name);
        if (item === null || item === undefined) return undefined;
        if (!isObject(item)) throw invalidResult('formSelector.items.get');
        return formItemOf(item);
      },
    }),
  });
}

function controlHandle(name: string, control: unknown): Rec {
  const notifications = Object.freeze({
    set: (notification: unknown) => controlNotification(control, checkNotification(notification, 'control.notifications.set')),
    clear: (id: unknown) => { if (!isText(id, 256)) throw invalidArgument('control.notifications.clear', [name]); return clearControlNotification(control, id); },
  });
  const flag = (getter: string): (() => boolean) => () => call<unknown>(control, getter) === true;
  const setFlag = (operation: string, setter: string) => (value: unknown): void => {
    if (typeof value !== 'boolean') throw invalidArgument(operation, [name]);
    call(control, setter, value);
  };
  return Object.freeze({
    name,
    getVisible: flag('getVisible'),
    setVisible: setFlag('control.setVisible', 'setVisible'),
    getDisabled: flag('getDisabled'),
    setDisabled: setFlag('control.setDisabled', 'setDisabled'),
    getLabel: () => {
      const label = call<unknown>(control, 'getLabel');
      if (typeof label !== 'string') throw invalidResult('control.getLabel', [name]);
      return label;
    },
    setLabel: (label: unknown) => { if (typeof label !== 'string' || label.length > 4_096) throw invalidArgument('control.setLabel', [name]); call(control, 'setLabel', label); },
    setFocus: () => { call(control, 'setFocus'); },
    notifications,
    ...controlExtension(name, control),
  });
}

function visibilityHandle(host: unknown): Record<string, unknown> {
  return {
    getVisible: () => call<unknown>(host, 'getVisible') === true,
    setVisible: (value: unknown) => { if (typeof value !== 'boolean') throw invalidArgument('setVisible'); call(host, 'setVisible', value); },
  };
}

export interface FormBinding { readonly formContext: unknown; readonly descriptor: AnyFormDescriptor }

/** Binds a descriptor to the host form: checks the actual entity (and form identity where the host exposes it) before any member is handed out. */
export function createForm(context: unknown, descriptor: unknown, registered: Members): Rec {
  if (!isFormDescriptor(descriptor)) throw xrmError('FORM_DESCRIPTOR_INVALID', 'form');
  const entity = descriptor.entity as EntityShape;
  if (registered[entity.header.logicalName] !== entity) throw xrmError('FORM_SCHEMA_MISMATCH', 'form');
  const formContext = resolveFormContext(context);
  const data = part(formContext, 'data');
  const ui = part(formContext, 'ui');
  const hostEntity = Reflect.get(data, 'entity');
  if (has(hostEntity, 'getEntityName') && call<unknown>(hostEntity, 'getEntityName') !== entity.header.logicalName) throw xrmError('FORM_ENTITY_MISMATCH', 'form');
  const selector = Reflect.get(ui, 'formSelector');
  if (descriptor.id !== undefined && has(selector, 'getCurrentItem')) {
    const item = call<unknown>(selector, 'getCurrentItem');
    if (has(item, 'getId') && guidOf(call(item, 'getId')) !== descriptor.id) throw xrmError('FORM_ENTITY_MISMATCH', 'form');
  }

  const shape = { entity, attributes: descriptor.attributes, partyLists: descriptor.partyLists };
  const fieldOf = (name: unknown, required: boolean) => {
    const key = member({ ...descriptor.attributes, ...descriptor.partyLists }, name, 'form.field');
    const info = fieldInfo(shape, key)!;
    const attribute = present(hostAttribute(formContext, info), required, 'FORM_ATTRIBUTE_MISSING', 'form.field', key);
    return attribute === undefined ? undefined : createField(info, attribute);
  };
  const controlOf = (name: unknown, required: boolean) => {
    const key = member(descriptor.controls, name, 'form.control');
    const control = present(call<unknown>(formContext, 'getControl', key), required, 'FORM_CONTROL_MISSING', 'form.control', key);
    return control === undefined ? undefined : controlHandle(key, control);
  };
  const tabOf = (name: unknown, required: boolean) => {
    const key = member(descriptor.tabs, name, 'form.tab');
    const tab = present(lookup(ui, 'tabs', key), required, 'FORM_TAB_MISSING', 'form.tab', key);
    if (tab === undefined) return undefined;
    const sections = (descriptor.tabs as Readonly<Record<string, { readonly sections: Members }>>)[key]!.sections;
    const sectionOf = (sectionName: unknown, sectionRequired: boolean) => {
      const sectionKey = member(sections, sectionName, 'tab.section');
      const section = present(lookup(tab, 'sections', sectionKey), sectionRequired, 'FORM_SECTION_MISSING', 'tab.section', sectionKey);
      if (section === undefined) return undefined;
      const names = (sections as Readonly<Record<string, { readonly controls: readonly string[] }>>)[sectionKey]!.controls;
      return Object.freeze({
        ...visibilityHandle(section),
        getName: () => textOf(call(section, 'getName'), 'tab.section.getName'),
        getLabel: () => textOf(call(section, 'getLabel'), 'tab.section.getLabel'),
        /* Microsoft: `section.getParent()` returns the containing tab; the handle exposes its name. */
        parentTab: () => textOf(call(call(section, 'getParent'), 'getName'), 'tab.section.parentTab'),
        setLabel: (label: unknown) => { call(section, 'setLabel', labelOf(label, 'tab.section.setLabel')); },
        controls: () => Object.freeze(names.map((controlName) => controlHandle(controlName, present(lookup(section, 'controls', controlName), true, 'FORM_CONTROL_MISSING', 'section.controls', controlName)))),
      });
    };
    return Object.freeze({
      ...visibilityHandle(tab),
      getName: () => textOf(call(tab, 'getName'), 'tab.getName'),
      getLabel: () => textOf(call(tab, 'getLabel'), 'tab.getLabel'),
      setLabel: (label: unknown) => { call(tab, 'setLabel', labelOf(label, 'tab.setLabel')); },
      setFocus: () => { call(tab, 'setFocus'); },
      getContentType: () => contentTypeOf(call(tab, 'getContentType'), 'tab.getContentType'),
      setContentType: (value: unknown) => {
        if (typeof value !== 'string' || !CONTENT_TYPES.includes(value)) throw invalidArgument('tab.setContentType', [key]);
        call(tab, 'setContentType', value);
      },
      getExpanded: () => call<unknown>(tab, 'getDisplayState') === 'expanded',
      setExpanded: (expanded: unknown) => { if (typeof expanded !== 'boolean') throw invalidArgument('tab.setExpanded', [key]); call(tab, 'setDisplayState', expanded ? 'expanded' : 'collapsed'); },
      section: (sectionName: unknown) => sectionOf(sectionName, true),
      trySection: (sectionName: unknown) => sectionOf(sectionName, false),
      onStateChange: registration('tab.onStateChange', () => tab, 'addTabStateChange', 'removeTabStateChange'),
    });
  };
  const quickViewOf = (name: unknown, required: boolean) => {
    const key = member(descriptor.quickViews, name, 'form.quickView');
    const view = present(lookup(ui, 'quickForms', key), required, 'FORM_QUICKVIEW_MISSING', 'form.quickView', key);
    if (view === undefined) return undefined;
    const spec = (descriptor.quickViews as Readonly<Record<string, { readonly entity: EntityShape; readonly fields: readonly string[] }>>)[key]!;
    return Object.freeze({
      isLoaded: () => call<unknown>(view, 'isLoaded') === true,
      getName: () => textOf(call(view, 'getName'), 'quickView.getName'),
      /* Microsoft: quick view `getParent()` returns the containing section; the handle exposes its name. */
      getParent: () => textOf(call(call(view, 'getParent'), 'getName'), 'quickView.getParent'),
      getControlType: () => textOf(call(view, 'getControlType'), 'quickView.getControlType'),
      getLabel: () => textOf(call(view, 'getLabel'), 'quickView.getLabel'),
      setLabel: (label: unknown) => { call(view, 'setLabel', labelOf(label, 'quickView.setLabel')); },
      getVisible: () => call<unknown>(view, 'getVisible') === true,
      setVisible: (visible: unknown) => { call(view, 'setVisible', booleanOf(visible, 'quickView.setVisible')); },
      getDisabled: () => call<unknown>(view, 'getDisabled') === true,
      setDisabled: (disabled: unknown) => { call(view, 'setDisabled', booleanOf(disabled, 'quickView.setDisabled')); },
      refresh: () => { call(view, 'refresh'); },
      setFocus: () => { call(view, 'setFocus'); },
      field(fieldName: unknown) {
        if (typeof fieldName !== 'string' || !spec.fields.includes(fieldName)) throw xrmError('FORM_MEMBER_UNKNOWN', 'quickView.field', [key]);
        if (call<unknown>(view, 'isLoaded') !== true) throw xrmError('FORM_QUICKVIEW_NOT_LOADED', 'quickView.field', [key]);
        const host = (spec.entity.fields[fieldName] as { readonly logicalName: string }).logicalName;
        const control = present(call<unknown>(view, 'getControl', host), true, 'FORM_CONTROL_MISSING', 'quickView.field', fieldName);
        const attribute = present(call<unknown>(control, 'getAttribute'), true, 'FORM_ATTRIBUTE_MISSING', 'quickView.field', fieldName);
        return createReader(fieldInfo({ entity: spec.entity, attributes: { [fieldName]: true }, partyLists: {} }, fieldName)!, attribute);
      },
    });
  };
  const subgridOf = (name: unknown, required: boolean) => {
    const key = member(descriptor.subgrids, name, 'form.subgrid');
    const control = present(call<unknown>(formContext, 'getControl', key), required, 'FORM_SUBGRID_MISSING', 'form.subgrid', key);
    if (control === undefined) return undefined;
    if (!has(control, 'getGrid')) throw xrmError('FORM_SUBGRID_MISSING', 'form.subgrid', [key]);
    const target = (descriptor.subgrids as Readonly<Record<string, { readonly target?: EntityShape }>>)[key]!.target;
    return createGrid(control, target?.header.logicalName);
  };

  const formNotifications = Object.freeze({
    set(notification: unknown) {
      if (typeof notification !== 'object' || notification === null) throw invalidArgument('form.notifications.set');
      onlyKeys(notification, ['id', 'level', 'message'], 'form.notifications.set');
      const { id, level, message } = notification as { readonly id?: unknown; readonly level?: unknown; readonly message?: unknown };
      if (!isText(id, 256) || typeof level !== 'string' || !FORM_LEVELS.includes(level) || !isText(message, 5_000)) throw invalidArgument('form.notifications.set');
      return { applied: applied(call(ui, 'setFormNotification', message, level, id), 'setFormNotification') };
    },
    clear(id: unknown) {
      if (!isText(id, 256)) throw invalidArgument('form.notifications.clear');
      return { applied: applied(call(ui, 'clearFormNotification', id), 'clearFormNotification') };
    },
  });

  return Object.freeze({
    field: (name: unknown) => fieldOf(name, true),
    tryField: (name: unknown) => fieldOf(name, false),
    control: (name: unknown) => controlOf(name, true),
    tryControl: (name: unknown) => controlOf(name, false),
    tab: (name: unknown) => tabOf(name, true),
    tryTab: (name: unknown) => tabOf(name, false),
    quickView: (name: unknown) => quickViewOf(name, true),
    tryQuickView: (name: unknown) => quickViewOf(name, false),
    subgrid: (name: unknown) => subgridOf(name, true),
    trySubgrid: (name: unknown) => subgridOf(name, false),
    isDirty: () => call<unknown>(data, 'getIsDirty') === true,
    isValid: () => { const valid = call<unknown>(data, 'isValid'); if (typeof valid !== 'boolean') throw invalidResult('form.isValid'); return valid; },
    getFormType: () => formTypeOf(call(ui, 'getFormType')),
    getViewPortHeight: () => viewPortOf(ui, 'getViewPortHeight'),
    getViewPortWidth: () => viewPortOf(ui, 'getViewPortWidth'),
    get process() { return createProcess(data, ui); },
    get entity() { return recordEntityOf(data); },
    setFormEntityName: (name: unknown) => { if (!isText(name, 256)) throw invalidArgument('form.setFormEntityName'); call(ui, 'setFormEntityName', name); },
    navigationItem: (name: unknown) => navigationItemLookup(ui, name, true),
    tryNavigationItem: (name: unknown) => navigationItemLookup(ui, name, false),
    get formSelector() { return formSelectorOf(ui); },
    async save(options?: unknown): Promise<void> {
      const given = (options ?? {}) as { readonly saveMode?: unknown; readonly useSchedulingEngine?: unknown; readonly signal?: unknown };
      if (!isObject(given) || Array.isArray(given) || (given.saveMode !== undefined && !Number.isSafeInteger(given.saveMode)) || (given.useSchedulingEngine !== undefined && typeof given.useSchedulingEngine !== 'boolean')) throw invalidArgument('form.save');
      onlyKeys(given, ['saveMode', 'useSchedulingEngine', 'signal'], 'form.save');
      const signal = checkSignal(given.signal, 'form.save');
      /* The documented `data.save` options are independent and lower-case; an absent option is not sent, and no option is sent when none was given. */
      const hostOptions = { ...(given.saveMode === undefined ? {} : { saveMode: given.saveMode }), ...(given.useSchedulingEngine === undefined ? {} : { useSchedulingEngine: given.useSchedulingEngine }) };
      await callAsync(signal, data, 'save', ...(Object.keys(hostOptions).length === 0 ? [] : [hostOptions]));
    },
    async refresh(options?: unknown): Promise<void> {
      const given = (options ?? {}) as { readonly save?: unknown; readonly signal?: unknown };
      if (!isObject(given) || Array.isArray(given) || (given.save !== undefined && typeof given.save !== 'boolean')) throw invalidArgument('form.refresh');
      onlyKeys(given, ['save', 'signal'], 'form.refresh');
      await callAsync(checkSignal(given.signal, 'form.refresh'), data, 'refresh', given.save === true);
    },
    close: () => { call(ui, 'close'); },
    ribbon: Object.freeze({ refresh: (refreshAll?: unknown) => { if (refreshAll !== undefined && typeof refreshAll !== 'boolean') throw invalidArgument('form.ribbon.refresh'); call(ui, 'refreshRibbon', refreshAll); } }),
    notifications: formNotifications,
    onLoad: registration('form.onLoad', () => ui, 'addOnLoad', 'removeOnLoad'),
    onDataLoad: registration('form.onDataLoad', () => data, 'addOnLoad', 'removeOnLoad'),
    onSave: registration('form.onSave', () => part(data, 'entity'), 'addOnSave', 'removeOnSave'),
    onPostSave: registration('form.onPostSave', () => part(data, 'entity'), 'addOnPostSave', 'removeOnPostSave'),
    native: formContext,
  });
}

/** The `formContext.data.entity` record handle: synchronous reads of the open record. Each host answer is validated; nothing is saved or retrieved here. */
function recordEntityOf(data: unknown): Rec {
  const entity = part(data, 'entity');
  const text = (value: unknown, operation: string): string => {
    if (typeof value !== 'string' || value === '') throw invalidResult(operation);
    return value;
  };
  return Object.freeze({
    entityName: () => text(call(entity, 'getEntityName'), 'form.entity.entityName'),
    id: () => { const id = guidOf(call(entity, 'getId')); if (id === undefined) throw invalidResult('form.entity.id'); return id; },
    reference: () => { const ref = refOf(call(entity, 'getEntityReference')); if (ref === undefined) throw invalidResult('form.entity.reference'); return ref; },
    primaryAttributeValue: () => text(call(entity, 'getPrimaryAttributeValue'), 'form.entity.primaryAttributeValue'),
    isDirty: () => applied(call(entity, 'getIsDirty'), 'form.entity.isDirty'),
    isValid: () => applied(call(entity, 'isValid'), 'form.entity.isValid'),
    dataXml: () => text(call(entity, 'getDataXml'), 'form.entity.dataXml'),
  });
}
