// #region host-functions
import { currentUserId, loading, navigation, openUrl } from 'dataverse-weave/xrm';
import { Account, schema } from '../../../dataverse.generated/index.js';

export async function openMyReport(host: Xrm.XrmStatic, accountId: string) {
  const userId = currentUserId(host); // Guid<'systemuser'>
  await loading(host).run('Opening the report', async () => {
    openUrl(host, `/WebResources/example_report.html?data=${encodeURIComponent(`${accountId},${userId}`)}`, { width: 800, height: 600 });
  });
}

export function newAccount(host: Xrm.XrmStatic) {
  // navigation, app and utility take the schema, because they check the tables you name.
  return navigation(host, schema).openForm(Account);
}
// #endregion host-functions

// #region core-context
import { createXrmContext } from '../../../dataverse.generated/scopes/account-form/xrm.js';
import { AccountMainForm } from '../../../dataverse.generated/scopes/account-form/forms/account-main.js';

export function onLoad(event: Xrm.Events.EventContext) {
  const xrm = createXrmContext({});
  const form = xrm.form(event, AccountMainForm);
  form.control('name').setDisabled(form.field('statecode').getValue() !== 0);
}
// #endregion core-context
