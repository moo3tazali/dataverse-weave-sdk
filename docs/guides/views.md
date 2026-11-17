# Saved views

A view is a query that someone saved in Dataverse. System views (`savedquery`) belong to a table and ship with a solution. User views (`userquery`) belong to a person or team. `client.views` lists and reads their definitions and executes them, so an application can show the same results a model-driven app would, without copying the query into code.

## What to use, and why

Use a view when the query's owner is not your code: an administrator edits the filter, the columns or the order in the app, and your page follows. Use the [query builder](query-dsl.md) when your code owns the query and you want types.

That difference shapes the API. A view's columns are decided by the view, not by your generated types, so the SDK cannot infer a row type. Every execution takes a `decode` function that turns each row, given as unknown data, into the value you want. The decoder is where you decide what a missing column means.

A view can also return a table that is not in your generated client. The SDK refuses to type or resolve those rows, because it cannot do so honestly.

## System views

`views.system.list({ entity })` returns the definitions of a table's system views. A definition says whether it is the default and whether it is active. `execute` runs the definition you pass, or an id.

<!-- snippet: examples/reads/views.ts#views-system -->
```ts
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
```

Predefined views may omit a column when its value is null, instead of returning an explicit `null`. This is why the example checks each value with `typeof`. A missing key and a null value both mean "no value" here, which is the opposite of the choice made for ordinary reads, where an absent selected column is an error (see [reading data](reading-data.md)).

## User views

`views.user.get(id)` returns the definition, or `null` when the view does not exist or the caller cannot see it. A user view can return any table, so check `definition.entity` before decoding. When you execute with a table you know, pass it so the SDK can bind the endpoint.

<!-- snippet: examples/reads/views.ts#views-user -->
```ts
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
```

The result is a page with `items` and `hasNext`, like any other read, so check `hasNext` before treating the rows as the whole view. See [paging and counts](paging.md).

## Failure and recovery

Three failures are specific to views.

If the id does not name a view, the error is `VIEW_NOT_FOUND` (`kind: 'query'`). If the view returns a table outside your generated schema, the error is `VIEW_ENTITY_UNREGISTERED`, and nothing in the response can be typed. Regenerate the client with that table included, or read the data some other way. If your decoder throws or rejects a row, the error is `VIEW_DECODE_FAILED` (`kind: 'mapping'`) with the field path, and the row's values are never included in the message.

A view's definition can change while your code runs, since someone can edit it. A decoder that assumes columns the view no longer returns will fail on the next execution, and that is the point of having the decoder reject rather than guess: see [schema drift](schema-drift.md) for how to choose between failing and tolerating.

<!-- snippet: examples/reads/views.ts#failure-recovery -->
```ts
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
```

Executing a view reads data and changes nothing, so repeating it after an unknown outcome is safe. That does not extend to writes ([errors](errors.md)).

## What is not confirmed

The views engine follows Microsoft's documentation for executing predefined queries. Behavior with unusual view definitions, such as FetchXML with link entities or aggregates, has not been checked against a real organization in this release, and examples run against scripted responses. A decoder that checks every value defensively is the right defense for now.

## Platform references

Microsoft Learn describes saved and user queries: [retrieve and execute predefined queries](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/retrieve-and-execute-predefined-queries).
