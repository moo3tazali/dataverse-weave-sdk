# Quick views and subgrids

Quick views and subgrids show related data on a form, and the SDK treats both as read-mostly host evidence. A quick view shows a few fields of a related record; a subgrid lists related rows. Neither is a data source you query: when you need the full record, fetch it with the data client. Both come from the form descriptor, so their names type-check and a quick view's field names are limited to the fields the descriptor declares. Bind the form first (see [typed forms](forms.md)).

<!-- snippet: examples/xrm/dom/quick-views.ts#qv-imports -->
```ts
import { isDataverseError } from 'dataverse-weave';
import type { Disposer, FormHandle, XrmContext } from 'dataverse-weave/xrm';
import { Contact, type Schema } from '../../../dataverse.generated/index.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
type AccountForm = FormHandle<typeof AccountMainForm>;
```

## Quick views

A quick view is declared with its related table and the fields the form shows. You get `isLoaded()` and a `field(name)` that returns a read-only typed getter: only `kind` and `getValue` exist, because a quick view is a view and has no setter. Reading before the quick view has loaded is an error, not an empty value, so nothing unloaded is ever reported as data.

<!-- snippet: examples/xrm/dom/quick-views.ts#qv-read -->
```ts
export function primaryContactEmail(form: AccountForm): string | null | undefined {
  const view = form.tryQuickView('PrimaryContact'); // undefined when the host form has no such quick view
  if (view === undefined || !view.isLoaded()) return undefined; // not loaded yet: there is nothing to read
  return view.field('emailaddress1').getValue(); // a read-only typed getter; the view declares which fields exist
}
```

In a Node test, the fake host starts every quick view unloaded and loads it on request:

<!-- snippet: examples/xrm/dom/quick-views.ts#qv-test -->
```ts
export function quickViewInTest(): readonly (string | null | undefined)[] {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const form = host.context.form(host.form.context, AccountMainForm);
  const before = primaryContactEmail(form); // undefined: the quick view has not loaded
  host.form.loadQuickView('PrimaryContact', { emailaddress1: 'contact@example.test' });
  return [before, primaryContactEmail(form)]; // [undefined, 'contact@example.test']
}
```

