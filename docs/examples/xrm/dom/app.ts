// #region app-imports
import { choiceNumber, guid, isDataverseError } from 'dataverse-weave';
import type { XrmContext } from 'dataverse-weave/xrm';
import { Account, AccountStatus, Contact, type Schema } from '../../../dataverse.generated/index.js';
// #endregion app-imports
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { schema } from '../../../dataverse.generated/index.js';

// #region app-session
export function describeSession(xrm: XrmContext<Schema>) {
  return {
    user: xrm.user.name, // snapshots are read on access and validated; a malformed host value throws HOST_RESULT_INVALID
    rtl: xrm.user.isRTL,
    roleCount: xrm.user.roles.length,
    version: xrm.organization.version,
    languageId: xrm.organization.getSettings().languageId, // optional: a setting the host did not report stays absent
    formFactor: xrm.environment.formFactor, // 'unknown' | 'desktop' | 'tablet' | 'phone'
    online: xrm.environment.isOnline,
  };
}
// #endregion app-session

// #region loading-run
export async function saveWithProgress(xrm: XrmContext<Schema>, save: () => Promise<void>): Promise<void> {
  // Shows the indicator, runs the work, and closes it in finally. Concurrent calls share one indicator.
  await xrm.loading.run('Saving...', save);
}
// #endregion loading-run

// #region app-properties
export async function currentAppName(xrm: XrmContext<Schema>): Promise<string | undefined> {
  const properties = await xrm.app.getCurrentProperties();
  return properties.displayName; // optional members are absent, never invented
}
// #endregion app-properties

// #region app-notifications
export async function announce(xrm: XrmContext<Schema>): Promise<void> {
  const id = await xrm.app.notifications.show({ level: 'success', message: 'Import finished.', showCloseButton: true });
  await xrm.app.notifications.clear(id); // the host assigned the id; global notifications are not form notifications
}
// #endregion app-notifications

// #region app-side-pane
export async function openHelpPane(xrm: XrmContext<Schema>) {
  try {
    const pane = await xrm.app.sidePanes.create({ title: 'Help', width: 400 });
    await pane.navigate({ pageType: 'webresource', name: 'new_help.html' });
    return pane;
  } catch (error) {
    // Side panes exist only in some clients; a host without them is a stable capability error, not a TypeError.
    if (isDataverseError(error) && error.details.code === 'HOST_CAPABILITY_UNAVAILABLE') return undefined;
    throw error;
  }
}
// #endregion app-side-pane

// #region utility-lookup
export async function pickParty(xrm: XrmContext<Schema>) {
  const picked = await xrm.utility.lookup({ entities: [Account, Contact], defaultEntity: Contact });
  return picked[0]; // EntityRef<'account' | 'contact'> | undefined; an empty array means the user cancelled
}
// #endregion utility-lookup

// #region utility-status
export async function nextStatuses(xrm: XrmContext<Schema>): Promise<readonly number[]> {
  const allowed = await xrm.utility.getAllowedStatusTransitions(Account, AccountStatus.Active); // a status code, never a record id
  return allowed.map(choiceNumber); // known constants, or UnknownChoice evidence for a value this schema does not list
}
// #endregion utility-status

// #region utility-misc
export async function utilityHelpers(xrm: XrmContext<Schema>) {
  const accountId = guid(Account, '00000000-0000-0000-0000-000000000001');
  xrm.utility.refreshParentGrid({ entity: 'account', id: accountId }); // refreshes the grid that opened this form
  const greeting = xrm.utility.getResourceString('new_strings', 'greeting'); // string | null
  const page = xrm.utility.getPageContext(); // runtime evidence: a frozen copy, never merged into the schema
  const metadata = await xrm.utility.getEntityMetadata(Account); // also evidence, with no generated typing
  return { greeting, hasPage: Object.keys(page).length > 0, metadataKeys: Object.keys(metadata).length };
}
// #endregion utility-misc

// #region device-capture
export async function takePhoto(xrm: XrmContext<Schema>, signal: AbortSignal) {
  const photo = await xrm.device.captureImage({ allowEdit: false, width: 800, height: 600 }, { signal });
  return { name: photo.name, type: photo.contentType, bytes: photo.sizeBytes, data: photo.data }; // data is a Uint8Array
}
// #endregion device-capture

// #region device-others
export async function deviceHelpers(xrm: XrmContext<Schema>) {
  const barcode = await xrm.device.getBarcodeValue();
  const position = await xrm.device.getCurrentPosition();
  const files = await xrm.device.pickFile({ accept: 'image', allowMultipleFiles: true });
  return { barcode, latitude: position.coords.latitude, picked: files.length };
}
// #endregion device-others

// #region device-failure
export async function photoOrNothing(xrm: XrmContext<Schema>): Promise<Uint8Array | undefined> {
  try {
    return (await xrm.device.captureImage()).data;
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    // The SDK never guesses that a host error means "the user cancelled": any host failure is HOST_OPERATION_FAILED.
    if (error.details.code === 'HOST_CAPABILITY_UNAVAILABLE' || error.details.code === 'HOST_OPERATION_FAILED') return undefined;
    throw error;
  }
}
// #endregion device-failure

// #region execution-handle
export function describeEvent(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext) {
  const execution = xrm.execution(executionContext); // event-scoped: nothing is cached across events
  return {
    saveMode: execution.saveMode, // undefined outside a save event, never invented
    hasSource: execution.getEventSource() !== null,
    formContext: execution.getFormContext(), // the native FormContext of this event
  };
}
// #endregion execution-handle

// #region execution-failure
export function preventOutsideSave(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext): boolean {
  try {
    xrm.execution(executionContext).preventDefault();
    return true;
  } catch (error) {
    // HOST_CAPABILITY_UNAVAILABLE: this event has no save arguments, so there is nothing to prevent.
    if (isDataverseError(error) && error.details.code === 'HOST_CAPABILITY_UNAVAILABLE') return false;
    throw error;
  }
}
// #endregion execution-failure

// #region app-test
export async function appInTest() {
  const host = createXrmTestHost({ schema, user: { name: 'Example User', roles: [{ id: '00000000-0000-0000-0000-0000000000b1', name: 'Example Role' }] } });
  const loadEvent = host.createExecutionContext('load');
  host.queue('Utility.lookupObjects', [{ id: '{00000000-0000-0000-0000-000000000002}', entityType: 'contact', name: 'Example Contact' }]);
  await announce(host.context);
  return {
    session: describeSession(host.context),
    picked: (await pickParty(host.context))?.entity, // 'contact'
    outsideSave: preventOutsideSave(host.context, loadEvent.context), // false
    notifications: host.evidence.appNotifications.length,
  };
}
// #endregion app-test
