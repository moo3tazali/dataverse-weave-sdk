// #region qv-imports
import { isDataverseError } from 'dataverse-weave';
import type { Disposer, FormHandle, XrmContext } from 'dataverse-weave/xrm';
import { Contact, type Schema } from '../../../dataverse.generated/index.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
type AccountForm = FormHandle<typeof AccountMainForm>;
// #endregion qv-imports
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { schema } from '../../../dataverse.generated/index.js';

// #region qv-read
export function primaryContactEmail(form: AccountForm): string | null | undefined {
  const view = form.tryQuickView('PrimaryContact'); // undefined when the host form has no such quick view
  if (view === undefined || !view.isLoaded()) return undefined; // not loaded yet: there is nothing to read
  return view.field('emailaddress1').getValue(); // a read-only typed getter; the view declares which fields exist
}
// #endregion qv-read

// #region qv-failure
export function readBeforeLoad(form: AccountForm): string {
  try {
    return form.quickView('PrimaryContact').field('fullname').getValue() ?? 'empty';
  } catch (error) {
    if (isDataverseError(error) && error.details.code === 'FORM_QUICKVIEW_NOT_LOADED') return 'not loaded';
    throw error;
  }
}
// #endregion qv-failure

// #region qv-test
export function quickViewInTest(): readonly (string | null | undefined)[] {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const form = host.context.form(host.form.context, AccountMainForm);
  const before = primaryContactEmail(form); // undefined: the quick view has not loaded
  host.form.loadQuickView('PrimaryContact', { emailaddress1: 'contact@example.test' });
  return [before, primaryContactEmail(form)]; // [undefined, 'contact@example.test']
}
// #endregion qv-test

// #region subgrid-selection
export function selectedContactIds(form: AccountForm): readonly string[] {
  const grid = form.subgrid('Contacts'); // GridHandle<'contact'>: the descriptor proved the target
  return grid.selectedRows().map((row) => row.id); // Guid<'contact'>, the row's own identity
}
// #endregion subgrid-selection

// #region subgrid-fetch
export async function loadSelectedContacts(xrm: XrmContext<Schema>, form: AccountForm) {
  const rows = form.subgrid('Contacts').selectedRows(); // lightweight host evidence, not records
  return Promise.all(rows.map((row) => xrm.client.entity(Contact).get(row.id))); // full data comes from the data client
}
// #endregion subgrid-fetch

// #region subgrid-state
export function describeSubgrid(form: AccountForm): { readonly total: number; readonly selected: number; readonly names: readonly (string | undefined)[] } {
  const grid = form.subgrid('Contacts');
  return {
    total: grid.rowCount, // read live from the host on every access
    selected: grid.selectedCount(),
    names: grid.selectedRows().map((row) => row.primaryAttributeValue()), // the documented primary column value
  };
}
// #endregion subgrid-state

// #region subgrid-untyped
export function dynamicSubgridTargets(form: AccountForm): readonly string[] {
  const grid = form.subgrid('Anything'); // no target in the descriptor: GridHandle<string>
  return grid.selectedRows().map((row) => row.entity); // the entity name stays a plain string
}
// #endregion subgrid-untyped

// #region subgrid-refresh
export function refreshContacts(form: AccountForm): Disposer {
  const grid = form.subgrid('Contacts');
  grid.refresh();
  return grid.onLoad(() => undefined);
}
// #endregion subgrid-refresh

// #region grid-command
export function selectedCount(xrm: XrmContext<Schema>, primaryControl: Xrm.Controls.GridControl): number {
  const grid = xrm.grid(primaryControl, Contact); // a ribbon command passes the grid control it ran on
  return grid.selectedCount();
}
// #endregion grid-command

// #region grid-test
export function gridInTest(): readonly number[] {
  const host = createXrmTestHost({ schema });
  const fake = host.createGrid([{ entity: 'contact', id: '00000000-0000-0000-0000-000000000002', name: 'Example Contact' }]);
  fake.select([{ entity: 'contact', id: '00000000-0000-0000-0000-000000000002' }]);
  return [selectedCount(host.context, fake.control), host.context.grid(fake.control).selectedRows().length]; // [1, 1]
}
// #endregion grid-test

// #region subgrid-failure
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
// #endregion subgrid-failure
