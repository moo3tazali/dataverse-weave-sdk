import { queryError, RESERVED_KEYS, SAFE_IDENTIFIER } from './errors.js';
import { keyOfWire, resolveFieldKey, type DescriptorView, type FieldView, type Registry, type RelationshipView } from './descriptor.js';
import { aliasInfo, createAliasToken, createFilterBuilder, isSafeAliasName, predicateNode, type AliasCollector, type FilterContext, type Node } from './filter.js';
import { comparisonName } from './literal.js';
import type { QueryDefinition } from './types.js';

export const MAX_EXPAND_DEPTH = 5;
/** Documented platform limit on the number of `$expand` navigation properties in one request. */
export const MAX_EXPANSIONS = 15;
export const MAX_PAGE_SIZE = 5_000;
export const MAX_SELECTED_FIELDS = 1_000;
export const MAX_ORDER_TERMS = 16;

export interface SelectPlan { readonly mode: 'default' | 'explicit' | 'all'; readonly keys: readonly string[] }
/** `field` is the property KEY; the wire name is derived when the plan is compiled. */
export type OrderTerm = { readonly field: string; readonly desc: boolean } | { readonly alias: string; readonly desc: boolean };
export interface ChildPlan {
  readonly entity: DescriptorView;
  readonly select: SelectPlan;
  readonly filter?: Node;
  readonly orderBy: readonly OrderTerm[];
  readonly expand: readonly ExpandPlan[];
}
export interface ExpandPlan { readonly navigation: string; readonly as: string; readonly relationship: RelationshipView; readonly plan: ChildPlan }
export interface QueryPlan extends ChildPlan {
  readonly top?: number;
  readonly pageSize?: number;
  readonly count: boolean;
  /** Only aliases the plan references. Value is the already-validated literal text. */
  readonly aliases: ReadonlyMap<string, string>;
}

interface Shared {
  readonly registry: Registry;
  readonly aliasScope: object;
  readonly aliasNames: Set<string>;
  readonly nodeCounter: { count: number };
  readonly expansions: { count: number };
}
type Kind = 'root' | 'child' | 'single' | 'record';
interface State {
  readonly select: SelectPlan;
  readonly filter?: Node;
  readonly filterAliases: ReadonlyMap<string, string>;
  readonly orderBy: readonly OrderTerm[];
  readonly orderAliases: ReadonlyMap<string, string>;
  readonly expand: readonly ExpandPlan[];
  readonly top?: number;
  readonly pageSize?: number;
  readonly count: boolean;
}

export function defaultSelection(descriptor: DescriptorView): SelectPlan {
  const wire = descriptor.header.primaryNameField;
  const key = wire === undefined ? undefined : keyOfWire(descriptor, wire);
  const field = key === undefined ? undefined : descriptor.fields[key];
  return { mode: 'default', keys: field && field.read === true && key !== undefined ? [key] : [] };
}

const SORTABLE = new Set(['string', 'boolean', 'integer', 'double', 'bigint', 'decimal', 'money', 'datetime', 'guid', 'choice', 'lookup']);

export class QueryBuilderImpl {
  private constructor(
    private readonly shared: Shared,
    private readonly kind: Kind,
    private readonly depth: number,
    private readonly descriptor: DescriptorView,
    private readonly state: State,
  ) { Object.freeze(this); }

  static root(descriptor: DescriptorView, registry: Registry, kind: Kind = 'root'): QueryBuilderImpl {
    const shared: Shared = { registry, aliasScope: {}, aliasNames: new Set(), nodeCounter: { count: 0 }, expansions: { count: 0 } };
    return new QueryBuilderImpl(shared, kind, 0, descriptor, { select: defaultSelection(descriptor), filterAliases: new Map(), orderBy: [], orderAliases: new Map(), expand: [], count: false });
  }

  private next(patch: Partial<State>): QueryBuilderImpl { return new QueryBuilderImpl(this.shared, this.kind, this.depth, this.descriptor, { ...this.state, ...patch }); }

  private rootOnly(method: string): void {
    if (this.kind !== 'root') throw queryError('QUERY_OPTION_UNSUPPORTED', `${method} is not supported here.`, [method]);
  }

