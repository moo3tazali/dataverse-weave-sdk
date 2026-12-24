/** Host value normalization: brace-delimited host GUIDs, lookup values and validated primitives. Pure functions; no host access. */
import type { EntityRef, Guid } from '../base.js';
import { xrmError, type XrmErrorCode, invalidArgument } from './errors.js';
import { checkSignal, isObject, type HostExecutionOptions } from './host.js';

const GUID = /^\{?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\}?$/i;
const NIL = '00000000-0000-0000-0000-000000000000';

/** Canonical lowercase unbraced GUID, or undefined. The nil GUID is evidence that nothing is there, never an identity. */
export function guidOf(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const match = GUID.exec(raw);
  const id = match?.[1]?.toLowerCase();
  return id === undefined || id === NIL ? undefined : id;
}

/** The documented host representation: uppercase, brace-delimited. Caller values are validated and never mutated. */
export const hostGuid = (id: string): string => `{${id.toUpperCase()}}`;

/** The documented host lookup entry: braced id, table and, when given, the display name. Undefined when the id is not a GUID. */
export function hostLookup(id: unknown, entityType: string, name?: string): { readonly id: string; readonly entityType: string; readonly name?: string } | undefined {
  const guid = guidOf(id);
  return guid === undefined ? undefined : { id: hostGuid(guid), entityType, ...(name === undefined ? {} : { name }) };
}

/** A host lookup value normalized to an EntityRef, or undefined when it is not a valid reference. */
export function refOf(value: unknown): EntityRef<string> | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  let id: unknown;
  let entityType: unknown;
  try { ({ id, entityType } = value as { readonly id?: unknown; readonly entityType?: unknown }); } catch { return undefined; }
  const guid = guidOf(id);
  return guid === undefined || typeof entityType !== 'string' || entityType === '' ? undefined : (Object.freeze({ entity: entityType, id: guid }) as EntityRef<string>);
}

export function ensure(valid: boolean, code: XrmErrorCode, operation: string, path?: readonly string[]): void {
  if (!valid) throw xrmError(code, operation, path);
}

export const isText = (value: unknown, max = 4_096): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;

/** Exact guard for a caller or host id: accepts only an unbraced canonical GUID as an `Guid<Entity>`. */
export const asGuid = <Entity extends string>(value: string): Guid<Entity> => value as Guid<Entity>;

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const safeKey = (key: string): boolean => !PROTOTYPE_KEYS.has(key);

/** Rejects any key outside `allowed` (the discriminated-input guard: no unrelated option can ride along). */
export function onlyKeys(value: object, allowed: readonly string[], operation: string): void {
  for (const key of Reflect.ownKeys(value)) if (typeof key !== 'string' || !allowed.includes(key)) throw invalidArgument(operation);
}

type Rec = Readonly<Record<string, unknown>>;
export const isRecord = (value: unknown): value is Rec => isObject(value) && !Array.isArray(value);
/** A finite number: `Number.isFinite` and `Number.isSafeInteger` are false for every value that is not a number. */
export const isNumber = (value: unknown): value is number => Number.isFinite(value);
export const isInteger = (value: unknown): value is number => Number.isSafeInteger(value);

/** An options object with no key outside `allowed`. */
export function record(value: unknown, allowed: readonly string[], operation: string): Rec {
  if (!isRecord(value) || typeof value === 'function') throw invalidArgument(operation);
  onlyKeys(value, allowed, operation);
  return value;
}
export function optionalNumber(value: unknown, operation: string): number | undefined {
  if (value !== undefined && (!isNumber(value) || value < 0)) throw invalidArgument(operation);
  return value;
}
export const defined = (entries: Rec): Record<string, unknown> => Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));

/** The one `{ signal? }` options shape every host call accepts: anything else is rejected before the host is called. */
export function signalOf(options: unknown, operation: string): AbortSignal | undefined {
  if (options === undefined) return undefined;
  if (!isRecord(options)) throw invalidArgument(operation);
  onlyKeys(options, ['signal'], operation);
  return checkSignal((options as HostExecutionOptions).signal, operation);
}

const dateTime = Date.prototype.getTime;
/**
 * A genuine native Date with a valid time, from any realm. `Date.prototype.getTime` checks the internal [[DateValue]] slot, which a Date from
 * another JavaScript realm has and an impostor (a plain object, `Object.create(Date.prototype)`, a Proxy, a spoofed `Symbol.toStringTag`) does
 * not; `instanceof Date` is false across realms. The intrinsic is captured once, so later changes to `Date.prototype` cannot alter the check.
 */
export function isNativeDate(value: unknown): value is Date {
  try { return !Number.isNaN(Reflect.apply(dateTime, value, [])); } catch { return false; }
}
