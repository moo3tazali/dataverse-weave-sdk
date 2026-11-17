// #region get-by-id
import { guid, type DataverseClient } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
export async function readAccountName(client: DataverseClient<Schema>): Promise<string | null> {
  const accounts = client.entity(Account);
  const row = await accounts.get(guid<'account'>('00000000-0000-0000-0000-000000000001'));
  if (row === null) return null; // Dataverse reported "record not found": a missing record is not an error.
  return row.name; // string | null: the default projection is id, the primary name column and $meta.
}
// #endregion get-by-id

// #region select-basic
export async function readAccountSummary(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const row = await accounts.get(guid<'account'>('00000000-0000-0000-0000-000000000001'), (q) =>
    q.select('name', 'revenue', 'numberofemployees', 'industrycode'));
  if (row === null) return undefined;
  // Exactly the selected keys exist on the row type, plus id and $meta.
  return { id: row.id, name: row.name, revenue: row.revenue, employees: row.numberofemployees };
}
// #endregion select-basic

// #region select-all
export async function readEverything(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  const row = await accounts.get(guid<'account'>('00000000-0000-0000-0000-000000000001'), (q) => q.selectAll());
  return row?.createdon; // every readable scalar and lookup column; File and Image columns are never fields
}
// #endregion select-all

// #region primary-key
import type { Guid } from 'dataverse-weave';
export async function readByPrimaryKey(client: DataverseClient<Schema>, id: Guid<'account'>) {
  const accounts = client.entity(Account);
  const page = await accounts.query((q) => q.select('accountid', 'name').where((f) => f.eq('accountid', id)));
  return page.items[0]?.accountid; // Guid<'account'>: the key of this table, never null
}
// #endregion primary-key

// #region list-select
export async function listAccountNames(client: DataverseClient<Schema>): Promise<readonly (string | null)[]> {
  const page = await client.entity(Account).list({ select: ['name', 'accountnumber'] });
  return page.items.map((row) => row.name); // one page; page.hasNext says whether the service has more
}
// #endregion list-select

// #region read-values
export async function readValueShapes(client: DataverseClient<Schema>) {
  const row = await client.entity(Account).get(guid<'account'>('00000000-0000-0000-0000-000000000001'), (q) =>
    q.select('revenue', 'newFoundeddate', 'newAlarm', 'createdon', 'industrycode', 'primarycontactid', 'ownerid', 'versionnumber'));
  if (row === null) return undefined;
  const revenue = row.revenue; // DecimalString | null: exact text such as "1250.25", never a JavaScript number
  const founded = row.newFoundeddate; // DateOnlyString | null, for example "2026-10-03"
  const alarm = row.newAlarm; // WallClockString | null: the components are the value, no time zone is implied
  const created = row.createdon; // InstantString | null: a UTC instant
  const version = row.versionnumber; // Int64String | null: exact text, beyond Number.MAX_SAFE_INTEGER
  const industry = row.industrycode; // known choice | unknown-choice | null
  const industryNumber = industry === null ? null : 'kind' in industry ? industry.value : industry;
  const contact = row.primarycontactid; // { kind: 'resolved', entity: 'contact', id } | null
  const owner = row.ownerid; // polymorphic: 'resolved' with the target, or 'unresolved' when the service sent no target
  const ownerId = owner === null ? null : owner.id;
  const etag = row.$meta.etag; // present when the service sent one
  const display = row.$meta.formatted.revenue; // optional presentation text, never the canonical value
  return { revenue, founded, alarm, created, version, industryNumber, contact, ownerId, etag, display };
}
// #endregion read-values

// #region conditional-get
import type { Etag } from 'dataverse-weave';
export async function refreshIfChanged(client: DataverseClient<Schema>, known: Etag) {
  const accounts = client.entity(Account);
  const result = await accounts.get(guid<'account'>('00000000-0000-0000-0000-000000000001'), (q) => q.select('name'), {
    ifNoneMatch: known,
    formatted: false, // a conditional read cannot also ask for formatted annotations
  });
  switch (result.kind) {
    case 'not-modified': return undefined; // 304: the cached copy is current
    case 'not-found': return null; // the record was deleted since it was cached
    case 'found': return result.row; // a new version with a new $meta.etag
  }
}
// #endregion conditional-get

// #region failure-recovery
import { isDataverseError } from 'dataverse-weave';
export type ReadRecovery =
  | { readonly action: 'fix-the-call' } // rejected before anything was sent: a programming or configuration error
  | { readonly action: 'regenerate-or-decode' } // the service answered, but not what the generated metadata promised
  | { readonly action: 'wait-then-read-again'; readonly afterMs?: number } // safe for a read; the SDK already retried within its policy
  | { readonly action: 'rethrow' };
export function recoveryFor(error: unknown): ReadRecovery {
  if (!isDataverseError(error)) return { action: 'rethrow' };
  const { kind, outcome, retryAfterMs } = error.details;
  if (kind === 'query' && outcome === 'not-submitted') return { action: 'fix-the-call' };
  if (kind === 'mapping' && outcome === 'succeeded') return { action: 'regenerate-or-decode' };
  if (kind === 'throttled' || kind === 'transport') return retryAfterMs === undefined ? { action: 'wait-then-read-again' } : { action: 'wait-then-read-again', afterMs: retryAfterMs };
  return { action: 'rethrow' };
}
export async function readNameOrReport(client: DataverseClient<Schema>) {
  try {
    const row = await client.entity(Account).get(guid<'account'>('00000000-0000-0000-0000-000000000001'), (q) => q.select('name', 'revenue'));
    return { ok: true as const, name: row?.name ?? null };
  } catch (error) {
    return { ok: false as const, recovery: recoveryFor(error) };
  }
}
// #endregion failure-recovery
