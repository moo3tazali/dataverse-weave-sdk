/**
 * Runtime Search filter builders. Search filters use the documented Search filter grammar, not the OData builder:
 * comparisons and boolean composition only. Every value passes the canonical literal serializer after validation
 * against the generated field descriptor.
 */
import { keyOfField, resolveField, type DescriptorView, type FieldView } from '../read/descriptor.js';
import { queryError, SAFE_IDENTIFIER } from '../read/errors.js';
import { serializeLiteral } from '../read/literal.js';

const FEATURE = 'search' as const;
const MAX_NODES = 200;
/** Kinds the Search filter grammar is promised for. Lookups, multi-select choices and GUIDs are not. */
const FILTER_KINDS = new Set(['string', 'memo', 'boolean', 'integer', 'double', 'bigint', 'decimal', 'money', 'datetime', 'choice']);
const ORDERED_KINDS = new Set(['integer', 'double', 'bigint', 'decimal', 'money', 'datetime']);
type Comparison = 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le';

type Node =
  | { readonly op: 'compare'; readonly name: string; readonly comparison: Comparison; readonly literal: string }
  | { readonly op: 'and' | 'or'; readonly items: readonly Node[] }
  | { readonly op: 'not'; readonly item: Node };

/** Predicate tokens are opaque and registered here; a forged object never serializes. */
const predicates = new WeakMap<object, { readonly scope: string; readonly node: Node; readonly nodes: number }>();
/** A common field is named by its property KEY across the selected entities; the Search wire name is always the column logical name. */
const commonFields = new WeakMap<object, { readonly name: string; readonly field: FieldView }>();

function fail(code: string, message: string, path: readonly string[] = []): never { throw queryError(code, message, path, FEATURE); }

function predicate(scope: string, node: Node, nodes: number): object {
  if (nodes > MAX_NODES) fail('SEARCH_FILTER_TOO_LARGE', 'The Search filter is too large.');
  const token = Object.freeze({ kind: 'search-predicate' });
  predicates.set(token, { scope, node, nodes });
  return token;
}

function take(value: unknown, scope: string): { readonly node: Node; readonly nodes: number } {
  const entry = typeof value === 'object' && value !== null ? predicates.get(value) : undefined;
  if (!entry) return fail('SEARCH_FILTER_INVALID', 'A predicate from the filter builder is required.');
  if (entry.scope !== scope) return fail('SEARCH_FILTER_SCOPE', 'A predicate was built for a different scope.');
  return entry;
}

function compose(scope: string, op: 'and' | 'or', items: readonly unknown[]): object {
  if (items.length === 0) fail('SEARCH_FILTER_EMPTY', `${op} needs at least one predicate.`);
  const taken = items.map((item) => take(item, scope));
  return predicate(scope, { op, items: taken.map((entry) => entry.node) }, 1 + taken.reduce((sum, entry) => sum + entry.nodes, 0));
}

function compare(scope: string, field: FieldView, comparison: Comparison, value: unknown, path: readonly string[]): object {
  if (!FILTER_KINDS.has(field.kind)) fail('SEARCH_FILTER_FIELD_UNSUPPORTED', 'The field kind cannot be filtered in Search.', path);
  if (comparison !== 'eq' && comparison !== 'ne' && !ORDERED_KINDS.has(field.kind)) fail('SEARCH_FILTER_OPERATOR', 'The comparison does not fit this field kind.', path);
  if (typeof field.logicalName !== 'string' || !SAFE_IDENTIFIER.test(field.logicalName)) fail('SEARCH_FILTER_FIELD_UNSUPPORTED', 'The field name is not a safe identifier.', path);
  let literal: string;
  try { literal = serializeLiteral(field, value).text; } catch (error) { return fail('SEARCH_FILTER_VALUE', `Invalid field value: ${error instanceof Error ? error.message : 'invalid'}.`, path); }
  return predicate(scope, { op: 'compare', name: field.logicalName, comparison, literal }, 1);
}

export function serializeSearchFilter(token: unknown, scope: string): string {
  return render(take(token, scope).node, true);
}
function render(node: Node, top: boolean): string {
  switch (node.op) {
    case 'compare': return `${node.name} ${node.comparison} ${node.literal}`;
    case 'not': return `not (${render(node.item, true)})`;
    case 'and': case 'or': {
      if (node.items.length === 1) return render(node.items[0] as Node, top);
      const text = node.items.map((item) => render(item, false)).join(` ${node.op} `);
      return top ? text : `(${text})`;
    }
  }
}