  select(...fields: unknown[]): QueryBuilderImpl {
    if (fields.length > MAX_SELECTED_FIELDS) throw queryError('QUERY_TOO_COMPLEX', 'The projection exceeds the supported size.', ['select']);
    const keys: string[] = [];
    for (const selector of fields) {
      const { key } = resolveFieldKey(this.descriptor, selector, 'read', ['select']);
      if (!keys.includes(key)) keys.push(key);
    }
    return this.next({ select: { mode: 'explicit', keys } });
  }

  selectAll(): QueryBuilderImpl {
    const keys = Object.keys(this.descriptor.fields).filter((name) => (this.descriptor.fields[name] as FieldView).read === true);
    return this.next({ select: { mode: 'all', keys } });
  }

  where(build: unknown): QueryBuilderImpl {
    if (this.kind === 'record' || this.kind === 'single') throw queryError('QUERY_OPTION_UNSUPPORTED', 'where is not supported here.', ['where']);
    if (typeof build !== 'function') throw queryError('FILTER_BUILDER_INVALID', 'where requires a callback.', ['where']);
    const bindings = new Map<string, string>();
    const collector: AliasCollector = { bind: (name, text) => { const existing = bindings.get(name); if (existing !== undefined && existing !== text) throw queryError('ALIAS_CONFLICT', 'A parameter alias is bound to conflicting values.', ['where']); bindings.set(name, text); } };
    const context: FilterContext = {
      descriptor: this.descriptor, registry: this.shared.registry, lambdaDepth: 0, nodeCounter: this.shared.nodeCounter,
      ...(this.kind === 'root' ? { aliases: { scope: this.shared.aliasScope, collector } } : {}),
    };
    const predicate = (build as (filter: unknown) => unknown)(createFilterBuilder(context));
    const node = predicateNode(predicate, this.descriptor.header.logicalName);
    return this.next({ filter: node, filterAliases: bindings });
  }

  orderBy(field: unknown, options?: unknown): QueryBuilderImpl {
    if (this.kind === 'record' || this.kind === 'single') throw queryError('QUERY_OPTION_UNSUPPORTED', 'orderBy is not supported here.', ['orderBy']);
    const direction = orderDirection(options);
    if (this.state.orderBy.length >= MAX_ORDER_TERMS) throw queryError('QUERY_TOO_COMPLEX', 'Too many order terms.', ['orderBy']);
    const info = aliasInfo(field);
    if (info) {
      if (this.kind !== 'root') throw queryError('ALIAS_NOT_ALLOWED', 'Parameter aliases are not allowed in this position.', ['orderBy']);
      if (info.scope !== this.shared.aliasScope) throw queryError('ALIAS_FOREIGN_SCOPE', 'The parameter alias belongs to a different query.', ['orderBy']);
      const target = resolveFieldKey(this.descriptor, info.value, 'read', ['orderBy']);
      if (!SORTABLE.has(target.field.kind)) throw queryError('ORDER_FIELD_UNSUPPORTED', 'The field category cannot be ordered.', ['orderBy', target.key]);
      const orderAliases = new Map(this.state.orderAliases);
      orderAliases.set(info.name, comparisonName(target.field));
      return this.next({ orderBy: [...this.state.orderBy, { alias: info.name, desc: direction }], orderAliases });
    }
    const { key, field: resolved } = resolveFieldKey(this.descriptor, field, 'read', ['orderBy']);
    if (!SORTABLE.has(resolved.kind)) throw queryError('ORDER_FIELD_UNSUPPORTED', 'The field category cannot be ordered.', ['orderBy', key]);
    if (this.state.orderBy.some((term) => 'field' in term && term.field === key)) throw queryError('ORDER_DUPLICATE', 'A field can be ordered once.', ['orderBy', key]);
    return this.next({ orderBy: [...this.state.orderBy, { field: key, desc: direction }] });
  }

