# Typed forms

A form is not an entity. Entity metadata tells you what a column is; it cannot tell you which fields, controls, tabs, sections, quick views and subgrids this particular form contains. In `dataverse-weave/xrm` that membership lives in a form descriptor, so `form.field('creditlimit')` type-checks only when the form you describe has that field. A form handle is the typed view of one host form for the duration of one event.

Set up the host first with the [XRM host guide](host-guide.md). The code below assumes a context named `xrm` built from the generated factory.

## Where descriptors come from

A descriptor is a frozen object produced by `defineForm`. You rarely write one by hand. Codegen emits one per form into `forms/<name>.ts`, from a declaration in your config or from a FormXML file you export (see [FormXML](formxml.md)). A hand-written declaration looks like this in `dataverse.config.json`:

```json
{
  "output": "./src/dataverse.generated",
  "entities": ["account", "contact"],
  "forms": [
    {
      "name": "account-summary",
      "entity": "account",
      "attributes": ["name", { "name": "statuscode", "settable": false }],
      "partyLists": { "to": ["account", "contact"] },
      "controls": { "name": "name", "timeline": null },
      "tabs": { "SUMMARY": { "GENERAL": ["name"] } },
      "quickViews": { "PrimaryContact": { "entity": "contact", "fields": ["fullname"] } },
      "subgrids": { "Contacts": "contact" }
    }
  ]
}
```

The same shape is available at runtime through `defineForm`, which checks the members against the entity descriptor and each other, rejects anything a host form cannot hold (Int64, Guid, File and Image columns) and returns a frozen, identity-recognized descriptor. A literal that never passed through `defineForm` is refused with `FORM_DESCRIPTOR_INVALID`. Define a descriptor once at module level; the example wraps it in a function only to keep the example file free of work at import time.

<!-- snippet: examples/xrm/dom/forms.ts#form-manual -->
```ts
export function defineSummaryForm() {
  return defineForm({
    entity: Account,
    attributes: { name: true, numberofemployees: true, statuscode: { settable: false } },
    controls: { name: { attribute: 'name' }, headline: {} },
    tabs: { General: { sections: { Main: { controls: ['name', 'headline'] } } } },
  });
}
```

A manual descriptor is checked when it is created and checked again against the real host form each time you use it. It is a statement of what you expect, never a way to bypass host validation.

## Bind a form

<!-- snippet: examples/xrm/dom/forms.ts#forms-imports -->
```ts
import { isDataverseError } from 'dataverse-weave';
import { defineForm, type FormHandle, type XrmContext } from 'dataverse-weave/xrm';
import { Account, type Schema } from '../../../dataverse.generated/index.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
```

<!-- snippet: examples/xrm/dom/forms.ts#form-bind -->
```ts
export function bindAccountForm(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext) {
  const form = xrm.form(executionContext, AccountMainForm);
  form.field('name').setValue('Example Account'); // only members of the descriptor type-check
  form.field('numberofemployees').setValue(25);
  return form;
}
```

`xrm.form(context, descriptor)` accepts an execution context or a form context. Before it hands out any member it checks that the descriptor belongs to the context's schema (`FORM_SCHEMA_MISMATCH`) and that the host form is for the same table (`FORM_ENTITY_MISMATCH`). When the descriptor carries a form id and the host exposes the current form, that id is checked as well. Matching field names alone never validate a descriptor for an unrelated form. Two forms of one table are two independent descriptors.

## Presence is not a value

`field`, `control`, `tab`, `quickView` and `subgrid` require the member to exist on the host form and throw a `FORM_*_MISSING` error when it does not. The `try*` variants return `undefined` instead. A member that is present with no value is a different thing: `getValue()` returns `null`.

<!-- snippet: examples/xrm/dom/forms.ts#form-optional-member -->
```ts
export function optionalCreditLimit(form: FormHandle<typeof AccountMainForm>): number | null | undefined {
  const field = form.tryField('creditlimit'); // undefined only when this host form has no such attribute
  return field?.getValue(); // null means the attribute is present and empty
}
```

Names outside the descriptor do not compile, and a JavaScript caller gets `FORM_MEMBER_UNKNOWN`. A host attribute whose type contradicts the descriptor (a text field where the descriptor says number) is `FORM_ATTRIBUTE_MISMATCH`, reported as descriptor drift rather than as a missing field.

## Save, refresh and notifications

`save` and `refresh` return promises that settle when the host does, and a host failure rejects. Both accept an `AbortSignal`, checked before the host is called: anything that is not an AbortSignal-shaped object is `XRM_ARGUMENT_INVALID` and the host is never reached, and an already aborted signal is `REQUEST_ABORTED` with outcome `not-submitted`. Aborting stops the wait, not the host, so the outcome after dispatch is `unknown`, including an abort that happens while the host call is still starting. `save` passes `saveMode` and `useSchedulingEngine` to `formContext.data.save` independently, with those lower-case names, and passes no options object when you gave none. Microsoft documents `useSchedulingEngine` only for appointment, recurring appointment and service activity records and says it is not supported in Unified Interface; the SDK forwards it and cannot tell whether a host honored it. `close` and `ribbon.refresh` are synchronous host calls. `isValid()` is synchronous and wraps `formContext.data.isValid()`: `true` only when the host answers `true`, a non-boolean answer is `HOST_RESULT_INVALID`, and where the host has empty required columns it shows their control-level error notifications.

<!-- snippet: examples/xrm/dom/forms.ts#form-save -->
```ts
export async function saveWhenDirty(form: FormHandle<typeof AccountMainForm>): Promise<boolean> {
  if (!form.isDirty()) return false;
  await form.save(); // resolves when the host settles; a host failure rejects with HOST_OPERATION_FAILED
  await form.refresh();
  return true;
}
```

