# Form and field events

The SDK does not add an event framework. It follows the way the host already delivers events: the host calls your function with an execution context, and you register further handlers through the Client API. What the SDK adds is typed registration that returns an exact disposer, an explicit rule for when `setValue` fires `OnChange`, and an execution handle that fails clearly when an event does not support what you ask. Bind the form first (see [typed forms](forms.md)).

The examples use these imports:

<!-- snippet: examples/xrm/dom/events.ts#events-imports -->
```ts
import type { Disposer, FormHandle, XrmContext } from 'dataverse-weave/xrm';
import { type Schema } from '../../../dataverse.generated/index.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
type AccountForm = FormHandle<typeof AccountMainForm>;
```

## Register and dispose

`field.onChange`, `form.onLoad`, `form.onDataLoad`, `form.onSave`, `grid.onLoad` and a lookup's `preSearch` all take a handler and return a `Disposer`. The disposer removes the exact function you registered, runs once, and does nothing when called again. Keep it and call it when the handler should stop. The SDK does not deduplicate handlers, so register once and keep the disposer.

<!-- snippet: examples/xrm/dom/events.ts#events-onchange -->
```ts
export function lockNameWhenIndustryIsSet(xrm: XrmContext<Schema>, form: AccountForm): Disposer {
  return form.field('industrycode').onChange((context) => {
    // Bind again from this event's context: contexts are valid for the event that delivered them.
    const current = xrm.form(context, AccountMainForm);
    current.control('name').setDisabled(current.field('industrycode').getValue() !== null);
  });
}
```

A handler receives the execution context of the event that fired it. That context is valid for that event only. Bind again from it, as above, instead of capturing an earlier form handle in a closure that outlives the event, and do not keep a context across background polling. Microsoft describes the lifetime in the [form context reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/clientapi-form-context).

<!-- snippet: examples/xrm/dom/events.ts#events-form-lifecycle -->
```ts
export function registerLifecycle(form: AccountForm, log: (message: string) => void): Disposer {
  const offLoad = form.onDataLoad(() => log('data loaded'));
  const offSave = form.onSave(() => log('saving'));
  return () => {
    offLoad();
    offSave();
  };
}
```

## setValue and OnChange

`setValue` does not fire `OnChange`. That is a deliberate default, because a script that sets a value rarely wants its own handlers to run. Pass `{ fireOnChange: true }` to fire it exactly once after a successful set. A failed set, for example one that throws `FIELD_VALUE_INVALID`, never fires it. `fireOnChange()` on the field fires it without setting anything.

<!-- snippet: examples/xrm/dom/events.ts#events-fire -->
```ts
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
```

## Save events and the execution handle

`xrm.execution(context)` wraps the event's context. It reads the event arguments fresh on every call and caches nothing. In a save event you can call `preventDefault`, and in an asynchronous save handler `preventDefaultOnError` and `disableAsyncTimeout`. Call `preventDefault` synchronously, before any `await`, and call `disableAsyncTimeout` before the first `await` as well. The SDK does not change the host's timeout or the app setting that enables asynchronous save handlers. Microsoft documents the events in the [OnSave reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/events/form-onsave) and the [disableAsyncTimeout reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/save-event-arguments/disableasynctimeout).

The same handle reads the arguments of the other event kinds, each on the call. `execution.dataLoadState()` returns the kind of an OnDataLoad event: `1` InitialLoad, `2` Save or `3` Refresh. `execution.stage()` returns a copy of the stage of a stage-change event, `execution.stageDirection()` returns `next` or `previous`, and `execution.processStatus()` returns `active`, `aborted` or `finished` for a process-status-change event. The direction and status readers accept the host's capitalised values (`Next`, `Active`) and return lowercase. A member the event does not carry, or no event arguments, is `HOST_CAPABILITY_UNAVAILABLE`; a host value outside the documented set is `HOST_RESULT_INVALID`. The arguments are documented in the [getEventArgs reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/executioncontext/geteventargs).

