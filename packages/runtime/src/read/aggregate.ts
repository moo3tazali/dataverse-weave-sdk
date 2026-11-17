import { mappingError, queryError, RESERVED_KEYS, SAFE_IDENTIFIER } from './errors.js';
import { resolveField, resolveFieldKey, type DescriptorView, type FieldView } from './descriptor.js';
import { wireNameOf, joinQuery } from './compile.js';
import { decodeScalar, decodeSelected, isPlainRecord, type MapContext } from './mapping.js';

const GROUPABLE = new Set(['string', 'boolean', 'integer', 'bigint', 'guid', 'choice', 'lookup']);
const NUMERIC = new Set(['integer', 'double', 'bigint', 'decimal', 'money']);
const ORDERED = new Set(['string', 'integer', 'double', 'bigint', 'decimal', 'money', 'datetime']);
export const MAX_AGGREGATE_GROUPS = 16;
export const MAX_AGGREGATE_MEASURES = 32;

type Operation = 'sum' | 'average' | 'min' | 'max' | 'count';
export interface Measure { readonly op: Operation; readonly field?: FieldView; readonly alias: string }
/** A group key: `key` is the property name of the result row, `field` the generated field it reads. */
export interface GroupItem { readonly key: string; readonly field: FieldView }
export interface AggregatePlan { readonly entity: DescriptorView; readonly groups: readonly GroupItem[]; readonly measures: readonly Measure[] }

export class AggregateBuilderImpl {
  private constructor(private readonly descriptor: DescriptorView, private readonly groups: readonly GroupItem[], private readonly measures: readonly Measure[]) { Object.freeze(this); }
  static create(descriptor: DescriptorView): AggregateBuilderImpl { return new AggregateBuilderImpl(descriptor, [], []); }

  groupBy(selector: unknown): AggregateBuilderImpl {
    const { key, field } = resolveFieldKey(this.descriptor, selector, 'read', ['aggregate', 'groupBy']);
    if (!GROUPABLE.has(field.kind)) throw queryError('AGGREGATE_GROUP_UNSUPPORTED', 'This field category cannot be a group key (datetime grouping is not supported).', ['aggregate', 'groupBy', key]);
    if (this.groups.some((group) => group.key === key)) throw queryError('AGGREGATE_GROUP_DUPLICATE', 'A group key can be listed once.', ['aggregate', 'groupBy', key]);
    if (this.groups.length >= MAX_AGGREGATE_GROUPS) throw queryError('QUERY_TOO_COMPLEX', 'Too many group keys.', ['aggregate', 'groupBy']);
    return new AggregateBuilderImpl(this.descriptor, [...this.groups, { key, field }], this.measures);
  }

  private measure(op: Operation, selector: unknown, alias: unknown, kinds: ReadonlySet<string>): AggregateBuilderImpl {
    const { key, field } = resolveFieldKey(this.descriptor, selector, 'read', ['aggregate', op]);
    if (!kinds.has(field.kind)) throw queryError('AGGREGATE_FIELD_UNSUPPORTED', `${op} does not accept this field category.`, ['aggregate', op, key]);
    return this.add({ op, field, alias: aliasText(alias, op) });
  }
  sum(field: unknown, alias: unknown): AggregateBuilderImpl { return this.measure('sum', field, alias, NUMERIC); }
  average(field: unknown, alias: unknown): AggregateBuilderImpl { return this.measure('average', field, alias, NUMERIC); }
  min(field: unknown, alias: unknown): AggregateBuilderImpl { return this.measure('min', field, alias, ORDERED); }
  max(field: unknown, alias: unknown): AggregateBuilderImpl { return this.measure('max', field, alias, ORDERED); }
  count(first: unknown, second?: unknown): AggregateBuilderImpl {
    if (second === undefined) return this.add({ op: 'count', alias: aliasText(first, 'count') });
    if (resolveField(this.descriptor, first, 'read', ['aggregate', 'count']).logicalName !== this.descriptor.header.primaryIdField) throw queryError('AGGREGATE_COUNT_FIELD_INVALID', 'count(field, alias) accepts the non-null primary key field only.', ['aggregate', 'count']);
    return this.add({ op: 'count', alias: aliasText(second, 'count') });
  }

