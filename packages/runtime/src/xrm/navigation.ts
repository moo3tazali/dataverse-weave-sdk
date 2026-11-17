/**
 * Host navigation and dialogs. Every input is a discriminated, validated shape (no unrelated option can ride along) and is translated to the
 * documented native argument; native completion semantics are preserved (openUrl/openWebResource/openFile are synchronous host calls, dialogs
 * and openForm/navigateTo are promises). Navigation is host navigation: nothing here performs a Dataverse request.
 */
import { call, callAsync, isObject, part, read } from './host.js';
import { xrmError, invalidArgument, invalidResult } from './errors.js';
import { entityShape } from './descriptor.js';
import { guidOf, hostGuid, isText, onlyKeys, refOf, safeKey } from './values.js';

type Rec = Readonly<Record<string, unknown>>;
const bad = (operation: string) => invalidArgument(operation);
const URL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_FILE_CHARS = 48 * 1024 * 1024;

function record(value: unknown, allowed: readonly string[], operation: string): Rec {
  if (!isObject(value) || Array.isArray(value) || typeof value === 'function') throw bad(operation);
  onlyKeys(value, allowed, operation);
  return value as Rec;
}
function optionalText(value: unknown, operation: string, max = 4_096): string | undefined {
  if (value === undefined) return undefined;
  if (!isText(value, max)) throw bad(operation);
  return value;
}
function optionalGuid(value: unknown, operation: string): string | undefined {
  if (value === undefined) return undefined;
  const id = guidOf(value);
  if (id === undefined) throw bad(operation);
  return id;
}
function optionalNumber(value: unknown, operation: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw bad(operation);
  return value;
}
const defined = (entries: Readonly<Record<string, unknown>>): Record<string, unknown> => Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));

/** Native `data` / form parameters: a bounded flat map of primitives; prototype keys are refused. */
function parameters(value: unknown, operation: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value) || Array.isArray(value)) throw bad(operation);
  const keys = Object.keys(value);
  if (keys.length > 100) throw bad(operation);
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const entry = (value as Rec)[key];
    if (!safeKey(key) || !isText(key, 256) || !(entry === null || ['string', 'number', 'boolean'].includes(typeof entry)) || (typeof entry === 'string' && entry.length > 8_192)) throw bad(operation);
    out[key] = entry;
  }
  return out;
}

function lookupValue(value: unknown, operation: string): Rec {
  const given = record(value, ['entity', 'id'], operation);
  const id = guidOf(given.id);
  if (!isText(given.entity, 128) || id === undefined) throw bad(operation);
  return { entityType: given.entity, id: hostGuid(id) };
}

function registered(entities: Rec, descriptor: unknown, operation: string): string {
  const entity = entityShape(descriptor);
  const name = entity.header.logicalName;
  if (entities[name] !== descriptor) throw xrmError('FORM_SCHEMA_MISMATCH', operation);
  return name;
}

function navigationOptions(value: unknown, operation: string): Rec | undefined {
  if (value === undefined) return undefined;
  const given = record(value, ['target', 'position', 'width', 'height', 'title'], operation);
  const size = (entry: unknown) => {
    if (entry === undefined || (typeof entry === 'number' && Number.isFinite(entry) && entry > 0)) return entry;
    const sized = record(entry, ['value', 'unit'], operation);
    if (typeof sized.value !== 'number' || !Number.isFinite(sized.value) || sized.value <= 0 || (sized.unit !== '%' && sized.unit !== 'px')) throw bad(operation);
    return { value: sized.value, unit: sized.unit };
  };
  if ((given.target !== 1 && given.target !== 2) || (given.position !== undefined && given.position !== 1 && given.position !== 2)) throw bad(operation);
  return defined({ target: given.target, position: given.position, width: size(given.width), height: size(given.height), title: optionalText(given.title, operation, 512) });
}

