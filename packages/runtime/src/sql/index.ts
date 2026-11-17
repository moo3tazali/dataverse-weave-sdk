/**
 * Read-only SQL engine: the typed builder (`query`) and the bounded raw subset (`raw`). Both run against the root
 * entity-set endpoint with the statement in the `sql` query parameter; the runtime owns that parameter, continuation
 * links must carry it unchanged, and an oversized statement only surfaces `QUERY_URL_TOO_LONG` (no batch fallback).
 * Loaded lazily on first use.
 */
import type { ReadContext } from '../internal/read-context.js';
import type { DescriptorView, FieldView } from '../read/descriptor.js';
import { asDescriptor } from '../read/descriptor.js';
import { mappingError, queryError } from '../read/errors.js';
import { rejectLoneSurrogate } from '../read/query-text.js';
import { validateExecutionOptions } from '../read/execution.js';
import { decodeScalar, isPlainRecord, numberToken, toPlainData, type MapContext } from '../read/mapping.js';
import { fetchPage, relativeApiPath, WEB_API_ROOT, type PageSpec } from '../read/paging.js';
import type { ExecutionOptions, Page } from '../read/types.js';
import { createSqlBuilder, finalizeSqlPlan, type AggregateRecord, type ColumnRecord, type SelectedExpression } from './builder.js';
import { parseRawSql } from './parser.js';

const FEATURE = 'sql' as const;
const MAX_PAGE_SIZE = 5_000;

function fail(code: string, message: string, path: readonly string[] = []): never { throw queryError(code, message, path, FEATURE); }

/* ---------- options ---------- */
interface SqlExecution { readonly execution: ExecutionOptions; readonly pageSize: number | undefined; readonly rest: Readonly<Record<string, unknown>> }
function splitOptions(options: unknown, own: readonly string[]): SqlExecution {
  if (options === undefined) return { execution: {}, pageSize: undefined, rest: {} };
  if (typeof options !== 'object' || options === null || Array.isArray(options)) return fail('SQL_OPTIONS_INVALID', 'The options must be an object.', ['options']);
  const record = options as Record<string, unknown>;
  const shared: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== 'string') return fail('SQL_OPTIONS_INVALID', 'The options contain an unsupported key.', ['options']);
    if (key === 'pageSize' || own.includes(key)) rest[key] = record[key]; else shared[key] = record[key];
  }
  const execution = validateExecutionOptions(shared);
  if (execution.formatted === true) fail('SQL_OPTION_UNSUPPORTED', 'The SQL endpoint returns no formatted values.', ['options', 'formatted']);
  const pageSize = rest.pageSize;
  if (pageSize !== undefined && (typeof pageSize !== 'number' || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE)) {
    return fail('SQL_PAGE_SIZE_INVALID', `pageSize must be an integer between 1 and ${MAX_PAGE_SIZE}.`, ['options', 'pageSize']);
  }
  return { execution, pageSize: pageSize as number | undefined, rest };
}

/* ---------- decoding ---------- */
function fieldFor(column: ColumnRecord): FieldView {
  // A lookup column carries the referenced id: SQL returns the bare GUID, never the entity-set navigation shape.
  if (column.field && column.field.kind !== 'lookup') return column.field;
  return { kind: 'guid', logicalName: column.name } as FieldView;
}

function decodeColumn(column: ColumnRecord, value: unknown, ctx: MapContext, path: readonly string[]): unknown {
  return decodeScalar(fieldFor(column), value, ctx, path);
}

function decodeAggregate(aggregate: AggregateRecord, value: unknown, ctx: MapContext, path: readonly string[]): unknown {
  const bad = (): never => { throw mappingError('MAPPING_FIELD_TYPE', 'The aggregate value has an unexpected shape.', ctx.status, path, FEATURE); };
  if (aggregate.fn === 'count') {
    const token = numberToken(value);
    if (token === undefined || !/^\d+$/.test(token) || !Number.isSafeInteger(Number(token))) return bad();
    return Number(token);
  }
  if (value === null) return null;
  const column = aggregate.column as ColumnRecord;
  const kind = column.kind;
  if (aggregate.fn === 'min' || aggregate.fn === 'max') return decodeColumn(column, value, ctx, path);
  if (aggregate.fn === 'sum') {
    if (kind === 'decimal' || kind === 'money' || kind === 'bigint') return decodeScalar({ kind, logicalName: column.name } as FieldView, value, ctx, path);
  } else if (kind === 'decimal' || kind === 'money' || kind === 'integer' || kind === 'bigint') {
    return decodeScalar({ kind: 'decimal', logicalName: column.name } as FieldView, value, ctx, path);
  }
  // The sum of whole numbers is a whole number inside the safe range (planning/36 section 25: "range-checked"): a fraction, an exponent form or a value beyond 2^53 - 1 is rejected, never rounded.
  if (kind === 'integer') return decodeScalar({ kind: 'integer', logicalName: column.name } as FieldView, value, ctx, path);
  const token = numberToken(value);
  const parsed = token === undefined ? Number.NaN : Number(token);
  return Number.isFinite(parsed) ? parsed : bad();
}

