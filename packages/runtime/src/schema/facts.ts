import { isPlainRecord } from '../internal/plain-record.js';
/**
 * Capability facts of the descriptor ABI (planning/07, planning/13): the table profile, numeric bounds, the Money precision source, status-to-state pairs, image capability and the email facet.
 *
 * They are read ONLY here, by the modules that enforce them, and every reader validates exactly the datum it returns: a malformed fact throws `SCHEMA_INVALID` (a facet this version does not
 * know throws `SCHEMA_FACET_UNSUPPORTED`) instead of being ignored, so a hand-written or tampered descriptor can never weaken a check silently. An ABSENT fact is returned as `undefined` and
 * means "not established" (unknown). It is never treated as supported, as `false` or as a default. The validation lives here, not in `createSchema`, because every reader sits in a lazily loaded
 * module: the root bundle (a frozen size budget) pays nothing for facts it never reads.
 */
import type { TableProfile } from '../index.js';
import { DataverseError } from '../index.js';
import { schemaInvalid } from './validate.js';

const INTEGER_TEXT = /^-?(?:0|[1-9]\d*)$/;
const DECIMAL_TEXT = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const NAVIGATION_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LOGICAL_NAME = /^[a-z_][a-z0-9_]*$/;
const SOURCES = ['attribute', 'organization', 'currency'] as const;
const KINDS = ['standard', 'elastic', 'virtual'] as const;
const ROLES = ['from', 'to', 'cc', 'bcc'] as const;

type Rec = Record<string, unknown>;
const plain = isPlainRecord;
const known = <Value extends string>(list: readonly Value[], value: unknown): value is Value => typeof value === 'string' && (list as readonly string[]).includes(value);

/** The table profile of a descriptor header; `undefined` when the schema does not establish one. */
export function tableProfileOf(header: unknown): TableProfile | undefined {
  const profile = (header as { readonly profile?: unknown }).profile;
  if (profile === undefined) return undefined;
  const at = `header(${String((header as { readonly logicalName?: unknown }).logicalName)}).profile`;
  if (!plain(profile) || !known(KINDS, profile.kind) || (profile.concurrency !== undefined && typeof profile.concurrency !== 'boolean') || Object.keys(profile).some((key) => key !== 'kind' && key !== 'concurrency')) throw schemaInvalid(at, 'expected { kind: standard | elastic | virtual, concurrency?: boolean }');
  return profile as unknown as TableProfile;
}

/**
 * What an operation may promise on a table, from documented behaviour (Microsoft Learn: elastic tables do not run changesets atomically, and an elastic PATCH without `If-Match` replaces the whole
 * record). `unknown` is returned for a table whose kind is not established; it is NOT a synonym for `standard`.
 *  - `atomic`: a changeset is all-or-nothing (verified only for standard tables).
 *  - `upsert`: the SDK's upsert merges into an existing record (verified only for standard tables; elastic replaces the record, virtual and unknown are not verified).
 *  - `version`: `ifMatch: requireEtag(row)` is an enforced row-version check. `yes` standard with concurrency on, `no` when Dataverse reports concurrency off (virtual always), `unknown` otherwise (the server decides).
 */
export function tableCapabilities(profile: TableProfile | undefined): { readonly kind: TableProfile['kind'] | 'unknown'; readonly atomic: boolean; readonly upsert: boolean; readonly version: 'yes' | 'no' | 'unknown' } {
  const kind = profile?.kind ?? 'unknown';
  const standard = kind === 'standard';
  return { kind, atomic: standard, upsert: standard, version: kind === 'virtual' || profile?.concurrency === false ? 'no' : standard && profile?.concurrency === true ? 'yes' : 'unknown' };
}

/** Bounds of a numeric field: numbers for `integer` and `double`, exact decimal text for `bigint`, `decimal` and `money`. Absent members are not established. */
export function boundsOf(field: { readonly kind: string; readonly logicalName: string; readonly min?: unknown; readonly max?: unknown }): { readonly min?: number | string; readonly max?: number | string } {
  const kind = field.kind;
  const valid = (value: unknown): boolean => kind === 'integer' ? Number.isSafeInteger(value) : kind === 'double' ? typeof value === 'number' && Number.isFinite(value)
    : typeof value === 'string' && (kind === 'bigint' || kind === 'decimal' || kind === 'money') && (kind === 'bigint' ? INTEGER_TEXT : DECIMAL_TEXT).test(value);
  for (const bound of ['min', 'max'] as const) if (field[bound] !== undefined && !valid(field[bound])) throw schemaInvalid(`fields.${field.logicalName}.${bound}`, 'is not a valid bound for this column kind');
  return field as { readonly min?: number | string; readonly max?: number | string };
}

/** Compares two exact decimal texts (`-12.50`, `3`) without any floating point: -1, 0 or 1. */
export function compareDecimalText(left: string, right: string): -1 | 0 | 1 {
  const split = (text: string): [boolean, string, string] => {
    const negative = text.startsWith('-');
    const [whole = '0', fraction = ''] = (negative ? text.slice(1) : text).split('.');
    const digits = whole.replace(/^0+(?=\d)/, '');
    const tail = fraction.replace(/0+$/, '');
    return [negative && (/[1-9]/.test(digits) || tail !== ''), digits, tail];
  };
  const [leftNegative, leftWhole, leftFraction] = split(left);
  const [rightNegative, rightWhole, rightFraction] = split(right);
  if (leftNegative !== rightNegative) return leftNegative ? -1 : 1;
  const width = Math.max(leftWhole.length, rightWhole.length);
  const a = `${leftWhole.padStart(width, '0')}.${leftFraction}`;
  const b = `${rightWhole.padStart(width, '0')}.${rightFraction}`;
  const length = Math.max(a.length, b.length);
  const order = a.padEnd(length, '0') < b.padEnd(length, '0') ? -1 : a.padEnd(length, '0') > b.padEnd(length, '0') ? 1 : 0;
  return (order === 0 ? 0 : leftNegative ? -order : order) as -1 | 0 | 1;
}

