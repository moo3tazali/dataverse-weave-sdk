/**
 * Runs a table read: plan, request and mapping. It is apart from `entity.ts` because lazily loaded engines (relationships, bulk) run plans too, and an engine must not import the module that loads it.
 */
import { DataverseError, isDataverseError, type CountResult } from '../base.js';
import type { ReadContext, ReadResponse } from '../internal/read-context.js';
import { resolveAddress } from '../write/alternate-key.js';
import { engineExports } from '../internal/lazy.js';
import { failures } from '../internal/request.js';
import { compileQuery, preferHeader, type CompiledQuery } from './compile.js';
import { type DescriptorView, type Registry } from './descriptor.js';
import { queryError } from './errors.js';
import { sharedOptions, validateExecutionOptions } from './execution.js';
import { mapRow } from './mapping.js';
import { buildPage, fetchPage, rowContext, rowsMapper, WEB_API_ROOT, type PageSpec } from './paging.js';
import { planOfDefinition, QueryBuilderImpl, type QueryPlan } from './plan.js';
import type { ExecutionOptions, Page } from './types.js';

/** Dataverse reports a missing record, addressed by its GUID, with this OData error code. */
const NOT_FOUND_CODE = '0x80040217';
/** Dataverse reports an alternate-key read that matches no row with this code (RecordNotFoundByEntityKey). Only a keyed read means absence by it. */
const KEY_NOT_FOUND_CODE = '0x80060891';

export function planFrom(descriptor: DescriptorView, registry: Registry, input: unknown): QueryPlan {
  const defined = planOfDefinition(input);
  if (defined) {
    if (defined.entity !== descriptor) throw queryError('DEFINITION_ENTITY_MISMATCH', 'The query definition belongs to a different entity.');
    return defined;
  }
  if (typeof input !== 'function') throw queryError('QUERY_BUILDER_INVALID', 'A query callback or definition is required.');
  const returned = (input as (builder: unknown) => unknown)(QueryBuilderImpl.root(descriptor, registry));
  if (!(returned instanceof QueryBuilderImpl)) throw queryError('QUERY_BUILDER_INVALID', 'The query callback must return its builder.');
  return returned.build();
}

function pageSpec(compiled: CompiledQuery, plan: QueryPlan, formatted: boolean, resource: string): PageSpec {
  const prefer = preferHeader(compiled.annotations, compiled.pageSize);
  return {
    resourcePath: `${WEB_API_ROOT}${resource}`,
    headers: prefer === undefined ? {} : { Prefer: prefer },
    feature: 'odata',
    countRequested: plan.count,
    formatted,
    mapRows: rowsMapper(compiled.codec),
    codec: compiled.codec,
    run: runPlan,
  };
}

/** `resource` defaults to the entity set; a related collection passes `parent(id)/navigation`, which is then the only resource its continuations may target. */
export async function runPlan(context: ReadContext, plan: QueryPlan, execution: unknown, resource?: string): Promise<Page<unknown>> {
  const options = validateExecutionOptions(execution);
  const formatted = options.formatted ?? context.formatted;
  const compiled = compileQuery(plan, formatted);
  const path = resource ?? compiled.entitySet;
  const url = context.webApiUrl(path, compiled.query);
  return fetchPage(context, pageSpec(compiled, plan, formatted, path), url, sharedOptions(options));
}

export async function query(context: ReadContext, descriptor: DescriptorView, registry: Registry, input: unknown, execution: unknown): Promise<Page<unknown>> {
  return runPlan(context, planFrom(descriptor, registry, input), execution);
}

export async function list(context: ReadContext, descriptor: DescriptorView, registry: Registry, options: unknown): Promise<Page<unknown>> {
  const validated = validateExecutionOptions(options, ['select']) as ExecutionOptions & { readonly select?: unknown };
  const { select, ...execution } = validated;
  if (select !== undefined && !Array.isArray(select)) throw queryError('QUERY_BUILDER_INVALID', 'select must be an array of fields.', ['select']);
  const base = QueryBuilderImpl.root(descriptor, registry);
  const builder = select === undefined ? base : base.select(...(select as unknown[]));
  return runPlan(context, builder.build(), execution);
}

export async function count(context: ReadContext, descriptor: DescriptorView, registry: Registry, where: unknown, execution: unknown): Promise<CountResult> {
  if (where !== undefined && typeof where !== 'function') throw queryError('FILTER_BUILDER_INVALID', 'count accepts an optional filter callback.', ['where']);
  let builder = QueryBuilderImpl.root(descriptor, registry).select().top(1).includeCount();
  if (where) builder = builder.where(where);
  const page = await runPlan(context, builder.build(), execution);
  return page.count ?? { certainty: 'unknown', reason: 'not-provided' };
}

