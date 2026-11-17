import { fail } from '../errors.js';
import type { ChoiceDomainIr, ChoiceMemberIr, EntityIr, NamingIr } from '../ir/schema.js';
import { operationKey, type OperationIr } from '../operations/ir.js';
import { compareCodeUnits } from '../util/json.js';

/** Names that generated top-level exports must never shadow or reuse. */
const RESERVED_TOP_LEVEL = new Set([
  'createClient', 'schema', 'Schema', 'Object', 'Array', 'Date', 'Map', 'Set', 'Error', 'Number', 'String', 'Boolean', 'Symbol', 'Promise', 'Function',
  'Record', 'Partial', 'Readonly', 'Pick', 'Omit', 'Exclude', 'Extract', 'JSON', 'Math', 'Reflect', 'Proxy', 'Infinity', 'NaN', 'BigInt', 'Intl', 'Buffer',
  'CreateInput', 'UpdateInput', 'EntityRow', 'EntityDescriptor', 'ChoiceDomain', 'ChoiceValue', 'ClientConnectionOptions', 'DataverseClient',
].map((name) => name.toLowerCase()));
const RESERVED_FILE_STEM = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** ASCII words from any label: NFKD, combining marks dropped, non-alphanumerics separate words. */
export function words(input: string): string[] {
  const ascii = input.normalize('NFKD').replace(/[̀-ͯ]/g, '');
  return ascii.split(/[^A-Za-z0-9]+/).filter((word) => word.length > 0);
}

export function pascalCase(input: string): string {
  return words(input).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('');
}

export const fold = (name: string): string => name.normalize('NFC').toLowerCase();

