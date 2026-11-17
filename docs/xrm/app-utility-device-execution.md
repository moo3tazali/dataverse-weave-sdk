# App, utility, device and execution

The rest of the Client API that form and page code reaches for is grouped on the context: who the user is and what the client is (`user`, `organization`, `environment`), progress (`loading`), the model-driven app (`app`), helper methods (`utility`), mobile hardware (`device`) and the event you are in (`execution`). Each wrapper exists where it adds typing, normalization, safer lifecycle or testability, and each is checked against the host at call time. Where it does not, use `native`. Set up the host first with the [XRM host guide](host-guide.md).

<!-- snippet: examples/xrm/dom/app.ts#app-imports -->
```ts
import { choiceNumber, guid, isDataverseError } from 'dataverse-weave';
import type { XrmContext } from 'dataverse-weave/xrm';
import { Account, AccountStatus, Contact, type Schema } from '../../../dataverse.generated/index.js';
```

## User, organization and environment

These are lazy snapshots of the documented global context, read on each access and validated. `user.id` is a typed `Guid<'systemuser'>`; `user.roles` carries the ids and names the host provides, and there is no `hasRole` helper because role policy is yours. `organization.getSettings()` returns only the documented settings the host actually reported; a setting it did not report stays absent. `environment.formFactor` is one of `unknown`, `desktop`, `tablet` or `phone`, and `environment.isOnline` is the host's own offline signal. A missing or malformed value is `HOST_RESULT_INVALID`; nothing is invented.

