/**
 * Control extension members: standard output members, choice, lookup, iframe, knowledge base search, and the refresh of timer and timeline.
 * Each member is added to every control handle; a host method the control does not have fails with HOST_CAPABILITY_UNAVAILABLE through `call`.
 * Results are validated against the documented shape. Compile-time kinds come from the bound field (see `types.ts`).
 */
import { call, isObject, registration, type Disposer } from './host.js';
import { invalidArgument, invalidResult } from './errors.js';
import { isText } from './values.js';
import type { ChoiceOption, ControlType, KnowledgeBaseResult, LookupTag, LookupTagClick, OpenSearchOutcome, TimerState } from './types-controls.js';

type Rec = Readonly<Record<string, unknown>>;

const CONTROL_TYPES = new Set<string>(['standard', 'iframe', 'kbsearch', 'lookup', 'choices', 'notes', 'choice', 'quickform', 'formcomponent', 'subgrid', 'timercontrol', 'timelinewall', 'webresource']);
const isControlType = (value: string): value is ControlType => CONTROL_TYPES.has(value) || /^custom(control|subgrid):.+$/.test(value);
/** An integer that is zero or positive; the only numeric rule the docs state for these members. */
const isNonNegativeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function optionOf(raw: unknown, operation: string, name: string): ChoiceOption {
  const text = isObject(raw) ? Reflect.get(raw, 'text') : undefined;
  const value = isObject(raw) ? Reflect.get(raw, 'value') : undefined;
  if (typeof text !== 'string' || !isNonNegativeInteger(value)) throw invalidResult(operation, [name]);
  return Object.freeze({ text, value });
}

const TIMER_STATES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const isTimerState = (value: unknown): value is TimerState => typeof value === 'number' && TIMER_STATES.includes(value);

/** Decodes the KBSearchResult properties the controls reference documents; a missing or mistyped property is a host-result error. */
function searchResultOf(raw: unknown, operation: string, name: string): KnowledgeBaseResult {
  const read = (key: string): unknown => (isObject(raw) ? Reflect.get(raw, key) : undefined);
  const text = (key: string): string => {
    const value = read(key);
    if (typeof value !== 'string') throw invalidResult(operation, [name]);
    return value;
  };
  const count = (key: string): number => {
    const value = read(key);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw invalidResult(operation, [name]);
    return value;
  };
  const flag = (key: string): boolean => {
    const value = read(key);
    if (typeof value !== 'boolean') throw invalidResult(operation, [name]);
    return value;
  };
  const date = (key: string): Date => {
    const value = read(key);
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw invalidResult(operation, [name]);
    return new Date(value.getTime());
  };
  return Object.freeze({
    answer: text('answer'),
    articleId: text('articleId'),
    articleUid: text('articleUid'),
    attachmentCount: count('attachmentCount'),
    createdOn: date('createdOn'),
    expiredDate: date('expiredDate'),
    folderHref: text('folderHref'),
    href: text('href'),
    isAssociated: flag('isAssociated'),
    lastModifiedOn: date('lastModifiedOn'),
    publicUrl: text('publicUrl'),
    published: flag('published'),
    question: text('question'),
    rating: count('rating'),
    searchBlurb: text('searchBlurb'),
    serviceDeskUri: text('serviceDeskUri'),
    timesViewed: count('timesViewed'),
  });
}

function lookupTagOf(raw: unknown, operation: string): LookupTag {
  const fields = ['name', 'id', 'entityType', 'fieldName'] as const;
  const values = fields.map((field) => (isObject(raw) ? Reflect.get(raw, field) : undefined));
  if (values.some((value) => typeof value !== 'string')) throw invalidResult(operation);
  const [name, id, entityType, fieldName] = values as [string, string, string, string];
  return Object.freeze({ name, id, entityType, fieldName });
}