/**
 * The fixed number of fractional digits a Decimal or Money write may have, or `undefined` when it is not established locally. A Money column whose scale comes from the organization's pricing
 * precision or from the record's currency has no local scale (the value is only known at run time and is never invented), so a leftover `precision` is not enforced.
 */
export function scaleOf(field: { readonly kind: string; readonly logicalName: string; readonly precision?: number; readonly precisionSource?: unknown }): number | undefined {
  const source = field.precisionSource;
  if (source !== undefined && (field.kind !== 'money' || !known(SOURCES, source))) throw schemaInvalid(`fields.${field.logicalName}.precisionSource`, 'expected attribute, organization or currency on a money column');
  return source === 'organization' || source === 'currency' ? undefined : field.precision;
}

/** The state each status value belongs to, or `undefined` when the pairing is not established. */
export function statePairsOf(domain: { readonly id?: string; readonly values?: readonly number[]; readonly states?: unknown }): Readonly<Record<number, number>> | undefined {
  const states = domain.states;
  if (states === undefined) return undefined;
  const at = `domain(${String(domain.id)}).states`;
  if (!plain(states)) throw schemaInvalid(at, 'expected an object mapping status values to state values');
  for (const status of Object.keys(states)) if (!domain.values?.includes(Number(status)) || !Number.isSafeInteger(states[status])) throw schemaInvalid(`${at}.${status}`, 'a status must be a member of the domain and map to an integer state');
  return states as Readonly<Record<number, number>>;
}

/** Image capability of a binary column. `full` is `undefined` (unknown) unless the metadata said, and unknown is never `false`. */
export function imageFactsOf(column: { readonly kind: string; readonly logicalName: string; readonly full?: unknown; readonly primary?: unknown }): { readonly full?: boolean; readonly primary?: true } {
  if ((column.full !== undefined && (column.kind !== 'image' || typeof column.full !== 'boolean')) || (column.primary !== undefined && (column.kind !== 'image' || column.primary !== true))) throw schemaInvalid(`binary.${column.logicalName}`, 'full and primary apply only to an image column and must be true or false / true');
  return column as { readonly full?: boolean; readonly primary?: true };
}

const unsupported = (path: string): DataverseError => new DataverseError(`Schema facet at ${path} is not supported by this version of dataverse-weave; upgrade the package or regenerate the schema.`, { kind: 'configuration', code: 'SCHEMA_FACET_UNSUPPORTED', outcome: 'not-submitted' });

/** Tables an email may be regarding and tables each party column may reference, each with its bind navigation. Only the version-1 email facet exists; anything else throws. */
export function emailFacetOf(schema: { readonly entities?: object; readonly facets?: unknown }): { readonly regarding: Readonly<Record<string, string>>; readonly parties: Readonly<Partial<Record<'from' | 'to' | 'cc' | 'bcc', Readonly<Record<string, string>>>>> } | undefined {
  const facets = schema.facets;
  if (facets === undefined) return undefined;
  if (!plain(facets)) throw schemaInvalid('schema.facets', 'expected an object');
  for (const area of Object.keys(facets)) {
    if (area !== 'activities') throw unsupported(`schema.facets.${area}`);
    if (!plain(facets.activities)) throw schemaInvalid('schema.facets.activities', 'expected an object');
    for (const name of Object.keys(facets.activities)) if (name !== 'email') throw unsupported(`schema.facets.activities.${name}`);
  }
  const email = (facets.activities as Rec | undefined)?.email;
  if (email === undefined) return undefined;
  const path = 'schema.facets.activities.email';
  if (!plain(email)) throw schemaInvalid(path, 'expected an object');
  if (email.version !== 1) throw unsupported(`${path}.version`);
  const tables = (value: unknown, at: string): Readonly<Record<string, string>> => {
    if (!plain(value)) throw schemaInvalid(at, 'expected an object mapping tables to navigation properties');
    for (const table of Object.keys(value)) {
      if (!LOGICAL_NAME.test(table) || (schema.entities !== undefined && !Object.hasOwn(schema.entities, table))) throw schemaInvalid(`${at}.${table}`, 'a facet target must be a table of this schema');
      if (typeof value[table] !== 'string' || !NAVIGATION_NAME.test(value[table] as string)) throw schemaInvalid(`${at}.${table}`, 'expected a navigation property name');
    }
    return value as Readonly<Record<string, string>>;
  };
  if (!plain(email.parties)) throw schemaInvalid(`${path}.parties`, 'expected an object');
  for (const role of Object.keys(email.parties)) if (!known(ROLES, role)) throw schemaInvalid(`${path}.parties.${role}`, 'unknown party role');
  return { regarding: tables(email.regarding, `${path}.regarding`), parties: Object.fromEntries(Object.entries(email.parties).map(([role, value]) => [role, tables(value, `${path}.parties.${role}`)])) };
}
