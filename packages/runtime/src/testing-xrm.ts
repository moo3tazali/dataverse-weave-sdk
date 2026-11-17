/// <reference types="xrm" preserve="true" />
/**
 * dataverse-weave/testing/xrm: a deterministic in-memory host for XRM tests. It is a fixture, not a mocking framework: `context` is the real
 * production `createXrmContext` bound to a fake host object that implements the documented Client API subset, so tests exercise exactly the
 * public /xrm wrappers. It never touches `window`, never performs a network request (its default `fetch` rejects and records the attempt) and keeps
 * only purposeful evidence (values set, events, notifications, navigation, loading, selections, saves), never wrapper internals.
 *
 * The fake implements the documented subset of a very large ambient host declaration, so the few structurally partial host objects it builds are
 * asserted to the host types at their creation points (`as unknown as Xrm...`); nothing outside this entry makes such an assertion about a host.
 */
import { createXrmContext } from './xrm/context.js';
import type { XrmContext } from './xrm/types.js';
/* Type-only re-exports of named types that the fake host's signatures reference (erased at runtime). */
export type { Capability } from './capability.js';
export type { AnyFormDescriptor } from './xrm/descriptor-types.js';
export type { XrmContext } from './xrm/types.js';
import type { AnyFormDescriptor } from './xrm/descriptor-types.js';
import type { Capability } from './capability.js';

type Rec = Record<string, unknown>;
type Fn = (...args: never[]) => unknown;

/**
 * Options for {@link createXrmTestHost}. Only `schema` is required. Every default is a fixed constant, so two hosts built from the same options
 * behave identically.
 *
 * @typeParam Schema - The generated schema type the context is bound to.
 */
export interface XrmTestHostOptions<Schema, Caps extends readonly Capability[] = []> {
  /** The generated schema, as passed to the production `createXrmContext`. Its registered entity descriptors are the ones `context.form`, `context.grid` and the navigation helpers accept. */
  readonly schema: Schema;
  /** Client capabilities of `context.client`, passed to the production `createXrmContext`, for example `[bulkOperations]` from `dataverse-weave/batch`. */
  readonly capabilities?: Caps;
  /**
   * Builds the fake form from the descriptor: attributes of the right host type, controls, tabs, sections, quick views (unloaded) and subgrids.
   * Omit it for a host with no form: `host.form` then rejects every member lookup, and the host entity name is `account`.
   */
  readonly form?: AnyFormDescriptor;
  /** Trusted origin, also reported by the fake as the organization URL; default `https://example.crm.dynamics.com`. It must be a valid organization origin (HTTPS, no path, query or credentials) or creation fails. */
  readonly origin?: string;
  /** Fetch used by `context.client`. The default rejects with a `TypeError` and records the URL in `evidence.fetchCalls`, so nothing reaches a network; supply your own to script responses. */
  readonly fetch?: typeof fetch;
  /** Values the host reports as the signed-in user. Defaults: a fixed id, name `Example User`, language 1033, left-to-right, no security roles. */
  readonly user?: { readonly id?: string; readonly name?: string; readonly languageId?: number; readonly isRTL?: boolean; readonly roles?: readonly { readonly id: string; readonly name?: string }[]; readonly securityRolePrivileges?: readonly string[] };
  /** Values the host reports for the organization. `version` defaults to `9.2.0.0`. A given `settings` object replaces the default settings (`uniqueName`, `languageId`, `isAutoSaveEnabled`) as a whole. */
  readonly organization?: { readonly version?: string; readonly settings?: Rec };
  /**
   * Values the host reports about the client: `clientType` (default `Web`), `formFactor` (0 unknown, 1 desktop, 2 tablet, 3 phone; default 1) and
   * `offline` (default `false`). While offline, the data client refuses with `HOST_OFFLINE` before it forms a request.
   */
  readonly environment?: { readonly clientType?: string; readonly formFactor?: 0 | 1 | 2 | 3; readonly offline?: boolean };
  /**
   * Host members to remove, as dotted paths (`'App.sidePanes'`, `'Device.captureImage'`, `'Utility.getEntityMainFormDescriptor'`), to test missing capabilities.
   * Paths are relative to the `Xrm` object (`Navigation`, `Utility`, `App`, `Device`); a wrapper call that needs a removed member fails with
   * `HOST_CAPABILITY_UNAVAILABLE`. Unknown paths are ignored. Removing `Utility.getGlobalContext` makes creation itself fail.
   */
  readonly omit?: readonly string[];
}
/**
 * The kind of event an execution context simulates. `'plain'` carries no event arguments (field and grid events), `'load'` carries data-load arguments,
 * `'save'` carries save arguments (`getSaveMode`, `preventDefault`) and `'save-async'` adds `preventDefaultOnError` and `disableAsyncTimeout`.
 */
export type ExecutionKind = 'plain' | 'load' | 'save' | 'save-async';
/**
 * A deterministic, in-memory host for tests, returned by {@link createXrmTestHost}. It bundles the fake `Xrm` object, the production context bound to it,
 * a driver for the fake form and the evidence the wrappers left behind. It is synthetic: it proves SDK behavior against the documented Client API subset,
 * not the behavior of a live model-driven app. It needs no `window`, no `Xrm` global and no network.
 *
 * @typeParam Schema - The generated schema type the context is bound to.
 */
