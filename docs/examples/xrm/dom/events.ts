// #region events-imports
import type { Disposer, FormHandle, XrmContext } from 'dataverse-weave/xrm';
import { type Schema } from '../../../dataverse.generated/index.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
type AccountForm = FormHandle<typeof AccountMainForm>;
// #endregion events-imports
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { schema } from '../../../dataverse.generated/index.js';

// #region events-onchange
export function lockNameWhenIndustryIsSet(xrm: XrmContext<Schema>, form: AccountForm): Disposer {
  return form.field('industrycode').onChange((context) => {
    // Bind again from this event's context: contexts are valid for the event that delivered them.
    const current = xrm.form(context, AccountMainForm);
    current.control('name').setDisabled(current.field('industrycode').getValue() !== null);
  });
}
// #endregion events-onchange

// #region events-fire
export function setQuietlyThenLoudly(): readonly number[] {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const form = host.context.form(host.form.context, AccountMainForm);
  let fired = 0;
  const stop = form.field('name').onChange(() => { fired += 1; });
  form.field('name').setValue('Quiet'); // setValue never fires OnChange by itself
  form.field('name').setValue('Loud', { fireOnChange: true }); // exactly one OnChange after a successful set
  stop(); // the disposer removes the exact handler once; calling it again does nothing
  stop();
  form.field('name').setValue('After', { fireOnChange: true });
  return [fired, host.liveHandlerCount]; // [1, 0]
}
// #endregion events-fire

// #region events-form-lifecycle
export function registerLifecycle(form: AccountForm, log: (message: string) => void): Disposer {
  const offLoad = form.onDataLoad(() => log('data loaded'));
  const offSave = form.onSave(() => log('saving'));
  return () => {
    offLoad();
    offSave();
  };
}
// #endregion events-form-lifecycle

// #region events-guard-save
export function guardSave(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext): void {
  const execution = xrm.execution(executionContext);
  const form = xrm.form(executionContext, AccountMainForm);
  if (form.field('name').getValue() === null) {
    execution.preventDefault(); // synchronously, before any await
    form.notifications.set({ id: 'name-required', level: 'ERROR', message: 'Enter an account name.' });
  }
}
// #endregion events-guard-save

// #region events-guard-save-test
export function guardSaveBlocksAnEmptyName(): boolean {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const save = host.createExecutionContext('save');
  guardSave(host.context, save.context);
  return save.defaultPrevented; // true: the name is empty
}
// #endregion events-guard-save-test

// #region events-async-save
export async function checkNameOnSave(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext, isFree: (name: string) => Promise<boolean>): Promise<void> {
  const execution = xrm.execution(executionContext);
  execution.disableAsyncTimeout(); // before the first await, as the host requires
  execution.preventDefaultOnError(); // a failure in this handler stops the save
  const form = xrm.form(executionContext, AccountMainForm);
  const name = form.field('name').getValue();
  if (name !== null && !(await isFree(name))) {
    form.notifications.set({ id: 'name-taken', level: 'WARNING', message: 'Another account uses this name.' });
  }
}
// #endregion events-async-save

// #region events-prefilter
export function onlyActiveContacts(form: AccountForm): Disposer {
  const lookup = form.field('primarycontactid');
  return lookup.preSearch(() => {
    lookup.addCustomFilter('<filter type="and"><condition attribute="statecode" operator="eq" value="0"/></filter>');
  });
}
// #endregion events-prefilter

// #region events-prefilter-test
export function prefilterInTest(): number {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const form = host.context.form(host.form.context, AccountMainForm);
  const stop = onlyActiveContacts(form);
  host.form.control('primarycontactid').firePreSearch();
  stop();
  return host.form.control('primarycontactid').customFilters.length; // 1; the handler was registered once and removed once
}
// #endregion events-prefilter-test

// #region events-grid-load
export function refreshWhenSubgridLoads(form: AccountForm, onRows: (count: number) => void): Disposer {
  const grid = form.subgrid('Contacts');
  return grid.onLoad(() => onRows(grid.rowCount));
}
// #endregion events-grid-load
