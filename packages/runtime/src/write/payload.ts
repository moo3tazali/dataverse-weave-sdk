/**
 * The one canonical mutation payload serializer. Create, update and every upsert mode pass through here: it validates
 * each field against the generated descriptor flags and category, applies the null/undefined policy, binds lookups to
 * their actual navigation and emits exact JSON text (Money, Decimal and Int64 stay validated number tokens, never a JS
 * number). Nothing here ever hands a caller object to JSON.stringify.
 */
import { DataverseError, decimal, int64 } from '../index.js';
import { isDateOnlyText, isInstantText, isWallClockText } from '../internal/temporal.js';
import { fieldByWire, type DescriptorView, type FieldView } from '../read/descriptor.js';
import { queryError } from '../read/errors.js';
import { choiceNumberFor } from '../read/literal.js';
import { boundsOf, compareDecimalText, scaleOf, statePairsOf } from '../schema/facts.js';

export type PayloadOperation = 'create' | 'update' | 'upsert' | 'create-only' | 'update-only';
/** A staged create inside the same changeset: `ref` is its Content-ID reference (`$1`). Only the batch engine supplies a resolver. */
export interface StagedTarget { readonly entity: string; readonly ref: string }
export type StagedResolver = (value: unknown) => StagedTarget | undefined;
export interface PayloadPlan {
  readonly operation: PayloadOperation;
  /** Recognizes a staged reference; absent for every ordinary mutation, so a staged reference can never escape into one. */
  readonly staged?: StagedResolver;
  /** Alternate-key members of the address: never allowed in the body, even equal or explicitly undefined. */
  readonly address?: readonly string[];
  /**
   * Keyed create-only only: the address key values, by property key. The body must carry every key member. A payload value
   * for a member must equal the key value (`PAYLOAD_KEY_CONFLICT` otherwise, refused before send); an absent member is written from it.
   */
  readonly keyValues?: Readonly<Record<string, unknown>>;
  /**
   * Caller-assigned primary key of a create, already validated and lower-cased. It is written as the table's primary id property. Only the create paths pass it; the primary
   * key stays a read-only field, so a payload that names it is still refused (`PAYLOAD_FIELD_READONLY`).
   */
  readonly primaryId?: string;
}

const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MANAGED_LOGICAL_NAME = /^[a-z_][a-z0-9_]*$/;
const MANAGED_BOOLEAN_KEYS = new Set(['value', 'canBeChanged', 'managedPropertyLogicalName']);
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const MAX_MULTI = 150;
const WRITE_FLAG: Readonly<Record<PayloadOperation, readonly ('create' | 'update')[]>> = {
  create: ['create'], update: ['update'], 'update-only': ['update'], 'create-only': ['create'], upsert: ['create', 'update'],
};

/** Rejects a value outside the bounds the metadata established for the column; no bound means Dataverse decides. */
function withinBounds(field: FieldView, value: number | string, name: string): void {
  const { min, max } = boundsOf(field);
  const order = (limit: number | string): number => {
    if (typeof value === 'number') return Math.sign(value - (limit as number));
    if (field.kind === 'bigint') { const difference = BigInt(value) - BigInt(limit as string); return difference > 0n ? 1 : difference < 0n ? -1 : 0; }
    return compareDecimalText(value, limit as string);
  };
  if (min !== undefined && order(min) < 0) invalid('PAYLOAD_VALUE_INVALID', 'The value is below the minimum the field allows.', name);
  if (max !== undefined && order(max) > 0) invalid('PAYLOAD_VALUE_INVALID', 'The value is above the maximum the field allows.', name);
}

