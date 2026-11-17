/**
 * System and user view engine: list, get and execute existing definitions. The runtime owns the `savedQuery` /
 * `userQuery` parameter; no caller can append OData options to a saved query, and continuation links must keep the
 * same view parameter, origin and resource. Loaded lazily on first use.
 */
import { LosslessNumber } from 'lossless-json';
import type { ErrorFeature } from '../index.js';
import type { ReadContext } from '../internal/read-context.js';
import { asDescriptor, type DescriptorView } from '../read/descriptor.js';
import { joinQuery } from '../read/compile.js';
import { mappingError, queryError } from '../read/errors.js';
import { validateExecutionOptions } from '../read/execution.js';
import { odataString } from '../read/literal.js';
import { isPlainRecord, toPlainData, type MapContext } from '../read/mapping.js';
import { buildPage, fetchPage, relativeApiPath, WEB_API_ROOT, type PageSpec } from '../read/paging.js';
import type { ExecutionOptions, Page } from '../read/types.js';

const FEATURE: ErrorFeature = 'view';
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const NOT_FOUND_CODE = '0x80040217';
const MAX_XML_CHARS = 262_144;
const PAGE_HEADERS = Object.freeze({ Prefer: 'odata.maxpagesize=5000' });

type Kind = 'system' | 'user';
interface KindSpec {
  readonly kind: Kind;
  readonly entitySet: 'savedqueries' | 'userqueries';
  readonly idField: 'savedqueryid' | 'userqueryid';
  readonly parameter: 'savedQuery' | 'userQuery';
  readonly select: string;
}
const SYSTEM: KindSpec = { kind: 'system', entitySet: 'savedqueries', idField: 'savedqueryid', parameter: 'savedQuery', select: 'savedqueryid,name,returnedtypecode,querytype,isdefault,description,statecode' };
const USER: KindSpec = { kind: 'user', entitySet: 'userqueries', idField: 'userqueryid', parameter: 'userQuery', select: 'userqueryid,name,returnedtypecode,querytype,description,statecode' };

function fail(code: string, message: string, path: readonly string[] = []): never { throw queryError(code, message, path, FEATURE); }
function guidOf(value: unknown, path: readonly string[]): string {
  if (typeof value !== 'string' || !GUID.test(value)) return fail('VIEW_ID_INVALID', 'A view id must be a GUID.', path);
  return value.toLowerCase();
}

/* ---------- definitions ---------- */
function definitionOf(spec: KindSpec, raw: unknown, ctx: MapContext, path: readonly string[], withXml: boolean): object {
  const invalid = (code: string, message: string): never => { throw mappingError(code, message, ctx.status, path, FEATURE); };
  if (!isPlainRecord(raw)) return invalid('VIEW_DEFINITION_INVALID', 'A view definition is not an object.');
  const id = raw[spec.idField];
  const name = raw.name;
  const entity = raw.returnedtypecode;
  // Integer codes are exact: a fraction, an unsafe integer or a value the double would round is refused, never converted.
  const queryType = raw.querytype instanceof LosslessNumber ? safeIntegerOfToken(raw.querytype.toString()) : undefined;
  const state = raw.statecode instanceof LosslessNumber ? safeIntegerOfToken(raw.statecode.toString()) : undefined;
  if (typeof id !== 'string' || !GUID.test(id) || typeof name !== 'string' || typeof entity !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entity) || queryType === undefined || !Number.isSafeInteger(queryType) || state === undefined) {
    return invalid('VIEW_DEFINITION_INVALID', 'A view definition is missing required properties.');
  }
  const text = (value: unknown, limit: number, label: string): string | undefined => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string' || value.length > limit) return invalid('VIEW_DEFINITION_INVALID', `The view ${label} is not bounded text.`);
    return value;
  };
  const description = text(raw.description, 4_000, 'description');
  const fetchXml = withXml ? text(raw.fetchxml, MAX_XML_CHARS, 'fetch definition') : undefined;
  const layoutXml = withXml ? text(raw.layoutxml, MAX_XML_CHARS, 'layout definition') : undefined;
  const isDefault = spec.kind === 'system' && typeof raw.isdefault === 'boolean' ? raw.isdefault : undefined;
  return Object.freeze({
    kind: spec.kind, id: id.toLowerCase(), name: name.slice(0, 500), entity, queryType, active: state === 0,
    ...(isDefault === undefined ? {} : { isDefault }),
    ...(description === undefined ? {} : { description }),
    ...(fetchXml === undefined ? {} : { fetchXml }),
    ...(layoutXml === undefined ? {} : { layoutXml }),
  });
}