export function pageInput(entities: Rec, page: unknown, operation: string): Rec {
  if (!isObject(page) || Array.isArray(page)) throw bad(operation);
  switch ((page as Rec).pageType) {
    case 'entityrecord': {
      const given = record(page, ['pageType', 'entity', 'id', 'formId', 'tabName', 'data'], operation);
      return defined({ pageType: 'entityrecord', entityName: registered(entities, given.entity, operation), entityId: optionalGuid(given.id, operation), formId: optionalGuid(given.formId, operation), tabName: optionalText(given.tabName, operation, 256), data: parameters(given.data, operation) });
    }
    case 'entitylist': {
      const given = record(page, ['pageType', 'entity', 'viewId', 'viewType'], operation);
      if (given.viewType !== undefined && given.viewType !== 'savedquery' && given.viewType !== 'userquery') throw bad(operation);
      return defined({ pageType: 'entitylist', entityName: registered(entities, given.entity, operation), viewId: optionalGuid(given.viewId, operation), viewType: given.viewType });
    }
    case 'webresource': {
      const given = record(page, ['pageType', 'name', 'data'], operation);
      if (!isText(given.name, 256)) throw bad(operation);
      return defined({ pageType: 'webresource', webresourceName: given.name, data: optionalText(given.data, operation, 8_192) });
    }
    case 'custom': {
      const given = record(page, ['pageType', 'name', 'entityName', 'recordId'], operation);
      if (!isText(given.name, 256)) throw bad(operation);
      return defined({ pageType: 'custom', name: given.name, entityName: optionalText(given.entityName, operation, 128), recordId: optionalGuid(given.recordId, operation) });
    }
    default: throw bad(operation);
  }
}

/** The one shared navigation translator: the Navigation module and side-pane navigation both use it. */
export function navigateWith(entities: Rec, page: unknown, options: unknown, signal: AbortSignal | undefined, owner: unknown, method: string, operation: string): Promise<unknown> {
  const input = pageInput(entities, page, operation);
  const given = navigationOptions(options, operation);
  return callAsync(signal, owner, method, input, ...(given === undefined ? [] : [given]));
}