function plainData(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function invalid(code: string, message: string, name: string): never { throw queryError(code, message, [name]); }

function text(field: FieldView, value: unknown, name: string): string {
  if (typeof value !== 'string') return invalid('PAYLOAD_VALUE_INVALID', 'Expected a string.', name);
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit === 0) return invalid('PAYLOAD_VALUE_INVALID', 'NUL is not allowed in text.', name);
    if (unit >= 0xd800 && unit <= 0xdbff) { const next = value.charCodeAt(index + 1); if (!(next >= 0xdc00 && next <= 0xdfff)) return invalid('PAYLOAD_VALUE_INVALID', 'Text contains a lone surrogate.', name); index += 1; }
    else if (unit >= 0xdc00 && unit <= 0xdfff) return invalid('PAYLOAD_VALUE_INVALID', 'Text contains a lone surrogate.', name);
  }
  if (field.maxLength !== undefined && value.length > field.maxLength) return invalid('PAYLOAD_VALUE_INVALID', 'Text exceeds the field maximum length.', name);
  return JSON.stringify(value);
}

/** Trailing zeros carry no value: `1300.00` is sent as `1300`. A fixed scale is enforced only when the descriptor establishes it. */
function exactDecimal(field: FieldView, value: unknown, name: string): string {
  if (typeof value !== 'string') return invalid('PAYLOAD_VALUE_INVALID', 'Expected an exact decimal string; JavaScript numbers are not accepted.', name);
  try { decimal(value); } catch { return invalid('PAYLOAD_VALUE_INVALID', 'Expected an exact decimal string.', name); }
  const [whole = '0', fraction = ''] = value.replace(/^-/, '').split('.');
  const scale = fraction.replace(/0+$/, '');
  const allowed = scaleOf(field);
  if (allowed !== undefined && scale.length > allowed) return invalid('PAYLOAD_PRECISION_EXCEEDED', 'The value has more fractional digits than the field allows.', name);
  withinBounds(field, value, name);
  const negative = value.startsWith('-') && (/[1-9]/.test(whole) || scale.length > 0);
  return `${negative ? '-' : ''}${whole}${scale ? `.${scale}` : ''}`;
}

function temporal(field: FieldView, value: unknown, name: string): string {
  if (typeof value !== 'string') return invalid('PAYLOAD_VALUE_INVALID', 'Expected temporal text; Date objects are not accepted.', name);
  if (field.behavior === 'DateOnly') { if (!isDateOnlyText(value)) return invalid('PAYLOAD_VALUE_INVALID', 'Expected a DateOnly value.', name); return JSON.stringify(value); }
  if (field.behavior === 'TimeZoneIndependent') { if (!isWallClockText(value)) return invalid('PAYLOAD_VALUE_INVALID', 'Expected a wall-clock value.', name); return JSON.stringify(`${value}Z`); }
  if (!isInstantText(value)) return invalid('PAYLOAD_VALUE_INVALID', 'Expected an instant with an offset.', name);
  return JSON.stringify(value);
}

function choiceNumber(field: FieldView, value: unknown, name: string): number {
  let number: number;
  try { number = choiceNumberFor(field, value, 'write'); }
  catch (error) { return invalid('CHOICE_DOMAIN_INVALID', `Invalid choice value: ${error instanceof Error ? error.message : 'invalid'}.`, name); }
  if (number < INT32_MIN || number > INT32_MAX) return invalid('CHOICE_DOMAIN_INVALID', 'A choice value is a signed 32-bit integer.', name);
  return number;
}

function managedBoolean(value: unknown, name: string): string {
  if (!plainData(value)) return invalid('PAYLOAD_VALUE_INVALID', 'Expected a BooleanManagedProperty object ({ value, canBeChanged?, managedPropertyLogicalName? }).', name);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !MANAGED_BOOLEAN_KEYS.has(key)) return invalid('PAYLOAD_VALUE_INVALID', 'BooleanManagedProperty contains an unsupported property.', name);
    const own = Object.getOwnPropertyDescriptor(value, key);
    if (!own || !('value' in own)) return invalid('PAYLOAD_VALUE_INVALID', 'BooleanManagedProperty values must be plain data properties.', name);
  }
  if (typeof value.value !== 'boolean') return invalid('PAYLOAD_VALUE_INVALID', 'BooleanManagedProperty requires a boolean value.', name);
  const parts = ['"@odata.type":"Microsoft.Dynamics.CRM.BooleanManagedProperty"', `"Value":${String(value.value)}`];
  if (value.canBeChanged !== undefined) {
    if (typeof value.canBeChanged !== 'boolean') return invalid('PAYLOAD_VALUE_INVALID', 'BooleanManagedProperty canBeChanged must be a boolean.', name);
    parts.push(`"CanBeChanged":${String(value.canBeChanged)}`);
  }
  if (value.managedPropertyLogicalName !== undefined) {
    if (typeof value.managedPropertyLogicalName !== 'string' || value.managedPropertyLogicalName.length > 128 || !MANAGED_LOGICAL_NAME.test(value.managedPropertyLogicalName)) {
      return invalid('PAYLOAD_VALUE_INVALID', 'BooleanManagedProperty managedPropertyLogicalName must be a valid logical name.', name);
    }
    parts.push(`"ManagedPropertyLogicalName":${JSON.stringify(value.managedPropertyLogicalName)}`);
  }
  return `{${parts.join(',')}}`;
}

