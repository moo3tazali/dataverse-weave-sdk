import { queryError } from './errors.js';
import { countConditions, MAX_CONDITIONS, serializeNode } from './filter.js';
import { lookupWireName } from './literal.js';
import { ANNOTATION } from './mapping.js';
import type { ChildPlan, ExpandPlan, QueryPlan } from './plan.js';
import type { DescriptorView, FieldView } from './descriptor.js';

/** `display` is the wire name of the field's formatted value, built once here because mapping reads it for every cell. */
export interface SelectedField { readonly key: string; readonly wire: string; readonly display: string; readonly field: FieldView }
export interface RowCodec {
  readonly entity: DescriptorView;
  readonly selected: readonly SelectedField[];
  readonly expansions: readonly ExpansionCodec[];
}
/** `plan` is the child query the expansion was built from: `readAll` re-runs it as a standalone query of the related collection. */
export interface ExpansionCodec { readonly as: string; readonly navigation: string; readonly collection: boolean; readonly codec: RowCodec; readonly plan: ChildPlan }

export interface Annotations { readonly formatted: boolean; readonly lookups: boolean; readonly count: boolean }
export interface CompiledQuery {
  readonly entitySet: string;
  readonly query: string;
  readonly annotations: Annotations;
  readonly pageSize?: number;
  readonly codec: RowCodec;
}

export function wireNameOf(field: FieldView): string { return field.kind === 'lookup' ? lookupWireName(field.logicalName) : field.logicalName; }

function selectedFields(plan: ChildPlan): SelectedField[] {
  return plan.select.keys.map((key) => {
    const field = plan.entity.fields[key] as FieldView;
    const wire = wireNameOf(field);
    return { key, wire, display: wire + ANNOTATION.formatted, field };
  });
}

export function buildCodec(plan: ChildPlan): RowCodec {
  return {
    entity: plan.entity,
    selected: selectedFields(plan),
    expansions: plan.expand.map((item) => ({ as: item.as, navigation: item.navigation, collection: item.relationship.kind !== 'many-to-one', codec: buildCodec(item.plan), plan: item.plan })),
  };
}

function selectText(plan: ChildPlan): string {
  const names = [plan.entity.header.primaryIdField, ...selectedFields(plan).map((item) => item.wire)];
  return [...new Set(names)].join(',');
}

function orderText(plan: ChildPlan, tiebreaker: boolean): string {
  const id = plan.entity.header.primaryIdField;
  const terms = plan.orderBy.map((term) => `${'alias' in term ? term.alias : wireNameOf(plan.entity.fields[term.field] as FieldView)}${term.desc ? ' desc' : ' asc'}`);
  if (tiebreaker && !terms.some((term) => term.startsWith(`${id} `))) terms.push(`${id} asc`);
  return terms.join(',');
}

function expandText(item: ExpandPlan): string {
  const options = childOptions(item.plan);
  return options.length === 0 ? item.navigation : `${item.navigation}(${options.join(';')})`;
}

function childOptions(plan: ChildPlan): string[] {
  const options = [`$select=${selectText(plan)}`];
  if (plan.filter) options.push(`$filter=${serializeNode(plan.filter)}`);
  const order = orderText(plan, false);
  if (order) options.push(`$orderby=${order}`);
  if (plan.expand.length > 0) options.push(`$expand=${plan.expand.map(expandText).join(',')}`);
  return options;
}

function usesLookups(plan: ChildPlan): boolean {
  return plan.select.keys.some((key) => plan.entity.fields[key]?.kind === 'lookup') || plan.expand.some((item) => usesLookups(item.plan));
}

/** Percent-encode one query value; characters that are legal in a query component and that Dataverse expects readable stay literal. */
export function encodeQueryValue(value: string): string {
  return encodeURIComponent(value).replace(/%24/g, '$').replace(/%2C/gi, ',').replace(/%3A/gi, ':').replace(/%3B/gi, ';').replace(/%2F/gi, '/').replace(/%40/g, '@').replace(/%3D/g, '=');
}

export function joinQuery(pairs: readonly (readonly [string, string])[]): string {
  return pairs.map(([key, value]) => `${key}=${encodeQueryValue(value)}`).join('&');
}

/** Conditions of the whole submitted query: its filter plus every expansion's filter, at any depth. */
const conditionsOf = (plan: ChildPlan): number => (plan.filter ? countConditions(plan.filter) : 0) + plan.expand.reduce((sum, item) => sum + conditionsOf(item.plan), 0);

export function compileQuery(plan: QueryPlan, formatted: boolean, mode: 'collection' | 'record' = 'collection'): CompiledQuery {
  if (conditionsOf(plan) > MAX_CONDITIONS) throw queryError('FILTER_TOO_MANY_CONDITIONS', 'The query has more than 500 conditions.');
  if (plan.top !== undefined && plan.pageSize !== undefined) throw queryError('QUERY_TOP_PAGESIZE_CONFLICT', 'top and pageSize are mutually exclusive.');
  const pairs: [string, string][] = [['$select', selectText(plan)]];
  if (plan.filter) pairs.push(['$filter', serializeNode(plan.filter)]);
  const order = mode === 'record' ? '' : orderText(plan, true);
  if (order) pairs.push(['$orderby', order]);
  if (plan.expand.length > 0) pairs.push(['$expand', plan.expand.map(expandText).join(',')]);
  if (plan.top !== undefined) pairs.push(['$top', String(plan.top)]);
  if (plan.count) pairs.push(['$count', 'true']);
  for (const [name, text] of [...plan.aliases].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) pairs.push([name, text]);
  return {
    entitySet: plan.entity.header.entitySetName,
    query: joinQuery(pairs),
    annotations: { formatted, lookups: usesLookups(plan), count: plan.count },
    ...(plan.pageSize === undefined ? {} : { pageSize: plan.pageSize }),
    codec: buildCodec(plan),
  };
}

/** SDK-owned Prefer header: page size plus targeted annotations (never the wildcard). */
export function preferHeader(annotations: Annotations, pageSize: number | undefined): string | undefined {
  const parts: string[] = [];
  if (pageSize !== undefined) parts.push(`odata.maxpagesize=${pageSize}`);
  const names: string[] = [];
  if (annotations.formatted) names.push('OData.Community.Display.V1.FormattedValue');
  if (annotations.lookups) names.push('Microsoft.Dynamics.CRM.lookuplogicalname', 'Microsoft.Dynamics.CRM.associatednavigationproperty');
  if (annotations.count) names.push('Microsoft.Dynamics.CRM.totalrecordcount', 'Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded');
  if (names.length > 0) parts.push(`odata.include-annotations="${names.join(',')}"`);
  return parts.length === 0 ? undefined : parts.join(',');
}
