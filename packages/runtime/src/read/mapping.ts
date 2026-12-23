/**
 * One mapping pipeline: wire object -> typed row. Declared keys only, exact numerics from lossless tokens,
 * null vs missing kept distinct, annotations centralized in {@link ANNOTATION}.
 */
import { LosslessNumber } from 'lossless-json';
import { isPlainRecord } from '../internal/plain-record.js';
import { decimal, int64, type Etag, type ErrorFeature, type UnscopedGuid } from '../index.js';
import { isDateOnlyText, isInstantText, isWallClockText } from '../internal/temporal.js';
import type { ExpansionCodec, RowCodec, SelectedField } from './compile.js';
import type { FieldView } from './descriptor.js';
import { mappingError, RESERVED_KEYS, SAFE_IDENTIFIER } from './errors.js';
import { canonicalDecimalFromToken, GUID } from './literal.js';
import type { ExpandedPaging, IterateOptions } from './types.js';

export const ANNOTATION = Object.freeze({
  formatted: '@OData.Community.Display.V1.FormattedValue',
  lookupLogicalName: '@Microsoft.Dynamics.CRM.lookuplogicalname',
  lookupNavigation: '@Microsoft.Dynamics.CRM.associatednavigationproperty',
  etag: '@odata.etag',
  nextLink: '@odata.nextLink',
  count: '@odata.count',
  totalRecordCount: '@Microsoft.Dynamics.CRM.totalrecordcount',
  totalRecordCountLimitExceeded: '@Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded',
});

/** The parent row an expanded collection hangs off: its entity set and id, and the navigation property. The only resource a related link may name is `<set>(<id>)/<navigation>`. */
export interface RelatedOwner { readonly set: string; readonly id: string; readonly navigation: string }
export interface MapContext {
  readonly status: number;
  readonly requestId?: string;
  /** Error feature attributed to mapping failures; defaults to `odata`. */
  readonly feature?: ErrorFeature;
  /** Builds the paging evidence of an expanded collection from a validated related-source link. */
  readonly relatedPaging?: (link: string, codec: RowCodec, owner: RelatedOwner) => ExpandedPaging<unknown>;
  /** Reads the whole related collection again as its own query. Every read that can expand supplies it. */
  readonly readRelated?: (expansion: ExpansionCodec, owner: RelatedOwner, options: IterateOptions | undefined) => Promise<readonly unknown[]>;
}

const MAX_MULTI_VALUES = 150;
type Raw = Readonly<Record<string, unknown>>;

export { isPlainRecord };

function fail(code: string, message: string, ctx: MapContext, path: readonly string[]): never { throw mappingError(code, message, ctx.status, path, ctx.feature); }

function invalidFieldType(message: string, ctx: MapContext, path: readonly string[]): never {
  return fail('MAPPING_FIELD_TYPE', message, ctx, path);
}

/** Exact-parsed JSON becomes plain data whose numbers are their exact source text, bounded in depth and breadth. */
export function toPlainData(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (value instanceof LosslessNumber) return value.toString();
  if (Array.isArray(value)) return Object.freeze(value.slice(0, 1_000).map((item) => toPlainData(item, depth + 1)));
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).slice(0, 1_000)) if (key !== '__proto__') out[key] = toPlainData(value[key], depth + 1);
    return Object.freeze(out);
  }
  return value;
}

export function numberToken(value: unknown): string | undefined {
  if (value instanceof LosslessNumber) return value.toString();
  return undefined;
}

function integerToken(value: unknown): string | undefined {
  const token = numberToken(value);
  return token !== undefined && /^-?\d+$/.test(token) ? token : undefined;
}

function safeInteger(token: string | undefined): number | undefined {
  if (token === undefined) return undefined;
  const parsed = Number(token);
  return Number.isSafeInteger(parsed) ? parsed + 0 : undefined;
}

function integerOf(value: unknown): number | undefined {
  return safeInteger(integerToken(value));
}

function numericText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : numberToken(value);
}