export function createNavigation(host: object, entities: Rec): Rec {
  const navigation = () => part(host, 'Navigation');
  const dialogSize = (value: unknown, operation: string): Rec | undefined => {
    if (value === undefined) return undefined;
    const given = record(value, ['height', 'width'], operation);
    return defined({ height: optionalNumber(given.height, operation), width: optionalNumber(given.width, operation) });
  };
  return Object.freeze({
    async openForm(entity: unknown, options?: unknown): Promise<Rec> {
      const operation = 'navigation.openForm';
      const given = options === undefined ? {} : record(options, ['id', 'formId', 'createFromEntity', 'useQuickCreateForm', 'openInNewWindow', 'windowPosition', 'height', 'width', 'navBar', 'cmdbar', 'processId', 'processInstanceId', 'selectedStageId', 'parameters'], operation);
      const id = optionalGuid(given.id, operation);
      if ((id !== undefined && given.useQuickCreateForm === true) || (given.windowPosition !== undefined && given.windowPosition !== 1 && given.windowPosition !== 2) || (given.navBar !== undefined && !['on', 'off', 'entity'].includes(given.navBar as string))) throw bad(operation);
      for (const flag of ['useQuickCreateForm', 'openInNewWindow', 'cmdbar']) if (given[flag] !== undefined && typeof given[flag] !== 'boolean') throw bad(operation);
      const formOptions = defined({
        entityName: registered(entities, entity, operation), entityId: id, formId: optionalGuid(given.formId, operation),
        createFromEntity: given.createFromEntity === undefined ? undefined : lookupValue(given.createFromEntity, operation),
        useQuickCreateForm: given.useQuickCreateForm, openInNewWindow: given.openInNewWindow, windowPosition: given.windowPosition, cmdbar: given.cmdbar, navBar: given.navBar,
        height: optionalNumber(given.height, operation), width: optionalNumber(given.width, operation),
        processId: optionalGuid(given.processId, operation), processInstanceId: optionalGuid(given.processInstanceId, operation), selectedStageId: optionalGuid(given.selectedStageId, operation),
      });
      const formParameters = parameters(given.parameters, operation);
      const result = await callAsync<unknown>(undefined, navigation(), 'openForm', formOptions, ...(formParameters === undefined ? [] : [formParameters]));
      const saved = isObject(result) ? read(result, 'savedEntityReference', operation) : undefined;
      if (saved === undefined) return Object.freeze({ savedEntityReference: Object.freeze([]) });
      if (!Array.isArray(saved) || saved.length > 1_000) throw invalidResult(operation);
      return Object.freeze({ savedEntityReference: Object.freeze(saved.map((entry) => { const ref = refOf(entry); if (ref === undefined) throw invalidResult(operation); return ref; })) });
    },
    navigateTo: (page: unknown, options?: unknown) => navigateWith(entities, page, options, undefined, navigation(), 'navigateTo', 'navigation.navigateTo'),
    openUrl(url: unknown, options?: unknown): void {
      const operation = 'navigation.openUrl';
      let protocol: string | undefined;
      if (isText(url, 8_192) && !/[\u0000-\u001f\u007f\s]/.test(url)) {
        try { protocol = new URL(url).protocol; } catch { protocol = url.startsWith('/') && !url.startsWith('//') ? 'http:' : undefined; }
      }
      if (protocol === undefined || !URL_SCHEMES.has(protocol)) throw bad(operation);
      const size = dialogSize(options, operation);
      call(navigation(), 'openUrl', url, ...(size === undefined ? [] : [size]));
    },
    openWebResource(name: unknown, params?: unknown, options?: unknown): void {
      const operation = 'navigation.openWebResource';
      if (!isText(name, 256) || !/^[A-Za-z0-9_./-]+$/.test(name) || name.startsWith('/') || name.split('/').includes('..')) throw bad(operation);
      const data = parameters(params, operation);
      if (data !== undefined && Object.values(data).some((entry) => entry === null)) throw bad(operation);
      const given = options === undefined ? undefined : record(options, ['height', 'width', 'openInNewWindow'], operation);
      if (given?.openInNewWindow !== undefined && typeof given.openInNewWindow !== 'boolean') throw bad(operation);
      const windowOptions = given === undefined ? undefined : defined({ height: optionalNumber(given.height, operation), width: optionalNumber(given.width, operation), openInNewWindow: given.openInNewWindow });
      const query = data === undefined ? undefined : new URLSearchParams(Object.entries(data).map(([key, value]) => [key, String(value)])).toString();
      call(navigation(), 'openWebResource', name, windowOptions, query);
    },
    openFile(file: unknown, options?: unknown): void {
      const operation = 'navigation.openFile';
      const given = record(file, ['fileName', 'fileContent', 'mimeType', 'fileSize'], operation);
      if (!isText(given.fileName, 256) || !isText(given.mimeType, 256) || typeof given.fileContent !== 'string' || given.fileContent.length === 0 || given.fileContent.length > MAX_FILE_CHARS || !BASE64.test(given.fileContent)) throw bad(operation);
      const size = given.fileSize === undefined ? Math.ceil(((given.fileContent.length * 3) / 4) / 1_024) : optionalNumber(given.fileSize, operation);
      const mode = options === undefined ? undefined : record(options, ['openMode'], operation).openMode;
      if (mode !== undefined && mode !== 'open' && mode !== 'save') throw bad(operation);
      call(navigation(), 'openFile', { fileName: given.fileName, fileContent: given.fileContent, mimeType: given.mimeType, fileSize: size }, ...(mode === undefined ? [] : [{ openMode: mode === 'open' ? 1 : 2 }]));
    },
    async alert(input: unknown): Promise<void> {
      const operation = 'navigation.alert';
      const given = record(input, ['text', 'title', 'confirmLabel'], operation);
      if (!isText(given.text, 8_192)) throw bad(operation);
      await callAsync(undefined, navigation(), 'openAlertDialog', defined({ text: given.text, title: optionalText(given.title, operation, 512), confirmButtonLabel: optionalText(given.confirmLabel, operation, 128) }));
    },
    async confirm(input: unknown): Promise<Rec> {
      const operation = 'navigation.confirm';
      const given = record(input, ['text', 'title', 'confirmLabel', 'cancelLabel'], operation);
      if (!isText(given.text, 8_192)) throw bad(operation);
      const result = await callAsync<unknown>(undefined, navigation(), 'openConfirmDialog', defined({ text: given.text, title: optionalText(given.title, operation, 512), confirmButtonLabel: optionalText(given.confirmLabel, operation, 128), cancelButtonLabel: optionalText(given.cancelLabel, operation, 128) }));
      const confirmed = isObject(result) ? read(result, 'confirmed', operation) : undefined;
      if (typeof confirmed !== 'boolean') throw invalidResult(operation);
      return Object.freeze({ confirmed });
    },
    async error(input: unknown): Promise<void> {
      const operation = 'navigation.error';
      const given = record(input, ['message', 'details', 'errorCode'], operation);
      if (!isText(given.message, 8_192) || (given.errorCode !== undefined && (typeof given.errorCode !== 'number' || !Number.isSafeInteger(given.errorCode)))) throw bad(operation);
      await callAsync(undefined, navigation(), 'openErrorDialog', defined({ message: given.message, details: optionalText(given.details, operation, 8_192), errorCode: given.errorCode }));
    },
  });
}
