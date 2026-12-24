# XRM host guide

`dataverse-weave/xrm` is the typed layer for code that runs inside a model-driven app: form scripts, ribbon commands and HTML web resources. It does not replace the Client API. It checks form members against generated descriptors, validates what you pass to the host and what the host returns, and turns every failure into one stable error type. Use it when you want a form script to fail early and name what is wrong instead of throwing a `TypeError` from the middle of the host.

This guide wires the host once. The pages for [forms](forms.md), [events](events.md), [fields, controls, tabs and sections](fields-controls.md), [quick views and subgrids](quick-views-and-subgrids.md), [navigation](navigation.md), [app, utility, device and execution](app-utility-device-execution.md), the optional [mobile offline store](offline.md) and [FormXML](formxml.md) build on it.

## What you install

`/xrm` is a separate, opt-in entry. The root package, `/node` and the generated client never import it, so a backend or an ordinary browser app pays nothing for it. `@types/xrm` is an optional, type-only peer (range `^9.0.97`); install it yourself in the project that uses `/xrm`. The runtime has no dependency on it, and it never enters a bundle.

```sh
npm install dataverse-weave@next
npm install --save-dev @types/xrm
```

The `/xrm` declarations use browser types such as `fetch` and `AbortSignal`, so the project that compiles them needs the DOM library and the `xrm` types:

```json
{
  "compilerOptions": {
    "lib": ["ES2022", "DOM"],
    "types": ["xrm"],
    "strict": true
  }
}
```

A backend or shared compilation must not see the generated XRM files. A compilation without the DOM library that includes them fails on the `Xrm` declarations, which is the intended signal. Keep them out of the core project:

```json
{
  "include": ["src/**/*.ts"],
  "exclude": [
    "src/dataverse.generated/xrm.ts", "src/dataverse.generated/forms/**",
    "src/dataverse.generated/scopes/*/xrm.ts", "src/dataverse.generated/scopes/*/forms/**"
  ]
}
```

## Generate the schema-bound factory

Add a `forms` key to the codegen config, even an empty list, and generation emits `xrm.ts` next to the client. Without the key nothing XRM is emitted. The generated `createXrmContext` is a thin wrapper that applies your schema last, so callers cannot override it. Forms come from your own declarations or from a FormXML file; see the [codegen guide](../guides/codegen.md) and the [FormXML page](formxml.md).

