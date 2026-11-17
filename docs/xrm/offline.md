# Mobile offline store

`createMobileOffline(xrm)` wraps `Xrm.WebApi.offline`, the native record store of the Power Apps mobile client while it works offline. It is optional and you select it explicitly. It is not one of the `XrmContext` members, `xrm.client` is unchanged, and an app that does not import it pays no bytes for it.

<!-- snippet: examples/xrm/dom/offline.ts#offline-imports -->
```ts
import { guid, isDataverseError } from 'dataverse-weave';
import { createMobileOffline, type XrmContext } from 'dataverse-weave/xrm';
import { Account, type Schema } from '../../../dataverse.generated/index.js';
```

The wrapper validates input before the host is called, makes exactly one host call per method, and validates the host answer. It never sends a network request, never falls back to `xrm.client`, never retries or replays a write, and never caches a host result. There is no local store and no sync engine in the SDK: the store, its synchronization and its profile belong to the mobile client.

## Use it

Entity parameters are table descriptors from the schema you gave `createXrmContext`; ids are the typed `Guid` of that table.

<!-- snippet: examples/xrm/dom/offline.ts#offline-crud -->
```ts
export async function renameOffline(xrm: XrmContext<Schema>): Promise<string | undefined> {
  const offline = createMobileOffline(xrm); // explicit selection; xrm.client is unchanged
  if (!offline.isAvailable(Account)) return undefined; // the table is not in the user's mobile offline profile
  const created = await offline.create(Account, { name: 'Example' }); // { entityType: 'account', id: Guid<'account'> }
  await offline.update(Account, created.id, { name: 'Renamed' });
  const row = await offline.retrieve(Account, created.id, '?$select=name');
  return typeof row.name === 'string' ? row.name : undefined; // rows are unknown: check before use
}
```

| Method | Host call | Returns |
| --- | --- | --- |
| `isAvailable(entity)` | `isAvailableOffline(logicalName)` | `boolean`, synchronous, as the host documents it |
| `create(entity, data)` | `createRecord(logicalName, data)` | `Promise<{ entityType, id }>` |
| `retrieve(entity, id, options?)` | `retrieveRecord(logicalName, id, options)` | `Promise` of a frozen row |
| `retrieveMultiple(entity, options?, maxPageSize?)` | `retrieveMultipleRecords(logicalName, options, maxPageSize)` | `Promise<{ entities, nextLink? }>` |
| `update(entity, id, data)` | `updateRecord(logicalName, id, data)` | `Promise<{ entityType, id }>` |
| `delete(entity, id)` | `deleteRecord(logicalName, id)` | `Promise<{ entityType, id }>` |

A missing `Xrm.WebApi.offline` (any client without a mobile offline store) or a missing method is `HOST_CAPABILITY_UNAVAILABLE`, read at each call. `isAvailable` throws it; it never answers `false` for a host that has no offline store. A non-boolean answer is `HOST_RESULT_INVALID`. The returned `id` must be a GUID and the returned `entityType` must be the table you asked for, otherwise the answer is `HOST_RESULT_INVALID`.

## Payloads

`data` is a plain object in the Web API body shape, for example `'primarycontactid@odata.bind': '/contacts(<id>)'`. It is deliberately not typed from the schema: which columns and relationships an offline profile supports depends on the host and the profile. The SDK accepts plain objects and arrays of strings, finite numbers, booleans, `null` and native `Date` values, up to a bounded depth. Prototype keys, accessors, class instances, functions, `undefined`, `NaN` and cycles are `XRM_ARGUMENT_INVALID` before the host is called. The host receives a copy.

Offline, the host runs only basic validation: the column exists and is lower case, the data type matches, the GUID is not already used, the related table is offline enabled and the record exists. Creating related rows in one create, many-to-many `$expand` and creating a record with a primary image are not supported by the host.

## Queries

`options` is empty or starts with `?`. Only options that Microsoft documents as supported offline are accepted; anything else is `XRM_ARGUMENT_INVALID` before the host is called.