<!-- snippet: examples/xrm/dom/events.ts#events-guard-save -->
```ts
export function guardSave(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext): void {
  const execution = xrm.execution(executionContext);
  const form = xrm.form(executionContext, AccountMainForm);
  if (form.field('name').getValue() === null) {
    execution.preventDefault(); // synchronously, before any await
    form.notifications.set({ id: 'name-required', level: 'ERROR', message: 'Enter an account name.' });
  }
}
```

The handler takes the context as a parameter so a test can drive it with the fake host:

<!-- snippet: examples/xrm/dom/events.ts#events-guard-save-test -->
```ts
export function guardSaveBlocksAnEmptyName(): boolean {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const save = host.createExecutionContext('save');
  guardSave(host.context, save.context);
  return save.defaultPrevented; // true: the name is empty
}
```

For an asynchronous handler, do the host-facing calls first and the asynchronous work after:

<!-- snippet: examples/xrm/dom/events.ts#events-async-save -->
```ts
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
```

How the host treats a late `preventDefault` or a rejected promise in an asynchronous handler is defined by Microsoft, not by the SDK; read the OnSave reference before relying on either.

## Lookup filtering

A lookup field has `preSearch` and `addCustomFilter`. Register the filter inside `preSearch`, so it applies to every search, and keep the disposer. `preSearch` registers on every control bound to the lookup and removes the exact handler from each one, even after a partial failure. `addCustomFilter` takes the FetchXML filter you provide; it validates the length and refuses DOCTYPE and ENTITY text, and it is not a query builder.

`addCustomView({ viewId, entityName, viewDisplayName, fetchXml, layoutXml, isDefault })` adds a view to the lookup dialog of every bound control. `viewId` must be a GUID, `entityName` must be one of the lookup's target tables, and the FetchXML and LayoutXML are refused when they contain DOCTYPE or ENTITY text. `getDefaultView()` returns the default view GUID or `null`, and `setDefaultView(viewId)` sets it on every bound control.

<!-- snippet: examples/xrm/dom/events.ts#events-prefilter -->
```ts
export function onlyActiveContacts(form: AccountForm): Disposer {
  const lookup = form.field('primarycontactid');
  return lookup.preSearch(() => {
    lookup.addCustomFilter('<filter type="and"><condition attribute="statecode" operator="eq" value="0"/></filter>');
  });
}
```

<!-- snippet: examples/xrm/dom/events.ts#events-prefilter-test -->
```ts
export function prefilterInTest(): number {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const form = host.context.form(host.form.context, AccountMainForm);
  const stop = onlyActiveContacts(form);
  host.form.control('primarycontactid').firePreSearch();
  stop();
  return host.form.control('primarycontactid').customFilters.length; // 1; the handler was registered once and removed once
}
```

## Grid events

A subgrid's `onLoad` fires when the grid has loaded rows. The [quick views and subgrids page](quick-views-and-subgrids.md) covers reading selection and rows.

<!-- snippet: examples/xrm/dom/events.ts#events-grid-load -->
```ts
export function refreshWhenSubgridLoads(form: AccountForm, onRows: (count: number) => void): Disposer {
  const grid = form.subgrid('Contacts');
  return grid.onLoad(() => onRows(grid.rowCount));
}
```

## Failure and recovery

Registration validates the handler (`XRM_ARGUMENT_INVALID` for a non-function) and presence of the host member. The execution handle reports what the event cannot do rather than pretending to succeed.

| Situation | Code | Recovery |
| --- | --- | --- |
| `preventDefault` on a load event or an event with no arguments | `HOST_CAPABILITY_UNAVAILABLE` | only call it from save events |
| Async save controls on a synchronous save event | `HOST_CAPABILITY_UNAVAILABLE` | enable asynchronous save handlers in the app, or use the synchronous form |
| A handler that is not a function | `XRM_ARGUMENT_INVALID` | pass a function |
| A context that is neither an execution nor a form context | `HOST_CONTEXT_INVALID` | pass the context the host gave you |

The execution handle shows the first row directly; see the example in the [app, utility, device and execution page](app-utility-device-execution.md). The disposers are the recovery tool for leaks: the fake host's `liveHandlerCount` returns to zero when every disposer has run, which is an easy assertion in a test, as in the `setValue` example above. A handler that throws is the host's concern; wrap work you cannot afford to lose in your own error handling and use form notifications to tell the user.