export interface XrmTestHost<Schema, Caps extends readonly Capability[] = []> {
  /** The fake `Xrm` object (the documented Client API subset). Nothing is installed globally by default: pass it explicitly, or call `installGlobals` to make the zero-argument `createXrmContext` discover it. */
  readonly xrm: Xrm.XrmStatic;
  /** The trusted origin the fake reports and the context was created with. */
  readonly origin: string;
  /** The fetch the data client uses: the `fetch` option, or the default that rejects and records the attempt. */
  readonly fetch: typeof fetch;
  /** The production `createXrmContext` over this fake host, so tests call the same wrappers as production code. */
  readonly context: XrmContext<Schema, Caps>;
  /**
   * Installs the fake host as the ambient host for a zero-argument `createXrmContext({ ... })` call: defines `Xrm` on `target` (the fake `xrm`) and, only when
   * `target` has no `location`, a `location` whose `origin` is this host's origin. Every property it defines is restored exactly by the returned function
   * (a property that did not exist is deleted). Calling the returned function again does nothing. Nothing else is touched.
   *
   * @param target - The object to install on; defaults to `globalThis`.
   * @returns The uninstall function.
   */
  installGlobals(target?: object): () => void;
  /** Driver and inspector for the fake form built from the `form` option. */
  readonly form: FakeForm;
  /**
   * A new event execution context (each call is a new event).
   *
   * @param kind - Which event to simulate; default `'plain'`.
   * @param saveMode - The value `getSaveMode()` returns for the save kinds; default 1 (save). Ignored for the other kinds.
   * @returns A fake execution context with flags for the calls the code under test made on it.
   */
  createExecutionContext(kind?: ExecutionKind, saveMode?: number): FakeExecution;
  /**
   * A standalone grid control for `context.grid(...)`. Refreshes of it are recorded in `evidence.gridRefreshes` under the label `standalone`.
   *
   * @param rows - The initially selected rows; the total record count starts at their number.
   * @returns A driver for the fake grid.
   */
  createGrid(rows?: readonly FakeRow[]): FakeGrid;
  /**
   * What the host was asked to do, for assertions. Each list is live and in call order. Only purposeful facts are kept, never wrapper internals:
   * `fetchCalls` (URLs passed to the default fetch), `navigation` (each navigation method and its arguments, including side pane navigation),
   * `loading` (progress indicator `'show'` and `'close'`), `appNotifications` (global notifications, with whether each was cleared),
   * `gridRefreshes` (labels of refreshed grids) and `parentGridRefreshes` (records passed to `refreshParentGrid`).
   */
  readonly evidence: {
    readonly fetchCalls: readonly string[];
    readonly navigation: readonly { readonly method: string; readonly args: readonly unknown[] }[];
    readonly loading: readonly ('show' | 'close')[];
    readonly appNotifications: readonly { readonly id: string; readonly input: unknown; readonly cleared: boolean }[];
    readonly gridRefreshes: readonly string[];
    readonly parentGridRefreshes: readonly unknown[];
    /** Form entity names passed to `formContext.ui.setFormEntityName`, in call order. */
    readonly formEntityNames: readonly string[];
    readonly formNavigations: readonly string[];
    /** C4: the argument lists `ui.process.reflow` received, one entry per call. */
    readonly processReflows: readonly (readonly unknown[])[];
    /** C4: the stage navigation behavior object; `allowCreateNew` holds the handler the SDK wrote, if any. */
    readonly stageNavigation: { readonly allowCreateNew?: unknown };
  };
  /**
   * The next call to a host method fails (a thrown error for sync methods, a rejection for promise methods): `host.failNext('Navigation.openForm')`.
   * One-shot: the call after the failed one succeeds. The wrapper reports it as `HOST_OPERATION_FAILED`.
   *
   * @param path - The host method key, such as `'Navigation.openForm'`, `'control.setFocus'`, `'attribute.setValue'` or `'data.save'`.
   */
  failNext(path: string): void;
  /**
   * Queue the next results of host methods that need an answer (`'Utility.lookupObjects'`, `'Device.captureImage'`, `'Navigation.openConfirmDialog'`, ...).
   * Queued values are used first-in first-out instead of the built-in answer, one per call. Queue an `Error` instance to make that call fail.
   *
   * @param path - The host method key, as for {@link XrmTestHost.failNext}.
   * @param value - The result the method returns (or resolves to) once.
   */
  queue(path: string, value: unknown): void;
  /** Total live handlers registered on the fake host (a leak check): attribute, form, grid, pre-search, post-save, tab-state and process handlers. */
  readonly liveHandlerCount: number;
  /** Drops every handler registered on the fake host and resets `liveHandlerCount` to 0. Calling it again does nothing; recorded evidence and form values are kept. */
  dispose(): void;
}
/** A row in a fake grid's selection. */
export interface FakeRow {
  /** Logical name of the row's table. */
  readonly entity: string;
  /** Row GUID; the host reports it in braces and upper case, as a real host does. */
  readonly id: string;
  /** Primary name shown for the row; when omitted the reference carries no name. */
  readonly name?: string;
}
/** A fake grid (a subgrid of the fake form, or a standalone one from `createGrid`) with the controls a test needs to drive it. */
export interface FakeGrid {
  /** The host-shaped grid control: pass it to `context.grid(...)`. `getRows()` returns the rows given at creation; the selection and total come from `select` and `setTotal`. */
  readonly control: Xrm.Controls.GridControl;
  /** The view selector's current view as the host stores it (set by `grid.viewSelector().setCurrent`). */
  readonly viewCurrent: unknown;
  /** How many times the host grid ribbon was refreshed. */
  readonly ribbonRefreshes: number;
  /**
   * Replaces the selected rows the host reports.
   *
   * @param rows - The rows to report as selected.
   */
  select(rows: readonly FakeRow[]): void;
  /**
   * Sets the total record count the host reports.
   *
   * @param count - The count to report.
   */
  setTotal(count: number): void;
  /** Fires the grid's registered OnLoad handlers, each with a new plain execution context. */
  fireLoad(): void;
  /** How many OnLoad handlers are registered on this grid right now, for leak checks. */
  readonly handlers: number;
}
/** The process events the fake host fires: the two pre-events and their post-events, plus stage selection. */
export type FakeProcessEvent = 'preProcessStatus' | 'processStatus' | 'preStage' | 'stage' | 'stageSelected';
/** C1: control events the driver can fire (`fireEvent`): output change, lookup tag click, post-search, result opened and selection. */
export type FakeControlEvent = 'outputChange' | 'lookupTagClick' | 'postSearch' | 'resultOpened' | 'selection';
/** The save result a fake post-save context reports. Omitted fields are a successful save with no lookup and no error. */
export interface FakePostSave {
  /** Whether the fake save succeeded. Defaults to `true`. */
  readonly isSuccess?: boolean;
  /** The saved record the fake reports. `null` or omitted reports no lookup. */
  readonly entityReference?: { readonly id: string; readonly entityType: string; readonly name?: string } | null;
  /** The host error object of a failed save. `null` or omitted reports no error. */
  readonly errorInfo?: object | null;
}
interface FakeStage { id: string; name: string; status: 'active' | 'inactive'; category: number }
/** The fake execution context of one event, with flags recording what the code under test did to the event. */
export interface FakeExecution {
  /** The host-shaped execution context: pass it to a handler, `context.form(...)` or `context.execution(...)`. */
  readonly context: Xrm.Events.EventContext;
  /** `true` once `preventDefault` was called on the save arguments. Always `false` for the other kinds. */
  readonly defaultPrevented: boolean;
  /** `true` once `preventDefaultOnError` was called; only the `'save-async'` kind has that member. */
  readonly preventedOnError: boolean;
  /** `true` once `disableAsyncTimeout` was called; only the `'save-async'` kind has that member. */
  readonly asyncTimeoutDisabled: boolean;
}
/**
 * Driver and inspector for the fake form. Inspectors return snapshots, so an assertion never sees later changes. Lookups by name fail with a plain
 * `Error` (`The fake form has no member "..."`) for a name the form descriptor did not declare, which is a test bug and not an SDK error.
 */
export interface FakeForm {
  /** The host-shaped form context: pass it to `context.form(...)` in place of an execution context. */
  readonly context: Xrm.FormContext;
  /**
   * What the form currently holds for an attribute (the host-native value), for assertions.
   *
   * @param name - Field key declared by the form descriptor (the host logical name is used internally).
   */
  valueOf(name: string): unknown;
  /**
   * Simulates a user edit: sets the host value, marks the attribute dirty and fires its change handlers. It bypasses the host `setValue`, so it adds nothing
   * to `setCalls` or `fireCount`, and the value is not validated.
   *
   * @param name - Field key declared by the form descriptor (the host logical name is used internally).
   * @param value - The host-native value the user entered.
   */
  userEdit(name: string, value: unknown): void;
  /**
   * Attribute members as the host stores them: required level, submit mode, dirty flag, registered change handler count, the values passed to the
   * host `setValue` (`setCalls`) and how many times the host `fireOnChange` ran (`fireCount`).
   *
   * @param name - Field key declared by the form descriptor (the host logical name is used internally).
   */
  attribute(name: string): { readonly requiredLevel: string; readonly submitMode: string; readonly dirty: boolean; readonly changeHandlers: number; readonly setCalls: readonly unknown[]; readonly fireCount: number };
  /** C1: sets host facts an attribute reports (format, privilege, options, selected option, numeric limits, precision, max length, validity, party list). */
  attributeFacts(name: string, facts: Readonly<Record<string, unknown>>): void;
  /** C1: sets host facts a control reports (control type, outputs, initial and current URL, search query, result count). */
  controlFacts(name: string, facts: Readonly<Record<string, unknown>>): void;
  /**
   * Control members as the host stores them: visibility, disabled flag, label, notifications (`id`, `message`, `level`), registered pre-search handler
   * count and custom filters added. `firePreSearch()` runs the pre-search handlers.
   *
   * @param name - Control name declared by the form descriptor (an attribute's own control has the attribute's name).
   */
  control(name: string): { readonly visible: boolean; readonly disabled: boolean; readonly label: string; readonly notifications: readonly { readonly id: string; readonly message: string; readonly level: string }[]; readonly preSearchHandlers: number; readonly customFilters: readonly { readonly filter: string; readonly entity: string | undefined }[]; readonly customViews: readonly (readonly unknown[])[]; readonly defaultView: string | undefined; firePreSearch(): void; readonly options: readonly { readonly text: string; readonly value: number }[]; readonly entityTypes: readonly string[]; readonly refreshes: number; readonly outputChangeHandlers: number; readonly lookupTagClickHandlers: number; readonly selectionHandlers: number; readonly openRequests: readonly { readonly resultNumber: number; readonly mode: string | undefined }[]; fireEvent(event: FakeControlEvent, tag?: unknown): void };
  /** Form-level notifications currently shown, in the order they were set. Clearing one removes it. */
  readonly formNotifications: readonly { readonly id: string; readonly message: string; readonly level: string }[];
  /** Counters of host lifecycle calls (`saves`, `refreshes`, `closes`, `ribbonRefreshes`) and the options each save received (`saveOptions`). A host save marks every attribute clean. */
  readonly lifecycle: { readonly saves: number; readonly refreshes: number; readonly closes: number; readonly ribbonRefreshes: number; readonly saveOptions: readonly unknown[] };
  /**
   * Visibility and expanded state of a tab as the host stores them.
   *
   * @param name - Tab name declared by the form descriptor.
   */
  tab(name: string): { readonly visible: boolean; readonly expanded: boolean };
  /**
   * Visibility of a section as the host stores it.
   *
   * @param tab - Name of the tab that holds the section.
   * @param name - Section name declared in that tab.
   */
  section(tab: string, name: string): { readonly visible: boolean };
  /**
   * Marks a quick view as loaded, as the host does after it renders. Before this call the quick view is unloaded and its controls are absent.
   *
   * @param name - Quick view name declared by the form descriptor.
   * @param values - Values by field key; declared fields without a value read as `null`.
   */
  loadQuickView(name: string, values?: Rec): void;
  /**
   * The fake grid of a declared subgrid. Subgrid refreshes are recorded in `evidence.gridRefreshes` under the subgrid name.
   *
   * @param name - Subgrid name declared by the form descriptor.
   */
  subgrid(name: string): FakeGrid;
  /** Fires the form's registered OnLoad handlers (`formContext.ui.addOnLoad`), each with a new plain execution context. */
  fireLoad(): void;
  /** Fires the form's registered data OnLoad handlers (`formContext.data.addOnLoad`), each with a new plain execution context. */
  fireDataLoad(): void;
  /**
   * Fires the form's registered OnSave handlers, each with a plain execution context that has no save arguments. It does not call the host save and does
   * not change `lifecycle`. To exercise `preventDefault`, build a `'save'` context with `createExecutionContext` and call the handler yourself.
   */
  fireSave(): void;
  /** `true` while any attribute is dirty (set through the host or by `userEdit`) and no host save has run since. */
  readonly dirty: boolean;
  /** Sets what `ui.getFormType()` returns; the default is 2 (update). Integers outside the Client API set reach the SDK unchanged. */
  setFormType(value: number): void;
  /** Sets what `ui.getViewPortHeight()` and `ui.getViewPortWidth()` return (defaults 800 and 1280). Any value reaches the SDK unchanged. */
  setViewPort(height: number, width: number): void;
  /** Sets the outcome the fake process callbacks deliver (default `'success'`). A successful move or stage selection also changes the active stage. */
  setProcessOutcome(outcome: string): void;
  /**
   * C4: sets the value the fake `process.getProcessInstances` callback receives. The documented shape is one object whose keys are
   * `ProcessDefinitionID`, `ProcessDefinitionName`, `ProcessInstanceID`, `ProcessInstanceName`, `StatusCodeName` (strings) and `CreatedOnDate` (a Date).
   * Pass any other value to test the SDK's rejection of malformed host results.
   */
  setProcessInstancesPayload(payload: unknown): void;
  /** C4: sets the value every fake process step's `getProgress()` returns (default `1`). Pass a value outside 0..4 to test rejection. */
  setStepProgress(value: unknown): void;
  /** Fires the registered OnPostSave handlers with a post-save context that reports the given save result. */
  firePostSave(result?: FakePostSave): void;
  /** Fires the handlers registered on one process event. */
  fireProcessEvent(event: FakeProcessEvent): void;
  /** Fires the OnStateChange handlers of one tab. */
  fireTabState(tab: string): void;
  /** Live OnPostSave handlers, for leak checks. */
  readonly postSaveHandlers: number;
  /** Live OnStateChange handlers of one tab, for leak checks. */
  tabStateHandlers(tab: string): number;
  /** Live handlers of one process event, for leak checks. */
  processHandlers(event: FakeProcessEvent): number;
}

