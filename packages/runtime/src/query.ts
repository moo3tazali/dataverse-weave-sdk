/** `dataverse-weave/query`: reusable typed query definitions, the Dataverse query-function catalog and redacted inspection. */
import { asDescriptor, registryOf, singleEntityRegistry } from './read/descriptor.js';
import { queryError } from './read/errors.js';
import { DQF_MARK, type Node } from './read/filter.js';
import { planOfDefinition, QueryBuilderImpl, registerDefinition, type ChildPlan } from './read/plan.js';
import type { DataverseFunction, DqfFieldCategory, DqfSpec, DqfValueKind, EntityDescriptorIn, NameOf, QueryBuilder, QueryDefinition } from './read/types.js';

export type { DataverseFunction, QueryDefinition } from './read/types.js';

type AnyDescriptor = { readonly header: { readonly logicalName: string }; readonly fields: object; readonly relationships: object };

/** Entity-correlated reusable plan; `expand` additionally needs the schema so targets can be typed and resolved. */
/**
 * Builds a reusable, entity-correlated query definition without sending anything: the callback runs now, so an invalid field or filter fails here rather than when the query is executed.
 * Run the definition with `query` or `iterate` on the matching entity handle. A query that uses `expand` needs the three-argument form, because resolving a relationship needs the schema.
 *
 * @example
 * ```ts
 * const largeAccounts = defineQuery(Account, (q) =>
 *   q.select('name', 'revenue')
 *     .where((f) => f.ge('revenue', money('1000000')))
 *     .orderBy('name')
 *     .pageSize(100));
 * const page = await client.entity(Account).query(largeAccounts);
 * ```
 * @param descriptor - The generated descriptor of the entity to query.
 * @param build - Receives a query builder and must return the builder it ends with.
 * @returns An immutable query definition for `descriptor`'s entity.
 * @throws `DataverseError` of kind `query` (outcome `not-submitted`): `ENTITY_DESCRIPTOR_INVALID` when `descriptor` is not a descriptor, `QUERY_BUILDER_INVALID` when `build` is not a function or does not return its builder, and the builder's own validation errors for an unknown or unreadable field, an invalid filter or order, and similar.
 */
export function defineQuery<Descriptor extends AnyDescriptor, Shape extends object, Expanded extends object>(
  descriptor: Descriptor,
  build: (query: QueryBuilder<unknown, Descriptor>) => QueryBuilder<unknown, Descriptor, Shape, Expanded>,
): QueryDefinition<NameOf<Descriptor>, Shape, Expanded>;
/**
 * Builds a reusable query definition with the schema, which lets the builder resolve and type `expand` relationships. Nothing is sent; the callback runs immediately.
 *
 * @param schema - The sealed schema the descriptor belongs to (the generated `schema`).
 * @param descriptor - The descriptor of the entity to query; it must be the one registered in `schema`.
 * @param build - Receives a query builder and must return the builder it ends with.
 * @returns An immutable query definition for `descriptor`'s entity.
 * @throws `DataverseError` of kind `query` (outcome `not-submitted`): `ENTITY_DESCRIPTOR_INVALID` when `descriptor` is not a descriptor, `ENTITY_DESCRIPTOR_MISMATCH` when it is not registered in `schema`, `QUERY_BUILDER_INVALID` for a bad callback, and the builder's own validation errors.
 */