A form script built as one file can use a [feature scope](../guides/feature-scopes.md#generate-a-scope): its `createXrmContext` has only the tables, forms and engines of that scope.

## Use one host function without a context

A script that needs one or two host capabilities can import them on their own. They take the host you pass, and need no schema-bound context and no data client:

<!-- snippet: examples/xrm/dom/functions.ts#host-functions -->
```ts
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
```

| Function | Result |
| --- | --- |
| `currentUserId(host)` | The id of the signed-in user, checked on every call |
| `currentUser(host)`, `organization(host)`, `environment(host)` | `context.user`, `context.organization`, `context.environment` |
| `loading(host)` | `context.loading` |
| `openUrl(host, url, options?)` | Opens an `http`, `https`, `mailto`, `tel` or root-relative URL |
| `navigation(host, schema)`, `app(host, schema)`, `utility(host, schema)` | `context.navigation`, `context.app`, `context.utility` |
| `device(host)`, `encoding(host)`, `copilot(host)` | `context.device`, `context.encoding`, `context.copilot` |

The checks and errors are the same as in the context. A missing host member fails with `HOST_CAPABILITY_UNAVAILABLE` when you use it. An HTML web resource often has a global context but no navigation, so pass the host that has what the function needs, for example `parent.Xrm`.

## Wire the host

The host object, the `fetch` function and the origin you trust are each optional. When you omit one, `createXrmContext` discovers it at the moment you call it, never when the module is imported:

- `xrm`: the global `Xrm`, else the `Xrm` of the immediate parent frame. A cross-origin parent is treated as not found. `Xrm.Page`, `Xrm.Internal`, `window`, `top` and `opener` are never read, and no other ancestor is followed.
- `fetch`: the global `fetch`, invoked with the global as its receiver.
- `origin`: the running frame's `location.origin`.

A value you pass is used as given and is never replaced by a discovered one; an invalid explicit value fails with `XRM_ARGUMENT_INVALID` and nothing falls back. A discovered host goes through the same checks as an injected one. Importing the module, or creating a context, performs no request and registers no event.

In a model-driven form script, with the generated factory (which applies your schema), pass an options object. Use `createXrmContext({})` for the default model-driven host setup:

<!-- snippet: examples/xrm/dom/host.ts#host-zero-argument -->
```ts
import { bulkOperations } from 'dataverse-weave/batch';

// In a model-driven form script the host, fetch and origin are discovered when the factory is called.
export async function bulkCreate() {
  const context = createXrmContext({ capabilities: [bulkOperations] });
  return context.client.entity(Account).createMany([{ newExternalref: 'SYN-020', name: 'Example Account' }]);
}
```

The explicit form stays available for tests and for pages that resolve the host themselves.

<!-- snippet: examples/xrm/dom/host.ts#host-imports -->
```ts
import { isDataverseError } from 'dataverse-weave';
import { createXrmContext } from '../../../dataverse.generated/xrm.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
```

<!-- snippet: examples/xrm/dom/host.ts#host-factory -->
```ts
// One context per form script or web resource, built from the host object the page was given.
export function createContext(xrm: Xrm.XrmStatic) {
  return createXrmContext({ xrm, fetch, origin: location.origin });
}
```

The factory reads the organization URL once from the documented global context (`getGlobalContext().getClientUrl()`) and requires it to equal the origin, whether you passed it or it came from the running frame. A mismatch is `HOST_ORIGIN_MISMATCH`, so a script copied into another organization does not quietly talk to the wrong one, and a parent frame from another organization is rejected for the same reason. The host-reported URL is never used as the trusted origin.

Form scripts and ribbon commands run in the page that owns `Xrm`, so the global is found directly. An HTML web resource hosted in a form reaches the host through its immediate parent window; if that frame is cross-origin the access fails and the factory reports `HOST_CAPABILITY_UNAVAILABLE` without the browser's error text. Pass the host yourself as `xrm` when the page resolves it differently.

The context has exactly these members: `form`, `grid`, `execution`, `navigation`, `loading`, `user`, `organization`, `environment`, `app`, `utility`, `device`, `client` and `native`. There is no `hasRole`, `alert` or `confirm` alias. `native` is the injected host object itself, not a copy, for the Client API areas the SDK does not wrap.

## Form scripts and the execution context

A form script is registered on a form event in the form designer. Tick the option that passes the execution context as the first parameter, and bind from that context inside the handler.

<!-- snippet: examples/xrm/dom/host.ts#host-form-script -->
```ts
// Registered on the form's OnLoad event with "Pass execution context as first parameter".
export function onLoad(executionContext: Xrm.Events.EventContext): void {
  const xrm = createContext(Xrm);
  const form = xrm.form(executionContext, AccountMainForm);
  form.field('name').setValue('Example Account');
}
```

Build the script as one bundle your web resource can load; the [browser and Vite guide](../hosts/browser-vite.md) shows the build. The handler's context belongs to the event that delivered it. Create the form handle inside the handler rather than keeping one across events or long-running work. Microsoft documents the lifetime in the [form context reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/clientapi-form-context).

## The data client

`context.client` is the ordinary schema-bound data client, not a second protocol client. It sends through the `fetch` you injected, with same-origin session credentials, so there is no token to acquire or store in a form script. Before it forms any request it asks the host whether the client is offline and rejects with `HOST_OFFLINE` and outcome `not-submitted`. The data client is online-only in this version; `Xrm.WebApi` stays available through `native`. The optional [mobile offline store](offline.md) wraps `Xrm.WebApi.offline` separately and never backs the data client. See the [reading guide](../guides/reading-data.md) for what the client can do.

## Failure and recovery

Every XRM failure is one `DataverseError` with `details.feature === 'xrm'` and a stable `details.code`. The message is fixed SDK text. It never contains field values, ids, notification text, URLs or the native host error, so it is safe to log. Use `isDataverseError` to narrow, then decide by `details.code`. The general model is in the [errors guide](../guides/errors.md).

| Group | Codes | Kind |
| --- | --- | --- |
| Host capability and context | `HOST_CAPABILITY_UNAVAILABLE`, `HOST_ORIGIN_MISMATCH`, `HOST_CONTEXT_INVALID` | `configuration` |
| Host operation | `HOST_OPERATION_FAILED`, `HOST_OFFLINE` | `transport` |
| Host result | `HOST_RESULT_INVALID` | `mapping` |
| Descriptor and form drift | `FORM_DESCRIPTOR_INVALID`, `FORM_ENTITY_MISMATCH`, `FORM_SCHEMA_MISMATCH`, `FORM_ATTRIBUTE_MISMATCH`, `FORM_ATTRIBUTE_MISSING`, `FORM_CONTROL_MISSING`, `FORM_NAVIGATION_ITEM_MISSING`, `FORM_TAB_MISSING`, `FORM_SECTION_MISSING`, `FORM_QUICKVIEW_MISSING`, `FORM_QUICKVIEW_NOT_LOADED`, `FORM_SUBGRID_MISSING` | `configuration` |
| Rejected input | `FORM_MEMBER_UNKNOWN`, `FIELD_VALUE_INVALID`, `FIELD_READONLY`, `LOOKUP_TARGET_INVALID`, `CHOICE_DOMAIN_INVALID`, `XRM_ARGUMENT_INVALID` | `query` |
| Cancellation | `REQUEST_ABORTED` | `cancelled` |

`details.outcome` says what is known. Rejected input and missing members are `not-submitted`: the host was never called. A host call that throws or rejects is `HOST_OPERATION_FAILED` with outcome `failed`. A malformed `signal` is `XRM_ARGUMENT_INVALID` before the host is called. A host result that is missing, not the documented shape, or unreadable (for example a `null` side pane or a role entry that is not an object) is `HOST_RESULT_INVALID`; the SDK never lets a raw `TypeError` or a host exception escape. Aborting a wait with an `AbortSignal` is `REQUEST_ABORTED`; after the call reached the host the outcome is `unknown`, because abandoning the wait does not undo what the host may already have done.

A form script usually should not break the form it runs on. Recover from the drift codes you expect, and let everything else surface:

<!-- snippet: examples/xrm/dom/host.ts#host-recover -->
```ts
export function bindOrSkip(executionContext: Xrm.Events.EventContext) {
  try {
    return createContext(Xrm).form(executionContext, AccountMainForm);
  } catch (error) {
    if (!isDataverseError(error) || error.details.feature !== 'xrm') throw error;
    switch (error.details.code) {
      case 'HOST_ORIGIN_MISMATCH': // the page runs in an organization other than the one it was configured for
      case 'FORM_ENTITY_MISMATCH': // the script is registered on a form it was not generated for
      case 'HOST_CONTEXT_INVALID': // the handler was not given the execution context
        return undefined; // skip this form's behavior and let the user keep working
      default:
        throw error; // anything else is a defect to surface, not to hide
    }
  }
}
```

An origin that differs from the host's organization is refused when the context is created:

<!-- snippet: examples/xrm/dom/host.ts#host-origin-failure -->
```ts
export function originMismatchCode(): string | undefined {
  const host = createXrmTestHost({ schema });
  try {
    createXrmContext({ xrm: host.xrm, fetch: host.fetch, origin: 'https://other.crm.dynamics.com' });
    return undefined;
  } catch (error) {
    return isDataverseError(error) ? error.details.code : undefined; // 'HOST_ORIGIN_MISMATCH'
  }
}
```

While the host reports offline, a data call is refused before any request exists:

<!-- snippet: examples/xrm/dom/host.ts#host-offline -->
```ts
export async function readWhileOffline() {
  const host = createXrmTestHost({ schema, environment: { offline: true } });
  try {
    await host.context.client.entity(Account).get(guid(Account, '00000000-0000-0000-0000-000000000001'));
    return undefined;
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    // HOST_OFFLINE with outcome 'not-submitted': no request was formed, so retrying later is safe.
    return { code: error.details.code, outcome: error.details.outcome, requests: host.evidence.fetchCalls.length };
  }
}
```

### Unsupported hosts

Some Client API members exist in the TypeScript declarations but not in every client, for example side panes, the Device methods or event arguments on some events. The SDK checks presence before each call. A missing member is `HOST_CAPABILITY_UNAVAILABLE`, never a raw `TypeError`, so a feature can degrade on purpose:

<!-- snippet: examples/xrm/dom/host.ts#host-missing-capability -->
```ts
export async function openHelpPane() {
  const host = createXrmTestHost({ schema, omit: ['App.sidePanes'] });
  try {
    return await host.context.app.sidePanes.create({ title: 'Help' });
  } catch (error) {
    if (isDataverseError(error) && error.details.code === 'HOST_CAPABILITY_UNAVAILABLE') return undefined;
    throw error;
  }
}
```

## Test without a host

`dataverse-weave/testing/xrm` builds a deterministic in-memory host from a form descriptor and binds the real `createXrmContext` to it, so your tests run the same wrappers as production. It runs in plain Node with no network. Its default `fetch` rejects and records the attempt, which catches code that reached for the network. Compile tests with the same DOM library and `@types/xrm` as the code they test.

By default nothing is installed globally, so pass `host.xrm` and `host.fetch` explicitly. To test a form script that discovers the host at invocation, call `host.installGlobals()`: it defines the fake `Xrm` and, when the target has no `location`, a `location` with the host origin, so the generated `createXrmContext({})` discovers them. Pass capabilities in the options object when your script needs them. The function it returns restores every property exactly. `createXrmTestHost` also accepts `capabilities`, which `context.client` then carries.

<!-- snippet: examples/xrm/dom/host.ts#host-node-test -->
```ts
export function renameInTest(): string | null {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const form = host.context.form(host.form.context, AccountMainForm);
  form.field('name').setValue('Example Account');
  return form.field('name').getValue();
}
```

The test host records purposeful evidence (values set, handler counts, notifications by scope, navigation requests, loading, saves, grid refreshes), can inject host failures with `failNext`, supply host answers with `queue`, and remove members with `omit`. It implements the documented Client API subset only. Passing against it proves your logic and your use of the wrappers; it does not certify a real client. The [testing guide](../guides/testing.md) covers the rest.

## Bundle size

The root bundle never includes XRM, and the `/xrm` entry and the fake host are measured as separate closures: no other scenario can reach them, and the production `/xrm` closure never reaches the fake host. The bundle verification suite fails in the authoritative certification pipeline if either rule is broken.

Over a root client, the `/xrm` entry adds 21,000 bytes gzip (73,810 minified). A representative generated form consumer adds 22,201 bytes gzip. `defineForm` alone is 12,962 bytes gzip and pulls none of the context, form, navigation or client code. `testing/xrm` adds 8,426 bytes gzip over `/xrm` (60,247 minus 51,821 startup gzip) and appears in no production bundle. These figures come from packed-build esbuild measurements (see the [performance and bundles guide](../guides/performance-and-bundles.md) for the method and the other closures) and are checked against the documentation during release certification.

The `/xrm` increment over a root client is budgeted at 21,120 bytes gzip, and the representative generated form at 22,272. The measured figures are 21,000 bytes for the façade and 22,201 for a representative generated form, both under those budgets, and the bundle gate fails if either goes over. The budget is a bundle limit, not a performance certification. See the [performance and bundles guide](../guides/performance-and-bundles.md) for how the other closures compare.

## What the SDK does not wrap

`Xrm.WebApi.online` (use `context.client`), `Xrm.Panel` and the preview `Xrm.Copilot.executeEvent` and `executePrompt` stay native: reach them through `native`. `Xrm.Encoding` is wrapped by `encoding`, the other `Xrm.Copilot` members by `copilot`, and `Xrm.WebApi.offline` by the optional [mobile offline store](offline.md). A frame's `getContentWindow()` is a documented host-native escape hatch: the SDK offers no wrapper and makes no promise about cross-origin access. The SDK never uses `Xrm.Internal`, `Xrm.Page`, DOM scraping or other private host features, and does not offer them as a convenience. Against a live non-production model-driven app host, `34/34` automated read-only XRM browser cases passed; `5` manual XRM cases (`XRM-003`, `XRM-004`, `XRM-023`, `XRM-024`, `XRM-034`) and live Mobile Offline host end-to-end validation remain `NOT_RUN` (deferred for the current prerelease scope), and `331/453` catalog members carry the contract-test-only flag outside the `34` live browser cases (see [Client API coverage](coverage.md#live-validation-scope)). Microsoft's [Client API reference](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference) is the authority for host behavior.