/** Registration of a handler that the SDK wraps (lookup tag click): the same wrapper is passed to add and remove. */
function wrappedRegistration(operation: string, control: unknown, add: string, remove: string, wrap: (handler: (...args: never[]) => void) => (context: unknown) => void) {
  const wrappers = new Map<unknown, Array<(context: unknown) => void>>();
  return {
    add: (handler: unknown): Disposer => {
      if (typeof handler !== 'function') throw invalidArgument(operation);
      const wrapper = wrap(handler as (...args: never[]) => void);
      wrappers.set(handler, [...(wrappers.get(handler) ?? []), wrapper]);
      call(control, add, wrapper);
      return () => { call(control, remove, wrapper); };
    },
    remove: (handler: unknown): void => {
      if (typeof handler !== 'function') throw invalidArgument(operation);
      const stack = wrappers.get(handler) ?? [];
      const wrapper = stack.pop();
      if (stack.length === 0) wrappers.delete(handler); else wrappers.set(handler, stack);
      if (wrapper !== undefined) call(control, remove, wrapper);
    },
  };
}

/** Members added to every control handle. `name` is the descriptor name; the caller passes it through. */
export function controlExtension(name: string, control: unknown): Rec {
  const outputs = {
    getControlType: (): ControlType => {
      const raw = call<unknown>(control, 'getControlType');
      if (typeof raw !== 'string' || !isControlType(raw)) throw invalidResult('control.getControlType', [name]);
      return raw;
    },
    getOutputs: (): Readonly<Record<string, unknown>> => {
      const raw = call<unknown>(control, 'getOutputs');
      if (!isObject(raw) || Array.isArray(raw)) throw invalidResult('control.getOutputs', [name]);
      return Object.freeze(Object.fromEntries(Object.entries(raw)));
    },
    addOnOutputChange: registration('control.addOnOutputChange', () => control, 'addOnOutputChange', 'removeOnOutputChange'),
    removeOnOutputChange: (handler: unknown): void => {
      if (typeof handler !== 'function') throw invalidArgument('control.removeOnOutputChange', [name]);
      call(control, 'removeOnOutputChange', handler);
    },
    getParent: (): string => {
      const section = call<unknown>(control, 'getParent');
      if (!isObject(section)) throw invalidResult('control.getParent', [name]);
      const sectionName = call<unknown>(section, 'getName');
      if (typeof sectionName !== 'string' || sectionName === '') throw invalidResult('control.getParent', [name]);
      return sectionName;
    },
  };

  const choice = {
    addOption: (option: unknown, index?: unknown): void => {
      const op = 'control.addOption';
      const value = isObject(option) ? Reflect.get(option, 'value') : undefined;
      const text = isObject(option) ? Reflect.get(option, 'text') : undefined;
      if (typeof text !== 'string' || !isNonNegativeInteger(value) || (index !== undefined && !isNonNegativeInteger(index))) throw invalidArgument(op, [name]);
      const copy = Object.freeze({ text, value });
      if (index === undefined) call(control, 'addOption', copy);
      else call(control, 'addOption', copy, index);
    },
    removeOption: (value: unknown): void => {
      if (!isNonNegativeInteger(value)) throw invalidArgument('control.removeOption', [name]);
      call(control, 'removeOption', value);
    },
    clearOptions: (): void => { call(control, 'clearOptions'); },
    getOptions: (): readonly ChoiceOption[] => {
      const raw = call<unknown>(control, 'getOptions');
      if (!Array.isArray(raw)) throw invalidResult('control.getOptions', [name]);
      return Object.freeze(raw.map((entry) => optionOf(entry, 'control.getOptions', name)));
    },
  };

  const lookupTags = wrappedRegistration('control.addOnLookupTagClick', control, 'addOnLookupTagClick', 'removeOnLookupTagClick', (handler) => (context: unknown) => {
    const args = call<unknown>(context, 'getEventArgs');
    const tag = lookupTagOf(call<unknown>(args, 'getTagValue'), 'control.addOnLookupTagClick');
    (handler as (event: LookupTagClick) => void)({ tag });
  });
  const lookup = {
    setEntityTypes: (names: unknown): void => {
      if (!Array.isArray(names) || names.length === 0 || names.some((entry) => !isText(entry))) throw invalidArgument('control.setEntityTypes', [name]);
      call(control, 'setEntityTypes', [...names]);
    },
    getEntityTypes: (): readonly string[] => {
      const raw = call<unknown>(control, 'getEntityTypes');
      if (!Array.isArray(raw) || raw.some((entry) => !isText(entry))) throw invalidResult('control.getEntityTypes', [name]);
      return Object.freeze([...raw] as string[]);
    },
    addOnLookupTagClick: lookupTags.add,
    removeOnLookupTagClick: lookupTags.remove,
  };

  const iframe = {
    getInitialUrl: (): string => {
      const raw = call<unknown>(control, 'getInitialUrl');
      if (typeof raw !== 'string') throw invalidResult('control.getInitialUrl', [name]);
      return raw;
    },
    getSrc: (): string => {
      const raw = call<unknown>(control, 'getSrc');
      if (typeof raw !== 'string') throw invalidResult('control.getSrc', [name]);
      return raw;
    },
    setSrc: (url: unknown): void => {
      if (typeof url !== 'string') throw invalidArgument('control.setSrc', [name]);
      call(control, 'setSrc', url);
    },
  };

  const knowledgeBase = {
    getSearchQuery: (): string => {
      const raw = call<unknown>(control, 'getSearchQuery');
      if (typeof raw !== 'string') throw invalidResult('control.getSearchQuery', [name]);
      return raw;
    },
    setSearchQuery: (text: unknown): void => {
      if (typeof text !== 'string') throw invalidArgument('control.setSearchQuery', [name]);
      call(control, 'setSearchQuery', text);
    },
    getTotalResultCount: (): number => {
      const raw = call<unknown>(control, 'getTotalResultCount');
      if (!isNonNegativeInteger(raw)) throw invalidResult('control.getTotalResultCount', [name]);
      return raw;
    },
    addOnPostSearch: registration('control.addOnPostSearch', () => control, 'addOnPostSearch', 'removeOnPostSearch'),
    removeOnPostSearch: (handler: unknown): void => {
      if (typeof handler !== 'function') throw invalidArgument('control.removeOnPostSearch', [name]);
      call(control, 'removeOnPostSearch', handler);
    },
    addOnResultOpened: registration('control.addOnResultOpened', () => control, 'addOnResultOpened', 'removeOnResultOpened'),
    removeOnResultOpened: (handler: unknown): void => {
      if (typeof handler !== 'function') throw invalidArgument('control.removeOnResultOpened', [name]);
      call(control, 'removeOnResultOpened', handler);
    },
    addOnSelection: registration('control.addOnSelection', () => control, 'addOnSelection', 'removeOnSelection'),
    removeOnSelection: (handler: unknown): void => {
      if (typeof handler !== 'function') throw invalidArgument('control.removeOnSelection', [name]);
      call(control, 'removeOnSelection', handler);
    },
    getSelectedResults: (): KnowledgeBaseResult => searchResultOf(call<unknown>(control, 'getSelectedResults'), 'control.getSelectedResults', name),
    openSearchResult: (resultNumber: unknown, mode?: unknown): OpenSearchOutcome => {
      const op = 'control.openSearchResult';
      if (!isNonNegativeInteger(resultNumber) || resultNumber < 1 || (mode !== undefined && mode !== 'Inline' && mode !== 'Popout')) throw invalidArgument(op, [name]);
      const raw = mode === undefined ? call<unknown>(control, 'openSearchResult', resultNumber) : call<unknown>(control, 'openSearchResult', resultNumber, mode);
      // The page's header says Boolean and its Description says 1, 0 and -1; both documented forms are accepted.
      if (raw === true || raw === 1) return 'opened';
      if (raw === false || raw === 0) return 'not-opened';
      if (raw === -1) return 'not-found';
      throw invalidResult(op, [name]);
    },
  };

  const refresh = { refresh: (): void => { call(control, 'refresh'); } };

  const timer = {
    getState: (): TimerState => {
      const raw = call<unknown>(control, 'getState');
      if (!isTimerState(raw)) throw invalidResult('control.getState', [name]);
      return raw;
    },
  };

  return Object.freeze({ ...outputs, ...choice, ...lookup, ...iframe, ...knowledgeBase, ...refresh, ...timer });
}