/** Entity-scope builder: fields are the scope descriptor's own generated keys or field descriptors. */
export function createEntityFilter(descriptor: DescriptorView, scope: string): object {
  const comparison = (name: Comparison) => (field: unknown, value: unknown) => {
    const resolved = resolveField(descriptor, field, 'read', ['filter'], 'search');
    return compare(scope, resolved, name, value, ['filter', resolved.logicalName]);
  };
  return Object.freeze({
    eq: comparison('eq'), ne: comparison('ne'), gt: comparison('gt'), ge: comparison('ge'), lt: comparison('lt'), le: comparison('le'),
    and: (...items: unknown[]) => compose(scope, 'and', items),
    or: (...items: unknown[]) => compose(scope, 'or', items),
    not: (item: unknown) => { const taken = take(item, scope); return predicate(scope, { op: 'not', item: taken.node }, 1 + taken.nodes); },
  });
}

/**
 * Resolves a generated field object to its owner's property key. A field is common when every selected entity has a field with the
 * same key, the same column logical name, the same kind and read access.
 */
function commonOf(field: unknown, selected: readonly DescriptorView[], registered: readonly DescriptorView[], path: readonly string[]): { readonly key: string; readonly field: FieldView } {
  if (typeof field !== 'object' || field === null || typeof (field as { readonly logicalName?: unknown }).logicalName !== 'string') return fail('SEARCH_FIELD_INVALID', 'A generated field descriptor is required.', path);
  let owner: DescriptorView | undefined;
  let key: string | undefined;
  for (const descriptor of registered) {
    key = keyOfField(descriptor, field as FieldView);
    if (key !== undefined) { owner = descriptor; break; }
  }
  if (owner === undefined || key === undefined) return fail('SEARCH_FIELD_FOREIGN', 'The field belongs to no registered entity.', [...path, (field as { readonly logicalName: string }).logicalName]);
  if (selected.length > 0 && !selected.includes(owner)) return fail('SEARCH_FIELD_OUTSIDE_SELECTION', 'The field entity is not selected.', [...path, key]);
  const view = owner.fields[key] as FieldView;
  for (const descriptor of selected) {
    const peer = Object.hasOwn(descriptor.fields, key) ? descriptor.fields[key] : undefined;
    if (!peer || peer.kind !== view.kind || peer.logicalName !== view.logicalName || peer.read !== true) return fail('SEARCH_FIELD_NOT_COMMON', 'The field is not common to the entities.', [...path, key]);
  }
  return { key, field: view };
}

export function createCommonFilter(selected: readonly DescriptorView[], registered: readonly DescriptorView[]): object {
  const common = (field: unknown): object => {
    const { key, field: view } = commonOf(field, selected, registered, ['filter']);
    const token = Object.freeze({ kind: 'search-common-field', name: key });
    commonFields.set(token, { name: key, field: view });
    return token;
  };
  const comparison = (name: Comparison) => (field: unknown, value: unknown) => {
    const entry = typeof field === 'object' && field !== null ? commonFields.get(field) : undefined;
    if (!entry) return fail('SEARCH_FIELD_INVALID', 'A field produced by common(...) is required.', ['filter']);
    return compare('common', entry.field, name, value, ['filter', entry.name]);
  };
  return Object.freeze({
    common,
    eq: comparison('eq'), ne: comparison('ne'), gt: comparison('gt'), ge: comparison('ge'), lt: comparison('lt'), le: comparison('le'),
    and: (...items: unknown[]) => compose('common', 'and', items),
    or: (...items: unknown[]) => compose('common', 'or', items),
    not: (item: unknown) => { const taken = take(item, 'common'); return predicate('common', { op: 'not', item: taken.node }, 1 + taken.nodes); },
  });
}

/** Resolves a common-field token for facets and ordering without a filter context. */
/** Resolves a common-field token for facets and ordering: `name` is the Search wire name (the column logical name). */
export function commonFieldName(field: unknown, selected: readonly DescriptorView[], registered: readonly DescriptorView[], path: readonly string[]): { readonly name: string; readonly field: FieldView } {
  const { field: view } = commonOf(field, selected, registered, path);
  if (!SAFE_IDENTIFIER.test(view.logicalName)) return fail('SEARCH_FIELD_INVALID', 'The field name is not a safe identifier.', path);
  return { name: view.logicalName, field: view };
}