export function kebabCase(identifier: string): string {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

export interface EntityNames {
  readonly descriptor: string;
  readonly row: string;
  readonly create: string;
  readonly update: string;
  readonly file: string;
}
export interface ChoiceNames {
  readonly constant: string;
  readonly domain: string;
  readonly file: string;
  readonly members: ReadonlyMap<number, string>;
}
export interface OperationNames {
  /** `client.operations.<method>` and the registry key. */
  readonly method: string;
  /** The exported descriptor constant. */
  readonly descriptor: string;
  readonly file: string;
}
export interface NamePlan {
  readonly entities: ReadonlyMap<string, EntityNames>;
  /** Entity logical name -> (column logical name -> property key) for every column of the entity, the primary id included. */
  readonly fieldKeys: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Entity logical name -> (alternate key logical name -> property key under `keys`, derived from the key SchemaName after the verified prefix strip). */
  readonly keyKeys: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly choices: ReadonlyMap<string, ChoiceNames>;
  /** Keyed by `operationKey`. Empty when the schema selects no operation. */
  readonly operations: ReadonlyMap<string, OperationNames>;
}


function stripCode(attribute: string): string {
  return attribute.length > 4 && attribute.endsWith('code') ? attribute.slice(0, -4) : attribute;
}

/**
 * The publisher prefix is removed only from a custom table's SchemaName, and only when the strip policy is on. The longest matching prefix wins, so a
 * prefix that is a prefix of another (`dw` and `dwt`) never leaves a fragment behind. A strip that would leave nothing, or a name that would start
 * with a digit, keeps the SchemaName whole.
 */
export function stripPublisherPrefix(schemaName: string, prefixes: readonly string[]): string {
  const lower = schemaName.toLowerCase();
  let best: string | undefined;
  for (const prefix of prefixes) if (lower.startsWith(`${prefix}_`) && (best === undefined || prefix.length > best.length)) best = prefix;
  if (best === undefined) return schemaName;
  const rest = schemaName.slice(best.length + 1);
  return rest.length === 0 || /^[0-9]/.test(rest) ? schemaName : rest;
}

function entityBases(entity: EntityIr, naming: NamingIr): readonly string[] {
  const name = naming.publisherPrefix === 'strip' && entity.custom ? stripPublisherPrefix(entity.schemaName, naming.prefixes ?? []) : entity.schemaName;
  const plain = pascalCase(name) || 'Entity';
  return [plain, `${plain}_${entity.logicalName}`];
}
function choiceBases(choice: ChoiceDomainIr, naming: NamingIr): readonly string[] {
  const [, rest = ''] = choice.id.split(':');
  // Only a publisher-created global set has its verified prefix stripped; built-in sets and local sets keep their names.
  const bare = choice.custom === true && naming.publisherPrefix === 'strip' ? stripPublisherPrefix(rest, naming.prefixes ?? []) : rest;
  const stripped = pascalCase(bare.split('.').map((part, index, all) => (index === all.length - 1 ? stripCode(part) : part)).join('_')) || 'Choice';
  const unstripped = pascalCase(rest.replace('.', '_')) || 'Choice';
  // The last candidate embeds the scope, so it is unique per choice id (`local:a.b` vs `global:a_b`).
  return [stripped, unstripped, `${unstripped}_${choice.scope}_${rest.replace(/[^a-z0-9_]/g, '_')}`];
}

function groupNames(kind: 'entity' | 'choice', base: string): readonly string[] {
  return kind === 'entity' ? [base, `${base}Row`, `${base}Create`, `${base}Update`] : [base, `${base}Domain`];
}

interface Owner { readonly key: string; readonly kind: 'entity' | 'choice'; /** A publisher-created table or global set; built-in owners are `false`. */ readonly custom: boolean; readonly bases: readonly string[] }

/** Retired export names from saved state: case-folded name → owner key (`entity:<logicalName>`, `choice:<id>`, `operation:<key>`) that reserved it. */
export type ReservedNames = ReadonlyMap<string, string>;

/**
 * Escalates every group that collides (case-insensitively) to its next candidate until all names are unique. A group that
 * resolves to a name reserved for a different owner collides too; the reserved owner itself may reclaim its name.
 * A built-in owner keeps its base name when it is the only built-in in its collision and every custom owner in that collision can
 * still escalate: the custom (publisher-prefixed) name yields, never the built-in one. Two built-ins colliding both escalate.
 */
function resolveGroups(owners: readonly Owner[], reserved: ReservedNames): Map<string, string> {
  const level = new Map<string, number>(owners.map((owner) => [owner.key, 0]));
  const byKey = new Map(owners.map((owner) => [owner.key, owner] as const));
  const current = (owner: Owner): string => owner.bases[Math.min(level.get(owner.key) as number, owner.bases.length - 1)] as string;
  const canEscalate = (key: string): boolean => (level.get(key) as number) < (byKey.get(key) as Owner).bases.length - 1;
  const yieldingBuiltIn = (list: readonly string[]): string | undefined => {
    const builtIns = list.filter((key) => !(byKey.get(key) as Owner).custom);
    const [builtIn] = builtIns;
    if (builtIns.length !== 1 || builtIn === undefined || level.get(builtIn) !== 0) return undefined;
    return list.every((key) => key === builtIn || canEscalate(key)) ? builtIn : undefined;
  };
  for (let round = 0; round <= 4; round += 1) {
    const occupants = new Map<string, string[]>();
    for (const owner of owners) {
      for (const name of groupNames(owner.kind, current(owner))) {
        const list = occupants.get(fold(name)) ?? [];
        list.push(owner.key);
        occupants.set(fold(name), list);
      }
    }
    // `pending` owners are still in some collision; `mustMove` owners escalate this round.
    const pending = new Set<string>();
    const mustMove = new Set<string>();
    for (const [name, list] of occupants) {
      if (list.length <= 1 && !RESERVED_TOP_LEVEL.has(name)) continue;
      const keep = list.length > 1 && !RESERVED_TOP_LEVEL.has(name) ? yieldingBuiltIn(list) : undefined;
      for (const key of list) {
        pending.add(key);
        if (key !== keep) mustMove.add(key);
      }
    }
    for (const owner of owners) for (const name of groupNames(owner.kind, current(owner))) {
      const holder = reserved.get(fold(name));
      if (holder !== undefined && holder !== owner.key) {
        pending.add(owner.key);
        mustMove.add(owner.key);
      }
    }
    if (pending.size === 0) return new Map(owners.map((owner) => [owner.key, current(owner)] as const));
    let escalated = false;
    for (const owner of owners) {
      if (!mustMove.has(owner.key)) continue;
      const at = level.get(owner.key) as number;
      if (at < owner.bases.length - 1) { level.set(owner.key, at + 1); escalated = true; }
    }
    if (!escalated) break;
  }
  throw fail('generation', 'CODEGEN_NAMING_COLLISION', 'Generated names could not be made unique deterministically.');
}

function memberIdentifier(member: ChoiceMemberIr): string {
  const fromLabel = member.label === undefined ? '' : pascalCase(member.label);
  if (fromLabel === '') return member.value < 0 ? `ValueMinus${-member.value}` : `Value${member.value}`;
  return /^[0-9]/.test(fromLabel) ? `Value${fromLabel}` : fromLabel;
}

/**
 * Member names are unique by case-folded name. Among members that share a name the lowest value keeps it unsuffixed and
 * every later member takes a value suffix, so adding a higher-valued collider never renames an existing member.
 */
export function memberNames(members: readonly ChoiceMemberIr[]): Map<number, string> {
  const ordered = members.map((member) => ({ member, name: memberIdentifier(member) })).sort((left, right) => left.member.value - right.member.value);
  const result = new Map<number, string>();
  const used = new Set<string>();
  const later: typeof ordered = [];
  for (const entry of ordered) {
    if (used.has(fold(entry.name))) { later.push(entry); continue; }
    used.add(fold(entry.name));
    result.set(entry.member.value, entry.name);
  }
  for (const entry of later) {
    const name = `${entry.name}${entry.member.value < 0 ? `_minus${-entry.member.value}` : `_${entry.member.value}`}`;
    if (used.has(fold(name))) throw fail('generation', 'CODEGEN_NAMING_COLLISION', 'Choice member names could not be made unique deterministically.');
    used.add(fold(name));
    result.set(entry.member.value, name);
  }
  return result;
}

/** Keys a generated row object already owns (`id`, `$meta`) and prototype-sensitive names (`__proto__`, `constructor`, `prototype`), matching the runtime RESERVED_KEYS. Compared case-insensitively. */
const RESERVED_FIELD_KEYS = new Set(['id', '$meta', '__proto__', 'constructor', 'prototype']);

/** The first word lower-cases its leading capital run, keeping the last capital when a lowercase letter follows (`PrimaryContactId` -> `primaryContactId`, `UTCOffset` -> `utcOffset`). */
function lowerLeadingRun(word: string): string {
  const run = /^[A-Z]+/.exec(word)?.[0].length ?? 0;
  const keep = run > 1 && run < word.length && /[a-z]/.test(word.charAt(run)) ? run - 1 : run;
  return word.slice(0, keep).toLowerCase() + word.slice(keep);
}

/**
 * The property key of a column. The publisher prefix of a custom column is removed under the strip policy (the same rule as entity names), underscore-separated words are joined
 * with the following word capitalized, and the first word lower-cases its leading capital run: `dwt_ProjectCode` (preserve) -> `dwtProjectCode`, `StateCode` -> `stateCode`.
 */
export function fieldKeyOf(column: { readonly schemaName: string; readonly custom: boolean }, naming: NamingIr): string {
  const base = naming.publisherPrefix === 'strip' && column.custom ? stripPublisherPrefix(column.schemaName, naming.prefixes ?? []) : column.schemaName;
  const [first = '', ...rest] = base.split('_').filter((part) => part.length > 0);
  const key = [lowerLeadingRun(first), ...rest.map((part) => part.charAt(0).toUpperCase() + part.slice(1))].join('').replace(/[^A-Za-z0-9_]/g, '');
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) throw fail('generation', 'CODEGEN_NAME_UNSUPPORTED', `Column ${column.schemaName} has no usable property key.`);
  return key;
}

