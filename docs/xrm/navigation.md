# Navigation and dialogs

`xrm.navigation` is the one place for moving the user somewhere and for asking them something: opening forms, lists and pages, opening URLs, web resources and files, and showing alert, confirm and error dialogs. It wraps `Xrm.Navigation` and adds checks you would otherwise write by hand: table arguments are descriptors from your schema, record ids are correlated with their table, every option is validated before the host is called, and results are normalized. Navigation is host navigation. Nothing here performs a Dataverse request. Set up the host first with the [XRM host guide](host-guide.md).

<!-- snippet: examples/xrm/dom/navigation.ts#nav-imports -->
```ts
import { guid, isDataverseError, ref } from 'dataverse-weave';
import type { XrmContext } from 'dataverse-weave/xrm';
import { Account, Contact, type Schema } from '../../../dataverse.generated/index.js';
```

## Open a form

`openForm(entity, options?)` takes the table descriptor and, optionally, the record `id` as the typed `Guid` of that table. An id for another table does not compile. The result is a promise of `{ savedEntityReference }`, an array of references that is empty when nothing was saved.

<!-- snippet: examples/xrm/dom/navigation.ts#nav-open-form -->
```ts
export async function openContact(xrm: XrmContext<Schema>) {
  const contactId = guid(Contact, '00000000-0000-0000-0000-000000000002'); // the id is correlated with its table
  const opened = await xrm.navigation.openForm(Contact, { id: contactId });
  return opened.savedEntityReference; // EntityRef[], empty when nothing was saved
}
```

To start a new record from another, pass `createFromEntity` as a reference. Options such as `formId`, `useQuickCreateForm`, `openInNewWindow`, `windowPosition`, `navBar`, `cmdbar` and the process fields are accepted by name; anything else is refused, and an `id` together with `useQuickCreateForm` is refused as contradictory. `parameters` is a flat map of strings, numbers, booleans or null, at most 100 entries.

<!-- snippet: examples/xrm/dom/navigation.ts#nav-create-from -->
```ts
export function newContactForAccount(xrm: XrmContext<Schema>) {
  const accountId = guid(Account, '00000000-0000-0000-0000-000000000001');
  return xrm.navigation.openForm(Contact, { createFromEntity: ref(Account, accountId), openInNewWindow: true });
}
```

## Navigate to a page

`navigateTo(page, options?)` takes one of four discriminated pages: `entityrecord`, `entitylist`, `webresource` and `custom`. A property that belongs to another page type is a compile error and, for JavaScript callers, `XRM_ARGUMENT_INVALID`. In the options, `target` is required: `1` opens the page inline and `2` in a dialog. `width` and `height` are a number or `{ value, unit }` with unit `'%'` or `'px'`. The host decides what the result means, so it comes back as `unknown` and untouched.

<!-- snippet: examples/xrm/dom/navigation.ts#nav-navigate-to -->
```ts
export async function showAccountList(xrm: XrmContext<Schema>): Promise<unknown> {
  // target 1 is inline and 2 is a dialog; the host decides what the result means, so it is returned untouched.
  return xrm.navigation.navigateTo({ pageType: 'entitylist', entity: Account }, { target: 2, position: 1, width: { value: 50, unit: '%' } });
}
```

`openUrl`, `openWebResource` and `openFile` are synchronous host calls with no result, and the SDK keeps them synchronous. `openWebResource` turns its parameter map into the single query string the host expects and refuses a name that is absolute or contains `..`. `openUrl` accepts only `http`, `https`, `mailto`, `tel` or an absolute path; `javascript:`, `data:`, `file:`, `blob:` and protocol-relative forms are refused. `openFile` takes base64 text, bounded, and an `openMode` of `'open'` or `'save'`.

