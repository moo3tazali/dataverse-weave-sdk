/**
 * What part of the snapshot is emitted. The snapshot always holds the complete selected tables, so a selection can change offline.
 * A selection narrows the columns and relationships of a table. A scope is a second, self-contained output with its own tables, forms, operations and client.
 */
import { checkKeys, invalid, isRec, readNames } from '../cli/validate.js';
import { assertSafeComponent } from '../fs/safety.js';
import { FORM_NAME, LOGICAL_NAME, type EntityIr, type FormIr, type SchemaIr } from '../ir/schema.js';
import type { TypeIr } from '../operations/ir.js';
import { OPERATION_ENTRY_PATTERN, parseSelection } from '../operations/normalize.js';

export interface Selection {
  readonly columns?: readonly string[];
  readonly relationships?: readonly string[];
}
export type Selections = Readonly<Record<string, Selection>>;
/** One-to-many relationships: absent keeps all of them, `false` none, a list only the named ones. */
export type ReverseLinks = false | readonly string[];

/** Engines a scope can add to its client. `operations` and `activities` follow from the scope's `operations` and `email`. */
export const SCOPE_ENGINES = ['fetchXml', 'search', 'sql', 'views'] as const;
export type ScopeEngine = (typeof SCOPE_ENGINES)[number];

export interface Scope {
  readonly entities: Selections;
  /** Present, even when empty, the scope also has its own `xrm.ts`. */
  readonly forms?: readonly string[];
  readonly operations: readonly string[];
  readonly email: boolean;
  readonly reverseLinks?: ReverseLinks;
  /** Absent: the scope has the complete client. */
  readonly engines?: readonly ScopeEngine[];
}
export type Scopes = Readonly<Record<string, Scope>>;

const NAVIGATION = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SCOPE_NAME = /^[a-z][a-z0-9_-]{0,47}$/;
const MAX_ENTITIES = 1_000;
const MAX_SCOPES = 100;

/** `entities`: a logical name selects the complete table; `{ name, columns?, relationships? }` narrows it. Used by the root output and by every scope. */
export function readSelections(value: unknown, at: string): Selections {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ENTITIES) throw invalid(at, 'expected a non-empty array of entity logical names');
  const selections = new Map<string, Selection>();
  for (const [index, entry] of value.entries()) {
    const path = `${at}[${index}]`;
    if (isRec(entry)) checkKeys(entry, ['name', 'columns', 'relationships'], `${path}.`);
    const name: unknown = isRec(entry) ? entry.name : entry;
    if (typeof name !== 'string' || !LOGICAL_NAME.test(name) || name.length > 128) throw invalid(isRec(entry) ? `${path}.name` : path, 'expected an entity logical name');
    if (selections.has(name)) throw invalid(at, `duplicate entity selection ${name}`);
    selections.set(name, isRec(entry) ? {
      ...(entry.columns === undefined ? {} : { columns: readNames(entry.columns, `${path}.columns`, LOGICAL_NAME, 'column logical name') }),
      ...(entry.relationships === undefined ? {} : { relationships: readNames(entry.relationships, `${path}.relationships`, NAVIGATION, 'navigation property name') }),
    } : {});
  }
  return Object.fromEntries([...selections].sort(([left], [right]) => (left < right ? -1 : 1)));
}

function readFlag(value: unknown, at: string, fallback: boolean, expected = 'true or false'): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw invalid(at, `expected ${expected}`);
  return value;
}

/** `true` and an absent value keep every one-to-many relationship; an empty list is the same as `false`. */
export function readReverseLinks(value: unknown, at: string): { readonly reverseLinks?: ReverseLinks } {
  if (Array.isArray(value) && value.length > 0) return { reverseLinks: readNames(value, at, NAVIGATION, 'navigation property name') };
  return Array.isArray(value) || !readFlag(value, at, true, 'true, false or an array of navigation property names') ? { reverseLinks: false } : {};
}