function scalar(field: FieldView, value: unknown, name: string): string {
  switch (field.kind) {
    case 'string': case 'memo': return text(field, value, name);
    case 'boolean': return typeof value === 'boolean' ? String(value) : invalid('PAYLOAD_VALUE_INVALID', 'Expected a boolean.', name);
    case 'managedboolean': return managedBoolean(value, name);
    case 'integer':
      if (!(typeof value === 'number' && Number.isSafeInteger(value) && value >= INT32_MIN && value <= INT32_MAX)) return invalid('PAYLOAD_VALUE_INVALID', 'Expected a signed 32-bit integer.', name);
      withinBounds(field, value, name);
      return String(Object.is(value, -0) ? 0 : value);
    case 'double':
      if (!(typeof value === 'number' && Number.isFinite(value))) return invalid('PAYLOAD_VALUE_INVALID', 'Expected a finite number.', name);
      withinBounds(field, value, name);
      return String(Object.is(value, -0) ? 0 : value);
    case 'bigint': {
      if (typeof value !== 'string') return invalid('PAYLOAD_VALUE_INVALID', 'Expected an Int64 string; JavaScript numbers are not accepted.', name);
      let exact: string;
      try { exact = String(BigInt(int64(value))); } catch { return invalid('PAYLOAD_VALUE_INVALID', 'Expected an Int64 value.', name); }
      withinBounds(field, exact, name);
      return exact;
    }
    case 'decimal': case 'money': return exactDecimal(field, value, name);
    case 'guid': return typeof value === 'string' && GUID.test(value) ? JSON.stringify(value.toLowerCase()) : invalid('PAYLOAD_VALUE_INVALID', 'Expected a GUID.', name);
    case 'datetime': return temporal(field, value, name);
    case 'choice': return String(choiceNumber(field, value, name));
    case 'multichoice': {
      if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MULTI) return invalid('PAYLOAD_VALUE_INVALID', 'Expected a non-empty array of choice values; use null to clear.', name);
      const numbers = value.map((member) => choiceNumber(field, member, name));
      if (new Set(numbers).size !== numbers.length) return invalid('PAYLOAD_VALUE_INVALID', 'Multi-select values must be distinct.', name);
      return JSON.stringify(numbers.join(','));
    }
    default: return invalid('PAYLOAD_FIELD_UNKNOWN', 'The field category cannot be written.', name);
  }
}

