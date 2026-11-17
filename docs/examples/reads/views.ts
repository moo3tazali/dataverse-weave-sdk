// #region views-system
import { guid, type DataverseClient, type Guid } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
export async function runDefaultAccountView(client: DataverseClient<Schema>) {
  const definitions = await client.views.system.list({ entity: Account }); // savedquery rows whose returnedtypecode is "account"
  const view = definitions.items.find((definition) => definition.isDefault === true && definition.active);
  if (view === undefined) return undefined;
  const page = await client.views.system.execute(view, {
    // A view's projection is decided by the view, not by generated types, so the decoder is required.
    decode: (row) => ({
      name: typeof row.name === 'string' ? row.name : null, // a predefined view may omit a null-valued column entirely
      accountId: typeof row.accountid === 'string' ? guid<'account'>(row.accountid) : null,
    }),
  });
  return { view: view.name, rows: page.items, hasMore: page.hasNext };
}
// #endregion views-system

// #region views-user
export async function runSavedUserView(client: DataverseClient<Schema>) {
  const viewId = guid<'userquery'>('00000000-0000-0000-0000-000000000009');
  const definition = await client.views.user.get(viewId); // null when the view does not exist or is not visible to the caller
  if (definition === null) return undefined;
  if (definition.entity !== 'account') return undefined; // the view can return any table: check before decoding
  const page = await client.views.user.execute(definition, {
    entity: Account,
    decode: (row) => (typeof row.name === 'string' ? row.name : null),
  });
  return page.items;
}
// #endregion views-user

// #region failure-recovery
import { isDataverseError } from 'dataverse-weave';
export async function executeOrExplain(client: DataverseClient<Schema>, id: Guid<'savedquery'>): Promise<string> {
  try {
    const page = await client.views.system.execute(id, { decode: (row) => (typeof row.name === 'string' ? row.name : null) });
    return `${page.items.length} rows`;
  } catch (error) {
    if (isDataverseError(error, 'query') && error.details.code === 'VIEW_ENTITY_UNREGISTERED') {
      // The view returns a table that is not in the generated schema, so its rows cannot be typed or resolved. Regenerate with that table.
      return 'view returns a table outside the generated schema';
    }
    if (isDataverseError(error, 'query') && error.details.code === 'VIEW_NOT_FOUND') return 'no such view';
    if (isDataverseError(error, 'mapping') && error.details.code === 'VIEW_DECODE_FAILED') {
      return `your decoder rejected row ${(error.details.fieldPath ?? []).join('.')}`; // the row's values are never included
    }
    throw error;
  }
}
// #endregion failure-recovery
