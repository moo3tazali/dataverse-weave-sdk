/**
 * Runtime SQL authoring: scope-bound sources, immutable clause chain, validation before any request, and one
 * serializer. Identifiers derive only from validated descriptors and aliases; values pass the canonical literal
 * serializer and are escaped exactly once. No expression accepts SQL text.
 */
import { asDescriptor, resolveField, type DescriptorView, type FieldView } from '../read/descriptor.js';
import { queryError, SAFE_IDENTIFIER } from '../read/errors.js';
import { serializeLiteral } from '../read/literal.js';

const FEATURE = 'sql' as const;
export const MAX_SQL_CHARS = 32_000;
const MAX_SOURCES = 16;
const MAX_SELECT = 100;
const MAX_NODES = 500;
/** An IN list is ONE condition (like the OData `In` function and the raw parser) with its own member bound; the statement is also bounded by MAX_SQL_CHARS. */
const MAX_LIST = 1_000;
const ALIAS = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
/** Words that can never be an alias or result name: they would change the statement's structure. */
export const RESERVED = new Set(['select', 'from', 'where', 'group', 'order', 'by', 'join', 'inner', 'left', 'right', 'full', 'cross', 'outer', 'on', 'as', 'and', 'or', 'not', 'in', 'like', 'between', 'is', 'null', 'distinct', 'top', 'having', 'union', 'with', 'over', 'insert', 'update', 'delete', 'drop', 'alter', 'create', 'exec', 'execute', 'asc', 'desc', 'offset', 'fetch', 'into', 'count', 'sum', 'avg', 'min', 'max']);
const SQL_KINDS = new Set(['string', 'memo', 'boolean', 'integer', 'double', 'bigint', 'decimal', 'money', 'datetime', 'guid', 'choice', 'lookup']);
const ORDERED = new Set(['string', 'integer', 'double', 'bigint', 'decimal', 'money', 'datetime']);
const NUMERIC = new Set(['integer', 'double', 'bigint', 'decimal', 'money']);

function fail(code: string, message: string, path: readonly string[] = []): never { throw queryError(code, message, path, FEATURE); }

/* ---------- records behind opaque tokens ---------- */
export interface Scope { sealed: boolean; readonly sources: SourceRecord[]; readonly registry: Readonly<Record<string, unknown>> }
interface JoinRecord { readonly kind: 'inner' | 'left'; readonly parent: SourceRecord; readonly onSource: string; readonly onTarget: string }
export interface SourceRecord { readonly scope: Scope; readonly alias: string; readonly descriptor: DescriptorView; readonly optional: boolean; readonly join?: JoinRecord }
export interface ColumnRecord { readonly source: SourceRecord; readonly name: string; readonly field: FieldView | undefined; readonly kind: string; readonly nonNull: boolean }
export type AggregateRecord = { readonly fn: 'count' | 'sum' | 'avg' | 'min' | 'max'; readonly column?: ColumnRecord; readonly scope: Scope };
type PredicateNode =
  | { readonly op: 'cmp'; readonly symbol: string; readonly column: ColumnRecord; readonly literal: string }
  | { readonly op: 'like'; readonly column: ColumnRecord; readonly literal: string }
  | { readonly op: 'in'; readonly negate: boolean; readonly column: ColumnRecord; readonly literals: readonly string[] }
  | { readonly op: 'between'; readonly column: ColumnRecord; readonly low: string; readonly high: string }
  | { readonly op: 'null'; readonly negate: boolean; readonly column: ColumnRecord }
  | { readonly op: 'and' | 'or'; readonly items: readonly PredicateNode[] }
  | { readonly op: 'not'; readonly item: PredicateNode };

const sources = new WeakMap<object, SourceRecord>();
const columns = new WeakMap<object, ColumnRecord>();
const aggregates = new WeakMap<object, AggregateRecord>();
const predicates = new WeakMap<object, { readonly node: PredicateNode; readonly nodes: number; readonly scope: Scope }>();