const HOST_TYPES: Readonly<Record<string, string>> = { string: 'string', memo: 'memo', boolean: 'boolean', integer: 'integer', double: 'double', decimal: 'decimal', money: 'money', datetime: 'datetime', choice: 'optionset', multichoice: 'multiselectoptionset', lookup: 'lookup' };
const DEFAULT_USER = '00000000-0000-0000-0000-0000000000a1';

class Collection<Item> {
  constructor(private readonly items: Map<string, Item>) {}
  get(name?: string): unknown { return name === undefined ? [...this.items.values()] : (this.items.get(name) ?? null); }
  getLength(): number { return this.items.size; }
}

/**
 * Builds a deterministic in-memory host and binds the production `createXrmContext` to it, so tests run exactly the public `/xrm` wrappers.
 *
 * What is simulated: the documented Client API subset the wrappers use (form attributes, controls, tabs, sections, quick views, subgrids, form and
 * grid events, global context, navigation, loading, side panes, utility, device). What is not: anything outside that subset, the browser and a real
 * model-driven app. It is synthetic, so a passing test proves your logic and your use of the wrappers, not the behavior of a live host.
 *
 * Drive events with `host.form` (`userEdit`, `fireLoad`, `fireSave`, `loadQuickView`, grid `select` and `fireLoad`) and
 * `host.createExecutionContext`. Inspect results through `host.form` snapshots and `host.evidence`. Fail or answer host calls with `failNext` and
 * `queue`, and remove members with the `omit` option. It never reads `window` or an `Xrm` global and performs no network request (the default
 * `fetch` rejects and records the attempt). There is no clock and no randomness, so the same calls give the same results.
 *
 * @example
 * ```ts
 * const host = createXrmTestHost({ schema, form: AccountMainForm });
 * const form = host.context.form(host.form.context, AccountMainForm);
 * form.field('name').setValue('Example Account');
 * host.form.valueOf('name'); // 'Example Account'
 * ```
 *
 * @typeParam Schema - The generated schema type the context is bound to.
 * @param options - The schema, the optional form descriptor and the values the fake host reports. See {@link XrmTestHostOptions}.
 * @returns The fake host: `xrm`, the bound `context`, the `form` driver, `evidence` and failure and answer injection.
 * @throws DataverseError `HOST_ORIGIN_MISMATCH` when `options.origin` is not a valid organization origin, and `HOST_CAPABILITY_UNAVAILABLE` when
 * `omit` removes `Utility.getGlobalContext`, because creating the context needs it. Both come from `createXrmContext`.
 */