The same snapshots also expose `user.isGuidedHelpEnabled` and `user.isHighContrastEnabled` (booleans from the user settings), `user.getTimeZoneOffsetMinutes()` (a safe integer offset from UTC in minutes), `organization.isOnPremises` (a boolean from the global context), and `environment.currentAppName` (the current app's name). A missing method or a value of the wrong type is `HOST_CAPABILITY_UNAVAILABLE` or `HOST_RESULT_INVALID`, as for the members above. The classification of every member is in the [coverage matrix](coverage.md).

<!-- snippet: examples/xrm/dom/app.ts#app-session -->
```ts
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
```

## Progress

`loading.show` and `loading.close` call the host's progress indicator directly. `loading.run(message, work)` is the safe form: it shows the indicator, awaits your work, returns its value and closes in `finally`. If the work throws, your error wins over any failure to close. Concurrent `run` calls on one host share a single indicator, which closes after the last one finishes. The coordination is per host object and covers only `run` calls through this package; it does not know about native progress calls or a second copy of the package.

<!-- snippet: examples/xrm/dom/app.ts#loading-run -->
```ts
export async function saveWithProgress(xrm: XrmContext<Schema>, save: () => Promise<void>): Promise<void> {
  // Shows the indicator, runs the work, and closes it in finally. Concurrent calls share one indicator.
  await xrm.loading.run('Saving...', save);
}
```

## App

`app.getCurrentProperties()` returns the documented text members (`appId`, `displayName`, `uniqueName`, `url` and a few more) that the host reported. `app.notifications` shows global app notifications and is separate from form, field and control notifications; the host assigns the id, which `show` validates and returns. Levels are `success`, `error`, `warning` and `info`.

<!-- snippet: examples/xrm/dom/app.ts#app-properties -->
```ts
export async function currentAppName(xrm: XrmContext<Schema>): Promise<string | undefined> {
  const properties = await xrm.app.getCurrentProperties();
  return properties.displayName; // optional members are absent, never invented
}
```

<!-- snippet: examples/xrm/dom/app.ts#app-notifications -->
```ts
export async function announce(xrm: XrmContext<Schema>): Promise<void> {
  const id = await xrm.app.notifications.show({ level: 'success', message: 'Import finished.', showCloseButton: true });
  await xrm.app.notifications.clear(id); // the host assigned the id; global notifications are not form notifications
}
```

Side panes exist only in some clients. `sidePanes.create`, `get`, `getSelected` and `getAll` return handles with an `id`, `navigate`, `close`, `width` and `badge`; `state` is read and written as `'expanded'` or `'collapsed'`. `create` accepts an optional `hidden` boolean that hides the pane and its tab. A supplied `paneId`, a lookup id and a returned pane id share one SDK bound: a nonempty string of at most 256 UTF-16 code units. That bound is an SDK rule, not a Microsoft maximum. Empty, non-string or longer ids are rejected before the host is called for create and lookup, and a returned id outside the bound is `HOST_RESULT_INVALID`. `badge` is an SDK convenience on create: a boolean or a finite number is validated before the pane is created, kept out of the native create options, and written to the new pane's `badge` property afterward. Omitting it, or passing `undefined`, writes nothing. The badge write is not atomic with creation. If it fails after the pane was created, the pane may remain; the error is the existing sanitized host error with outcome unknown. The SDK does not close, retry or roll back, and it does not invent a recovery id. When you supplied a `paneId`, you can look the pane up with `get` to inspect it, but finding it does not prove the badge was applied. Assigning a badge is documented; this guide does not claim what a boolean or a number looks like on screen, and it promises no way to clear a badge. Reading `badge` returns a boolean or number, or `undefined` when the host reports neither; assigning `undefined` is a type error and a runtime refusal. `create` validates `canClose` and `imageSrc` before the host is called and passes the four flags `canClose`, `imageSrc`, `alwaysRender` and `keepBadgeOnSelect` to `createPane` unchanged. The pane handle also reads and writes those four properties: `canClose`, `alwaysRender` and `keepBadgeOnSelect` are booleans, and `imageSrc` is a string of at most 2,048 UTF-16 code units. A non-boolean or non-string assignment is `XRM_ARGUMENT_INVALID` and never reaches the host pane. Microsoft documents the four as `createPane` options; the pane-level read and write depend on the host exposing the property, and a host value of the wrong type is `HOST_RESULT_INVALID`, never a guessed default. `navigate` takes the same page shapes as [navigation](navigation.md). A host without side panes gives `HOST_CAPABILITY_UNAVAILABLE`.

<!-- snippet: examples/xrm/dom/app.ts#app-side-pane -->
```ts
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
```

## Utility

`utility.lookup` opens the host's lookup dialog for one to sixteen distinct tables from your schema and returns typed references. An empty array means the user cancelled. Inputs are validated locally, and a result that names a table you did not offer is rejected as `HOST_RESULT_INVALID` instead of being passed on.

<!-- snippet: examples/xrm/dom/app.ts#utility-lookup -->
```ts
export async function pickParty(xrm: XrmContext<Schema>) {
  const picked = await xrm.utility.lookup({ entities: [Account, Contact], defaultEntity: Contact });
  return picked[0]; // EntityRef<'account' | 'contact'> | undefined; an empty array means the user cancelled
}
```

`getAllowedStatusTransitions(entity, statusCode)` takes a status code, never a record id, and returns generated status constants, or `UnknownChoice` evidence for a number the schema does not list.

<!-- snippet: examples/xrm/dom/app.ts#utility-status -->
```ts
export async function nextStatuses(xrm: XrmContext<Schema>): Promise<readonly number[]> {
  const allowed = await xrm.utility.getAllowedStatusTransitions(Account, AccountStatus.Active); // a status code, never a record id
  return allowed.map(choiceNumber); // known constants, or UnknownChoice evidence for a value this schema does not list
}
```

`getPageContext`, `getEntityMetadata` and `getEntityMainFormDescriptor` return runtime evidence: frozen copies of what the host said about the running organization. They are dynamic and are never merged into the generated schema. `getEntityMainFormDescriptor` is documented by Microsoft but absent from the `@types/xrm` 9.0.97 declarations, so it is checked at runtime and fails with `HOST_CAPABILITY_UNAVAILABLE` where it does not exist. It takes an optional `formId` (a form GUID) as Microsoft's second argument; it is sent only when given, and a malformed one is `XRM_ARGUMENT_INVALID`. `getResourceString` returns `string | null`, and `refreshParentGrid` takes a typed reference.

<!-- snippet: examples/xrm/dom/app.ts#utility-misc -->
```ts
export async function utilityHelpers(xrm: XrmContext<Schema>) {
  const accountId = guid(Account, '00000000-0000-0000-0000-000000000001');
  xrm.utility.refreshParentGrid({ entity: 'account', id: accountId }); // refreshes the grid that opened this form
  const greeting = xrm.utility.getResourceString('new_strings', 'greeting'); // string | null
  const page = xrm.utility.getPageContext(); // runtime evidence: a frozen copy, never merged into the schema
  const metadata = await xrm.utility.getEntityMetadata(Account); // also evidence, with no generated typing
  return { greeting, hasPage: Object.keys(page).length > 0, metadataKeys: Object.keys(metadata).length };
}
```

## Device

The Device methods exist only in clients with the corresponding hardware. `captureImage`, `captureAudio`, `captureVideo` and `pickFile` return normalized files: the name, the content type, the decoded byte length as `sizeBytes`, and the bytes as a `Uint8Array`. The host reports size in kilobytes and the SDK does not reuse that number. The host has already buffered a capture by the time it returns, so the only protection the SDK can offer is to refuse to decode or copy one larger than 32 MiB. `getBarcodeValue` and `getCurrentPosition` validate their results the same way.

Every asynchronous call here accepts `{ signal }`. A `signal` must be `undefined` or an AbortSignal-shaped object (a boolean `aborted` and `addEventListener`/`removeEventListener` functions; a signal from another realm qualifies), otherwise the call fails with `XRM_ARGUMENT_INVALID` before the host is touched. A signal that is already aborted never reaches the host, and one that fires after the host call started, even while that call was still running synchronously, rejects with `REQUEST_ABORTED` and outcome `unknown`, because abandoning the wait does not cancel the capture.

<!-- snippet: examples/xrm/dom/app.ts#device-capture -->
```ts
export async function takePhoto(xrm: XrmContext<Schema>, signal: AbortSignal) {
  const photo = await xrm.device.captureImage({ allowEdit: false, width: 800, height: 600 }, { signal });
  return { name: photo.name, type: photo.contentType, bytes: photo.sizeBytes, data: photo.data }; // data is a Uint8Array
}
```

<!-- snippet: examples/xrm/dom/app.ts#device-others -->
```ts
export async function deviceHelpers(xrm: XrmContext<Schema>) {
  const barcode = await xrm.device.getBarcodeValue();
  const position = await xrm.device.getCurrentPosition();
  const files = await xrm.device.pickFile({ accept: 'image', allowMultipleFiles: true });
  return { barcode, latitude: position.coords.latitude, picked: files.length };
}
```

## Execution

`xrm.execution(context)` is the typed handle on one host event: `getFormContext`, `getEventSource`, `getEventArgs`, `saveMode`, `preventDefault`, `preventDefaultOnError` and `disableAsyncTimeout`. It reads the event arguments fresh on every call and caches nothing, so keep it inside the handler. The save-specific members are explained in [events](events.md).

<!-- snippet: examples/xrm/dom/app.ts#execution-handle -->
```ts
export function describeEvent(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext) {
  const execution = xrm.execution(executionContext); // event-scoped: nothing is cached across events
  return {
    saveMode: execution.saveMode, // undefined outside a save event, never invented
    hasSource: execution.getEventSource() !== null,
    formContext: execution.getFormContext(), // the native FormContext of this event
  };
}
```

## Failure and recovery

Three kinds of failure matter here. A capability the client lacks is `HOST_CAPABILITY_UNAVAILABLE`: side panes, the Device methods, `getEntityMainFormDescriptor` and event arguments an event does not carry. A malformed host answer is `HOST_RESULT_INVALID`. A failing host call is `HOST_OPERATION_FAILED`. The SDK recognizes no host error as a user cancellation, so a refused permission or a cancelled capture arrives as `HOST_OPERATION_FAILED`; decide in your code what that means for your user.

<!-- snippet: examples/xrm/dom/app.ts#device-failure -->
```ts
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
```

<!-- snippet: examples/xrm/dom/app.ts#execution-failure -->
```ts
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
```

All of this runs in Node against the fake host, which can queue host answers (`host.queue('Utility.lookupObjects', ...)`), inject failures and remove members:

<!-- snippet: examples/xrm/dom/app.ts#app-test -->
```ts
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
```

Automated read-only model-driven XRM browser checks covered `34/34` read-only cases against a non-production host; outside those `34` cases, `331/453` XRM catalog members (including device methods, side panes, and host error shapes) are verified against the synthetic fake host only, and `5` manual XRM cases (`XRM-003`, `XRM-004`, `XRM-023`, `XRM-024`, `XRM-034`) remain `NOT_RUN` (see [Client API coverage](coverage.md#live-validation-scope)). The code list is in the [XRM host guide](host-guide.md), and Microsoft's [Client API reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference) is the authority for host behavior.