  expand(relationship: unknown, build: unknown, options?: unknown): QueryBuilderImpl {
    if (typeof relationship !== 'string' || !Object.hasOwn(this.descriptor.relationships, relationship)) throw queryError('RELATIONSHIP_UNKNOWN', 'The relationship is not part of the generated entity.', ['expand', String(relationship)]);
    const view = this.descriptor.relationships[relationship] as RelationshipView;
    if (this.depth + 1 > MAX_EXPAND_DEPTH) throw queryError('EXPAND_DEPTH_EXCEEDED', 'Expansion depth exceeds the supported maximum of five.', ['expand', relationship]);
    if (this.shared.expansions.count >= MAX_EXPANSIONS) throw queryError('EXPAND_TOO_MANY', 'A request supports at most fifteen expansions.', ['expand', relationship]);
    const target = this.shared.registry.descriptor(view.target.logicalName);
    if (!target || typeof build !== 'function') throw queryError('RELATIONSHIP_TARGET_UNREGISTERED', 'The relationship target is not part of the registered schema.', ['expand', relationship]);
    const alias = expandAlias(options, relationship);
    if (this.state.expand.some((item) => item.as === alias)) throw queryError('EXPAND_ALIAS_DUPLICATE', 'Expansion aliases must be unique.', ['expand', alias]);
    if (this.state.expand.some((item) => item.navigation === relationship)) throw queryError('EXPAND_NAVIGATION_DUPLICATE', 'A navigation property can be expanded once per level: the response cannot tell two expansions of it apart.', ['expand', relationship]);
    this.shared.expansions.count += 1;
    const childKind: Kind = view.kind === 'many-to-one' ? 'single' : 'child';
    const child = new QueryBuilderImpl(this.shared, childKind, this.depth + 1, target, { select: defaultSelection(target), filterAliases: new Map(), orderBy: [], orderAliases: new Map(), expand: [], count: false });
    const returned = (build as (builder: unknown) => unknown)(child);
    if (!(returned instanceof QueryBuilderImpl) || returned.shared !== this.shared || returned.kind !== childKind || returned.depth !== child.depth) throw queryError('EXPAND_BUILDER_INVALID', 'The expansion callback must return its child builder.', ['expand', relationship]);
    const plan: ChildPlan = returned.childPlan();
    return this.next({ expand: [...this.state.expand, { navigation: relationship, as: alias, relationship: view, plan }] });
  }

  top(count: unknown): QueryBuilderImpl {
    this.rootOnly('top');
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > MAX_PAGE_SIZE) throw queryError('QUERY_TOP_INVALID', 'top must be an integer from 1 to 5000.', ['top']);
    if (this.state.pageSize !== undefined) throw queryError('QUERY_TOP_PAGESIZE_CONFLICT', 'top and pageSize are mutually exclusive.', ['top']);
    return this.next({ top: count });
  }

  pageSize(size: unknown): QueryBuilderImpl {
    this.rootOnly('pageSize');
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > MAX_PAGE_SIZE) throw queryError('QUERY_PAGESIZE_INVALID', 'pageSize must be an integer from 1 to 5000.', ['pageSize']);
    if (this.state.top !== undefined) throw queryError('QUERY_TOP_PAGESIZE_CONFLICT', 'top and pageSize are mutually exclusive.', ['pageSize']);
    return this.next({ pageSize: size });
  }

  includeCount(): QueryBuilderImpl { this.rootOnly('includeCount'); return this.next({ count: true }); }

  parameterAlias(name: unknown, value: unknown): unknown {
    this.rootOnly('parameterAlias');
    if (typeof name !== 'string' || !isSafeAliasName(name)) throw queryError('ALIAS_NAME_INVALID', 'A parameter alias is "@" plus an identifier.', ['parameterAlias']);
    if (this.shared.aliasNames.has(name)) throw queryError('ALIAS_DUPLICATE', 'Parameter alias names are unique per query.', ['parameterAlias']);
    this.shared.aliasNames.add(name);
    return createAliasToken(name, value, this.shared.aliasScope);
  }

  private childPlan(): ChildPlan {
    return Object.freeze({ entity: this.descriptor, select: this.state.select, ...(this.state.filter ? { filter: this.state.filter } : {}), orderBy: this.state.orderBy, expand: this.state.expand });
  }

  /** Preflight: validates cross-clause rules that depend on the final builder state and freezes the plan. */
  build(): QueryPlan {
    if (this.kind === 'child' || this.kind === 'single') throw queryError('QUERY_OPTION_UNSUPPORTED', 'A child builder cannot be executed.');
    const aliases = new Map<string, string>();
    for (const source of [this.state.filterAliases, this.state.orderAliases]) {
      for (const [name, text] of source) {
        const existing = aliases.get(name);
        if (existing !== undefined && existing !== text) throw queryError('ALIAS_CONFLICT', 'A parameter alias is bound to conflicting values.', ['parameterAlias']);
        aliases.set(name, text);
      }
    }
    checkExpansionAliases(this.childPlan(), []);
    checkExpansionRestrictions(this.childPlan());
    if (this.state.top !== undefined && this.state.pageSize !== undefined) throw queryError('QUERY_TOP_PAGESIZE_CONFLICT', 'top and pageSize are mutually exclusive.');
    return Object.freeze({ ...this.childPlan(), ...(this.state.top === undefined ? {} : { top: this.state.top }), ...(this.state.pageSize === undefined ? {} : { pageSize: this.state.pageSize }), count: this.state.count, aliases });
  }
}