/** Property keys under `keys`: the alternate key SchemaName after the verified publisher-prefix strip (when naming strips), otherwise kept as written, so an `AK_` segment stays. Keys share only the `keys` section, so they never collide with field keys. */
export function keyKeyPlan(entity: EntityIr, naming: NamingIr): ReadonlyMap<string, string> {
  const keys = new Map<string, string>();
  const byKey = new Map<string, string>();
  for (const key of [...entity.keys].sort((left, right) => compareCodeUnits(left.logicalName, right.logicalName))) {
    const name = naming.publisherPrefix === 'strip' ? stripPublisherPrefix(key.schemaName, naming.prefixes ?? []) : key.schemaName;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || RESERVED_FIELD_KEYS.has(fold(name))) throw fail('generation', 'CODEGEN_NAME_UNSUPPORTED', `Alternate key ${key.schemaName} of ${entity.logicalName} has no usable property key.`);
    const other = byKey.get(fold(name));
    if (other !== undefined) throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Alternate keys ${other} and ${key.logicalName} of ${entity.logicalName} both map to the property key ${name} (keys compare case-insensitively).`);
    byKey.set(fold(name), key.logicalName);
    keys.set(key.logicalName, name);
  }
  return keys;
}

/** Case-folded uniqueness of one entity's property keys. A collision names both logical columns; nothing is suffixed silently. */
function fieldKeyPlan(entity: EntityIr, naming: NamingIr): ReadonlyMap<string, string> {
  const columns = [
    ...entity.attributes.map((attribute) => ({ logicalName: attribute.logicalName, schemaName: attribute.schemaName, custom: attribute.custom })),
    { logicalName: entity.primaryIdAttribute, schemaName: entity.primaryIdSchemaName, custom: entity.primaryIdCustom },
  ].sort((left, right) => compareCodeUnits(left.logicalName, right.logicalName));
  const byKey = new Map<string, string>();
  const keys = new Map<string, string>();
  for (const column of columns) {
    const key = fieldKeyOf(column, naming);
    const folded = fold(key);
    if (RESERVED_FIELD_KEYS.has(folded)) throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Column ${column.logicalName} of ${entity.logicalName} maps to the reserved property key ${key}.`);
    const other = byKey.get(folded);
    if (other !== undefined) throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Columns ${other} and ${column.logicalName} of ${entity.logicalName} both map to the property key ${key} (keys compare case-insensitively).`);
    byKey.set(folded, column.logicalName);
    keys.set(column.logicalName, key);
  }
  return keys;
}

export function entityStem(logicalName: string): string {
  return RESERVED_FILE_STEM.test(logicalName) ? `${logicalName}_entity` : logicalName;
}

export function planNames(entities: readonly EntityIr[], choices: readonly ChoiceDomainIr[], naming: NamingIr, operations: readonly OperationIr[] = [], reserved: ReservedNames = new Map()): NamePlan {
  const owners: Owner[] = [
    ...entities.map((entity): Owner => ({ key: `entity:${entity.logicalName}`, kind: 'entity', custom: entity.custom, bases: entityBases(entity, naming) })),
    ...choices.map((choice): Owner => ({ key: `choice:${choice.id}`, kind: 'choice', custom: choice.custom === true, bases: choiceBases(choice, naming) })),
  ].sort((left, right) => compareCodeUnits(left.key, right.key));
  // Entities and choices share one export namespace in index.ts, so they resolve together.
  const resolved = resolveGroups(owners, reserved);
  const entityPlan = new Map<string, EntityNames>();
  const entityStems = new Set<string>();
  for (const entity of entities) {
    const base = resolved.get(`entity:${entity.logicalName}`) as string;
    const file = entityStem(entity.logicalName);
    if (entityStems.has(fold(file))) throw fail('generation', 'CODEGEN_NAMING_COLLISION', 'Two entities map to one file name.');
    entityStems.add(fold(file));
    entityPlan.set(entity.logicalName, { descriptor: base, row: `${base}Row`, create: `${base}Create`, update: `${base}Update`, file });
  }
  const choicePlan = new Map<string, ChoiceNames>();
  const stems = new Set<string>();
  for (const choice of choices) {
    const base = resolved.get(`choice:${choice.id}`) as string;
    const stem = kebabCase(base);
    if (stem === '' || RESERVED_FILE_STEM.test(stem) || stems.has(stem)) throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Choice file name ${stem || '(empty)'} for ${choice.id} is not unique or not portable.`);
    stems.add(stem);
    choicePlan.set(choice.id, { constant: base, domain: `${base}Domain`, file: stem, members: memberNames(choice.members) });
  }
  const fieldKeys = new Map(entities.map((entity) => [entity.logicalName, fieldKeyPlan(entity, naming)] as const));
  const keyKeys = new Map(entities.map((entity) => [entity.logicalName, keyKeyPlan(entity, naming)] as const));
  return { entities: entityPlan, fieldKeys, keyKeys, choices: choicePlan, operations: planOperationNames(operations, entityPlan, choicePlan, reserved, naming) };
}

