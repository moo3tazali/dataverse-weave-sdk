// #region grid-imports
import type { CommandContext, XrmContext } from 'dataverse-weave/xrm';
import { type Schema } from '../../../dataverse.generated/index.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
// #endregion grid-imports

// #region grid-onchange
// Editable grid OnChange: the row comes from this event's context, and the column names are the descriptor's attributes.
export function onEditableRowChange(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext): void {
  const row = xrm.editableGridRow(executionContext, AccountMainForm);
  const name = row.attribute('name');
  if (name.getValue() === null) {
    name.getRequiredLevel(); // reads the column's requirement; the host decides what the grid shows
    name.setValue('Unnamed account');
  }
}
// #endregion grid-onchange

// #region grid-command
// Ribbon command: one handler serves a form button and a grid button, and reads the grid only when the primary control is a grid.
export function onSelectedRowsCommand(xrm: XrmContext<Schema>, primary: Xrm.FormContext | Xrm.Controls.GridControl, selectedIds: readonly string[]): number {
  const command: CommandContext = xrm.commandContext(primary, selectedIds);
  if (command.grid === undefined) return 0; // a form primary control has no grid handle
  return command.selectedItemIds.length;
}
// #endregion grid-command