function definitionSpec(context: ReadContext, spec: KindSpec, entity: DescriptorView | undefined): { readonly path: string; readonly query: string } {
  void context;
  const pairs: [string, string][] = [['$select', spec.select]];
  if (entity) pairs.push(['$filter', `returnedtypecode eq ${odataString(entity.header.logicalName)}`]);
  pairs.push(['$orderby', `name asc,${spec.idField} asc`]);
  return { path: `${WEB_API_ROOT}${spec.entitySet}`, query: joinQuery(pairs) };
}

function registeredEntity(context: ReadContext, target: unknown, path: readonly string[]): DescriptorView {
  const name = typeof target === 'object' && target !== null ? (target as { readonly header?: { readonly logicalName?: unknown } }).header?.logicalName : undefined;
  if (typeof name !== 'string' || !Object.hasOwn(context.entities, name) || context.entities[name] !== target) return fail('VIEW_ENTITY_UNKNOWN', 'The entity is not a registered generated descriptor.', path);
  return asDescriptor(target);
}

async function list(context: ReadContext, spec: KindSpec, options: unknown, entityRequired: boolean): Promise<Page<unknown>> {
  const record = (typeof options === 'object' && options !== null ? options : {}) as Record<string, unknown>;
  if (options === undefined && entityRequired) fail('VIEW_ENTITY_REQUIRED', 'list requires the entity.', ['entity']);
  const { entity, ...execution } = record;
  const validated = validateExecutionOptions(options === undefined ? undefined : execution);
  if (entityRequired && entity === undefined) fail('VIEW_ENTITY_REQUIRED', 'list requires the entity.', ['entity']);
  const descriptor = entity === undefined ? undefined : registeredEntity(context, entity, ['entity']);
  const where = definitionSpec(context, spec, descriptor);
  const pageSpec: PageSpec = {
    resourcePath: where.path, headers: PAGE_HEADERS, feature: FEATURE, countRequested: false, formatted: false,
    mapRows: (rows, ctx) => rows.map((row, index) => definitionOf(spec, row, ctx, [String(index)], false)),
  };
  return fetchPage(context, pageSpec, context.webApiUrl(relativeApiPath(where.path), where.query, FEATURE), validated);
}

async function getDefinition(context: ReadContext, spec: KindSpec, id: unknown, execution: unknown): Promise<object | null> {
  const guid = guidOf(id, ['id']);
  const validated = validateExecutionOptions(execution);
  const path = `${WEB_API_ROOT}${spec.entitySet}(${guid})`;
  const response = await context.execute({
    profile: 'web-api', method: 'GET', url: context.webApiUrl(relativeApiPath(path), `$select=${spec.select},fetchxml,layoutxml`, FEATURE),
    options: validated, passStatuses: [404], feature: FEATURE,
  });
  if (response.status === 404) {
    const code = isPlainRecord(response.body) && isPlainRecord(response.body.error) ? response.body.error.code : undefined;
    if (code === NOT_FOUND_CODE) return null;
    throw mappingError('VIEW_NOT_FOUND_UNCONFIRMED', 'The service returned 404 without the record-not-found code.', 404, undefined, FEATURE);
  }
  return definitionOf(spec, response.body, { status: response.status, feature: FEATURE, ...(response.requestId === undefined ? {} : { requestId: response.requestId }) }, [], true);
}