<!-- snippet: examples/xrm/dom/forms.ts#form-save-cancel -->
```ts
export async function saveWithin(form: FormHandle<typeof AccountMainForm>, milliseconds: number): Promise<void> {
  const signal = AbortSignal.timeout(milliseconds);
  // 1 is the Xrm "Save" save mode. Aborting stops the wait only; whether the host already saved is unknown.
  await form.save({ saveMode: 1, signal });
}
```

Form notifications are their own scope, separate from field, control and global notifications. They return the host's own boolean as `applied` rather than assuming success.

<!-- snippet: examples/xrm/dom/forms.ts#form-notifications -->
```ts
export function flagForm(form: FormHandle<typeof AccountMainForm>): boolean {
  const { applied } = form.notifications.set({ id: 'review', level: 'WARNING', message: 'Review the credit limit.' });
  return applied; // the host's own answer: true when the notification was shown
}
```

## Failure and recovery

The common failures are drift between the descriptor and the form the script actually runs on. Handle the ones you can act on and rethrow the rest. The messages carry no values, so logging `details.code` and `details.fieldPath` is safe.

<!-- snippet: examples/xrm/dom/forms.ts#form-failure -->
```ts
export function describeBinding(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext): string {
  try {
    const form = xrm.form(executionContext, AccountMainForm);
    form.field('creditlimit').setValue(100);
    return 'updated';
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    switch (error.details.code) {
      case 'FORM_ENTITY_MISMATCH':
        return 'this script is registered on a different form';
      case 'FORM_ATTRIBUTE_MISSING': // the host form lacks a member the descriptor promised
        return `the form lacks ${error.details.fieldPath?.join('.') ?? 'a field'}`;
      default:
        throw error;
    }
  }
}
```

You can reproduce each case in Node. Build the fake host from a narrower form than the descriptor you bind:

<!-- snippet: examples/xrm/dom/forms.ts#form-failure-test -->
```ts
export function missingAttributeInTest(): string {
  // The fake host is built from a narrower form than the descriptor the code binds.
  const narrow = defineForm({ entity: Account, attributes: { name: true } });
  const host = createXrmTestHost({ schema, form: narrow });
  return describeBinding(host.context, host.createExecutionContext().context); // 'the form lacks creditlimit'
}
```

Recovery depends on the code. `FORM_ENTITY_MISMATCH` means the script is registered on the wrong form, so fix the registration. `FORM_ATTRIBUTE_MISSING` means the form was edited after the descriptor was generated, so regenerate and review the [schema drift guide](../guides/schema-drift.md). Use `tryField` where a field is genuinely optional on some forms. A failed `save` is `HOST_OPERATION_FAILED` with outcome `failed`; nothing is retried for you. The full list of codes is in the [XRM host guide](host-guide.md).

## Business process flows, form type and post-save

`form.getFormType()` returns the form type from `ui.getFormType()`: `'undefined'`, `'create'`, `'update'`, `'readOnly'`, `'disabled'` or `'bulkEdit'`. Any other integer the host reports is `{ kind: 'unrecognized', value }`, so an unknown type is never mistaken for a known one.

`form.process` reads the business process flow of the form. Every member reads the host when it is called: `activeProcess()`, `activeStage()`, `selectedStage()`, `activePath()`, `instance()`, `displayState()` and `isVisible()`, and the stage and process moves return the host's outcome. Only `'success'` means the stage changed; the other outcomes (`'end'`, `'stageGate'` and so on) are reported as they are, and an outcome the SDK does not know is `{ kind: 'unrecognized', value }`. A host callback that fails rejects the promise with `HOST_OPERATION_FAILED`.

<!-- snippet: examples/xrm/dom/process.ts#process-read -->
```ts
export function currentStageName(form: FormHandle<typeof AccountMainForm>): string | undefined {
  // Each call reads the host: the active stage of the business process flow, or undefined when the form has no active process.
  return form.process.activeStage()?.name;
}
```

<!-- snippet: examples/xrm/dom/process.ts#process-move -->
```ts
export async function advanceStage(form: FormHandle<typeof AccountMainForm>): Promise<boolean> {
  // The outcome is the host's answer. Only 'success' means the stage changed; any other value is reported, never assumed.
  const outcome: ProcessResult = await form.process.moveNext();
  return outcome === 'success';
}
```

Each process event (`onPreProcessStatusChange`, `onProcessStatusChange`, `onPreStageChange`, `onStageChange`, `onStageSelected`) returns a disposer that removes the host handler.

<!-- snippet: examples/xrm/dom/process.ts#process-events -->
```ts
export function watchStages(form: FormHandle<typeof AccountMainForm>, log: (message: string) => void): () => void {
  // Each registration returns a disposer. Calling it removes the host handler, so the watcher leaves no live handler behind.
  const stop = form.process.onStageChange(() => log('stage changed'));
  return () => { stop(); };
}
```

`form.onPostSave(handler)` registers an OnPostSave handler, and the handler reads the save outcome with `xrm.execution(context).postSaveResult()`: whether the save succeeded, the saved record's lookup (`undefined` when the host has none) and the host's error info. `execution.isDefaultPrevented()` reports whether a prior handler prevented the default. `form.tab(name).onStateChange(handler)` registers a tab state handler and returns its disposer.

The stage progress value is not part of the process API: the host does not report a progress figure for a stage, so none is exposed.

## Next

Field kinds and their values are in [fields, controls, tabs and sections](fields-controls.md). Event registration is in [events](events.md). Microsoft's reference for the underlying objects is the [Client API reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference).
