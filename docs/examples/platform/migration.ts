// #region imports
import { decimalToNumber, requireEtag, type Guid } from 'dataverse-weave';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
// #endregion imports

// #region local-adapter
// A temporary, application-owned adapter: it keeps legacy callers compiling while they move to the SDK's row shape.
// Give every adapter a removal criterion (for example "no importer of LegacyAccount remains") and a date.
export interface LegacyAccount {
  readonly Id: string;
  readonly name: string | null;
  readonly revenue: number | null;
  readonly etag: string | null;
}
export async function getLegacyAccount(client: Client, id: Guid<'account'>): Promise<LegacyAccount | null> {
  const row = await client.entity(Account).get(id, (q) => q.select('name', 'revenue'));
  if (row === null) return null;
  return {
    Id: row.id,
    name: row.name,
    // The legacy shape used a JavaScript number. The conversion is explicit, lossy by agreement and confined to this adapter.
    revenue: row.revenue === null ? null : decimalToNumber(row.revenue, true),
    etag: row.$meta.etag ?? null,
  };
}
// #endregion local-adapter

// #region list-needs-a-select
export async function listAccounts(client: Client) {
  const accounts = client.entity(Account);
  // list() returns the identifier, the primary name column and $meta, and nothing else.
  const defaults = await accounts.list();
  const first = defaults.items[0];
  // @ts-expect-error revenue was not selected, so it is not on the row type. Callers that relied on full rows must now ask for columns.
  void first?.revenue;
  return accounts.list({ select: ['name', 'revenue'] });
}
// #endregion list-needs-a-select

// #region lookup-reads
export async function readOwnerFields(client: Client, id: Guid<'account'>) {
  const row = await client.entity(Account).get(id, (q) => q.select('name', 'primarycontactid'));
  const contact = row?.primarycontactid;
  // A lookup is null, or an object with a kind. Its display text is not on the lookup: it lives in $meta.formatted, when Dataverse supplied it.
  return contact?.kind === 'resolved' ? { id: contact.id, label: row?.$meta.formatted.primarycontactid } : undefined;
}
// #endregion lookup-reads

// #region etag-is-optional
export async function renameIfVersionKnown(client: Client, id: Guid<'account'>, name: string) {
  const accounts = client.entity(Account);
  const row = await accounts.get(id, (q) => q.select('name'));
  if (row === null) return 'missing' as const;
  // $meta.etag is optional. requireEtag throws a TypeError locally, before any write is sent, when it is absent, so a version check is never silently skipped.
  await accounts.update(id, { name }, { ifMatch: requireEtag(row) });
  return 'updated' as const;
}
// #endregion etag-is-optional