export type SelectedExpression =
  | { readonly alias: string; readonly kind: 'column'; readonly column: ColumnRecord }
  | { readonly alias: string; readonly kind: 'aggregate'; readonly aggregate: AggregateRecord };
export interface SqlPlan {
  readonly text: string;
  readonly select: readonly SelectedExpression[];
}
interface Clauses {
  readonly scope: Scope;
  readonly where?: { readonly node: PredicateNode; readonly nodes: number };
  readonly select?: readonly SelectedExpression[];
  readonly groupBy: readonly ColumnRecord[];
  readonly distinct: boolean;
  readonly order: readonly { readonly alias: string; readonly direction: 'asc' | 'desc' }[];
}
const PLAN_KEY: unique symbol = Symbol('plan');

function aliasOf(value: unknown, path: readonly string[]): string {
  const alias = typeof value === 'object' && value !== null ? (value as { readonly as?: unknown }).as : undefined;
  if (typeof alias !== 'string' || !ALIAS.test(alias) || RESERVED.has(alias.toLowerCase())) return fail('SQL_ALIAS_INVALID', 'An alias must be a safe identifier, not a keyword.', path);
  return alias;
}

function ownedSource(scope: Scope, token: unknown, path: readonly string[]): SourceRecord {
  const record = typeof token === 'object' && token !== null ? sources.get(token) : undefined;
  if (!record) return fail('SQL_SOURCE_INVALID', 'A source from from(...) or a join is required.', path);
  if (record.scope !== scope) return fail('SQL_SOURCE_FOREIGN', 'The source belongs to another query.', path);
  return record;
}
function ownedColumn(scope: Scope, token: unknown, path: readonly string[]): ColumnRecord {
  const record = typeof token === 'object' && token !== null ? columns.get(token) : undefined;
  if (!record) return fail('SQL_COLUMN_INVALID', 'A column from column(source, field) is required.', path);
  if (record.source.scope !== scope) return fail('SQL_SOURCE_FOREIGN', 'The column belongs to another query.', path);
  return record;
}

function sqlLiteral(column: ColumnRecord, value: unknown, path: readonly string[]): string {
  const field: FieldView = column.field ?? { kind: 'guid', logicalName: column.name };
  try {
    const { text } = serializeLiteral(field, value);
    switch (column.kind) {
      case 'guid': case 'datetime': case 'lookup': return `'${text}'`;
      case 'boolean': return text === 'true' ? '1' : '0';
      default: return text;
    }
  } catch (error) { return fail('SQL_VALUE_INVALID', `Invalid value for the column: ${error instanceof Error ? error.message : 'invalid'}.`, path); }
}

export function createSqlBuilder(registry: Readonly<Record<string, unknown>>): { readonly builder: object; readonly scope: Scope } {
  const scope: Scope = { sealed: false, sources: [], registry };
  return { builder: makeBuilder(scope, { scope, groupBy: [], distinct: false, order: [] }), scope };
}