function decodePlanRow(select: readonly SelectedExpression[], raw: unknown, ctx: MapContext, index: number): object {
  if (!isPlainRecord(raw)) throw mappingError('MAPPING_ROW_INVALID', 'Expected a result row object.', ctx.status, [String(index)], FEATURE);
  return Object.freeze(Object.fromEntries(select.map((item) => {
    const path = [String(index), item.alias];
    if (!Object.hasOwn(raw, item.alias)) throw mappingError('MAPPING_FIELD_MISSING', 'A selected value is missing from the response.', ctx.status, path, FEATURE);
    const value = raw[item.alias];
    return [item.alias, item.kind === 'column' ? decodeColumn(item.column, value, ctx, path) : decodeAggregate(item.aggregate, value, ctx, path)];
  })));
}

/* ---------- execution ---------- */
function registeredRoot(context: ReadContext, entity: unknown, path: readonly string[]): DescriptorView {
  const name = typeof entity === 'object' && entity !== null ? (entity as { readonly header?: { readonly logicalName?: unknown } }).header?.logicalName : undefined;
  if (typeof name !== 'string' || !Object.hasOwn(context.entities, name) || context.entities[name] !== entity) return fail('SQL_ENTITY_UNKNOWN', 'The entity is not a registered generated descriptor.', path);
  return asDescriptor(entity);
}

function run(context: ReadContext, root: DescriptorView, text: string, mapRows: PageSpec['mapRows'], options: SqlExecution): Promise<Page<unknown>> {
  rejectLoneSurrogate(text, FEATURE);
  const resourcePath = `${WEB_API_ROOT}${root.header.entitySetName}`;
  const headers = options.pageSize === undefined ? {} : { Prefer: `odata.maxpagesize=${options.pageSize}` };
  const spec: PageSpec = { resourcePath, headers, feature: FEATURE, countRequested: false, formatted: false, pinnedParams: { sql: text }, mapRows };
  return fetchPage(context, spec, context.webApiUrl(relativeApiPath(resourcePath), `sql=${encodeURIComponent(text)}`, FEATURE), options.execution);
}

export async function sqlQuery(context: ReadContext, build: unknown, options?: unknown): Promise<Page<unknown>> {
  if (typeof build !== 'function') return fail('SQL_BUILD_INVALID', 'query requires a builder callback.', ['build']);
  const settings = splitOptions(options, []);
  const { builder, scope } = createSqlBuilder(context.entities);
  const plan = finalizeSqlPlan((build as (query: object) => unknown)(builder), scope);
  const root = (scope.sources[0] as { readonly descriptor: DescriptorView }).descriptor;
  return run(context, root, plan.text, (rows, ctx) => rows.map((row, index) => decodePlanRow(plan.select, row, ctx, index)), settings);
}

export async function sqlRaw(context: ReadContext, text: unknown, options?: unknown): Promise<Page<unknown>> {
  if (typeof text !== 'string') return fail('SQL_RAW_INVALID', 'raw requires the SQL text.', ['text']);
  const settings = splitOptions(options, ['entity', 'decode']);
  const decode = settings.rest.decode;
  if (typeof decode !== 'function') return fail('SQL_DECODER_REQUIRED', 'A decoder is required for raw SQL.', ['options', 'decode']);
  if (settings.rest.entity === undefined) return fail('SQL_ENTITY_REQUIRED', 'raw requires the root entity option.', ['options', 'entity']);
  const root = registeredRoot(context, settings.rest.entity, ['options', 'entity']);
  const plan = parseRawSql(text, context.entities, root.header.logicalName);
  return run(context, root, plan.text, (rows, ctx) => rows.map((row, index) => {
    if (!isPlainRecord(row)) throw mappingError('MAPPING_ROW_INVALID', 'Expected a result row object.', ctx.status, [String(index)], FEATURE);
    try { return (decode as (input: unknown) => unknown)(toPlainData(row)); } catch {
      // The decoder's own message may carry row data, so only the position is reported.
      throw mappingError('SQL_DECODE_FAILED', 'The SQL decoder rejected a row.', ctx.status, [String(index)], FEATURE);
    }
  }), settings);
}