export function readScopes(value: unknown): Scopes {
  if (!isRec(value)) throw invalid('scopes', 'expected an object of scopes');
  const names = Object.keys(value).sort();
  if (names.length > MAX_SCOPES) throw invalid('scopes', `at most ${MAX_SCOPES} scopes`);
  return Object.fromEntries(names.map((name) => {
    const at = `scopes.${name}`;
    if (!SCOPE_NAME.test(name)) throw invalid(at, 'a scope name is lowercase letters, digits, "-" and "_", starts with a letter and has at most 48 characters');
    assertSafeComponent(name, 'A scope name');
    const scope = value[name];
    if (!isRec(scope)) throw invalid(at, 'expected an object');
    checkKeys(scope, ['entities', 'forms', 'operations', 'email', 'reverseLinks', 'engines'], `${at}.`);
    const engines = scope.engines === undefined ? undefined : readNames(scope.engines, `${at}.engines`, /./, 'engine name');
    const unknown = engines?.find((engine) => !(SCOPE_ENGINES as readonly string[]).includes(engine));
    if (unknown !== undefined) throw invalid(`${at}.engines`, unknown === 'operations' ? 'the operations engine is added by the "operations" of the scope' : unknown === 'activities' ? 'the activities engine is added by "email": true' : `unknown engine ${unknown}; expected ${SCOPE_ENGINES.join(', ')}`);
    return [name, {
      entities: readSelections(scope.entities, `${at}.entities`),
      ...(scope.forms === undefined ? {} : { forms: readNames(scope.forms, `${at}.forms`, FORM_NAME, 'form name') }),
      operations: scope.operations === undefined ? [] : readNames(scope.operations, `${at}.operations`, OPERATION_ENTRY_PATTERN, 'operation entry (Name, Namespace.Name or Name@entity)'),
      email: readFlag(scope.email, `${at}.email`, false),
      ...readReverseLinks(scope.reverseLinks, `${at}.reverseLinks`),
      ...(engines === undefined ? {} : { engines: engines as ScopeEngine[] }),
    }];
  }));
}

/**
 * One table with only the selected members. Columns the generated types or requests depend on stay: the primary name, alternate key fields, columns a create
 * must have, the state and status pair, the lookup columns of the listed relationships, and the columns in `needed`.
 */
function project(table: EntityIr, selection: Selection, reverseLinks: ReverseLinks | undefined, needed: Iterable<string>, at: string): EntityIr {
  const { columns, relationships } = selection;
  const attributes = new Set(table.attributes.map((attribute) => attribute.logicalName));
  const unknownColumn = columns?.find((name) => name !== table.primaryIdAttribute && !attributes.has(name));
  if (unknownColumn !== undefined) throw invalid(`${at}.${table.logicalName}.columns`, `${table.logicalName} has no column ${unknownColumn} in the snapshot`);
  const navigations = new Map(table.relationships.map((relationship) => [relationship.navigation, relationship]));
  const unknownLink = relationships?.find((name) => !navigations.has(name));
  if (unknownLink !== undefined) throw invalid(`${at}.${table.logicalName}.relationships`, `${table.logicalName} has no relationship ${unknownLink} in the snapshot`);

  const kept = columns === undefined ? attributes : new Set([...columns, ...needed, ...table.keys.flatMap((key) => key.fields), ...table.attributes.filter((attribute) => attribute.required).map((attribute) => attribute.logicalName)]);
  if (columns !== undefined) {
    if (table.primaryNameAttribute !== undefined) kept.add(table.primaryNameAttribute);
    if (kept.has('statecode') || kept.has('statuscode')) kept.add('statecode').add('statuscode');
    for (const name of relationships ?? []) {
      const link = navigations.get(name)!;
      if (link.kind === 'many-to-one' && link.referencingAttribute !== undefined) kept.add(link.referencingAttribute);
    }
  }
  const listed = relationships === undefined ? undefined : new Set(relationships);
  return {
    ...table,
    attributes: table.attributes.filter((attribute) => kept.has(attribute.logicalName)),
    relationships: table.relationships.filter((link) => listed?.has(link.navigation)
      ?? (link.kind === 'one-to-many' ? reverseLinks === undefined || (reverseLinks !== false && reverseLinks.includes(link.navigation)) : link.kind !== 'many-to-one' || link.referencingAttribute === undefined || kept.has(link.referencingAttribute))),
  };
}

/** The columns a form reads from its own table and from the tables of its quick views. */
function formColumns(forms: readonly FormIr[]): Map<string, Set<string>> {
  const columns = new Map<string, Set<string>>();
  const add = (table: string, names: readonly string[]) => { for (const name of names) columns.set(table, (columns.get(table) ?? new Set()).add(name)); };
  for (const form of forms) {
    add(form.entity, form.attributes.map((attribute) => attribute.name));
    for (const view of form.quickViews) add(view.entity, view.fields);
  }
  return columns;
}

/** A listed one-to-many relationship must exist on one of the tables, so that a typing error does not silently drop it. */
function checkReverseLinks(tables: readonly EntityIr[], reverseLinks: ReverseLinks | undefined, at: string): void {
  const known = new Set(tables.flatMap((table) => table.relationships.filter((link) => link.kind === 'one-to-many').map((link) => link.navigation)));
  const unknown = (reverseLinks || []).find((name) => !known.has(name));
  if (unknown !== undefined) throw invalid(at, `no selected table has a one-to-many relationship ${unknown} in the snapshot`);
}

/** The root output: the same tables, forms and operations, with the selected members of each table. */
export function projectRoot(input: SchemaIr, selections: Selections, reverseLinks: ReverseLinks | undefined): SchemaIr {
  checkReverseLinks(input.entities, reverseLinks, 'reverseLinks');
  const needed = formColumns(input.forms ?? []);
  return { ...input, entities: input.entities.map((table) => project(table, selections[table.logicalName] ?? {}, reverseLinks, needed.get(table.logicalName) ?? [], 'entities')) };
}