export async function aggregate(context: ReadContext, descriptor: DescriptorView, build: unknown, execution: unknown): Promise<Page<unknown>> {
  if (typeof build !== 'function') throw queryError('AGGREGATE_BUILDER_INVALID', 'An aggregate callback is required.', ['aggregate']);
  // The aggregate grammar is its own chunk: applications that never aggregate do not pay for it (bundle budget, planning/16).
  const { AggregateBuilderImpl, compileAggregate, mapAggregateRow } = engineExports(await import('./aggregate.js'));
  const returned = (build as (builder: unknown) => unknown)(AggregateBuilderImpl.create(descriptor));
  if (!(returned instanceof AggregateBuilderImpl)) throw queryError('AGGREGATE_BUILDER_INVALID', 'The aggregate callback must return its builder.', ['aggregate']);
  const plan = returned.build();
  const options = validateExecutionOptions(execution);
  const compiled = compileAggregate(plan);
  const url = context.webApiUrl(compiled.entitySet, compiled.query);
  const spec: PageSpec = {
    resourcePath: `${WEB_API_ROOT}${compiled.entitySet}`,
    headers: {},
    feature: 'odata',
    countRequested: false,
    formatted: false,
    mapRows: (rows, ctx) => rows.map((row, index) => mapAggregateRow(plan, row, ctx, index)),
  };
  return fetchPage(context, spec, url, sharedOptions(options));
}

function validateEtag(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 || value === '*' || value === 'null' || /[\u0000-\u001f\u007f]/.test(value)) throw queryError('ETAG_INVALID', 'ifNoneMatch requires a server-provided ETag.', ['ifNoneMatch']);
  return value;
}

export async function get(context: ReadContext, descriptor: DescriptorView, registry: Registry, address: unknown, second: unknown, third: unknown): Promise<unknown> {
  const resolved = resolveAddress(descriptor, address);
  return getAt(context, descriptor, registry, resolved.segment, second, third, false, resolved.kind === 'key');
}

/**
 * One record at `segment`. `related` marks a single-valued navigation: no conditional read, an empty (204) answer is `null`, and a 404 stays an error (it names a missing parent, not an empty navigation).
 * `keyed` marks an alternate-key address: only there does 0x80060891 mean an absent record; a GUID read reports absence with 0x80040217 alone. The one other caller, a navigation, is `related` and never keyed.
 */
export async function getAt(context: ReadContext, descriptor: DescriptorView, registry: Registry, segment: string, second: unknown, third: unknown, related: boolean, keyed = false): Promise<unknown> {
  const build = typeof second === 'function' ? second : undefined;
  const rawOptions = build ? third : second;
  const options = validateExecutionOptions(rawOptions, related ? [] : ['ifNoneMatch']) as ExecutionOptions & { readonly ifNoneMatch?: unknown };
  const etag = options.ifNoneMatch === undefined ? undefined : validateEtag(options.ifNoneMatch);
  let builder = QueryBuilderImpl.root(descriptor, registry, 'record');
  if (build) {
    const returned = (build as (value: unknown) => unknown)(builder);
    if (!(returned instanceof QueryBuilderImpl)) throw queryError('QUERY_BUILDER_INVALID', 'The query callback must return its builder.');
    builder = returned;
  }
  const plan = builder.build();
  const formatted = options.formatted ?? context.formatted;
  const compiled = compileQuery(plan, formatted, 'record');
  if (etag !== undefined && (formatted || plan.expand.length > 0 || compiled.annotations.lookups)) {
    throw queryError('CONDITIONAL_READ_CONFLICT', 'A conditional read requires formatted: false, no expansions and no lookup annotations.', ['ifNoneMatch']);
  }
  const url = context.webApiUrl(segment, compiled.query);
  const prefer = preferHeader(compiled.annotations, undefined);
  const headers: Record<string, string> = { 'If-None-Match': etag ?? 'null', ...(prefer === undefined ? {} : { Prefer: prefer }) };
  let response: ReadResponse;
  try {
    response = await context.execute({ profile: 'web-api', method: 'GET', url, headers, options: sharedOptions(options), passStatuses: etag === undefined ? [] : [304], feature: 'odata' });
  } catch (error) {
    const absent = !related && await failures().then((module) => module.isMissingRecord(error, keyed), () => false);
    if (absent) return etag === undefined ? null : Object.freeze({ kind: 'not-found' as const });
    throw error;
  }
  if (related && response.status === 204) return null;
  if (response.status === 304) {
    const header = response.headers.etag;
    return Object.freeze({ kind: 'not-modified' as const, ...(typeof header === 'string' && header.length > 0 ? { etag: header } : {}) });
  }
  if (response.body === undefined) throw new DataverseError('The response has no entity body.', { kind: 'mapping', feature: 'odata', code: 'RESPONSE_SHAPE_INVALID', outcome: 'succeeded', status: response.status });
  const spec: PageSpec = { resourcePath: '', headers: prefer === undefined ? {} : { Prefer: prefer }, feature: 'odata', countRequested: false, formatted, mapRows: rowsMapper(compiled.codec), codec: compiled.codec, run: runPlan };
  const row = mapRow(compiled.codec, response.body, rowContext(context, spec, response));
  return etag === undefined ? row : Object.freeze({ kind: 'found' as const, row });
}

export { buildPage };