export function defineQuery<Schema, Descriptor extends EntityDescriptorIn<Schema>, Shape extends object, Expanded extends object>(
  schema: Schema,
  descriptor: Descriptor,
  build: (query: QueryBuilder<Schema, Descriptor>) => QueryBuilder<Schema, Descriptor, Shape, Expanded>,
): QueryDefinition<NameOf<Descriptor>, Shape, Expanded>;
export function defineQuery(first: unknown, second: unknown, third?: unknown): unknown {
  const withSchema = typeof third === 'function';
  const descriptor = asDescriptor(withSchema ? second : first);
  const build = withSchema ? third : second;
  let registry = singleEntityRegistry(descriptor);
  if (withSchema) {
    const entities = (first as { readonly entities?: Readonly<Record<string, unknown>> } | null)?.entities;
    if (!entities || entities[descriptor.header.logicalName] !== (second as unknown)) throw queryError('ENTITY_DESCRIPTOR_MISMATCH', 'The descriptor is not registered in the supplied schema.');
    registry = registryOf(entities);
  }
  if (typeof build !== 'function') throw queryError('QUERY_BUILDER_INVALID', 'A query callback is required.');
  const returned = (build as (builder: unknown) => unknown)(QueryBuilderImpl.root(descriptor, registry));
  if (!(returned instanceof QueryBuilderImpl)) throw queryError('QUERY_BUILDER_INVALID', 'The query callback must return its builder.');
  return registerDefinition(returned.build());
}

/** A redacted description of a query definition: operators, field names and counts only. It holds no literal values, identifiers, URLs or private plan, so it is safe to log. */
export interface SafeQueryDescription {
  /** Logical name of the queried entity. */
  readonly entity: string;
  /** What the query reads: `mode` is `default` (no `select`: the primary name column only), `explicit` (`select`) or `all` (`selectAll`); `fields` lists the logical names read. */
  readonly selection: { readonly mode: 'default' | 'explicit' | 'all'; readonly fields: readonly string[] };
  /** Summary of the filter, absent when the query has none: the number of predicates, the distinct operator names and field names (both sorted). */
  readonly filter?: { readonly predicateCount: number; readonly operators: readonly string[]; readonly fields: readonly string[] };
  /** The sort terms in order; `field` is the field name, or the alias name when the term sorts by a parameter alias. */
  readonly orderBy: readonly { readonly field: string; readonly direction: 'asc' | 'desc' }[];
  /** Every expanded relationship, nested ones included: its navigation property (`relationship`), the result key (`as`), its depth (1 for a direct expansion) and how many fields it selects. */
  readonly expansions: readonly { readonly relationship: string; readonly as: string; readonly depth: number; readonly selectedFieldCount: number }[];
  /** The `top` row limit, when set. */
  readonly top?: number;
  /** The requested page size, when set. */
  readonly pageSize?: number;
  /** Whether the query asks for a row count with each page. */
  readonly includeCount: boolean;
  /** Number of Dataverse parameter aliases the query references; their values are not reported. */
  readonly parameterAliasCount: number;
}