/* ---------- execution ---------- */
async function execute(context: ReadContext, spec: KindSpec, target: unknown, options: unknown): Promise<Page<unknown>> {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) fail('VIEW_OPTIONS_INVALID', 'execute requires options with a decode function.', ['options']);
  const { decode, entity, ...execution } = options as Record<string, unknown>;
  if (typeof decode !== 'function') fail('VIEW_DECODER_REQUIRED', 'A decoder is required: a view projection is runtime data.', ['decode']);
  const validated = validateExecutionOptions(execution);
  let id: string;
  let known: unknown;
  if (typeof target === 'string') id = guidOf(target, ['view']);
  else if (typeof target === 'object' && target !== null && (target as { readonly kind?: unknown }).kind === spec.kind) {
    id = guidOf((target as { readonly id?: unknown }).id, ['view', 'id']);
    known = (target as { readonly entity?: unknown }).entity;
  } else return fail('VIEW_TARGET_INVALID', `A ${spec.kind} view id or definition is required.`, ['view']);
  let descriptor: DescriptorView | undefined = entity === undefined ? undefined : registeredEntity(context, entity, ['entity']);
  if (!descriptor) {
    let name = typeof known === 'string' ? known : undefined;
    if (name === undefined) {
      const definition = await getDefinition(context, spec, id, validated);
      if (definition === null) throw queryError('VIEW_NOT_FOUND', 'The view does not exist.', ['view'], FEATURE);
      name = (definition as { readonly entity: string }).entity;
    }
    if (!Object.hasOwn(context.entities, name)) fail('VIEW_ENTITY_UNREGISTERED', 'The view returns an entity that is not in the registered schema.', ['view']);
    descriptor = asDescriptor(context.entities[name]);
  }
  const resourcePath = `${WEB_API_ROOT}${descriptor.header.entitySetName}`;
  const pageSpec: PageSpec = {
    resourcePath, headers: PAGE_HEADERS, feature: FEATURE, countRequested: false, formatted: false,
    pinnedParams: { [spec.parameter]: id },
    mapRows: (rows, ctx) => rows.map((row, index) => {
      if (!isPlainRecord(row)) throw mappingError('VIEW_ROW_INVALID', 'A view row is not an object.', ctx.status, [String(index)], FEATURE);
      try { return (decode as (input: unknown) => unknown)(toPlainData(row)); } catch {
        // The decoder's own message may contain row data, so only the position is reported.
        throw mappingError('VIEW_DECODE_FAILED', 'The view decoder rejected a row.', ctx.status, [String(index)], FEATURE);
      }
    }),
  };
  const url = context.webApiUrl(relativeApiPath(resourcePath), `${spec.parameter}=${id}`, FEATURE);
  const response = await context.execute({ profile: 'web-api', method: 'GET', url, headers: PAGE_HEADERS, options: validated, feature: FEATURE });
  return buildPage(context, pageSpec, response);
}

/* ---------- entry points bound by the client facade ---------- */
export const systemList = (context: ReadContext, options?: unknown): Promise<Page<unknown>> => list(context, SYSTEM, options, true);
export const systemGet = (context: ReadContext, id: unknown, execution?: unknown): Promise<object | null> => getDefinition(context, SYSTEM, id, execution);
export const systemExecute = (context: ReadContext, view: unknown, options?: unknown): Promise<Page<unknown>> => execute(context, SYSTEM, view, options);
export const userList = (context: ReadContext, options?: unknown): Promise<Page<unknown>> => list(context, USER, options, false);
export const userGet = (context: ReadContext, id: unknown, execution?: unknown): Promise<object | null> => getDefinition(context, USER, id, execution);
export const userExecute = (context: ReadContext, view: unknown, options?: unknown): Promise<Page<unknown>> => execute(context, USER, view, options);
export type { ExecutionOptions };

/* ---------- numeric precision: exact conversions of a JSON number token ---------- */

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = -MAX_SAFE;
/** Magnitudes beyond this many digits are not exact integers in this helper; no double can hold them. */
const MAX_INTEGER_DIGITS = 400;

/**
 * The exact integer value of a JSON number token, or `undefined` when the token is not integer-valued
 * (a fraction that does not vanish) or is not a plain JSON number.
 */
function exactIntegerOf(token: string): bigint | undefined {
  const match = /^(-?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(token);
  if (match === null) return undefined;
  const fraction = match[3] ?? '';
  const exponent = Number(match[4] ?? '0');
  if (!Number.isSafeInteger(exponent)) return undefined;
  let digits = ((match[2] ?? '0') + fraction).replace(/^0+/, '');
  if (digits === '') return 0n;
  let shift = exponent - fraction.length;
  if (shift < 0) {
    // Drop trailing zeros while the scale is negative (1.000e1 becomes 10); a non-zero fraction that remains means the token is not an integer (10.50 is 10.5).
    const trailing = digits.length - digits.replace(/0+$/, '').length;
    const drop = Math.min(trailing, -shift);
    digits = digits.slice(0, digits.length - drop);
    shift += drop;
    if (shift < 0) return undefined;
  }
  if (digits.length + shift > MAX_INTEGER_DIGITS) return undefined;
  const value = BigInt(digits) * 10n ** BigInt(shift);
  return match[1] === '-' ? -value : value;
}

/** The safe integer for a JSON number token (an integer literal, or an exponent or trailing-zero form of one), else `undefined`. */
function safeIntegerOfToken(token: string): number | undefined {
  const exact = exactIntegerOf(token);
  if (exact === undefined || exact > MAX_SAFE || exact < MIN_SAFE) return undefined;
  return Number(exact);
}