function makeBuilder(scope: Scope, clauses: Clauses): object {
  const live = (): void => { if (scope.sealed) fail('SQL_SCOPE_SEALED', 'The query callback has finished.'); };
  const predicate = (node: PredicateNode, nodes: number): object => {
    if (nodes > MAX_NODES) fail('SQL_PREDICATE_TOO_LARGE', 'The predicate is too large.');
    const token = Object.freeze({ kind: 'sql-predicate' });
    predicates.set(token, { node, nodes, scope });
    return token;
  };
  const taken = (value: unknown, path: readonly string[]): { readonly node: PredicateNode; readonly nodes: number } => {
    const entry = typeof value === 'object' && value !== null ? predicates.get(value) : undefined;
    if (!entry) return fail('SQL_PREDICATE_INVALID', 'A predicate built by this query is required.', path);
    if (entry.scope !== scope) return fail('SQL_SOURCE_FOREIGN', 'The predicate belongs to another query.', path);
    return entry;
  };
  const compare = (symbol: string, ordered: boolean) => (column: unknown, value: unknown): object => {
    const record = ownedColumn(scope, column, ['column']);
    if (ordered && !ORDERED.has(record.kind)) fail('SQL_OPERATOR_INVALID', 'The comparison does not fit this column kind.', [record.name]);
    return predicate({ op: 'cmp', symbol, column: record, literal: sqlLiteral(record, value, [record.name]) }, 1);
  };
  const aggregate = (fn: AggregateRecord['fn'], column?: unknown): object => {
    live();
    let record: ColumnRecord | undefined;
    if (column !== undefined) {
      record = ownedColumn(scope, column, ['column']);
      if (fn === 'count' && !record.nonNull) fail('SQL_COUNT_NULLABLE', 'count(column) needs a column proven non-null.', [record.name]);
      if ((fn === 'sum' || fn === 'avg') && !NUMERIC.has(record.kind)) fail('SQL_AGGREGATE_KIND', 'sum and average need a numeric column.', [record.name]);
      if ((fn === 'min' || fn === 'max') && !ORDERED.has(record.kind)) fail('SQL_AGGREGATE_KIND', 'min and max need an orderable column.', [record.name]);
    } else if (fn !== 'count') fail('SQL_AGGREGATE_KIND', `${fn} needs a column.`);
    const token = Object.freeze({ kind: 'sql-aggregate' });
    aggregates.set(token, { fn, scope, ...(record ? { column: record } : {}) });
    return token;
  };
  const next = (patch: Partial<Clauses>): object => makeBuilder(scope, { ...clauses, ...patch });
  const membership = (negate: boolean, column: unknown, values: unknown): object => {
    const record = ownedColumn(scope, column, ['column']);
    if (!Array.isArray(values) || values.length === 0 || values.length > MAX_LIST) return fail('SQL_LIST_INVALID', 'in/notIn need a bounded, non-empty list without null.', [record.name]);
    const literals = values.map((value: unknown) => {
      if (value === null || value === undefined) return fail('SQL_VALUE_INVALID', 'in/notIn reject null: use isNull.', [record.name]);
      return sqlLiteral(record, value, [record.name]);
    });
    return predicate({ op: 'in', negate, column: record, literals }, 1);
  };
  const composeNodes = (op: 'and' | 'or', items: readonly unknown[]): object => {
    if (items.length === 0) fail('SQL_PREDICATE_EMPTY', `${op} needs at least one predicate.`);
    const entries = items.map((item, index) => taken(item, [op, String(index)]));
    return predicate({ op, items: entries.map((entry) => entry.node) }, 1 + entries.reduce((sum, entry) => sum + entry.nodes, 0));
  };
  const join = (kind: 'inner' | 'left') => (sourceToken: unknown, relationship: unknown, options: unknown): object => {
    live();
    const parent = ownedSource(scope, sourceToken, ['source']);
    const alias = aliasOf(options, ['options']);
    if (scope.sources.some((source) => source.alias.toLowerCase() === alias.toLowerCase())) fail('SQL_ALIAS_DUPLICATE', 'An alias is used twice.', ['options', 'as']);
    if (scope.sources.length >= MAX_SOURCES) fail('SQL_TOO_MANY_SOURCES', 'The query joins too many sources.');
    const key = Object.keys(parent.descriptor.relationships).find((name) => parent.descriptor.relationships[name] === relationship);
    if (key === undefined) return fail('SQL_RELATIONSHIP_FOREIGN', 'The relationship belongs to another entity.', ['relationship']);
    const rel = parent.descriptor.relationships[key]!;
    if (rel.kind === 'many-to-many') return fail('SQL_JOIN_METADATA_MISSING', 'Many-to-many joins are not supported.', ['relationship']);
    if (typeof rel.referencingAttribute !== 'string' || !SAFE_IDENTIFIER.test(rel.referencingAttribute)) return fail('SQL_JOIN_METADATA_MISSING', 'The relationship has no referencing attribute.', ['relationship']);
    const registered = Object.hasOwn(scope.registry, rel.target.logicalName) ? scope.registry[rel.target.logicalName] : undefined;
    if (registered === undefined) return fail('SQL_ENTITY_UNREGISTERED', 'The relationship target is not registered.', ['relationship']);
    const target = asDescriptor(registered);
    // many-to-one: the source row holds the lookup; one-to-many: the target rows reference the source.
    const onSource = rel.kind === 'many-to-one' ? rel.referencingAttribute : parent.descriptor.header.primaryIdField;
    const onTarget = rel.kind === 'many-to-one' ? target.header.primaryIdField : rel.referencingAttribute;
    const record: SourceRecord = { scope, alias, descriptor: target, optional: kind === 'left' || parent.optional, join: { kind, parent, onSource, onTarget } };
    scope.sources.push(record);
    const token = Object.freeze({ kind: 'sql-source' });
    sources.set(token, record);
    return token;
  };

  return Object.freeze({
    from: (entity: unknown, options: unknown): object => {
      live();
      if (scope.sources.length > 0) fail('SQL_ROOT_DUPLICATE', 'A query has one root; use a join for more.', ['entity']);
      const name = typeof entity === 'object' && entity !== null ? (entity as { readonly header?: { readonly logicalName?: unknown } }).header?.logicalName : undefined;
      if (typeof name !== 'string' || !Object.hasOwn(scope.registry, name) || scope.registry[name] !== entity) return fail('SQL_ENTITY_UNKNOWN', 'The root entity is not a registered descriptor.', ['entity']);
      const record: SourceRecord = { scope, alias: aliasOf(options, ['options']), descriptor: asDescriptor(entity), optional: false };
      scope.sources.push(record);
      const token = Object.freeze({ kind: 'sql-source' });
      sources.set(token, record);
      return token;
    },
    innerJoin: join('inner'),
    leftJoin: join('left'),
    column: (sourceToken: unknown, field: unknown): object => {
      const source = ownedSource(scope, sourceToken, ['source']);
      let record: ColumnRecord;
      if (typeof field === 'string' && !Object.hasOwn(source.descriptor.fields, field) && field === source.descriptor.header.primaryIdField) {
        // The primary id as a bare name (an artifact without the generated primary-key field). It is non-null unless the source is left-joined.
        record = { source, name: field, field: undefined, kind: 'guid', nonNull: !source.optional };
      } else {
        const resolved = resolveField(source.descriptor, field, 'read', ['field'], FEATURE);
        if (!SQL_KINDS.has(resolved.kind) || !SAFE_IDENTIFIER.test(resolved.logicalName)) return fail('SQL_COLUMN_UNSUPPORTED', 'The field kind is not supported in SQL.', [resolved.logicalName]);
        record = { source, name: resolved.logicalName, field: resolved, kind: resolved.kind, nonNull: resolved.logicalName === source.descriptor.header.primaryIdField && !source.optional };
      }
      const token = Object.freeze({ kind: 'sql-column' });
      columns.set(token, record);
      return token;
    },
    count: (column?: unknown) => aggregate('count', column),
    sum: (column: unknown) => aggregate('sum', column),
    average: (column: unknown) => aggregate('avg', column),
    min: (column: unknown) => aggregate('min', column),
    max: (column: unknown) => aggregate('max', column),
    eq: compare('=', false), ne: compare('<>', false), gt: compare('>', true), ge: compare('>=', true), lt: compare('<', true), le: compare('<=', true),
    like: (column: unknown, pattern: unknown): object => {
      const record = ownedColumn(scope, column, ['column']);
      if (record.kind !== 'string' && record.kind !== 'memo') fail('SQL_OPERATOR_INVALID', 'like needs a text column.', [record.name]);
      return predicate({ op: 'like', column: record, literal: sqlLiteral(record, pattern, [record.name]) }, 1);
    },
    in: (column: unknown, values: unknown): object => membership(false, column, values),
    notIn: (column: unknown, values: unknown): object => membership(true, column, values),
    between: (column: unknown, low: unknown, high: unknown): object => {
      const record = ownedColumn(scope, column, ['column']);
      if (!ORDERED.has(record.kind) || record.kind === 'string') fail('SQL_OPERATOR_INVALID', 'between needs an ordered non-text column.', [record.name]);
      return predicate({ op: 'between', column: record, low: sqlLiteral(record, low, [record.name]), high: sqlLiteral(record, high, [record.name]) }, 1);
    },
    isNull: (column: unknown): object => predicate({ op: 'null', negate: false, column: ownedColumn(scope, column, ['column']) }, 1),
    isNotNull: (column: unknown): object => predicate({ op: 'null', negate: true, column: ownedColumn(scope, column, ['column']) }, 1),
    and: (...items: unknown[]): object => composeNodes('and', items),
    or: (...items: unknown[]): object => composeNodes('or', items),
    not: (item: unknown): object => { const entry = taken(item, ['predicate']); return predicate({ op: 'not', item: entry.node }, entry.nodes + 1); },
    where: (item: unknown): object => { const entry = taken(item, ['predicate']); return next({ where: { node: entry.node, nodes: entry.nodes } }); },
    select: (selection: unknown): object => next({ select: planSelection(scope, selection) }),
    groupBy: (...items: unknown[]): object => next({ groupBy: items.map((item, index) => ownedColumn(scope, item, ['groupBy', String(index)])) }),
    distinct: (): object => next({ distinct: true }),
    orderBy: (alias: unknown, options?: unknown): object => {
      if (typeof alias !== 'string') return fail('SQL_ORDER_INVALID', 'orderBy takes a selected alias.', ['orderBy']);
      const direction = options === undefined ? 'asc' : typeof options === 'object' && options !== null ? (options as { readonly direction?: unknown }).direction ?? 'asc' : null;
      if (direction !== 'asc' && direction !== 'desc') return fail('SQL_ORDER_INVALID', 'direction must be asc or desc.', ['orderBy']);
      return next({ order: [...clauses.order, { alias, direction }] });
    },
    [PLAN_KEY]: clauses,
  });
}