  private add(measure: Measure): AggregateBuilderImpl {
    if (this.measures.some((item) => item.alias === measure.alias)) throw queryError('AGGREGATE_ALIAS_DUPLICATE', 'Aggregate aliases must be unique.', ['aggregate', measure.alias]);
    if (this.measures.length >= MAX_AGGREGATE_MEASURES) throw queryError('QUERY_TOO_COMPLEX', 'Too many aggregate expressions.', ['aggregate']);
    return new AggregateBuilderImpl(this.descriptor, this.groups, [...this.measures, measure]);
  }

  build(): AggregatePlan {
    if (this.groups.length === 0 && this.measures.length === 0) throw queryError('AGGREGATE_EMPTY', 'An aggregation needs a group key or an aggregate expression.', ['aggregate']);
    for (const measure of this.measures) if (this.groups.some((group) => group.key === measure.alias)) throw queryError('AGGREGATE_ALIAS_CONFLICT', 'An aggregate alias collides with a group key.', ['aggregate', measure.alias]);
    return Object.freeze({ entity: this.descriptor, groups: this.groups, measures: this.measures });
  }
}

function aliasText(alias: unknown, op: string): string {
  if (typeof alias !== 'string' || !SAFE_IDENTIFIER.test(alias) || RESERVED_KEYS.has(alias) || alias.length > 128) throw queryError('AGGREGATE_ALIAS_INVALID', 'An aggregate alias must be a safe identifier.', ['aggregate', op]);
  return alias;
}

const WITH: Record<Exclude<Operation, 'count'>, string> = { sum: 'sum', average: 'average', min: 'min', max: 'max' };

export function compileAggregate(plan: AggregatePlan): { readonly entitySet: string; readonly query: string } {
  const parts = plan.measures.map((measure) => (measure.op === 'count' ? `$count as ${measure.alias}` : `${wireNameOf(measure.field as FieldView)} with ${WITH[measure.op]} as ${measure.alias}`));
  const aggregate = parts.length > 0 ? `aggregate(${parts.join(',')})` : '';
  const groups = plan.groups.map((group) => wireNameOf(group.field));
  const apply = groups.length === 0 ? aggregate : aggregate === '' ? `groupby((${groups.join(',')}))` : `groupby((${groups.join(',')}),${aggregate})`;
  return { entitySet: plan.entity.header.entitySetName, query: joinQuery([['$apply', apply]]) };
}

function measureField(measure: Measure): FieldView {
  const field = measure.field as FieldView;
  if (measure.op === 'average' && (field.kind === 'integer' || field.kind === 'bigint')) return { ...field, kind: 'decimal' };
  return field;
}

export function mapAggregateRow(plan: AggregatePlan, raw: unknown, ctx: MapContext, index: number): Record<string, unknown> {
  const path = [String(index)];
  if (!isPlainRecord(raw)) throw queryErrorMapping(ctx, path);
  const row: Record<string, unknown> = {};
  for (const group of plan.groups) {
    const item = { key: group.key, wire: wireNameOf(group.field), field: group.field };
    row[group.key] = Object.hasOwn(raw, item.wire) ? decodeSelected(item, raw, ctx, [...path, group.key]) : null;
  }
  for (const measure of plan.measures) {
    const value = raw[measure.alias];
    const where = [...path, measure.alias];
    if (measure.op === 'count') {
      const decoded = decodeScalar({ kind: 'integer', logicalName: measure.alias }, value, ctx, where);
      if (decoded === null) throw queryErrorMapping(ctx, where);
      row[measure.alias] = decoded;
    } else row[measure.alias] = value === undefined ? null : decodeScalar(measureField(measure), value, ctx, where);
  }
  return row;
}

function queryErrorMapping(ctx: MapContext, path: readonly string[]): Error { return mappingError('MAPPING_ROW_INVALID', 'The aggregate row is not valid.', ctx.status, path); }