/** One lookup assignment as its `navigation@odata.bind` entry. Single targets take a Guid; polymorphic targets take `ref(target, id)`. */
function lookup(field: FieldView, value: unknown, name: string, staged?: StagedResolver): readonly [string, string] {
  const shape = field.lookup as NonNullable<FieldView['lookup']>;
  const stage = staged?.(value);
  if (stage !== undefined) {
    const target = shape.kind === 'single' ? (shape.target?.logicalName === stage.entity ? shape.target : undefined) : (Object.hasOwn(shape.targets as object, stage.entity) ? (shape.targets as NonNullable<typeof shape.targets>)[stage.entity] : undefined);
    if (target === undefined) return invalid('LOOKUP_TARGET_INVALID', 'The staged reference targets an entity this lookup does not permit.', name);
    return [bindName((target as { readonly navigation?: string }).navigation, name), JSON.stringify(stage.ref)];
  }
  if (value === null) {
    if (shape.kind === 'polymorphic') return invalid('LOOKUP_CLEAR_UNSUPPORTED', 'Clearing a polymorphic lookup is not certified; it is not supported.', name);
    if (field.clearable !== true) return invalid('PAYLOAD_NULL_NOT_ALLOWED', 'The lookup cannot be cleared.', name);
    return [bindName(shape.target?.navigation, name), 'null'];
  }
  if (shape.kind === 'single') {
    const target = shape.target as NonNullable<typeof shape.target>;
    if (typeof value !== 'string' || !GUID.test(value)) return invalid('LOOKUP_REFERENCE_INVALID', 'A single-target lookup takes the target identifier (a Guid).', name);
    return [bindName(target.navigation, name), JSON.stringify(`/${target.entitySetName}(${value.toLowerCase()})`)];
  }
  if (typeof value === 'string') return invalid('LOOKUP_TARGET_REQUIRED', 'A polymorphic lookup needs ref(target, id); a bare identifier is ambiguous.', name);
  if (!plainData(value) || Reflect.ownKeys(value).length !== 2 || typeof value.entity !== 'string' || typeof value.id !== 'string' || !GUID.test(value.id)) return invalid('LOOKUP_REFERENCE_INVALID', 'A polymorphic lookup takes ref(target, id).', name);
  const targets = shape.targets as NonNullable<typeof shape.targets>;
  if (!Object.hasOwn(targets, value.entity)) return invalid('LOOKUP_TARGET_INVALID', 'The reference targets an entity this lookup does not permit.', name);
  const target = targets[value.entity] as NonNullable<(typeof targets)[string]> & { readonly navigation?: string };
  return [bindName(target.navigation, name), JSON.stringify(`/${target.entitySetName}(${value.id.toLowerCase()})`)];
}

function bindName(navigation: string | undefined, name: string): string {
  if (navigation === undefined) return invalid('LOOKUP_NAVIGATION_MISSING', 'The descriptor does not establish the navigation property needed to bind this lookup.', name);
  return `${navigation}@odata.bind`;
}

function resolve(descriptor: DescriptorView, plan: PayloadPlan, name: string): FieldView {
  if (Object.hasOwn(descriptor.fields, name)) {
    const field = descriptor.fields[name] as FieldView;
    if (!WRITE_FLAG[plan.operation].every((flag) => field[flag] === true)) {
      if (plan.operation === 'upsert' && (field.create === true || field.update === true)) return invalid('UPSERT_BRANCH_INVALID', 'The field is not valid on both upsert branches; choose create-only or update-only.', name);
      return invalid('PAYLOAD_FIELD_READONLY', 'The field cannot be written by this operation.', name);
    }
    return field;
  }
  if (descriptor.binary !== undefined && Object.hasOwn(descriptor.binary, name)) return invalid('PAYLOAD_FIELD_BINARY', 'File and Image columns are not scalar fields and cannot be written here.', name);
  return invalid('PAYLOAD_FIELD_UNKNOWN', 'The field is not a generated writable field of this entity.', name);
}

/** A status and a state written together must belong together, when the metadata established the pairing (a status written alone selects its own state in Dataverse). */
function statePair(descriptor: DescriptorView, numbers: ReadonlyMap<string, number>): void {
  const state = numbers.get('statecode');
  const status = numbers.get('statuscode');
  if (state === undefined || status === undefined) return;
  const pairs = statePairsOf((fieldByWire(descriptor, 'statuscode') as FieldView).domain as NonNullable<FieldView['domain']>);
  if (pairs !== undefined && Object.hasOwn(pairs, status) && pairs[status] !== state) invalid('PAYLOAD_VALUE_INVALID', 'The status does not belong to the state that is written with it.', 'statuscode');
}

/** A keyed create-only payload may repeat a key member only with the same value; any other value is refused before send. */
function keyConflict(field: FieldView, value: unknown, keyValue: unknown, name: string): void {
  if (value !== null && scalar(field, value, name) === scalar(field, keyValue, name)) return;
  throw new DataverseError('The payload value conflicts with the alternate-key value of the same member.', { kind: 'configuration', feature: 'odata', code: 'PAYLOAD_KEY_CONFLICT', outcome: 'not-submitted', fieldPath: [name] });
}