function planSelection(scope: Scope, selection: unknown): readonly SelectedExpression[] {
  if (typeof selection !== 'object' || selection === null || Array.isArray(selection)) return fail('SQL_SELECT_INVALID', 'select takes an object of alias: expression.', ['select']);
  const keys = Object.keys(selection);
  if (keys.length === 0 || keys.length > MAX_SELECT) return fail('SQL_SELECT_INVALID', 'select needs one to a bounded number of expressions.', ['select']);
  const seen = new Set<string>();
  return keys.map((alias): SelectedExpression => {
    const path = ['select', alias];
    if (!ALIAS.test(alias) || RESERVED.has(alias.toLowerCase())) return fail('SQL_ALIAS_INVALID', 'A result alias must be a safe identifier, not a keyword.', path);
    if (seen.has(alias.toLowerCase())) return fail('SQL_ALIAS_DUPLICATE', 'A result alias is used twice.', path);
    seen.add(alias.toLowerCase());
    const expression = (selection as Record<string, unknown>)[alias];
    if (typeof expression !== 'object' || expression === null) return fail('SQL_SELECT_INVALID', 'Each selection must be a column or aggregate.', path);
    const column = columns.get(expression);
    if (column) { ownedColumn(scope, expression, path); return { alias, kind: 'column', column }; }
    const aggregate = aggregates.get(expression);
    // An aggregate is bound to the query that created it, exactly like a column: reusing it elsewhere would render another query's alias.
    if (aggregate) return aggregate.scope === scope ? { alias, kind: 'aggregate', aggregate } : fail('SQL_SOURCE_FOREIGN', 'The aggregate belongs to another query.', path);
    return fail('SQL_SELECT_INVALID', 'Each selection must be a column or aggregate.', path);
  });
}