/** Method names that would shadow object machinery on `client.operations`. */
const RESERVED_METHODS = new Set(['__proto__', 'constructor', 'prototype', 'tostring', 'valueof', 'hasownproperty', 'isprototypeof', 'propertyisenumerable', 'tolocalestring', 'then']);

/** First character lower-cased: WhoAmI -> whoAmI, new_ExampleCustomApi -> newExampleCustomApi. */
export const operationMethod = (name: string): string => {
  const pascal = pascalCase(name);
  return pascal === '' ? '' : pascal.charAt(0).toLowerCase() + pascal.slice(1);
};

/**
 * Operation names are derived, never resolved: two operations that map to one method, descriptor or file name, or a descriptor that would take an entity's
 * or choice's export name, FAIL generation. Silently renaming a method would change a consumer's call sites when an unrelated operation is added.
 */
function planOperationNames(operations: readonly OperationIr[], entityPlan: ReadonlyMap<string, EntityNames>, choicePlan: ReadonlyMap<string, ChoiceNames>, reserved: ReservedNames, naming: NamingIr): Map<string, OperationNames> {
  const plan = new Map<string, OperationNames>();
  const taken = new Set<string>(RESERVED_TOP_LEVEL);
  for (const names of entityPlan.values()) for (const name of [names.descriptor, names.row, names.create, names.update]) taken.add(fold(name));
  for (const names of choicePlan.values()) { taken.add(fold(names.constant)); taken.add(fold(names.domain)); }
  const methods = new Map<string, string>();
  const descriptors = new Map<string, string>();
  const files = new Map<string, string>();
  for (const operation of operations) {
    const key = operationKey(operation);
    const label = `${operation.namespace}.${operation.name}${operation.binding ? ` (bound to ${operation.binding.entity})` : ''}`;
    // A Custom API `uniquename` carries its publisher prefix; CSDL does not flag custom operations, so only a verified prefix is stripped (built-in names carry none).
    const bare = naming.publisherPrefix === 'strip' ? stripPublisherPrefix(operation.name, naming.prefixes ?? []) : operation.name;
    const method = operationMethod(bare);
    const base = pascalCase(bare);
    const descriptor = `${base}Operation`;
    const file = kebabCase(base);
    if (method === '' || RESERVED_METHODS.has(fold(method))) throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Operation ${label} maps to the reserved or empty method name ${method || '(empty)'}.`);
    if (file === '' || RESERVED_FILE_STEM.test(file)) throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Operation ${label} maps to a file name that is empty or not portable.`);
    if (file === 'index') throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Operation ${label} maps to the file name index, which the generated operations barrel (operations/index.ts) owns.`);
    for (const [map, value, what] of [[methods, fold(method), 'method'], [descriptors, fold(descriptor), 'descriptor'], [files, file, 'file']] as const) {
      const other = map.get(value);
      if (other !== undefined) throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Operations ${other} and ${label} map to the same generated ${what} name; select only one of them.`);
      map.set(value, label);
    }
    if (taken.has(fold(descriptor))) throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Operation ${label} would generate the export ${descriptor}, which an entity or choice already owns.`);
    const holder = reserved.get(fold(descriptor));
    if (holder !== undefined && holder !== `operation:${key}`) throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Operation ${label} would generate the export ${descriptor}, which a retired name reserves for ${holder}. Operations have no alternate name; restore the previous operation or rename it in Dataverse.`);
    plan.set(key, { method, descriptor, file });
  }
  return plan;
}