/**
 * The content of one scope. Tables the selected members only point at (lookup and relationship targets, bound and referenced tables of an operation, email
 * parties, form targets) become references: a header and the primary name, enough to bind, filter and expand, without a handle. References add nothing themselves.
 */
export function projectScope(input: SchemaIr, name: string, scope: Scope): { readonly ir: SchemaIr; readonly references: ReadonlySet<string> } {
  const at = `scopes.${name}`;
  const tables = new Map(input.entities.map((table) => [table.logicalName, table]));
  const forms = (scope.forms ?? []).map((form) => (input.forms ?? []).find((candidate) => candidate.name === form) ?? (() => { throw invalid(`${at}.forms`, `${form} is not declared in "forms"`); })());
  const needed = formColumns(forms);

  const roots = new Map<string, EntityIr>();
  // A form whose table is not listed brings the table with exactly the columns of the form.
  const formTables = Object.fromEntries(forms.filter((form) => !Object.hasOwn(scope.entities, form.entity)).map((form) => [form.entity, { columns: [], relationships: [] }]));
  for (const [table, selection] of Object.entries({ ...formTables, ...scope.entities })) {
    const entity = tables.get(table);
    if (entity === undefined) throw invalid(`${at}.entities`, `${table} is not in the "entities" of the config`);
    roots.set(table, project(entity, selection, scope.reverseLinks, needed.get(table) ?? [], `${at}.entities`));
  }

  checkReverseLinks(input.entities.filter((table) => roots.has(table.logicalName)), scope.reverseLinks, `${at}.reverseLinks`);

  const referenced = new Set<string>([
    ...[...roots.values()].flatMap((table) => [...table.attributes.flatMap((attribute) => attribute.targets ?? []).map((target) => target.entity), ...table.relationships.map((link) => link.target)]),
    ...forms.flatMap((form) => [...form.partyLists.flatMap((list) => list.targets), ...form.quickViews.map((view) => view.entity), ...form.subgrids.flatMap((grid) => (grid.target === undefined ? [] : [grid.target]))]),
  ]);

  const operations = scope.operations.map((entry) => {
    const wanted = parseSelection(entry);
    const operation = (input.operations ?? []).find((candidate) => candidate.name === wanted.name && candidate.binding?.entity === wanted.entity && (wanted.namespace === undefined || candidate.namespace === wanted.namespace));
    if (operation === undefined) throw invalid(`${at}.operations`, `${entry} is not in the "operations" of the config`);
    const visit = (type: TypeIr, result: boolean): void => {
      if (type.kind === 'entity' && type.entity !== undefined) {
        // A result is decoded with the columns of its table, so the scope has to say which ones it wants.
        if (result && !roots.has(type.entity)) throw invalid(`${at}.operations`, `${entry} returns ${type.entity}; add that table to the "entities" of the scope`);
        referenced.add(type.entity);
      }
      if (type.kind === 'collection') visit(type.of, result);
      if (type.kind === 'complex') for (const property of type.properties) visit(property.type, result);
    };
    if (operation.binding !== undefined) referenced.add(operation.binding.entity);
    for (const parameter of operation.parameters) visit(parameter.type, false);
    if (operation.result !== undefined) visit(operation.result.type, true);
    return operation;
  });
  if (new Set(operations).size !== operations.length) throw invalid(`${at}.operations`, 'two entries select the same operation');

  if (scope.email) {
    const email = input.facets?.email;
    if (email === undefined) throw invalid(`${at}.email`, 'the snapshot has no email facts; add email to the "entities" of the config and generate from live metadata');
    for (const target of [...email.regarding, ...email.parties.flatMap((party) => party.targets)]) referenced.add(target.entity);
  }

  const references = new Set([...referenced].filter((table) => tables.has(table) && !roots.has(table)));
  const entities = input.entities.flatMap((table) => {
    const root = roots.get(table.logicalName);
    if (root !== undefined) return [root];
    if (!references.has(table.logicalName)) return [];
    return [{ ...table, attributes: table.attributes.filter((attribute) => attribute.logicalName === table.primaryNameAttribute || needed.get(table.logicalName)?.has(attribute.logicalName)), relationships: [], keys: [] }];
  });
  const { forms: _forms, operations: _operations, facets, ...base } = input;
  return {
    ir: { ...base, entities, ...(scope.forms === undefined ? {} : { forms }), ...(operations.length === 0 ? {} : { operations: (input.operations ?? []).filter((operation) => operations.includes(operation)) }), ...(scope.email && facets !== undefined ? { facets } : {}) },
    references,
  };
}