/* ---------- finalize and serialize ---------- */
function columnText(column: ColumnRecord): string { return `${column.source.alias}.${column.name}`; }
function sameColumn(a: ColumnRecord, b: ColumnRecord): boolean { return a.source === b.source && a.name === b.name; }

function renderPredicate(node: PredicateNode, top: boolean): string {
  switch (node.op) {
    case 'cmp': return `${columnText(node.column)} ${node.symbol} ${node.literal}`;
    case 'like': return `${columnText(node.column)} LIKE ${node.literal}`;
    case 'in': return `${columnText(node.column)} ${node.negate ? 'NOT IN' : 'IN'} (${node.literals.join(', ')})`;
    case 'between': return `${columnText(node.column)} BETWEEN ${node.low} AND ${node.high}`;
    case 'null': return `${columnText(node.column)} IS ${node.negate ? 'NOT NULL' : 'NULL'}`;
    case 'not': return `NOT (${renderPredicate(node.item, true)})`;
    case 'and': case 'or': {
      if (node.items.length === 1) return renderPredicate(node.items[0] as PredicateNode, top);
      const text = node.items.map((item) => renderPredicate(item, false)).join(node.op === 'and' ? ' AND ' : ' OR ');
      return top ? text : `(${text})`;
    }
  }
}

