/**
 * Xrm.Utility helpers where typing or normalization adds value. Results that describe the running organization (page context, entity
 * metadata, main-form descriptor) are runtime evidence and stay dynamic: they are never merged into the generated schema.
 */
import { call, callAsync, checkSignal, isObject, part } from './host.js';
import { xrmError, invalidArgument, invalidResult } from './errors.js';
import { entityShape } from './descriptor.js';
import { guidOf, hostGuid, isText, onlyKeys, refOf, signalOf } from './values.js';

type Rec = Readonly<Record<string, unknown>>;
const bad = (operation: string) => invalidArgument(operation);

const plain = (value: unknown, operation: string): Rec => {
  if (!isObject(value) || Array.isArray(value)) throw bad(operation);
  return value as Rec;
};

export function createUtility(host: object, entities: Rec): Rec {
  const utility = () => part(host, 'Utility');
  const entityName = (descriptor: unknown, operation: string): string => {
    const name = entityShape(descriptor).header.logicalName;
    if (entities[name] !== descriptor) throw xrmError('FORM_SCHEMA_MISMATCH', operation);
    return name;
  };
  const evidence = (value: unknown, operation: string): Rec => {
    if (!isObject(value) || Array.isArray(value)) throw invalidResult(operation);
    try { return Object.freeze({ ...(value as Rec) }); }
    catch { throw invalidResult(operation); }
  };
  return Object.freeze({
    async lookup(input: unknown, options?: unknown): Promise<readonly unknown[]> {
      const operation = 'utility.lookup';
      const given = plain(input, operation);
      onlyKeys(given, ['entities', 'multiple', 'defaultEntity', 'filters'], operation);
      if (!Array.isArray(given.entities) || given.entities.length === 0 || given.entities.length > 16 || (given.multiple !== undefined && typeof given.multiple !== 'boolean')) throw bad(operation);
      const names = given.entities.map((entity: unknown) => entityName(entity, operation));
      if (new Set(names).size !== names.length) throw bad(operation);
      const defaultName = given.defaultEntity === undefined ? undefined : entityName(given.defaultEntity, operation);
      if (defaultName !== undefined && !names.includes(defaultName)) throw bad(operation);
      const filters = given.filters === undefined ? undefined : (Array.isArray(given.filters) && given.filters.length <= 16 ? given.filters.map((filter: unknown) => {
        const entry = plain(filter, operation);
        onlyKeys(entry, ['entity', 'filterXml'], operation);
        const name = entityName(entry.entity, operation);
        if (!names.includes(name) || !isText(entry.filterXml, 16_384) || /<!(?:DOCTYPE|ENTITY)/i.test(entry.filterXml)) throw bad(operation);
        return { entityLogicalName: name, filterXml: entry.filterXml };
      }) : (() => { throw bad(operation); })());
      const result = await callAsync<unknown>(signalOf(options, operation), utility(), 'lookupObjects', {
        allowMultiSelect: given.multiple === true, entityTypes: names, defaultEntityType: defaultName ?? names[0], ...(filters === undefined ? {} : { filters }),
      });
      if (!Array.isArray(result) || result.length > 5_000 || (given.multiple !== true && result.length > 1)) throw invalidResult(operation);
      return Object.freeze(result.map((entry) => { const ref = refOf(entry); if (ref === undefined || !names.includes(ref.entity)) throw invalidResult(operation); return ref; }));
    },
    refreshParentGrid(record: unknown, options?: unknown): void {
      const operation = 'utility.refreshParentGrid';
      const given = plain(record, operation);
      onlyKeys(given, ['entity', 'id'], operation);
      const id = guidOf(given.id);
      const extra = options === undefined ? {} : plain(options, operation);
      onlyKeys(extra, ['name'], operation);
      if (!isText(given.entity, 128) || id === undefined || (extra.name !== undefined && !isText(extra.name, 1_024))) throw bad(operation);
      call(utility(), 'refreshParentGrid', { entityType: given.entity, id: hostGuid(id), ...(extra.name === undefined ? {} : { name: extra.name }) });
    },
    getPageContext: () => evidence(call(utility(), 'getPageContext'), 'utility.getPageContext'),
    async getEntityMetadata(entity: unknown, options?: unknown): Promise<Rec> {
      const operation = 'utility.getEntityMetadata';
      return evidence(await callAsync(signalOf(options, operation), utility(), 'getEntityMetadata', entityName(entity, operation)), operation);
    },
    async getEntityMainFormDescriptor(entity: unknown, options?: unknown): Promise<Rec> {
      const operation = 'utility.getEntityMainFormDescriptor';
      const name = entityName(entity, operation);
      const given = options === undefined ? {} : plain(options, operation);
      onlyKeys(given, ['formId', 'signal'], operation);
      /* Microsoft's optional second argument is the form GUID; it is sent only when given, in the unbraced lower-case form its example uses. */
      const formId = given.formId === undefined ? [] : [guidOf(given.formId) ?? (() => { throw bad(operation); })()];
      return evidence(await callAsync(checkSignal(given.signal, operation), utility(), 'getEntityMainFormDescriptor', name, ...formId), operation);
    },
    getLearningPathAttributeName(): string {
      const operation = 'utility.getLearningPathAttributeName';
      const name = call<unknown>(utility(), 'getLearningPathAttributeName');
      if (!isText(name, 256)) throw invalidResult(operation);
      return name;
    },
    getResourceString(webResourceName: unknown, key: unknown): string | null {
      const operation = 'utility.getResourceString';
      if (!isText(webResourceName, 256) || !isText(key, 256)) throw bad(operation);
      const value = call<unknown>(utility(), 'getResourceString', webResourceName, key);
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string') throw invalidResult(operation);
      return value;
    },
    async getAllowedStatusTransitions(entity: unknown, statusCode: unknown, options?: unknown): Promise<readonly unknown[]> {
      const operation = 'utility.getAllowedStatusTransitions';
      const name = entityName(entity, operation);
      const field = (entity as { readonly fields: Record<string, { readonly kind?: string; readonly domain?: { readonly values: readonly number[] } }> }).fields.statuscode;
      if (field?.kind !== 'choice' || field.domain === undefined) throw bad(operation);
      const known = field.domain.values;
      if (typeof statusCode !== 'number' || !known.includes(statusCode)) throw xrmError('CHOICE_DOMAIN_INVALID', operation);
      const result = await callAsync<unknown>(signalOf(options, operation), utility(), 'getAllowedStatusTransitions', name, statusCode);
      if (!Array.isArray(result) || result.length > 1_000 || result.some((value) => typeof value !== 'number' || !Number.isSafeInteger(value))) throw invalidResult(operation);
      return Object.freeze((result as number[]).map((value) => (known.includes(value) ? value : Object.freeze({ kind: 'unknown-choice', value }))));
    },
  });
}