export function createXrmTestHost<Schema, const Caps extends readonly Capability[] = []>(options: XrmTestHostOptions<Schema, Caps>): XrmTestHost<Schema, Caps> {
  const origin = options.origin ?? 'https://example.crm.dynamics.com';
  const queued = new Map<string, unknown[]>();
  const failures = new Set<string>();
  const omitted = new Set(options.omit ?? []);
  const fetchCalls: string[] = [];
  const navigation: { method: string; args: readonly unknown[] }[] = [];
  const loading: ('show' | 'close')[] = [];
  const appNotifications: { id: string; input: unknown; cleared: boolean }[] = [];
  const gridRefreshes: string[] = [];
  const parentGridRefreshes: unknown[] = [];
  let live = 0;

  /** Wraps a host method with failure injection; async methods reject, sync methods throw. */
  const method = (path: string, impl: Fn, async = false): Fn => ((...args: unknown[]) => {
    if (failures.delete(path)) { if (async) return Promise.reject(new Error('injected')); throw new Error('injected'); }
    const queuedValues = queued.get(path);
    const result = queuedValues && queuedValues.length > 0 ? queuedValues.shift() : (impl as (...a: unknown[]) => unknown)(...args);
    if (result instanceof Error) { if (async) return Promise.reject(result); throw result; }
    return async ? Promise.resolve(result) : result;
  }) as Fn;
  const handlers = <Handler>(list: Handler[]) => ({
    add(handler: Handler) { list.push(handler); live += 1; },
    remove(handler: Handler) { const index = list.indexOf(handler); if (index >= 0) { list.splice(index, 1); live -= 1; } },
  });

  /* -------- form ------------------------------------------------------- */
  const form = options.form;
  const entityName = form?.entity.header.logicalName ?? 'account';
  /* The fake host is keyed by HOST logical names; the driver accepts descriptor keys and maps them here. */
  const hostNameOf = (fields: Rec, key: string): string => (fields[key] as { readonly logicalName?: string } | undefined)?.logicalName ?? key;
  const formFields = (form?.entity.fields ?? {}) as Rec;
  const attributes = new Map<string, FakeAttribute>();
  const controls = new Map<string, FakeControl>();
  const attributeFor = (key: string): FakeAttribute => need(attributes, hostNameOf(formFields, key));
  const tabs = new Map<string, FakeTab>();
  const quickViews = new Map<string, FakeQuickView>();
  const subgrids = new Map<string, FakeGridState>();
  const formNotifications: { id: string; message: string; level: string }[] = [];
  const lifecycle = { saves: 0, refreshes: 0, closes: 0, ribbonRefreshes: 0, saveOptions: [] as unknown[] };
  const loadHandlers: Fn[] = [];
  const dataLoadHandlers: Fn[] = [];
  const saveHandlers: Fn[] = [];
  const postSaveList: Fn[] = [];
  const processEvents: Record<FakeProcessEvent, Fn[]> = { preProcessStatus: [], processStatus: [], preStage: [], stage: [], stageSelected: [] };
  const processStages: FakeStage[] = [{ id: 'stage-1', name: 'Qualify', status: 'active', category: 0 }, { id: 'stage-2', name: 'Develop', status: 'inactive', category: 1 }];
  let formType = 2;
  let viewPort = { height: 800, width: 1280 };
  let moveOutcome = 'success';
  let activeStageIndex = 0;
  const selectedStageIndex = 0;
  let instanceStatus = 'active';
  let processDisplay = 'expanded';
  let processVisible = true;

  interface FakeAttribute { name: string; type: string; value: unknown; dirty: boolean; required: string; submit: string; change: Fn[]; sets: unknown[]; fires: number; controlNames: string[]; facts: Rec; host: Rec }
  interface FakeControl { name: string; visible: boolean; disabled: boolean; label: string; notes: { id: string; message: string; level: string }[]; pre: Fn[]; filters: { filter: string; entity: string | undefined }[]; views: unknown[][]; defaultView: string | undefined; host: Rec; attribute?: string; facts: Rec; options: { text: string; value: number }[]; entityTypes: string[]; refreshes: number; outputChange: Fn[]; lookupTagClick: Fn[]; postSearch: Fn[]; resultOpened: Fn[]; selection: Fn[]; opened: { resultNumber: number; mode: string | undefined }[] }
  interface FakeTab { visible: boolean; expanded: boolean; sections: Map<string, { visible: boolean; controls: string[]; host: Rec }>; stateChange: Fn[]; host: Rec }
  interface FakeQuickView { loaded: boolean; values: Rec; fields: readonly string[]; names: Readonly<Record<string, string>>; host: Rec }
  interface FakeGridState { rows: FakeRow[]; loaded: readonly FakeRow[]; total: number; load: Fn[]; host: Rec; entity: string; relationship: unknown; viewCurrent: unknown; viewVisible: boolean; ribbons: number }

  const executionContext = (kind: ExecutionKind = 'plain', saveMode = 1, source?: unknown): FakeExecution => {
    const state = { prevented: false, onError: false, noTimeout: false };
    const args: Rec | undefined = kind === 'plain' ? undefined
      : kind === 'load' ? { getDataLoadState: () => 1 }
      : { getSaveMode: () => saveMode, isDefaultPrevented: () => state.prevented, preventDefault: () => { state.prevented = true; },
          ...(kind === 'save-async' ? { preventDefaultOnError: () => { state.onError = true; }, disableAsyncTimeout: () => { state.noTimeout = true; } } : {}) };
    const context: Rec = { getContext: () => globalContext, getDepth: () => 1, getEventSource: () => source ?? null, getFormContext: () => formContext, getSharedVariable: () => undefined, setSharedVariable: () => undefined, ...(args ? { getEventArgs: () => args } : {}) };
    return { context: context as unknown as Xrm.Events.EventContext, get defaultPrevented() { return state.prevented; }, get preventedOnError() { return state.onError; }, get asyncTimeoutDisabled() { return state.noTimeout; } };
  };
  const fire = (list: readonly Fn[], source?: unknown): void => { for (const handler of [...list]) (handler as (c: unknown) => void)(executionContext('plain', 1, source).context); };

  const control = (name: string, attribute?: string): FakeControl => {
    const existing = controls.get(name);
    if (existing) return existing;
    const state: FakeControl = { name, visible: true, disabled: false, label: name, notes: [], pre: [], filters: [], views: [], defaultView: undefined, host: {}, ...(attribute ? { attribute } : {}), facts: {}, options: [], entityTypes: [], refreshes: 0, outputChange: [], lookupTagClick: [], postSearch: [], resultOpened: [], selection: [], opened: [] };
    const pre = handlers(state.pre);
    Object.assign(state.host, {
      getName: () => name, getVisible: method('control.getVisible', () => state.visible), setVisible: method('control.setVisible', (v: boolean) => { state.visible = v; }),
      getDisabled: method('control.getDisabled', () => state.disabled), setDisabled: method('control.setDisabled', (v: boolean) => { state.disabled = v; }),
      getLabel: method('control.getLabel', () => state.label), setLabel: method('control.setLabel', (v: string) => { state.label = v; }), setFocus: method('control.setFocus', () => undefined),
      setNotification: method('control.setNotification', (message: string, id: string) => { state.notes.push({ id, message, level: 'ERROR' }); return true; }),
      addNotification: method('control.addNotification', (n: { messages: string[]; uniqueId: string; notificationLevel: string }) => { state.notes.push({ id: n.uniqueId, message: n.messages[0] ?? '', level: n.notificationLevel }); return true; }),
      clearNotification: method('control.clearNotification', (id: string) => { const before = state.notes.length; state.notes = state.notes.filter((n) => n.id !== id); return state.notes.length !== before; }),
      getAttribute: () => (state.attribute ? attributes.get(state.attribute)?.host ?? null : null),
      addPreSearch: method('control.addPreSearch', pre.add), removePreSearch: method('control.removePreSearch', pre.remove),
      addCustomFilter: method('control.addCustomFilter', (filter: string, entity?: string) => { state.filters.push({ filter, entity }); }),
      addCustomView: method('control.addCustomView', (...args: unknown[]) => { state.views.push(args); }),
      getDefaultView: method('control.getDefaultView', () => state.defaultView ?? null),
      setDefaultView: method('control.setDefaultView', (viewId: string) => { state.defaultView = viewId; }),
    });
    // C1: control extension members (standard outputs, choice options, lookup entity types and tag clicks, iframe source, knowledge base search, refresh).
    const outputChange = handlers(state.outputChange);
    const lookupTag = handlers(state.lookupTagClick);
    const postSearch = handlers(state.postSearch);
    const resultOpened = handlers(state.resultOpened);
    const selection = handlers(state.selection);
    Object.assign(state.host, {
      getControlType: method('control.getControlType', () => state.facts.controlType ?? (attribute ? 'standard' : 'iframe')),
      getOutputs: method('control.getOutputs', () => state.facts.outputs ?? {}),
      addOnOutputChange: method('control.addOnOutputChange', outputChange.add), removeOnOutputChange: method('control.removeOnOutputChange', outputChange.remove),
      addOption: method('control.addOption', (option: { text: string; value: number }, index?: number) => { state.options.splice(index ?? state.options.length, 0, { text: option.text, value: option.value }); }),
      removeOption: method('control.removeOption', (value: number) => { state.options = state.options.filter((option) => option.value !== value); }),
      clearOptions: method('control.clearOptions', () => { state.options = []; }),
      getOptions: method('control.getOptions', () => state.options.map((option) => ({ ...option }))),
      setEntityTypes: method('control.setEntityTypes', (names: string[]) => { state.entityTypes = [...names]; }),
      getEntityTypes: method('control.getEntityTypes', () => [...state.entityTypes]),
      addOnLookupTagClick: method('control.addOnLookupTagClick', lookupTag.add), removeOnLookupTagClick: method('control.removeOnLookupTagClick', lookupTag.remove),
      getInitialUrl: method('control.getInitialUrl', () => state.facts.initialUrl ?? ''),
      getSrc: method('control.getSrc', () => state.facts.src ?? state.facts.initialUrl ?? ''),
      setSrc: method('control.setSrc', (url: string) => { state.facts.src = url; }),
      getSearchQuery: method('control.getSearchQuery', () => state.facts.searchQuery ?? ''),
      setSearchQuery: method('control.setSearchQuery', (text: string) => { state.facts.searchQuery = text; }),
      getTotalResultCount: method('control.getTotalResultCount', () => state.facts.totalResults ?? 0),
      addOnPostSearch: method('control.addOnPostSearch', postSearch.add), removeOnPostSearch: method('control.removeOnPostSearch', postSearch.remove),
      addOnResultOpened: method('control.addOnResultOpened', resultOpened.add), removeOnResultOpened: method('control.removeOnResultOpened', resultOpened.remove),
      addOnSelection: method('control.addOnSelection', selection.add), removeOnSelection: method('control.removeOnSelection', selection.remove),
      refresh: method('control.refresh', () => { state.refreshes += 1; }),
      getParent: method('control.getParent', () => ({ getName: method('section.getName', () => state.facts.sectionName ?? 'section') })),
      getSelectedResults: method('control.getSelectedResults', () => state.facts.selectedResult),
      openSearchResult: method('control.openSearchResult', (resultNumber: number, mode?: string) => { state.opened.push({ resultNumber, mode }); return state.facts.openStatus ?? 1; }),
      getState: method('control.getState', () => state.facts.timerState ?? 1),
    });
    controls.set(name, state);
    return state;
  };

  const addAttribute = (name: string, type: string): FakeAttribute => {
    const state: FakeAttribute = { name, type, value: null, dirty: false, required: 'none', submit: 'dirty', change: [], sets: [], fires: 0, controlNames: [name], facts: {}, host: {} };
    const change = handlers(state.change);
    Object.assign(state.host, {
      getName: () => name, getAttributeType: () => type, getValue: method('attribute.getValue', () => state.value),
      setValue: method('attribute.setValue', (value: unknown) => { state.value = value; state.dirty = true; state.sets.push(value); }),
      getIsDirty: method('attribute.getIsDirty', () => state.dirty),
      getRequiredLevel: method('attribute.getRequiredLevel', () => state.required), setRequiredLevel: method('attribute.setRequiredLevel', (v: string) => { state.required = v; }),
      getSubmitMode: method('attribute.getSubmitMode', () => state.submit), setSubmitMode: method('attribute.setSubmitMode', (v: string) => { state.submit = v; }),
      addOnChange: method('attribute.addOnChange', change.add), removeOnChange: method('attribute.removeOnChange', change.remove),
      fireOnChange: method('attribute.fireOnChange', () => { state.fires += 1; fire(state.change, state.host); }),
    });
    // C1: attribute members backed by the host facts the driver sets (`attributeFacts`). Absent facts read as the platform defaults.
    Object.assign(state.host, {
      getFormat: method('attribute.getFormat', () => state.facts.format ?? null),
      getUserPrivilege: method('attribute.getUserPrivilege', () => state.facts.privilege ?? { canRead: true, canUpdate: true, canCreate: true }),
      isValid: method('attribute.isValid', () => state.facts.valid ?? true),
      setIsValid: method('attribute.setIsValid', (valid: boolean, message: string) => { state.facts.valid = valid; state.facts.validMessage = message; }),
      getInitialValue: method('attribute.getInitialValue', () => state.facts.initial ?? null),
      getIsPartyList: method('attribute.getIsPartyList', () => state.facts.partyList ?? false),
      getOptions: method('attribute.getOptions', () => state.facts.options ?? []),
      getOption: method('attribute.getOption', (key: unknown) => (state.facts.options as Rec[] | undefined ?? []).find((o) => o.value === key || o.text === key) ?? null),
      getSelectedOption: method('attribute.getSelectedOption', () => state.facts.selected ?? null),
      getText: method('attribute.getText', () => state.facts.selectedText ?? null),
      getMax: method('attribute.getMax', () => state.facts.max ?? null), getMin: method('attribute.getMin', () => state.facts.min ?? null),
      getPrecision: method('attribute.getPrecision', () => state.facts.precision ?? null),
      setPrecision: method('attribute.setPrecision', (precision: number) => { state.facts.precision = precision; }),
      getMaxLength: method('attribute.getMaxLength', () => state.facts.maxLength ?? null),
    });
    attributes.set(name, state);
    control(name, name);
    return state;
  };

  if (form) {
    const fields = form.entity.fields as Rec;
    for (const key of Object.keys(form.attributes)) addAttribute(hostNameOf(fields, key), HOST_TYPES[(fields[key] as { kind: string }).kind]!);
    for (const name of Object.keys(form.partyLists)) addAttribute(name, 'lookup');
    for (const [name, spec] of Object.entries(form.controls as Record<string, { attribute?: string }>)) {
      const bound = spec.attribute === undefined ? undefined : hostNameOf(fields, spec.attribute);
      control(name, bound);
      if (bound && bound !== name) attributes.get(bound)?.controlNames.push(name);
    }
    for (const [tabName, tab] of Object.entries(form.tabs as Record<string, { sections: Record<string, { controls: string[] }> }>)) {
      const state: FakeTab = { visible: true, expanded: true, sections: new Map(), stateChange: [], host: {} };
      const tabMeta = { label: tabName, contentType: 'cardSections' };
      for (const [sectionName, section] of Object.entries(tab.sections)) {
        const sectionState = { visible: true, controls: section.controls, host: {} as Rec };
        const sectionLabel = { value: sectionName };
        Object.assign(sectionState.host, {
          getName: method('section.getName', () => sectionName), getParent: method('section.getParent', () => state.host), getLabel: method('section.getLabel', () => sectionLabel.value), setLabel: method('section.setLabel', (v: string) => { sectionLabel.value = v; }),
          getVisible: method('section.getVisible', () => sectionState.visible), setVisible: method('section.setVisible', (v: boolean) => { sectionState.visible = v; }),
          controls: new Collection(new Map(section.controls.map((c) => [c, control(c).host]))),
        });
        state.sections.set(sectionName, sectionState);
      }
      Object.assign(state.host, {
        getVisible: method('tab.getVisible', () => state.visible), setVisible: method('tab.setVisible', (v: boolean) => { state.visible = v; }),
        getName: method('tab.getName', () => tabName), getLabel: method('tab.getLabel', () => tabMeta.label), setLabel: method('tab.setLabel', (v: string) => { tabMeta.label = v; }),
        setFocus: method('tab.setFocus', () => undefined),
        getContentType: method('tab.getContentType', () => tabMeta.contentType), setContentType: method('tab.setContentType', (v: string) => { tabMeta.contentType = v; }),
        getDisplayState: method('tab.getDisplayState', () => (state.expanded ? 'expanded' : 'collapsed')), setDisplayState: method('tab.setDisplayState', (v: string) => { state.expanded = v === 'expanded'; }),
        sections: new Collection(new Map([...state.sections].map(([n, s]) => [n, s.host]))),
        addTabStateChange: method('tab.addTabStateChange', handlers(state.stateChange).add), removeTabStateChange: method('tab.removeTabStateChange', handlers(state.stateChange).remove),
      });
      tabs.set(tabName, state);
    }
    for (const [name, spec] of Object.entries(form.quickViews as Record<string, { entity: { fields: Rec }; fields: readonly string[] }>)) {
      const names = Object.fromEntries(spec.fields.map((key) => [key, hostNameOf(spec.entity.fields, key)]));
      const kinds = Object.fromEntries(spec.fields.map((key) => [names[key]!, (spec.entity.fields[key] as { kind: string }).kind]));
      const state: FakeQuickView = { loaded: false, values: {}, fields: Object.keys(kinds), names, host: {} };
      const qv = { label: name, visible: true, disabled: false };
      Object.assign(state.host, {
        isLoaded: method('quickView.isLoaded', () => state.loaded),
        getName: method('quickView.getName', () => name), getParent: method('quickView.getParent', () => ({ getName: method('section.getName', () => 'Summary') })), getControlType: method('quickView.getControlType', () => 'quickform'),
        getLabel: method('quickView.getLabel', () => qv.label), setLabel: method('quickView.setLabel', (v: string) => { qv.label = v; }),
        getVisible: method('quickView.getVisible', () => qv.visible), setVisible: method('quickView.setVisible', (v: boolean) => { qv.visible = v; }),
        getDisabled: method('quickView.getDisabled', () => qv.disabled), setDisabled: method('quickView.setDisabled', (v: boolean) => { qv.disabled = v; }),
        refresh: method('quickView.refresh', () => undefined), setFocus: method('quickView.setFocus', () => undefined),
        getControl: method('quickView.getControl', (field: string) => (state.loaded && Object.hasOwn(kinds, field) ? { getAttribute: () => ({ getValue: () => state.values[field] ?? null, getAttributeType: () => HOST_TYPES[kinds[field]!] }) } : null)),
      });
      quickViews.set(name, state);
    }
    // A subgrid is also a control of the form (FormXML lists it under both), so the grid methods are added to that same host object: getControl(name) then answers both control and grid calls.
    for (const name of Object.keys(form.subgrids)) subgrids.set(name, makeGrid(name, [], controls.get(name)?.host));
  }
  for (const state of attributes.values()) state.host.controls = new Collection(new Map(state.controlNames.map((c) => [c, controls.get(c)!.host])));

  function makeGrid(label: string, rows: readonly FakeRow[] = [], base?: Rec): FakeGridState {
    const state: FakeGridState = { rows: [...rows], loaded: [...rows], total: rows.length, load: [], host: base ?? {}, entity: 'contact', relationship: { attributeName: 'parentcustomerid', navigationPropertyName: 'contact_customer_accounts' }, viewCurrent: { id: '{00000000-0000-4000-8000-0000000000aa}', entityType: 'savedquery' }, viewVisible: true, ribbons: 0 };
    const load = handlers(state.load);
    // Documented shape: GridRow.data (GridRowData) and GridRowData.entity (GridEntity). The deprecated getData()/getEntity() methods are deliberately absent.
    const items = (list: readonly FakeRow[]) => new Collection(new Map(list.map((row, index) => [String(index), { data: { entity: { getEntityName: () => row.entity, getEntityReference: () => ({ id: `{${row.id.toUpperCase()}}`, entityType: row.entity }), getPrimaryAttributeValue: () => row.name ?? '', columns: { get: () => [{ getName: () => 'fullname' }, { getName: () => 'emailaddress1' }] } } } }])));
    // C4: grid name, control type and disabled state.
    let gridDisabled = false;
    const gridHost: Rec = {
      getSelectedRows: method('grid.getSelectedRows', () => items(state.rows)),
      getRows: method('grid.getRows', () => items(state.loaded)), getTotalRecordCount: method('grid.getTotalRecordCount', () => state.total),
    };
    const viewSelector: Rec = {
      getCurrentView: method('viewSelector.getCurrentView', () => state.viewCurrent), isVisible: method('viewSelector.isVisible', () => state.viewVisible),
      setCurrentView: method('viewSelector.setCurrentView', (item: unknown) => { state.viewCurrent = item; }),
    };
    Object.assign(state.host, {
      getGrid: () => gridHost, refresh: method('grid.refresh', () => { gridRefreshes.push(label); }), addOnLoad: method('grid.addOnLoad', load.add), removeOnLoad: method('grid.removeOnLoad', load.remove),
      getEntityName: method('grid.getEntityName', () => state.entity), getFetchXml: method('grid.getFetchXml', () => '<fetch><entity name="contact"/></fetch>'), getUrl: method('grid.getUrl', () => 'https://example.test/grid'),
      getRelationship: method('grid.getRelationship', () => state.relationship),
      refreshRibbon: method('grid.refreshRibbon', () => { state.ribbons += 1; }), getViewSelector: method('grid.getViewSelector', () => viewSelector),
      // C2: grid type (1 home-page, 2 subgrid) and related-grid members.
      getGridType: method('grid.getGridType', () => 2), openRelatedGrid: method('grid.openRelatedGrid', () => undefined),
      getName: method('grid.getName', () => label), getControlType: method('grid.getControlType', () => 'subgrid'), getParent: method('grid.getParent', () => ({ getName: () => 'Details section' })),
      getDisabled: method('grid.getDisabled', () => gridDisabled), setDisabled: method('grid.setDisabled', (value: boolean) => { gridDisabled = value; }),
    });
    return state;
  }
  const gridHandle = (state: FakeGridState): FakeGrid => ({
    control: state.host as unknown as Xrm.Controls.GridControl, select: (rows) => { state.rows = [...rows]; }, setTotal: (count) => { state.total = count; }, fireLoad: () => fire(state.load, state.host), get handlers() { return state.load.length; },
    get viewCurrent() { return state.viewCurrent; }, get ribbonRefreshes() { return state.ribbons; },
  });

  const formHandlers = { load: handlers(loadHandlers), save: handlers(saveHandlers) };
  const listOf = <Item>(items: readonly Item[]) => ({ getLength: () => items.length, get: (index: number) => items[index] ?? null });
  // C4: process steps, the stage navigation behavior (its allowCreateNew is what the SDK writes), isRendered, reflow and instance records.
  let processRendered = true;
  const processReflows: unknown[][] = [];
  const stageNavigation: Rec = {};
  let stepProgress: unknown = 1;
  let processInstancesPayload: unknown = { ProcessDefinitionID: 'process-1', ProcessDefinitionName: 'Sales Process', ProcessInstanceID: 'instance-1', ProcessInstanceName: 'Sales instance', StatusCodeName: 'Active', CreatedOnDate: new Date('2026-01-02T03:04:05.000Z') };
  const stepHost = (name: string): Rec => ({
    getName: () => name, getAttribute: () => 'name', getProgress: () => stepProgress, isRequired: () => true,
    setProgress: method('step.setProgress', () => (moveOutcome === 'success' ? 'success' : 'invalid')),
  });
  const stageHost = (stage: FakeStage): Rec => ({
    getId: () => stage.id, getName: () => stage.name, getEntityName: () => 'opportunity', getStatus: () => stage.status, getCategory: () => ({ getValue: () => stage.category }),
    getSteps: method('stage.getSteps', () => [stepHost(`${stage.name} step`)]), getNavigationBehavior: method('stage.getNavigationBehavior', () => stageNavigation),
  });
  const deliver = <Value>(callback: unknown, value: Value): void => { if (typeof callback === 'function') (callback as (v: Value) => void)(value); };
  /* A move changes the active stage only when the configured outcome is success; a move past either end reports beginning or end. */
  const move = (delta: number): string => {
    if (moveOutcome !== 'success') return moveOutcome;
    const next = activeStageIndex + delta;
    if (next < 0) return 'beginning';
    if (next >= processStages.length) return 'end';
    activeStageIndex = next;
    return 'success';
  };
  const processManager: Rec = {
    getActiveProcess: method('process.getActiveProcess', () => ({ getId: () => 'process-1', getName: () => 'Sales Process', getStatus: () => instanceStatus, getStages: () => listOf(processStages.map(stageHost)), isRendered: method('process.isRendered', () => processRendered) })),
    getActiveStage: method('process.getActiveStage', () => stageHost(processStages[activeStageIndex]!)),
    getSelectedStage: method('process.getSelectedStage', () => stageHost(processStages[selectedStageIndex]!)),
    getActivePath: method('process.getActivePath', () => listOf(processStages.map(stageHost))),
    getInstanceId: method('process.getInstanceId', () => 'instance-1'),
    getInstanceName: method('process.getInstanceName', () => 'Sales instance'),
    getStatus: method('process.getStatus', () => instanceStatus),
    getEnabledProcesses: method('process.getEnabledProcesses', (callback: unknown) => deliver(callback, { 'process-1': 'Sales Process' })),
    getProcessInstances: method('process.getProcessInstances', (callback: unknown) => deliver(callback, processInstancesPayload)),
    setStatus: method('process.setStatus', (status: string, callback: unknown) => { if (moveOutcome === 'success') instanceStatus = status; deliver(callback, moveOutcome === 'success' ? status : 'invalid'); }),
    moveNext: method('process.moveNext', (callback: unknown) => deliver(callback, move(1))),
    movePrevious: method('process.movePrevious', (callback: unknown) => deliver(callback, move(-1))),
    setActiveStage: method('process.setActiveStage', (stageId: string, callback: unknown) => { const index = processStages.findIndex((s) => s.id === stageId); if (moveOutcome === 'success' && index >= 0) activeStageIndex = index; deliver(callback, moveOutcome); }),
    setActiveProcess: method('process.setActiveProcess', (_id: string, callback: unknown) => deliver(callback, moveOutcome)),
    setActiveProcessInstance: method('process.setActiveProcessInstance', (_id: string, callback: unknown) => deliver(callback, moveOutcome)),
    addOnPreProcessStatusChange: method('process.addOnPreProcessStatusChange', handlers(processEvents.preProcessStatus).add),
    removeOnPreProcessStatusChange: method('process.removeOnPreProcessStatusChange', handlers(processEvents.preProcessStatus).remove),
    addOnProcessStatusChange: method('process.addOnProcessStatusChange', handlers(processEvents.processStatus).add),
    removeOnProcessStatusChange: method('process.removeOnProcessStatusChange', handlers(processEvents.processStatus).remove),
    addOnPreStageChange: method('process.addOnPreStageChange', handlers(processEvents.preStage).add),
    removeOnPreStageChange: method('process.removeOnPreStageChange', handlers(processEvents.preStage).remove),
    addOnStageChange: method('process.addOnStageChange', handlers(processEvents.stage).add),
    removeOnStageChange: method('process.removeOnStageChange', handlers(processEvents.stage).remove),
    addOnStageSelected: method('process.addOnStageSelected', handlers(processEvents.stageSelected).add),
    removeOnStageSelected: method('process.removeOnStageSelected', handlers(processEvents.stageSelected).remove),
  };
  const formEntityNames: string[] = [];
  const formNavigations: string[] = [];
  const navState = { label: 'Details', visible: true, focuses: 0 };
  const navItemHost: Rec = {
    getId: method('navigation.item.getId', () => 'navDetails'),
    getLabel: method('navigation.item.getLabel', () => navState.label),
    setLabel: method('navigation.item.setLabel', (label: string) => { navState.label = label; }),
    getVisible: method('navigation.item.getVisible', () => navState.visible),
    setVisible: method('navigation.item.setVisible', (v: boolean) => { navState.visible = v; }),
    setFocus: method('navigation.item.setFocus', () => { navState.focuses += 1; }),
  };
  const formItem = (id: string, label: string): Rec => ({
    getId: method('formSelector.item.getId', () => id),
    getLabel: method('formSelector.item.getLabel', () => label),
    getVisible: method('formSelector.item.getVisible', () => true),
    setVisible: method('formSelector.item.setVisible', () => undefined),
    navigate: method('formSelector.item.navigate', () => { formNavigations.push(id); }),
  });
  const formContext: Rec = {
    getAttribute: method('form.getAttribute', (name: string) => attributes.get(name)?.host ?? null),
    getControl: method('form.getControl', (name: string) => controls.get(name)?.host ?? subgrids.get(name)?.host ?? null),
    data: {
      addOnLoad: method('data.addOnLoad', handlers(dataLoadHandlers).add), removeOnLoad: method('data.removeOnLoad', handlers(dataLoadHandlers).remove),
      getIsDirty: method('data.getIsDirty', () => [...attributes.values()].some((a) => a.dirty)),
      isValid: method('data.isValid', () => true),
      save: method('data.save', (saveOptions?: unknown) => { lifecycle.saves += 1; lifecycle.saveOptions.push(saveOptions); for (const a of attributes.values()) a.dirty = false; }, true),
      refresh: method('data.refresh', () => { lifecycle.refreshes += 1; }, true),
      // C2: record reads through formContext.data.entity (synthetic record id).
      entity: { getEntityName: () => entityName, getId: () => '{00000000-0000-4000-8000-0000000000cc}', getEntityReference: () => ({ id: '{00000000-0000-4000-8000-0000000000cc}', entityType: entityName }), getPrimaryAttributeValue: () => 'Example record', getIsDirty: () => false, isValid: () => true, getDataXml: () => '<entity />', addOnSave: method('entity.addOnSave', formHandlers.save.add), removeOnSave: method('entity.removeOnSave', formHandlers.save.remove), addOnPostSave: method('entity.addOnPostSave', handlers(postSaveList).add), removeOnPostSave: method('entity.removeOnPostSave', handlers(postSaveList).remove) },
      process: processManager,
    },
    ui: {
      close: method('ui.close', () => { lifecycle.closes += 1; }), refreshRibbon: method('ui.refreshRibbon', () => { lifecycle.ribbonRefreshes += 1; }),
      setFormNotification: method('ui.setFormNotification', (message: string, level: string, id: string) => { formNotifications.push({ id, message, level }); return true; }),
      clearFormNotification: method('ui.clearFormNotification', (id: string) => { const index = formNotifications.findIndex((n) => n.id === id); if (index < 0) return false; formNotifications.splice(index, 1); return true; }),
      tabs: new Collection(new Map([...tabs].map(([n, t]) => [n, t.host]))),
      quickForms: new Collection(new Map([...quickViews].map(([n, q]) => [n, q.host]))),
      getFormType: method('ui.getFormType', () => formType),
      getViewPortHeight: method('ui.getViewPortHeight', () => viewPort.height),
      getViewPortWidth: method('ui.getViewPortWidth', () => viewPort.width),
      process: { getDisplayState: method('ui.process.getDisplayState', () => processDisplay), setDisplayState: method('ui.process.setDisplayState', (v: string) => { processDisplay = v; }), getVisible: method('ui.process.getVisible', () => processVisible), setVisible: method('ui.process.setVisible', (v: boolean) => { processVisible = v; }), reflow: method('ui.process.reflow', (...args: unknown[]) => { processReflows.push(args); }) },
      formSelector: { getCurrentItem: () => formItem(form?.id ?? DEFAULT_USER, 'Form'), items: new Collection(new Map([['Main', formItem('Main', 'Main form')]])) },
      // C2: form-level navigation item and the documented formContext.ui members.
      navigation: { items: new Collection(new Map([['navDetails', navItemHost]])) },
      addOnLoad: method('ui.addOnLoad', formHandlers.load.add), removeOnLoad: method('ui.removeOnLoad', formHandlers.load.remove),
      setFormEntityName: method('ui.setFormEntityName', (name: string) => { formEntityNames.push(name); }),
    },
  };

  /* -------- global context, navigation, app, utility, device ------------- */
  const user = options.user ?? {};
  const environment = options.environment ?? {};
  const globalContext: Rec = {
    client: { getClient: () => environment.clientType ?? 'Web', getClientState: () => (environment.offline === true ? 'Offline' : 'Online'), getFormFactor: () => environment.formFactor ?? 1, isOffline: method('client.isOffline', () => environment.offline === true), isNetworkAvailable: () => true },
    userSettings: { securityRolePrivileges: [...(user.securityRolePrivileges ?? [])], userId: `{${(user.id ?? DEFAULT_USER).toUpperCase()}}`, userName: user.name ?? 'Example User', languageId: user.languageId ?? 1033, isRTL: user.isRTL ?? false, roles: new Collection(new Map((user.roles ?? []).map((r, i) => [String(i), { id: `{${r.id.toUpperCase()}}`, name: r.name, entityType: 'role' }]))) },
    organizationSettings: { ...(options.organization?.settings ?? { uniqueName: 'example', languageId: 1033, isAutoSaveEnabled: false }) },
    getClientUrl: method('globalContext.getClientUrl', () => origin),
    getCurrentAppUrl: method('globalContext.getCurrentAppUrl', () => `${origin}/main.aspx?appid=example`),
    // C3: getCurrentAppName is Promise-based in the documented Client API
    getCurrentAppName: method('globalContext.getCurrentAppName', () => 'Example App', true),
    getVersion: () => options.organization?.version ?? '9.2.0.0',
    getCurrentAppProperties: method('globalContext.getCurrentAppProperties', () => ({ appId: 'app-1', displayName: 'Example App', uniqueName: 'example_app', url: `${origin}/main.aspx?appid=app-1` }), true),
  };
  const nav = (name: string, async: boolean, impl: Fn = () => undefined): Fn => {
    const inner = method(`Navigation.${name}`, impl, async) as (...a: unknown[]) => unknown;
    return ((...args: unknown[]) => { navigation.push({ method: name, args }); return inner(...args); }) as Fn;
  };
  const panes = new Map<string, Rec>();
  let paneState = 1;
  const makePane = (paneId: string, initial: Rec = {}): Rec => {
    const pane: Rec = { paneId, width: 400, badge: false, title: typeof initial.title === 'string' ? initial.title : '', hidden: initial.hidden === true, selections: 0, navigate: method('SidePane.navigate', (page: unknown) => { navigation.push({ method: 'pane.navigate', args: [page] }); }, true), close: method('SidePane.close', () => { panes.delete(paneId); }, true) };
    pane.select = method('SidePane.select', () => { pane.selections = (pane.selections as number) + 1; });
    return pane;
  };
  // C3: the five-character markup escape used by the synthetic Encoding members.
  const escapeMarkup = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const unescapeMarkup = (value: string): string => value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const xrm: Rec = {
    Navigation: { navigateTo: nav('navigateTo', true), openForm: nav('openForm', true, () => ({ savedEntityReference: [] })), openUrl: nav('openUrl', false), openWebResource: nav('openWebResource', false), openFile: nav('openFile', false),
      openAlertDialog: nav('openAlertDialog', true), openConfirmDialog: nav('openConfirmDialog', true, () => ({ confirmed: true })), openErrorDialog: nav('openErrorDialog', true) },
    // C3: Xrm.Encoding (synchronous string helpers) and Xrm.Copilot (promise-based members). Synthetic results only; a real host owns these rules.
    Encoding: {
      htmlAttributeEncode: method('Encoding.htmlAttributeEncode', (value: string) => escapeMarkup(value)),
      htmlDecode: method('Encoding.htmlDecode', (value: string) => unescapeMarkup(value)),
      htmlEncode: method('Encoding.htmlEncode', (value: string) => escapeMarkup(value)),
      xmlAttributeEncode: method('Encoding.xmlAttributeEncode', (value: string) => escapeMarkup(value)),
      xmlEncode: method('Encoding.xmlEncode', (value: string) => escapeMarkup(value)),
    },
    Copilot: {
      addActionHandler: method('Copilot.addActionHandler', () => undefined, true),
      removeActionHandler: method('Copilot.removeActionHandler', () => undefined, true),
      addDefaultActionHandlers: method('Copilot.addDefaultActionHandlers', () => undefined, true),
      removeDefaultActionHandlers: method('Copilot.removeDefaultActionHandlers', () => undefined, true),
      getCurrentAgent: method('Copilot.getCurrentAgent', () => ({ agentId: null, mode: null }), true),
      isM365CopilotEnabled: method('Copilot.isM365CopilotEnabled', () => false, true),
      openM365CopilotPanel: method('Copilot.openM365CopilotPanel', () => undefined, true),
      sendPromptToM365Copilot: method('Copilot.sendPromptToM365Copilot', () => undefined, true),
      updateContext: method('Copilot.updateContext', () => undefined, true),
    },
    Utility: {
      getGlobalContext: () => globalContext,
      showProgressIndicator: method('Utility.showProgressIndicator', () => { loading.push('show'); }), closeProgressIndicator: method('Utility.closeProgressIndicator', () => { loading.push('close'); }),
      lookupObjects: method('Utility.lookupObjects', () => [], true), refreshParentGrid: method('Utility.refreshParentGrid', (record: unknown) => { parentGridRefreshes.push(record); }),
      getPageContext: method('Utility.getPageContext', () => ({ input: { pageType: 'entityrecord' } })), getEntityMetadata: method('Utility.getEntityMetadata', (name: string) => ({ LogicalName: name }), true),
      getEntityMainFormDescriptor: method('Utility.getEntityMainFormDescriptor', () => ({ formId: 'main' }), true), getResourceString: method('Utility.getResourceString', () => undefined), getLearningPathAttributeName: method('Utility.getLearningPathAttributeName', () => 'example_learningpath'),
      getAllowedStatusTransitions: method('Utility.getAllowedStatusTransitions', () => [], true),
    },
    App: {
      addGlobalNotification: method('App.addGlobalNotification', (input: unknown) => { const id = `notification-${appNotifications.length + 1}`; appNotifications.push({ id, input, cleared: false }); return id; }, true),
      clearGlobalNotification: method('App.clearGlobalNotification', (id: string) => { const found = appNotifications.find((n) => n.id === id); if (found) found.cleared = true; return id; }, true),
      sidePanes: {
        createPane: method('App.sidePanes.createPane', (options2?: { paneId?: string }) => { const id = options2?.paneId ?? `pane-${panes.size + 1}`; const pane = makePane(id, options2 as Rec); panes.set(id, pane); return pane; }, true),
        getPane: method('App.sidePanes.getPane', (id: string) => panes.get(id)), getSelectedPane: method('App.sidePanes.getSelectedPane', () => [...panes.values()][0]), getAllPanes: method('App.sidePanes.getAllPanes', () => [...panes.values()]),
        get state() { return paneState; }, set state(value: number) { paneState = value; },
      },
    },
    Device: Object.fromEntries(['captureAudio', 'captureImage', 'captureVideo', 'pickFile'].map((name) => [name, method(`Device.${name}`, () => name === 'pickFile' ? [file()] : file(), true)]).concat([
      ['getBarcodeValue', method('Device.getBarcodeValue', () => 'code-1', true)], ['getCurrentPosition', method('Device.getCurrentPosition', () => ({ coords: { latitude: 1, longitude: 2, accuracy: 3 }, timestamp: 4 }), true)],
    ])),
  };
  function file(): Rec { return { fileContent: 'AQID', fileName: 'capture.bin', fileSize: 1, mimeType: 'application/octet-stream' }; }
  for (const path of omitted) {
    const parts = path.split('.');
    const owner = parts.slice(0, -1).reduce<unknown>((current, key) => (current as Rec | undefined)?.[key], xrm);
    if (owner) Reflect.deleteProperty(owner as object, parts.at(-1)!);
  }

  const fetchImpl: typeof fetch = options.fetch ?? ((input) => { fetchCalls.push(String(input)); return Promise.reject(new TypeError('The test host performs no network requests.')); });
  const context = createXrmContext<Schema, Caps>({ schema: options.schema, xrm: xrm as unknown as Xrm.XrmStatic, fetch: fetchImpl, origin, ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }) });
  const installGlobals = (target: object = globalThis): (() => void) => {
    const names = Reflect.has(target, 'location') ? ['Xrm'] : ['Xrm', 'location'];
    const previous = names.map((name) => ({ name, descriptor: Object.getOwnPropertyDescriptor(target, name) }));
    const values: Record<string, unknown> = { Xrm: xrm, location: { origin } };
    for (const name of names) Object.defineProperty(target, name, { value: values[name], writable: true, enumerable: true, configurable: true });
    let restored = false;
    return () => {
      if (restored) return;
      restored = true;
      for (const { name, descriptor } of previous.reverse()) {
        if (descriptor === undefined) Reflect.deleteProperty(target, name);
        else Object.defineProperty(target, name, descriptor);
      }
    };
  };
  let disposed = false;
  const need = <Value>(map: Map<string, Value>, name: string): Value => { const found = map.get(name); if (!found) throw new Error(`The fake form has no member "${name}".`); return found; };

  return {
    xrm: xrm as unknown as Xrm.XrmStatic,
    origin,
    fetch: fetchImpl,
    context,
    installGlobals,
    form: {
      context: formContext as unknown as Xrm.FormContext,
      valueOf: (name) => attributeFor(name).value,
      userEdit(name, value) { const state = attributeFor(name); state.value = value; state.dirty = true; fire(state.change, state.host); },
      attribute: (name) => { const a = attributeFor(name); return { requiredLevel: a.required, submitMode: a.submit, dirty: a.dirty, changeHandlers: a.change.length, setCalls: [...a.sets], fireCount: a.fires }; },
      attributeFacts: (name, facts) => { Object.assign(attributeFor(name).facts, facts); },
      control: (name) => { const c = need(controls, name); return { visible: c.visible, disabled: c.disabled, label: c.label, notifications: [...c.notes], preSearchHandlers: c.pre.length, customFilters: [...c.filters], customViews: c.views.map((args) => [...args]), defaultView: c.defaultView, firePreSearch: () => fire(c.pre, c.host),
        get options() { return c.options.map((option) => ({ ...option })); }, get entityTypes() { return [...c.entityTypes]; }, get refreshes() { return c.refreshes; },
        get outputChangeHandlers() { return c.outputChange.length; }, get lookupTagClickHandlers() { return c.lookupTagClick.length; }, get selectionHandlers() { return c.selection.length; }, get openRequests() { return c.opened.map((request) => ({ ...request })); },
        fireEvent(event, tag) {
          if (event === 'lookupTagClick') { const args = { getTagValue: () => tag }; const context = { ...executionContext('plain', 1, c.host).context as unknown as Rec, getEventArgs: () => args }; for (const handler of [...c.lookupTagClick]) (handler as (x: unknown) => void)(context); return; }
          const list = { outputChange: c.outputChange, postSearch: c.postSearch, resultOpened: c.resultOpened, selection: c.selection }[event];
          fire(list, c.host);
        } }; },
      controlFacts: (name, facts) => { Object.assign(need(controls, name).facts, facts); },
      get formNotifications() { return [...formNotifications]; },
      get lifecycle() { return { ...lifecycle, saveOptions: [...lifecycle.saveOptions] }; },
      tab: (name) => { const t = need(tabs, name); return { visible: t.visible, expanded: t.expanded }; },
      section: (tab, name) => ({ visible: need(need(tabs, tab).sections, name).visible }),
      loadQuickView(name, values = {}) { const q = need(quickViews, name); q.loaded = true; q.values = Object.fromEntries(Object.entries(values).map(([key, value]) => [q.names[key] ?? key, value])); },
      subgrid: (name) => gridHandle(need(subgrids, name)),
      fireLoad: () => fire(loadHandlers),
      fireDataLoad: () => fire(dataLoadHandlers),
      fireSave: () => fire(saveHandlers),
      get dirty() { return [...attributes.values()].some((a) => a.dirty); },
      setFormType(value: number) { formType = value; },
      setViewPort(height: number, width: number) { viewPort = { height, width }; },
      setProcessOutcome(outcome: string) { moveOutcome = outcome; },
      setProcessInstancesPayload(payload: unknown) { processInstancesPayload = payload; },
      setStepProgress(value: unknown) { stepProgress = value; },
      firePostSave(result: FakePostSave = {}) {
        const context = { getContext: () => globalContext, getDepth: () => 1, getEventSource: () => null, getFormContext: () => formContext, getSharedVariable: () => undefined, setSharedVariable: () => undefined,
          getEventArgs: () => ({ getIsSaveSuccess: () => result.isSuccess ?? true, getEntityReference: () => result.entityReference ?? null, getSaveErrorInfo: () => result.errorInfo ?? null }) };
        for (const handler of [...postSaveList]) (handler as (c: unknown) => void)(context);
      },
      fireProcessEvent(event: FakeProcessEvent) { fire(processEvents[event]); },
      fireTabState(tab: string) { fire(need(tabs, tab).stateChange); },
      get postSaveHandlers() { return postSaveList.length; },
      tabStateHandlers: (tab: string) => need(tabs, tab).stateChange.length,
      processHandlers: (event: FakeProcessEvent) => processEvents[event].length,
    },
    createExecutionContext: (kind, saveMode) => executionContext(kind, saveMode),
    createGrid: (rows) => gridHandle(makeGrid('standalone', rows)),
    evidence: { fetchCalls, navigation, loading, appNotifications, gridRefreshes, parentGridRefreshes, formEntityNames, formNavigations, processReflows, stageNavigation },
    failNext: (path) => { failures.add(path); },
    queue(path, value) { const list = queued.get(path) ?? []; list.push(value); queued.set(path, list); },
    get liveHandlerCount() { return live; },
    dispose() { if (disposed) return; disposed = true; attributes.forEach((a) => { a.change.length = 0; }); controls.forEach((c) => { c.pre.length = 0; }); postSaveList.length = 0; for (const list of Object.values(processEvents)) list.length = 0; tabs.forEach((t) => { t.stateChange.length = 0; }); loadHandlers.length = 0; dataLoadHandlers.length = 0; saveHandlers.length = 0; subgrids.forEach((g) => { g.load.length = 0; }); live = 0; },
  };
}