/** Seals the callback scope and validates the finished plan before any request exists. */
export function finalizeSqlPlan(builder: unknown, scope: Scope): SqlPlan {
  scope.sealed = true;
  const clauses = typeof builder === 'object' && builder !== null ? (builder as Record<symbol, unknown>)[PLAN_KEY] as Clauses | undefined : undefined;
  if (!clauses || clauses.scope !== scope) return fail('SQL_BUILDER_INVALID', 'The callback must return its builder.');
  const root = scope.sources[0];
  if (!root) return fail('SQL_ROOT_MISSING', 'A query needs from(entity, { as }).');
  const select = clauses.select;
  if (!select) return fail('SQL_SELECT_MISSING', 'A query needs select({ ... }).');
  if (select.some((item) => item.kind === 'aggregate') || clauses.groupBy.length > 0) {
    for (const item of select) {
      if (item.kind === 'column' && !clauses.groupBy.some((column) => sameColumn(column, item.column))) return fail('SQL_GROUP_BY_REQUIRED', 'Every plain selected column must be in groupBy.', ['select', item.alias]);
    }
  }
  for (const order of clauses.order) {
    const item = select.find((candidate) => candidate.alias === order.alias);
    if (!item) return fail('SQL_ORDER_INVALID', 'orderBy must name a selected alias.', ['orderBy', order.alias]);
    if (item.kind !== 'column') return fail('SQL_ORDER_INVALID', 'Ordering by an aggregate is not supported.', ['orderBy', order.alias]);
  }
  const parts: string[] = [];
  parts.push(`SELECT ${clauses.distinct ? 'DISTINCT ' : ''}${select.map((item) => {
    if (item.kind === 'column') return `${columnText(item.column)} AS ${item.alias}`;
    const { fn, column } = item.aggregate;
    return `${fn === 'count' ? 'COUNT(*)' : `${fn.toUpperCase()}(${columnText(column as ColumnRecord)})`} AS ${item.alias}`;
  }).join(', ')}`);
  parts.push(`FROM ${root.descriptor.header.logicalName} AS ${root.alias}`);
  for (const source of scope.sources.slice(1)) {
    const join = source.join as JoinRecord;
    parts.push(`${join.kind === 'inner' ? 'INNER' : 'LEFT'} JOIN ${source.descriptor.header.logicalName} AS ${source.alias} ON ${join.parent.alias}.${join.onSource} = ${source.alias}.${join.onTarget}`);
  }
  if (clauses.where) parts.push(`WHERE ${renderPredicate(clauses.where.node, true)}`);
  if (clauses.groupBy.length > 0) parts.push(`GROUP BY ${clauses.groupBy.map(columnText).join(', ')}`);
  if (clauses.order.length > 0) {
    parts.push(`ORDER BY ${clauses.order.map((order) => `${columnText((select.find((item) => item.alias === order.alias) as { readonly column: ColumnRecord }).column)} ${order.direction.toUpperCase()}`).join(', ')}`);
  }
  const text = parts.join(' ');
  if (text.length > MAX_SQL_CHARS) return fail('SQL_TOO_LARGE', 'The SQL text is too large.');
  return { text, select };
}
