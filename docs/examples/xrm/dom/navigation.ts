// #region nav-imports
import { guid, isDataverseError, ref } from 'dataverse-weave';
import type { XrmContext } from 'dataverse-weave/xrm';
import { Account, Contact, type Schema } from '../../../dataverse.generated/index.js';
// #endregion nav-imports
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { schema } from '../../../dataverse.generated/index.js';

// #region nav-open-form
export async function openContact(xrm: XrmContext<Schema>) {
  const contactId = guid(Contact, '00000000-0000-0000-0000-000000000002'); // the id is correlated with its table
  const opened = await xrm.navigation.openForm(Contact, { id: contactId });
  return opened.savedEntityReference; // EntityRef[], empty when nothing was saved
}
// #endregion nav-open-form

// #region nav-create-from
export function newContactForAccount(xrm: XrmContext<Schema>) {
  const accountId = guid(Account, '00000000-0000-0000-0000-000000000001');
  return xrm.navigation.openForm(Contact, { createFromEntity: ref(Account, accountId), openInNewWindow: true });
}
// #endregion nav-create-from

// #region nav-navigate-to
export async function showAccountList(xrm: XrmContext<Schema>): Promise<unknown> {
  // target 1 is inline and 2 is a dialog; the host decides what the result means, so it is returned untouched.
  return xrm.navigation.navigateTo({ pageType: 'entitylist', entity: Account }, { target: 2, position: 1, width: { value: 50, unit: '%' } });
}
// #endregion nav-navigate-to

// #region nav-pages
export async function openSupportPages(xrm: XrmContext<Schema>): Promise<void> {
  await xrm.navigation.navigateTo({ pageType: 'webresource', name: 'new_help.html', data: 'topic=billing' }, { target: 2 });
  await xrm.navigation.navigateTo({ pageType: 'custom', name: 'new_example_page' }, { target: 1 });
  xrm.navigation.openWebResource('new_help.html', { topic: 'billing' }, { width: 600, height: 400 });
  xrm.navigation.openUrl('https://example.test/help'); // a synchronous host call, no request is made by the SDK
}
// #endregion nav-pages

// #region nav-confirm
export async function confirmThenSave(xrm: XrmContext<Schema>, save: () => Promise<void>): Promise<boolean> {
  const answer = await xrm.navigation.confirm({ text: 'Save the changes?', confirmLabel: 'Save', cancelLabel: 'Keep editing' });
  if (!answer.confirmed) return false; // declining a dialog is a result, not a failure
  await save();
  return true;
}
// #endregion nav-confirm

// #region nav-dialogs
export async function reportProblem(xrm: XrmContext<Schema>): Promise<void> {
  await xrm.navigation.alert({ text: 'The account was updated.', title: 'Done' });
  await xrm.navigation.error({ message: 'The update failed.', details: 'Try again in a moment.' });
}
// #endregion nav-dialogs

// #region nav-open-file
export function offerReport(xrm: XrmContext<Schema>): void {
  const fileContent = btoa('id,name\n1,Example Account\n'); // base64 text, as the host expects
  xrm.navigation.openFile({ fileName: 'accounts.csv', fileContent, mimeType: 'text/csv' }, { openMode: 'save' });
}
// #endregion nav-open-file

// #region nav-failure
export function openLink(xrm: XrmContext<Schema>, url: string): 'opened' | 'refused' {
  try {
    xrm.navigation.openUrl(url);
    return 'opened';
  } catch (error) {
    // XRM_ARGUMENT_INVALID: only http, https, mailto, tel or an absolute path are accepted, and the host was never called.
    if (isDataverseError(error) && error.details.code === 'XRM_ARGUMENT_INVALID') return 'refused';
    throw error;
  }
}
// #endregion nav-failure

// #region nav-test
export async function navigationInTest(): Promise<readonly string[]> {
  const host = createXrmTestHost({ schema });
  host.queue('Navigation.openConfirmDialog', { confirmed: false });
  const saved = await confirmThenSave(host.context, async () => undefined); // false, nothing was saved
  const refused = openLink(host.context, 'javascript:alert(1)'); // 'refused'
  return [String(saved), refused, ...host.evidence.navigation.map((call) => call.method)]; // ['false', 'refused', 'openConfirmDialog']
}
// #endregion nav-test