export function decodeScalar(field: FieldView, value: unknown, ctx: MapContext, path: readonly string[]): unknown {
  if (value === null) return null;
  switch (field.kind) {
    case 'string': case 'memo':
      if (typeof value !== 'string') return invalidFieldType('Expected a string.', ctx, path);
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') return invalidFieldType('Expected a boolean.', ctx, path);
      return value;
    case 'managedboolean':
      return decodeManagedBoolean(value, ctx, path);
    case 'integer': {
      const token = integerToken(value);
      const parsed = safeInteger(token);
      if (parsed === undefined) {
        return invalidFieldType(token !== undefined
          ? `The ${field.logicalName} value is an integer outside the safe range (-9007199254740991 to 9007199254740991), so it is refused rather than rounded. Read this column as an Int64 (bigint) field to receive it exactly.`
          : 'Expected a safe integer.', ctx, path);
      }
      return parsed;
    }
    case 'double': {
      const token = numberToken(value);
      const parsed = token === undefined ? Number.NaN : Number(token);
      if (!Number.isFinite(parsed)) return invalidFieldType('Expected a finite number.', ctx, path);
      return parsed;
    }
    case 'bigint': {
      const text = numericText(value);
      try { return int64(text ?? ''); } catch { return invalidFieldType('Expected an Int64 value.', ctx, path); }
    }
    case 'decimal': case 'money': {
      const token = numericText(value);
      const canonical = token === undefined ? undefined : canonicalDecimalFromToken(token);
      try { return decimal(canonical ?? ''); } catch { return invalidFieldType('Expected an exact decimal.', ctx, path); }
    }
    case 'guid':
      if (typeof value !== 'string' || !GUID.test(value)) return invalidFieldType('Expected a GUID.', ctx, path);
      return value.toLowerCase() as UnscopedGuid;
    case 'datetime': return decodeTemporal(field, value, ctx, path);
    case 'choice': return decodeChoice(field, integerOf(value), ctx, path);
    case 'multichoice': return decodeMultiChoice(field, value, ctx, path);
    default: return fail('MAPPING_FIELD_KIND', 'The field kind cannot be mapped.', ctx, path);
  }
}

function decodeManagedBoolean(value: unknown, ctx: MapContext, path: readonly string[]): unknown {
  if (!isPlainRecord(value) || typeof value.Value !== 'boolean' || typeof value.CanBeChanged !== 'boolean') {
    return invalidFieldType('Expected a BooleanManagedProperty object.', ctx, path);
  }
  const logical = value.ManagedPropertyLogicalName;
  if (logical != null && typeof logical !== 'string') {
    return invalidFieldType('Expected a string or null ManagedPropertyLogicalName.', ctx, path);
  }
  if (value['@odata.type'] !== undefined && typeof value['@odata.type'] !== 'string') {
    return invalidFieldType('Expected a string @odata.type annotation.', ctx, path);
  }
  return Object.freeze({
    value: value.Value,
    canBeChanged: value.CanBeChanged,
    managedPropertyLogicalName: logical ?? null,
  });
}

function decodeTemporal(field: FieldView, value: unknown, ctx: MapContext, path: readonly string[]): string {
  if (typeof value !== 'string') return invalidFieldType('Expected temporal text.', ctx, path);
  if (field.behavior === 'DateOnly') {
    if (!isDateOnlyText(value)) return invalidFieldType('Expected a DateOnly value.', ctx, path);
    return value;
  }
  if (field.behavior === 'TimeZoneIndependent') {
    // The wire may carry a Z suffix that does not mean UTC; the components are the value (doc 09).
    const components = value.endsWith('Z') ? value.slice(0, -1) : value;
    if (!isWallClockText(components)) return invalidFieldType('Expected a wall-clock value.', ctx, path);
    return components;
  }
  if (!isInstantText(value)) return invalidFieldType('Expected an instant.', ctx, path);
  return value;
}

function decodeChoice(field: FieldView, value: number | undefined, ctx: MapContext, path: readonly string[]): unknown {
  if (value === undefined) return invalidFieldType('Expected an integer choice value.', ctx, path);
  const known = (field.domain?.values as readonly number[] | undefined)?.includes(value) === true;
  return known ? value : Object.freeze({ kind: 'unknown-choice' as const, value });
}

function decodeMultiChoice(field: FieldView, value: unknown, ctx: MapContext, path: readonly string[]): unknown {
  if (typeof value !== 'string') return invalidFieldType('Expected comma-separated choice values.', ctx, path);
  if (value.trim() === '') return Object.freeze([]);
  const parts = value.split(',');
  if (parts.length > MAX_MULTI_VALUES) return invalidFieldType('Too many multi-select values.', ctx, path);
  return Object.freeze(parts.map((part) => {
    const trimmed = part.trim();
    if (!/^-?\d+$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) return invalidFieldType('Invalid multi-select value.', ctx, path);
    return decodeChoice(field, Number(trimmed), ctx, path);
  }));
}

/** Decodes one selected field (scalar or lookup) from a raw row. */
export function decodeSelected(item: Omit<SelectedField, 'display'>, raw: Raw, ctx: MapContext, path: readonly string[]): unknown {
  const value = raw[item.wire];
  return item.field.kind === 'lookup' ? decodeLookup(item, raw, value, ctx, path) : decodeScalar(item.field, value, ctx, path);
}