/** Whole-tree Dataverse restrictions (planning/08): any N:N expansion or any collection ordering is rejected in a query that contains nested expansion. */
function checkExpansionRestrictions(root: ChildPlan): void {
  const hasNested = (plan: ChildPlan): boolean => plan.expand.some((item) => item.plan.expand.length > 0 || hasNested(item.plan));
  if (!hasNested(root)) return;
  const walk = (plan: ChildPlan, path: readonly string[]): void => {
    for (const item of plan.expand) {
      const here = [...path, 'expand', item.as];
      if (item.relationship.kind === 'many-to-many') throw queryError('EXPAND_NESTED_MANY_TO_MANY', 'A many-to-many expansion is not supported in a query that contains nested expansion.', here);
      if (item.relationship.kind === 'one-to-many' && item.plan.orderBy.length > 0) throw queryError('EXPAND_NESTED_COLLECTION_OPTIONS', 'Collection ordering is not supported in a query that contains nested expansion.', [...here, 'orderBy']);
      walk(item.plan, here);
    }
  };
  walk(root, []);
}

function checkExpansionAliases(plan: ChildPlan, path: readonly string[]): void {
  // Expansion aliases share the row's property namespace with the selected result keys.
  const taken = new Set<string>(plan.select.keys);
  for (const item of plan.expand) {
    if (RESERVED_KEYS.has(item.as) || taken.has(item.as)) throw queryError('EXPAND_ALIAS_CONFLICT', 'The expansion alias conflicts with a result property.', [...path, 'expand', item.as]);
    taken.add(item.as);
    checkExpansionAliases(item.plan, [...path, 'expand', item.as]);
  }
}

function orderDirection(options: unknown): boolean {
  if (options === undefined) return false;
  if (typeof options !== 'object' || options === null || Array.isArray(options) || Reflect.ownKeys(options).some((key) => key !== 'direction')) throw queryError('ORDER_OPTIONS_INVALID', 'orderBy accepts { direction } only.', ['orderBy']);
  const direction = (options as { readonly direction?: unknown }).direction;
  if (direction === undefined || direction === 'asc') return false;
  if (direction === 'desc') return true;
  throw queryError('ORDER_OPTIONS_INVALID', 'direction must be "asc" or "desc".', ['orderBy']);
}

function expandAlias(options: unknown, relationship: string): string {
  if (options === undefined) return relationship;
  if (typeof options !== 'object' || options === null || Array.isArray(options) || Reflect.ownKeys(options).some((key) => key !== 'as')) throw queryError('EXPAND_OPTIONS_INVALID', 'expand accepts { as } only.', ['expand', relationship]);
  const alias = (options as { readonly as?: unknown }).as;
  if (alias === undefined) return relationship;
  if (typeof alias !== 'string' || !SAFE_IDENTIFIER.test(alias) || RESERVED_KEYS.has(alias) || alias.length > 128) throw queryError('EXPAND_ALIAS_INVALID', 'The expansion alias is not a safe property name.', ['expand', relationship]);
  return alias;
}

/* ---------- reusable definitions ---------- */
const definitions = new WeakMap<object, QueryPlan>();
export function registerDefinition(plan: QueryPlan): QueryDefinition {
  const definition = Object.freeze({ kind: 'query-definition' as const, entity: plan.entity.header.logicalName });
  definitions.set(definition, plan);
  return definition as QueryDefinition;
}
export function planOfDefinition(value: unknown): QueryPlan | undefined {
  return typeof value === 'object' && value !== null ? definitions.get(value) : undefined;
}