/** Validates `input` for `plan` and returns the exact JSON object text. Throws `query`/`not-submitted` before anything is sent. */
export function serializePayload(descriptor: DescriptorView, input: unknown, plan: PayloadPlan): string {
  if (!plainData(input)) throw queryError('PAYLOAD_INVALID', 'The payload must be a plain object of generated fields.');
  const names: string[] = [];
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string') throw queryError('PAYLOAD_FIELD_UNKNOWN', 'Symbol keys are not writable fields.');
    names.push(key);
  }
  names.sort();
  const keyed = plan.keyValues !== undefined;
  const present = new Set<string>();
  const entries: string[] = [];
  const stateNumbers = new Map<string, number>();
  for (const name of names) {
    const keyMember = plan.address?.includes(name) === true;
    if (keyMember && !keyed) invalid('ALTERNATE_KEY_PAYLOAD_MEMBER', 'An alternate-key member that addresses the record cannot also appear in the payload.', name);
    const own = Object.getOwnPropertyDescriptor(input, name);
    if (!own || !('value' in own)) invalid('PAYLOAD_VALUE_INVALID', 'Payload values must be plain data properties.', name);
    const field = resolve(descriptor, plan, name);
    const value = own.value as unknown;
    if (value === undefined) continue;
    if (keyMember) keyConflict(field, value, (plan.keyValues as Readonly<Record<string, unknown>>)[name], name);
    present.add(name);
    if (field.kind === 'lookup') { const [bind, token] = lookup(field, value, name, plan.staged); entries.push(`${JSON.stringify(bind)}:${token}`); continue; }
    if (value === null) {
      if (field.clearable !== true) invalid('PAYLOAD_NULL_NOT_ALLOWED', 'The field cannot be cleared.', name);
      entries.push(`${JSON.stringify(field.logicalName)}:null`);
      continue;
    }
    const token = scalar(field, value, name);
    // JSON property names are the column logical names; the input keys above are property keys.
    if (field.kind === 'choice' && (field.logicalName === 'statecode' || field.logicalName === 'statuscode')) stateNumbers.set(field.logicalName, Number(token));
    entries.push(`${JSON.stringify(field.logicalName)}:${token}`);
  }
  if (keyed) {
    for (const member of plan.address ?? []) {
      if (present.has(member)) continue;
      // The same write-permission check as a payload member: a key member the create cannot write is refused before send.
      const field = resolve(descriptor, plan, member);
      entries.push(`${JSON.stringify(field.logicalName)}:${scalar(field, (plan.keyValues as Readonly<Record<string, unknown>>)[member], member)}`);
      present.add(member);
    }
  }
  if (plan.primaryId !== undefined) entries.push(`${JSON.stringify(descriptor.header.primaryIdField)}:${JSON.stringify(plan.primaryId)}`);
  statePair(descriptor, stateNumbers);
  if (plan.operation === 'update' || plan.operation === 'update-only') {
    if (present.size === 0) throw queryError('PAYLOAD_EMPTY', 'An update needs at least one field to change.');
    return `{${entries.join(',')}}`;
  }
  const exclude = plan.address ?? [];
  for (const name of Object.keys(descriptor.fields)) {
    const field = descriptor.fields[name] as FieldView;
    if (field.create !== true || field.required !== true || exclude.includes(name)) continue;
    if (plan.operation === 'upsert' && field.update !== true) throw queryError('UPSERT_BRANCH_INVALID', 'A create-required field is not update-valid, so an ordinary upsert cannot satisfy both branches; choose an explicit mode.', [name]);
    if (!present.has(name)) throw queryError('PAYLOAD_REQUIRED_MISSING', 'A required field is missing.', [name]);
  }
  for (const name of exclude) {
    const field = descriptor.fields[name];
    if ((plan.operation === 'upsert' || plan.operation === 'create-only') && field?.create !== true) throw queryError('UPSERT_BRANCH_INVALID', 'An address member must be create-valid when the create branch can run.', [name]);
  }
  return `{${entries.join(',')}}`;
}