function decodeLookup(item: Omit<SelectedField, 'display'>, raw: Raw, value: unknown, ctx: MapContext, path: readonly string[]): unknown {
  if (value === null) return null;
  if (typeof value !== 'string' || !GUID.test(value)) return invalidFieldType('Expected a lookup GUID.', ctx, path);
  const id = value.toLowerCase();
  const lookup = item.field.lookup as NonNullable<FieldView['lookup']>;
  const annotated = raw[`${item.wire}${ANNOTATION.lookupLogicalName}`];
  const navigationValue = raw[`${item.wire}${ANNOTATION.lookupNavigation}`];
  const navigation = typeof navigationValue === 'string' && SAFE_IDENTIFIER.test(navigationValue) ? navigationValue : undefined;
  if (annotated !== undefined && typeof annotated !== 'string') return fail('MAPPING_LOOKUP_ANNOTATION', 'The lookup annotation is invalid.', ctx, path);
  let target: string;
  if (lookup.kind === 'single') {
    target = (lookup.target as NonNullable<typeof lookup.target>).logicalName;
    if (annotated !== undefined && annotated !== target) return fail('MAPPING_LOOKUP_TARGET_MISMATCH', 'The lookup target contradicts the generated metadata.', ctx, path);
  } else {
    const targets = Object.keys(lookup.targets as NonNullable<typeof lookup.targets>);
    if (annotated === undefined) return Object.freeze({ kind: 'unresolved' as const, id: id as UnscopedGuid, permittedTargets: Object.freeze(targets) });
    if (!targets.includes(annotated)) return fail('MAPPING_LOOKUP_TARGET_DRIFT', 'The lookup target is outside the generated metadata.', ctx, path);
    target = annotated;
  }
  return Object.freeze({ kind: 'resolved' as const, entity: target, id, ...(navigation === undefined ? {} : { navigation }) });
}

export function mapRow(codec: RowCodec, raw: unknown, ctx: MapContext, path: readonly string[] = []): Record<string, unknown> {
  if (!isPlainRecord(raw)) return fail('MAPPING_ROW_INVALID', 'Expected an entity object.', ctx, path);
  const header = codec.entity.header;
  const rawId = raw[header.primaryIdField];
  if (typeof rawId !== 'string' || !GUID.test(rawId)) return fail('MISSING_ENTITY_ID', 'The response row has no valid entity identifier.', ctx, path);
  const row: Record<string, unknown> = { id: rawId.toLowerCase() };
  const formatted: Record<string, string> = {};
  for (const item of codec.selected) {
    const fieldPath = [...path, item.key];
    if (!Object.hasOwn(raw, item.wire)) return fail('MAPPING_FIELD_MISSING', 'A selected field is missing from the response.', ctx, fieldPath);
    row[item.key] = decodeSelected(item, raw, ctx, fieldPath);
    const display = raw[item.display];
    if (typeof display === 'string') formatted[item.key] = display;
  }
  for (const expansion of codec.expansions) {
    if (RESERVED_KEYS.has(expansion.as)) return fail('MAPPING_ALIAS_RESERVED', 'The expansion alias is reserved.', ctx, [...path, expansion.as]);
    row[expansion.as] = mapExpansion(expansion, raw, ctx, [...path, expansion.as], { set: header.entitySetName, id: rawId, navigation: expansion.navigation });
  }
  const etag = raw[ANNOTATION.etag];
  if (etag !== undefined && typeof etag !== 'string') return invalidFieldType('The ETag annotation is invalid.', ctx, [...path, '$meta']);
  row.$meta = {
    ...(typeof etag === 'string' && etag.length > 0 ? { etag: etag as Etag } : {}),
    formatted,
    annotations: ctx.requestId === undefined ? {} : { requestId: ctx.requestId },
  };
  return row;
}

function mapExpansion(expansion: ExpansionCodec, raw: Raw, ctx: MapContext, path: readonly string[], owner: RelatedOwner): unknown {
  const { navigation, codec } = expansion;
  if (!Object.hasOwn(raw, navigation)) return fail('MAPPING_EXPANSION_MISSING', 'An expanded relationship is missing from the response.', ctx, path);
  const value = raw[navigation];
  if (!expansion.collection) {
    if (value === null) return null;
    if (Array.isArray(value)) return fail('MAPPING_EXPANSION_CARDINALITY', 'A single-valued expansion returned a collection.', ctx, path);
    return mapRow(codec, value, ctx, path);
  }
  if (!Array.isArray(value)) return fail('MAPPING_EXPANSION_CARDINALITY', 'A collection expansion did not return an array.', ctx, path);
  const items = value.map((entry, index) => mapRow(codec, entry, ctx, [...path, String(index)]));
  const link = raw[`${navigation}${ANNOTATION.nextLink}`];
  const linked = typeof link === 'string' && ctx.relatedPaging;
  // `readAll` is not enumerable, so a row stays plain data for structuredClone, equality checks and serializers.
  return Object.freeze(Object.defineProperty({
    items: Object.freeze(items),
    completeness: linked ? 'more' : 'unverified',
    paging: linked ? linked(link, codec, owner) : Object.freeze({ kind: 'none' }),
  }, 'readAll', { value: async (options?: IterateOptions) => ctx.readRelated!(expansion, owner, options) }));
}