FormXML cannot name the fields of a quick view, because they belong to a different form, so a quick view in a FormXML-derived form must be declared in the codegen config. See [FormXML](formxml.md#what-cannot-be-derived).

## Subgrids

`form.subgrid(name)` returns a grid handle. When the descriptor names the subgrid's target, the handle is typed to it, and every selected row is checked against that target. When it does not, the handle is `GridHandle<string>` and the entity name stays a plain string. The handle also reads and sets the subgrid's visibility with `getVisible()` and `setVisible(boolean)`, and moves focus with `setFocus()`. `getVisible` returns the host's boolean and a non-boolean host answer is `HOST_RESULT_INVALID`; `setVisible` refuses a non-boolean as `XRM_ARGUMENT_INVALID` before the host is called. These are inherited Microsoft control members applied to the subgrid; the SDK does not add a rule to them beyond the argument and result checks.

A selected row is `{ entity, id, ref, primaryAttributeValue(), columnNames() }`: the row's table, its typed id, a reference, and two lazy reads of the row entity. `primaryAttributeValue()` returns the documented `gridEntity.getPrimaryAttributeValue()` string (https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/grids/gridentity/getprimaryattributevalue). `columnNames()` returns the logical names from `gridEntity.columns` (https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/grids/gridattribute), and never reads cell values. The row is lightweight evidence. It carries no ETag, no formatted value and no exact numeric, and it is never a complete record.

<!-- snippet: examples/xrm/dom/quick-views.ts#subgrid-selection -->
```ts
export function selectedContactIds(form: AccountForm): readonly string[] {
  const grid = form.subgrid('Contacts'); // GridHandle<'contact'>: the descriptor proved the target
  return grid.selectedRows().map((row) => row.id); // Guid<'contact'>, the row's own identity
}
```

<!-- snippet: examples/xrm/dom/quick-views.ts#subgrid-state -->
```ts
export function describeSubgrid(form: AccountForm): { readonly total: number; readonly selected: number; readonly names: readonly (string | undefined)[] } {
  const grid = form.subgrid('Contacts');
  return {
    total: grid.rowCount, // read live from the host on every access
    selected: grid.selectedCount(),
    names: grid.selectedRows().map((row) => row.primaryAttributeValue()), // the documented primary column value
  };
}
```

When you need more than the row's identity, fetch it with the context's data client:

<!-- snippet: examples/xrm/dom/quick-views.ts#subgrid-fetch -->
```ts
export async function loadSelectedContacts(xrm: XrmContext<Schema>, form: AccountForm) {
  const rows = form.subgrid('Contacts').selectedRows(); // lightweight host evidence, not records
  return Promise.all(rows.map((row) => xrm.client.entity(Contact).get(row.id))); // full data comes from the data client
}
```

<!-- snippet: examples/xrm/dom/quick-views.ts#subgrid-untyped -->
```ts
export function dynamicSubgridTargets(form: AccountForm): readonly string[] {
  const grid = form.subgrid('Anything'); // no target in the descriptor: GridHandle<string>
  return grid.selectedRows().map((row) => row.entity); // the entity name stays a plain string
}
```

`refresh()` asks the host to reload the grid and `onLoad` reports when it has loaded; see [events](events.md) for disposers.

<!-- snippet: examples/xrm/dom/quick-views.ts#subgrid-refresh -->
```ts
export function refreshContacts(form: AccountForm): Disposer {
  const grid = form.subgrid('Contacts');
  grid.refresh();
  return grid.onLoad(() => undefined);
}
```

### A grid outside a form

A ribbon command on a grid receives the grid control, not a form. `xrm.grid(control, descriptor?)` returns the same handle. Pass a table descriptor to type it, and every selected row must match.

<!-- snippet: examples/xrm/dom/quick-views.ts#grid-command -->
```ts
export function selectedCount(xrm: XrmContext<Schema>, primaryControl: Xrm.Controls.GridControl): number {
  const grid = xrm.grid(primaryControl, Contact); // a ribbon command passes the grid control it ran on
  return grid.selectedCount();
}
```

<!-- snippet: examples/xrm/dom/quick-views.ts#grid-test -->
```ts
export function gridInTest(): readonly number[] {
  const host = createXrmTestHost({ schema });
  const fake = host.createGrid([{ entity: 'contact', id: '00000000-0000-0000-0000-000000000002', name: 'Example Contact' }]);
  fake.select([{ entity: 'contact', id: '00000000-0000-0000-0000-000000000002' }]);
  return [selectedCount(host.context, fake.control), host.context.grid(fake.control).selectedRows().length]; // [1, 1]
}
```

## Failure and recovery

The failures are about timing and drift. Handle the ones the user can recover from and let the rest surface.

| Situation | Code | Recovery |
| --- | --- | --- |
| Reading a quick view field before it loaded | `FORM_QUICKVIEW_NOT_LOADED` | check `isLoaded()` first, or read after the quick view's data is available |
| The host form has no such quick view | `FORM_QUICKVIEW_MISSING` | use `tryQuickView`, or regenerate the form |
| The host form has no such subgrid | `FORM_SUBGRID_MISSING` | use `trySubgrid`, or regenerate the form |
| A selected row's table differs from the typed target | `HOST_RESULT_INVALID` | declare the correct target, or use the untyped handle |
| The host has no grid for the control yet | `HOST_CAPABILITY_UNAVAILABLE` | try again on the subgrid's load event |

<!-- snippet: examples/xrm/dom/quick-views.ts#qv-failure -->
```ts
export function readBeforeLoad(form: AccountForm): string {
  try {
    return form.quickView('PrimaryContact').field('fullname').getValue() ?? 'empty';
  } catch (error) {
    if (isDataverseError(error) && error.details.code === 'FORM_QUICKVIEW_NOT_LOADED') return 'not loaded';
    throw error;
  }
}
```

<!-- snippet: examples/xrm/dom/quick-views.ts#subgrid-failure -->
```ts
export function subgridOrNothing(form: AccountForm): number | undefined {
  const grid = form.trySubgrid('Contacts'); // undefined when the host form has no such subgrid control
  if (grid === undefined) return undefined;
  try {
    return grid.selectedCount();
  } catch (error) {
    // HOST_CAPABILITY_UNAVAILABLE: the subgrid exists but its grid is not ready; try again on the grid's load event.
    if (isDataverseError(error) && error.details.code === 'HOST_CAPABILITY_UNAVAILABLE') return undefined;
    throw error;
  }
}
```

Whether a subgrid exposes its grid immediately after the form loads is a host timing detail that has only been exercised with the fake host so far. Register `onLoad` for work that needs rows, rather than assuming they exist at form load. The code list is in the [XRM host guide](host-guide.md).

## Editable grid rows and ribbon commands

An editable grid's OnChange handler reads the selected row with `xrm.editableGridRow(context, descriptor)`. With the form descriptor, each column name must be one of its attributes; a name outside the descriptor is a compile error and `FORM_MEMBER_UNKNOWN` at runtime. Without a descriptor the column stays a plain string.

Column values are the host shapes Microsoft documents for `GridAttribute.getValue` and `setValue`: a string, number or boolean; a `Date` for a datetime column; `null` to clear; a choice number; an array of choice numbers for a multi-choice column; and an array of `{ id, name, entityType }` for a lookup, which is always an array even for one lookup. On read, a lookup `id` is a normalized GUID; on write the SDK sends it in the braced form the host documents. A host answer of another shape is `HOST_RESULT_INVALID`, and a value the host cannot take is `FIELD_VALUE_INVALID` and never reaches the host. A grid cell's `getDisabled` answers `HOST_RESULT_INVALID` for a non-boolean host answer.

Value types are not correlated per column. `getValue()` returns, and `setValue()` accepts, the whole `EditableGridValue` union for every column; the descriptor constrains column names only. The form descriptor describes the form's own table, while an editable subgrid's rows usually belong to another table, so deriving a column's value type from it could be wrong. Narrow the value yourself (for example with `instanceof Date` or `Array.isArray`) before using it.

<!-- snippet: examples/xrm/dom/grid.ts#grid-onchange -->
```ts
// Editable grid OnChange: the row comes from this event's context, and the column names are the descriptor's attributes.
export function onEditableRowChange(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext): void {
  const row = xrm.editableGridRow(executionContext, AccountMainForm);
  const name = row.attribute('name');
  if (name.getValue() === null) {
    name.getRequiredLevel(); // reads the column's requirement; the host decides what the grid shows
    name.setValue('Unnamed account');
  }
}
```

A ribbon command receives its primary control and selected ids. `xrm.commandContext` returns a form context, where `grid` is `undefined`, or a grid context, where `grid` is the grid handle and `selectedItemIds` is read-only. Use the union overload when one handler serves both buttons.

<!-- snippet: examples/xrm/dom/grid.ts#grid-command -->
```ts
// Ribbon command: one handler serves a form button and a grid button, and reads the grid only when the primary control is a grid.
export function onSelectedRowsCommand(xrm: XrmContext<Schema>, primary: Xrm.FormContext | Xrm.Controls.GridControl, selectedIds: readonly string[]): number {
  const command: CommandContext = xrm.commandContext(primary, selectedIds);
  if (command.grid === undefined) return 0; // a form primary control has no grid handle
  return command.selectedItemIds.length;
}
```