function walk(node: Node, operators: Set<string>, fields: Set<string>): number {
  switch (node.t) {
    case 'cmp': operators.add(node.op); fields.add(node.field); return 1;
    case 'null': operators.add(node.negate ? 'isNotNull' : 'isNull'); fields.add(node.field); return 1;
    case 'str': operators.add(node.fn); fields.add(node.field); return 1;
    case 'fn': {
      const name = /^Microsoft\.Dynamics\.CRM\.([A-Za-z]+)\(PropertyName='([a-z_][a-z0-9_]*)'/.exec(node.call);
      operators.add(name?.[1] ?? 'function');
      if (name?.[2]) fields.add(name[2]);
      return 1;
    }
    case 'not': operators.add('not'); return 1 + walk(node.item, operators, fields);
    case 'bool': operators.add(node.op); return 1 + node.items.reduce((total, item) => total + walk(item, operators, fields), 0);
    case 'lambda': operators.add(node.op); return 1 + walk(node.child, operators, fields);
  }
}

function describeExpansions(plan: ChildPlan, depth: number): SafeQueryDescription['expansions'] {
  return plan.expand.flatMap((item) => [
    { relationship: item.navigation, as: item.as, depth, selectedFieldCount: item.plan.select.keys.length },
    ...describeExpansions(item.plan, depth + 1),
  ]);
}

/**
 * Describes a query without sending it. The result names operators, fields and counts but leaves out literal values, identifiers and URLs, so it is safe to log.
 *
 * @param definition - A query definition created by `defineQuery`.
 * @returns A frozen description of the query's shape.
 * @throws `DataverseError` of kind `query` with code `DEFINITION_INVALID` (outcome `not-submitted`) when `definition` was not created by `defineQuery`.
 */
export function debugQuery(definition: QueryDefinition): SafeQueryDescription {
  const plan = planOfDefinition(definition);
  if (!plan) throw queryError('DEFINITION_INVALID', 'A query definition created by defineQuery is required.');
  const operators = new Set<string>();
  const fields = new Set<string>();
  const predicateCount = plan.filter ? walk(plan.filter, operators, fields) : 0;
  return Object.freeze({
    entity: plan.entity.header.logicalName,
    selection: Object.freeze({ mode: plan.select.mode, fields: Object.freeze([...plan.select.keys]) }),
    ...(plan.filter ? { filter: Object.freeze({ predicateCount, operators: Object.freeze([...operators].sort()), fields: Object.freeze([...fields].sort()) }) } : {}),
    orderBy: Object.freeze(plan.orderBy.map((term) => Object.freeze({ field: 'field' in term ? term.field : term.alias, direction: term.desc ? 'desc' as const : 'asc' as const }))),
    expansions: Object.freeze(describeExpansions(plan, 1)),
    ...(plan.top === undefined ? {} : { top: plan.top }),
    ...(plan.pageSize === undefined ? {} : { pageSize: plan.pageSize }),
    includeCount: plan.count,
    parameterAliasCount: plan.aliases.size,
  });
}

/* ---------- Dataverse query-function catalog ---------- */
/* @__NO_SIDE_EFFECTS__ */ function define<const Name extends string, const Field extends DqfFieldCategory, const Value extends DqfValueKind>(name: Name, field: Field, value: Value): DataverseFunction<Name, { readonly field: Field; readonly value: Value }> {
  const wire = value === 'none' ? 'none' : value === 'field-range' || value === 'choice-values' || value === 'period-year' ? 'PropertyValues' : 'PropertyValue';
  return Object.freeze({ [DQF_MARK]: true, kind: 'dataverse-function', name, field, value, wire }) as unknown as DataverseFunction<Name, { readonly field: Field; readonly value: Value }>;
}
void (null as unknown as DqfSpec);

/**
 * Typed catalog of the Dataverse query functions this SDK supports. Each descriptor fixes its field category and value
 * category; there is no raw function-string path. Availability per environment is LATER RUNTIME VALIDATION REQUIRED.
 */
export const DataverseQueryFunctions = /* @__PURE__ */ Object.freeze({
  // Date windows
  Today: define('Today', 'datetime', 'none'), Yesterday: define('Yesterday', 'datetime', 'none'), Tomorrow: define('Tomorrow', 'datetime', 'none'),
  ThisWeek: define('ThisWeek', 'datetime', 'none'), ThisMonth: define('ThisMonth', 'datetime', 'none'), ThisYear: define('ThisYear', 'datetime', 'none'),
  LastWeek: define('LastWeek', 'datetime', 'none'), LastMonth: define('LastMonth', 'datetime', 'none'), LastYear: define('LastYear', 'datetime', 'none'),
  NextWeek: define('NextWeek', 'datetime', 'none'), NextMonth: define('NextMonth', 'datetime', 'none'), NextYear: define('NextYear', 'datetime', 'none'),
  Last7Days: define('Last7Days', 'datetime', 'none'), Next7Days: define('Next7Days', 'datetime', 'none'),
  LastXHours: define('LastXHours', 'datetime', 'integer'), LastXDays: define('LastXDays', 'datetime', 'integer'), LastXWeeks: define('LastXWeeks', 'datetime', 'integer'),
  LastXMonths: define('LastXMonths', 'datetime', 'integer'), LastXYears: define('LastXYears', 'datetime', 'integer'),
  NextXHours: define('NextXHours', 'datetime', 'integer'), NextXDays: define('NextXDays', 'datetime', 'integer'), NextXWeeks: define('NextXWeeks', 'datetime', 'integer'),
  NextXMonths: define('NextXMonths', 'datetime', 'integer'), NextXYears: define('NextXYears', 'datetime', 'integer'),
  OlderThanXMinutes: define('OlderThanXMinutes', 'datetime', 'integer'), OlderThanXHours: define('OlderThanXHours', 'datetime', 'integer'), OlderThanXDays: define('OlderThanXDays', 'datetime', 'integer'),
  OlderThanXWeeks: define('OlderThanXWeeks', 'datetime', 'integer'), OlderThanXMonths: define('OlderThanXMonths', 'datetime', 'integer'), OlderThanXYears: define('OlderThanXYears', 'datetime', 'integer'),
  On: define('On', 'datetime', 'date'), OnOrAfter: define('OnOrAfter', 'datetime', 'date'), OnOrBefore: define('OnOrBefore', 'datetime', 'date'),
  // Fiscal periods
  ThisFiscalPeriod: define('ThisFiscalPeriod', 'datetime', 'none'), ThisFiscalYear: define('ThisFiscalYear', 'datetime', 'none'),
  LastFiscalPeriod: define('LastFiscalPeriod', 'datetime', 'none'), LastFiscalYear: define('LastFiscalYear', 'datetime', 'none'),
  NextFiscalPeriod: define('NextFiscalPeriod', 'datetime', 'none'), NextFiscalYear: define('NextFiscalYear', 'datetime', 'none'),
  LastXFiscalPeriods: define('LastXFiscalPeriods', 'datetime', 'integer'), LastXFiscalYears: define('LastXFiscalYears', 'datetime', 'integer'),
  NextXFiscalPeriods: define('NextXFiscalPeriods', 'datetime', 'integer'), NextXFiscalYears: define('NextXFiscalYears', 'datetime', 'integer'),
  InFiscalYear: define('InFiscalYear', 'datetime', 'integer'), InFiscalPeriod: define('InFiscalPeriod', 'datetime', 'integer'),
  InFiscalPeriodAndYear: define('InFiscalPeriodAndYear', 'datetime', 'period-year'),
  InOrAfterFiscalPeriodAndYear: define('InOrAfterFiscalPeriodAndYear', 'datetime', 'period-year'),
  InOrBeforeFiscalPeriodAndYear: define('InOrBeforeFiscalPeriodAndYear', 'datetime', 'period-year'),
  // User, business unit and ownership
  EqualUserId: define('EqualUserId', 'lookup', 'none'), NotEqualUserId: define('NotEqualUserId', 'lookup', 'none'),
  EqualBusinessId: define('EqualBusinessId', 'lookup', 'none'), NotEqualBusinessId: define('NotEqualBusinessId', 'lookup', 'none'),
  EqualUserTeams: define('EqualUserTeams', 'lookup', 'none'), EqualUserOrUserTeams: define('EqualUserOrUserTeams', 'lookup', 'none'),
  EqualUserOrUserHierarchy: define('EqualUserOrUserHierarchy', 'lookup', 'none'), EqualUserOrUserHierarchyAndTeams: define('EqualUserOrUserHierarchyAndTeams', 'lookup', 'none'),
  EqualUserLanguage: define('EqualUserLanguage', 'integer', 'none'),
  // Hierarchy
  Above: define('Above', 'lookup', 'lookup-guid'), AboveOrEqual: define('AboveOrEqual', 'lookup', 'lookup-guid'),
  Under: define('Under', 'lookup', 'lookup-guid'), UnderOrEqual: define('UnderOrEqual', 'lookup', 'lookup-guid'), NotUnder: define('NotUnder', 'lookup', 'lookup-guid'),
  // Multi-select containment
  ContainValues: define('ContainValues', 'multichoice', 'choice-values'), DoesNotContainValues: define('DoesNotContainValues', 'multichoice', 'choice-values'),
});

export { registerOperationResultFacts, type OperationResultFacts } from './internal/operation-result-facts.js';