| Method | Accepted |
| --- | --- |
| `retrieve` | `$select`, `$expand` (offline: only a nested `$select` inside the `$expand`) |
| `retrieveMultiple` | `$select`, `$top`, `$filter`, `$expand` (nested `$select` only), `$orderby`, the `$skiptoken` that a `nextLink` carries, or a single `fetchXml=` query (do not encode it) |

<!-- snippet: examples/xrm/dom/offline.ts#offline-query -->
```ts
export async function firstPageOffline(xrm: XrmContext<Schema>): Promise<number> {
  const offline = createMobileOffline(xrm);
  const page = await offline.retrieveMultiple(Account, '?$select=name', 10); // 10 rows per page
  // Continue with the query part of the host's own nextLink, unchanged, and the same page size.
  if (page.nextLink !== undefined) await offline.retrieveMultiple(Account, page.nextLink.slice(page.nextLink.indexOf('?')), 10);
  return page.entities.length;
}
```

`retrieveMultiple(entity, options?, maxPageSize?)` also takes the documented page size, a positive safe integer; anything else is `XRM_ARGUMENT_INVALID` before the host is called. The host call is positional, so a page size without options passes `undefined` for the options, and an omitted page size is not passed at all. When you continue with a `nextLink`, use the same `maxPageSize` as the first request.

Two documented host limits are not checked by the SDK because they depend on the data. OData string options do not support the column types `MultiSelectPicklist`, `File`, `Image`, `ManagedProperty`, `CalendarRules`, `PartyList` and `Virtual` (use FetchXML for them), and grouping and aggregation are not supported in mobile offline. Offline lookups are selected and filtered by the navigation property name, not by `_name_value`. The FetchXML paging cookie is not supported offline and is not returned. Rows are `unknown`: the SDK does not invent their shape.

## Failures

<!-- snippet: examples/xrm/dom/offline.ts#offline-failure -->
```ts
export async function deleteOffline(xrm: XrmContext<Schema>): Promise<'deleted' | 'unknown'> {
  const offline = createMobileOffline(xrm);
  try {
    await offline.delete(Account, guid(Account, '00000000-0000-0000-0000-000000000003'));
    return 'deleted';
  } catch (error) {
    // The write is never retried. A rejected write has outcome 'unknown': the offline store may or may not hold the change.
    if (isDataverseError(error) && error.details.outcome === 'unknown') return 'unknown';
    throw error;
  }
}
```

A host rejection is `HOST_OPERATION_FAILED` and carries no host text, payload or row value. A failed read has outcome `failed`; a failed or malformed write has outcome `unknown`. A descriptor outside the schema is `FORM_SCHEMA_MISMATCH`, and a value that is not a descriptor is `FORM_DESCRIPTOR_INVALID`.

## context.client vs Xrm.WebApi.online

`xrm.client` is the online data abstraction and stays that way; the offline store does not clone `Xrm.WebApi.online`. The important differences:

- `xrm.client` sends HTTP through the injected `fetch` and refuses with `HOST_OFFLINE` while the host is offline. The offline store sends no request and works only through the mobile client's local store.
- `xrm.client` has typed selections, exact Int64, Decimal and Money values, and payloads typed from the schema. The offline store takes untyped Web API bodies and returns `unknown` rows.
- `xrm.client` has query builders, batch, upsert, alternate keys, FetchXML, Search and SQL. The offline store has the six host methods only.
- `xrm.client` talks to the server, which applies business validation. Offline writes get only basic validation; business rules run when the mobile client synchronizes.
- The same table can answer differently: the user's offline profile decides which tables and columns exist offline.
- Nothing switches between them. You choose the store at each call site, and a failed offline call is never retried online.

## Limits

- Native store only: the SDK keeps no copy, queue or sync state, and it does not start or observe synchronization.
- Tables and columns depend on the user's mobile offline profile; use `isAvailable` before relying on a table.
- No server business validation offline.
- Verified with a synthetic host only. Real mobile offline end-to-end validation has not been run.