<!-- snippet: examples/xrm/dom/navigation.ts#nav-pages -->
```ts
export async function openSupportPages(xrm: XrmContext<Schema>): Promise<void> {
  await xrm.navigation.navigateTo({ pageType: 'webresource', name: 'new_help.html', data: 'topic=billing' }, { target: 2 });
  await xrm.navigation.navigateTo({ pageType: 'custom', name: 'new_example_page' }, { target: 1 });
  xrm.navigation.openWebResource('new_help.html', { topic: 'billing' }, { width: 600, height: 400 });
  xrm.navigation.openUrl('https://example.test/help'); // a synchronous host call, no request is made by the SDK
}
```

<!-- snippet: examples/xrm/dom/navigation.ts#nav-open-file -->
```ts
export function offerReport(xrm: XrmContext<Schema>): void {
  const fileContent = btoa('id,name\n1,Example Account\n'); // base64 text, as the host expects
  xrm.navigation.openFile({ fileName: 'accounts.csv', fileContent, mimeType: 'text/csv' }, { openMode: 'save' });
}
```

## Dialogs

Dialogs belong here, not in app notifications. `alert` and `error` resolve when the user closes them. `confirm` resolves to `{ confirmed }`, and cancelling is an answer, not a failure: `confirmed` is `false`, nothing throws, and a result in any other shape is `HOST_RESULT_INVALID` instead of being coerced.

<!-- snippet: examples/xrm/dom/navigation.ts#nav-confirm -->
```ts
export async function confirmThenSave(xrm: XrmContext<Schema>, save: () => Promise<void>): Promise<boolean> {
  const answer = await xrm.navigation.confirm({ text: 'Save the changes?', confirmLabel: 'Save', cancelLabel: 'Keep editing' });
  if (!answer.confirmed) return false; // declining a dialog is a result, not a failure
  await save();
  return true;
}
```

<!-- snippet: examples/xrm/dom/navigation.ts#nav-dialogs -->
```ts
export async function reportProblem(xrm: XrmContext<Schema>): Promise<void> {
  await xrm.navigation.alert({ text: 'The account was updated.', title: 'Done' });
  await xrm.navigation.error({ message: 'The update failed.', details: 'Try again in a moment.' });
}
```

These calls take no `AbortSignal`: the host does not offer a way to cancel a dialog or a navigation in flight, and the SDK does not pretend otherwise. A side pane's `navigate` does accept a signal; see [app, utility, device and execution](app-utility-device-execution.md).

## Failure and recovery

A navigation failure is either rejected input, which never reaches the host, or a failed host call.

| Situation | Code | Recovery |
| --- | --- | --- |
| Unknown option, wrong page shape, bad id, disallowed URL scheme | `XRM_ARGUMENT_INVALID` | correct the input; the host was not called |
| A table descriptor that is not part of this context's schema | `FORM_SCHEMA_MISMATCH` | pass the descriptor from the same generated schema |
| The host answers in a shape the SDK cannot trust | `HOST_RESULT_INVALID` | treat the outcome as unknown and check the record |
| The host call throws or rejects | `HOST_OPERATION_FAILED` | report it to the user; nothing is retried |
| `Xrm.Navigation` is absent | `HOST_CAPABILITY_UNAVAILABLE` | the client does not support it |

<!-- snippet: examples/xrm/dom/navigation.ts#nav-failure -->
```ts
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
```

The fake host records each navigation request with its method and arguments, which makes both outcomes testable in Node:

<!-- snippet: examples/xrm/dom/navigation.ts#nav-test -->
```ts
export async function navigationInTest(): Promise<readonly string[]> {
  const host = createXrmTestHost({ schema });
  host.queue('Navigation.openConfirmDialog', { confirmed: false });
  const saved = await confirmThenSave(host.context, async () => undefined); // false, nothing was saved
  const refused = openLink(host.context, 'javascript:alert(1)'); // 'refused'
  return [String(saved), refused, ...host.evidence.navigation.map((call) => call.method)]; // ['false', 'refused', 'openConfirmDialog']
}
```

Microsoft documents the underlying calls in the [Client API reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference).
