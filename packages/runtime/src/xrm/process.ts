/**
 * The Business Process Flow of one form: `data.process` for the active process, path, instance, stage moves and events, and `ui.process`
 * for display state and visibility. Nothing is cached: each member reads the host when it is called, and a missing `data.process` or
 * `ui.process` is the stable HOST_CAPABILITY_UNAVAILABLE error at that call. Host callbacks are awaited; a value the SDK cannot read is
 * HOST_RESULT_INVALID and rejects the call.
 */
import { applied, call, callbackAsync, isObject, part, read, registration, write } from './host.js';
import { capabilityUnavailable, invalidResult, invalidArgument } from './errors.js';
import { isNativeDate, isText, signalOf } from './values.js';
import type { ProcessDisplayState, ProcessInstanceSummary, ProcessModule, ProcessOutcome, ProcessReference, ProcessResult, ProcessStage, ProcessStatus, ProcessSummary, StageStatus } from './types.js';
import type { ProcessInstanceRecord, ProcessStatusResult, ProcessStep, ProcessStepProgress, ProcessStepUpdate } from './types-process.js';

const DISPLAY_STATES: readonly string[] = ['collapsed', 'expanded'];
export const PROCESS_STATUSES: readonly string[] = ['active', 'aborted', 'finished'];
const STATUS_RESULTS: readonly string[] = [...PROCESS_STATUSES, 'invalid'];
const STEP_UPDATES: readonly string[] = ['success', 'invalid'];
const STAGE_STATUSES: readonly string[] = ['active', 'inactive'];
const OUTCOMES: readonly string[] = ['success', 'beginning', 'end', 'crossEntity', 'dirtyForm', 'stageGate', 'preventDefault', 'invalid', 'unreachable'];
const present = (value: unknown): boolean => value !== null && value !== undefined;

function text(value: unknown, operation: string): string {
  if (typeof value !== 'string') throw invalidResult(operation);
  return value;
}
function oneOf<Value extends string>(value: unknown, allowed: readonly string[], operation: string): Value {
  if (typeof value !== 'string' || !allowed.includes(value)) throw invalidResult(operation);
  return value as Value;
}
function integer(value: unknown, operation: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw invalidResult(operation);
  return value;
}
/** Every item of a host collection, in order. A missing item inside the count is HOST_RESULT_INVALID. */
function items(collection: unknown, operation: string): readonly unknown[] {
  const length = integer(call(collection, 'getLength'), operation);
  if (length < 0) throw invalidResult(operation);
  return Array.from({ length }, (_, index) => {
    const item = call<unknown>(collection, 'get', index);
    if (!present(item)) throw invalidResult(operation);
    return item;
  });
}

export function stageOf(value: unknown, operation: string): ProcessStage {
  return {
    id: text(call(value, 'getId'), operation),
    name: text(call(value, 'getName'), operation),
    entityName: text(call(value, 'getEntityName'), operation),
    status: oneOf<StageStatus>(call(value, 'getStatus'), STAGE_STATUSES, operation),
    category: integer(call(call(value, 'getCategory'), 'getValue'), operation),
  };
}

/** A step handle. The host step is read on each member call; the handle copies nothing at creation. */
function stepOf(host: unknown): ProcessStep {
  const operation = 'process.step';
  return Object.freeze({
    name: () => text(call(host, 'getName'), operation),
    attribute(): string | undefined {
      const value = call<unknown>(host, 'getAttribute');
      return present(value) ? text(value, operation) : undefined;
    },
    progress(): ProcessStepProgress {
      const value = integer(call(host, 'getProgress'), operation);
      if (value < 0 || value > 4) throw invalidResult(operation);
      return value as ProcessStepProgress;
    },
    isRequired: () => applied(call(host, 'isRequired'), operation),
    setProgress(progress: ProcessStepProgress, message?: string): ProcessStepUpdate {
      if (!Number.isInteger(progress) || progress < 0 || progress > 4) throw invalidArgument('process.step.setProgress');
      if (message !== undefined && typeof message !== 'string') throw invalidArgument('process.step.setProgress');
      const result = message === undefined ? call<unknown>(host, 'setProgress', progress) : call<unknown>(host, 'setProgress', progress, message);
      return oneOf<ProcessStepUpdate>(result, STEP_UPDATES, 'process.step.setProgress');
    },
  });
}

/** The active process. Its status is the documented instance status (`formContext.data.process.getStatus`); the Process object documents no getStatus. */
function processOf(value: unknown, owner: object): ProcessSummary | undefined {
  if (!present(value)) return undefined;
  const operation = 'process.activeProcess';
  return {
    id: text(call(value, 'getId'), operation),
    name: text(call(value, 'getName'), operation),
    status: oneOf<ProcessStatus>(call(owner, 'getStatus'), PROCESS_STATUSES, operation),
    stages: items(call(value, 'getStages'), operation).map((stage) => stageOf(stage, operation)),
  };
}

/** The active instance: `getInstanceId()` absent means the host reports no instance. */
function instanceOf(manager: object): ProcessInstanceSummary | undefined {
  const id = call<unknown>(manager, 'getInstanceId');
  if (!present(id)) return undefined;
  const operation = 'process.instance';
  return { id: text(id, operation), name: text(call(manager, 'getInstanceName'), operation), status: oneOf<ProcessStatus>(call(manager, 'getStatus'), PROCESS_STATUSES, operation) };
}

/** A process callback status: a known outcome, or the raw host string as `UnrecognizedValue`. */
function outcomeOf(value: unknown, operation: string): ProcessResult {
  if (typeof value !== 'string') throw invalidResult(operation);
  return OUTCOMES.includes(value) ? (value as ProcessOutcome) : { kind: 'unrecognized', value };
}

/** A process dictionary (id to name) as an array, in host order. A non-string name is HOST_RESULT_INVALID. */
function referencesOf(value: unknown, operation: string): readonly ProcessReference[] {
  if (!isObject(value)) throw invalidResult(operation);
  return Object.entries(value).map(([id, name]) => ({ id, name: text(name, operation) }));
}

/**
 * One documented instance record: `ProcessDefinitionID`, `ProcessDefinitionName`, `ProcessInstanceID`, `ProcessInstanceName`,
 * `StatusCodeName` (strings) and `CreatedOnDate` (a Date). The deprecated `CreatedOn` key is never read.
 */
function instanceRecordOf(value: unknown, operation: string): ProcessInstanceRecord {
  if (!isObject(value)) throw invalidResult(operation);
  const createdOn = read(value, 'CreatedOnDate', operation);
  if (!isNativeDate(createdOn)) throw invalidResult(operation);
  return {
    processDefinitionId: text(read(value, 'ProcessDefinitionID', operation), operation),
    processDefinitionName: text(read(value, 'ProcessDefinitionName', operation), operation),
    instanceId: text(read(value, 'ProcessInstanceID', operation), operation),
    instanceName: text(read(value, 'ProcessInstanceName', operation), operation),
    statusCodeName: text(read(value, 'StatusCodeName', operation), operation),
    createdOn,
  };
}

/**
 * The callback value of `getProcessInstances`. The Microsoft page
 * (https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/formcontext-data-process/getprocessinstances)
 * says: "The callback function is passed an object with the following columns and their corresponding values as the key: value pair."
 * Two shapes are accepted: (a) one documented instance record, returned as a one-item list; (b) a collection object whose every own value is a
 * documented instance record and whose keys are the non-negative integer strings "0", "1", ... in order. The method returns the process instances
 * (plural), so the collection form is accepted; its exact multi-instance shape is to be confirmed by Live E2E. Arrays, mixed values, non-integer or
 * gapped keys, and missing fields are `HOST_RESULT_INVALID`.
 */
function instanceRecordsOf(value: unknown, operation: string): readonly ProcessInstanceRecord[] {
  if (!isObject(value) || Array.isArray(value)) throw invalidResult(operation);
  const keys = Object.keys(value);
  if (keys.length > 0 && keys.every((key) => /^(0|[1-9]\d*)$/.test(key))) {
    keys.forEach((key, index) => { if (key !== String(index)) throw invalidResult(operation); });
    return Object.freeze(keys.map((key) => instanceRecordOf(read(value, key, operation), operation)));
  }
  return [instanceRecordOf(value, operation)];
}

function requireText(value: string, operation: string): void {
  if (!isText(value, 256)) throw invalidArgument(operation);
}

/** Builds the process module for one form. `data` and `ui` are the host form context namespaces, resolved when a member is used. */
export function createProcess(data: unknown, ui: unknown): ProcessModule {
  const manager = (): object => part(data, 'process');
  const control = (): object => part(ui, 'process');
  const moved = async (operation: string, options: unknown, name: string, ...args: readonly unknown[]): Promise<ProcessResult> => {
    const signal = signalOf(options, operation);
    return outcomeOf(await callbackAsync<unknown>(signal, manager(), name, ...args), operation);
  };
  const listen = (operation: string, add: string, remove: string) => registration(operation, manager, add, remove);
  const activeStage = (operation: string): object => {
    const stage = call<unknown>(manager(), 'getActiveStage');
    if (!isObject(stage)) throw capabilityUnavailable(operation);
    return stage;
  };

  const api: ProcessModule = {
    activeProcess: () => { const owner = manager(); return processOf(call(owner, 'getActiveProcess'), owner); },
    activeStage: () => { const value = call<unknown>(manager(), 'getActiveStage'); return present(value) ? stageOf(value, 'process.activeStage') : undefined; },
    selectedStage: () => { const value = call<unknown>(manager(), 'getSelectedStage'); return present(value) ? stageOf(value, 'process.selectedStage') : undefined; },
    activePath: () => items(call(manager(), 'getActivePath'), 'process.activePath').map((stage) => stageOf(stage, 'process.activePath')),
    activeStageSteps(): readonly ProcessStep[] | undefined {
      const stage = call<unknown>(manager(), 'getActiveStage');
      if (!present(stage)) return undefined;
      const steps = call<unknown>(stage, 'getSteps');
      if (!Array.isArray(steps)) throw invalidResult('process.activeStageSteps');
      return Object.freeze(steps.map((step) => { if (!present(step)) throw invalidResult('process.activeStageSteps'); return stepOf(step); }));
    },
    setActiveStageAllowCreateNew(handler: () => boolean): void {
      if (typeof handler !== 'function') throw invalidArgument('process.setActiveStageAllowCreateNew');
      const navigation = call<unknown>(activeStage('process.setActiveStageAllowCreateNew'), 'getNavigationBehavior');
      write(navigation, 'allowCreateNew', handler, 'process.setActiveStageAllowCreateNew');
    },
    instance: () => instanceOf(manager()),
    isRendered(): boolean {
      const active = call<unknown>(manager(), 'getActiveProcess');
      if (!present(active)) return false;
      return applied(call(active, 'isRendered'), 'process.isRendered');
    },
    displayState: () => oneOf<ProcessDisplayState>(call(control(), 'getDisplayState'), DISPLAY_STATES, 'process.displayState'),
    setDisplayState(state: ProcessDisplayState): void {
      if (!DISPLAY_STATES.includes(state)) throw invalidArgument('process.setDisplayState');
      call(control(), 'setDisplayState', state);
    },
    isVisible: () => applied(call(control(), 'getVisible'), 'process.isVisible'),
    setVisible(visible: boolean): void {
      if (typeof visible !== 'boolean') throw invalidArgument('process.setVisible');
      call(control(), 'setVisible', visible);
    },
    reflow(updateUI?: boolean, parentStage?: string, nextStage?: string): void {
      if (updateUI !== undefined && typeof updateUI !== 'boolean') throw invalidArgument('process.reflow');
      if (parentStage !== undefined && typeof parentStage !== 'string') throw invalidArgument('process.reflow');
      if (nextStage !== undefined && typeof nextStage !== 'string') throw invalidArgument('process.reflow');
      const args: unknown[] = [updateUI, parentStage, nextStage];
      while (args.length > 0 && args[args.length - 1] === undefined) args.pop();
      call(control(), 'reflow', ...args);
    },
    async moveNext(options) { return moved('process.moveNext', options, 'moveNext'); },
    async movePrevious(options) { return moved('process.movePrevious', options, 'movePrevious'); },
    async setActiveStage(stageId, options) {
      const signal = signalOf(options, 'process.setActiveStage');
      requireText(stageId, 'process.setActiveStage');
      return outcomeOf(await callbackAsync<unknown>(signal, manager(), 'setActiveStage', stageId), 'process.setActiveStage');
    },
    async setActiveProcess(processId, options) {
      const signal = signalOf(options, 'process.setActiveProcess');
      requireText(processId, 'process.setActiveProcess');
      return outcomeOf(await callbackAsync<unknown>(signal, manager(), 'setActiveProcess', processId), 'process.setActiveProcess');
    },
    async setActiveProcessInstance(instanceId, options) {
      const signal = signalOf(options, 'process.setActiveProcessInstance');
      requireText(instanceId, 'process.setActiveProcessInstance');
      return outcomeOf(await callbackAsync<unknown>(signal, manager(), 'setActiveProcessInstance', instanceId), 'process.setActiveProcessInstance');
    },
    async setStatus(status, options): Promise<ProcessStatusResult> {
      const signal = signalOf(options, 'process.setStatus');
      if (!PROCESS_STATUSES.includes(status)) throw invalidArgument('process.setStatus');
      return oneOf<ProcessStatusResult>(await callbackAsync<unknown>(signal, manager(), 'setStatus', status), STATUS_RESULTS, 'process.setStatus');
    },
    async getEnabledProcesses(options) {
      const signal = signalOf(options, 'process.getEnabledProcesses');
      return referencesOf(await callbackAsync<unknown>(signal, manager(), 'getEnabledProcesses'), 'process.getEnabledProcesses');
    },
    async getProcessInstances(options) {
      const signal = signalOf(options, 'process.getProcessInstances');
      return instanceRecordsOf(await callbackAsync<unknown>(signal, manager(), 'getProcessInstances'), 'process.getProcessInstances');
    },
    onPreProcessStatusChange: listen('process.onPreProcessStatusChange', 'addOnPreProcessStatusChange', 'removeOnPreProcessStatusChange'),
    onProcessStatusChange: listen('process.onProcessStatusChange', 'addOnProcessStatusChange', 'removeOnProcessStatusChange'),
    onPreStageChange: listen('process.onPreStageChange', 'addOnPreStageChange', 'removeOnPreStageChange'),
    onStageChange: listen('process.onStageChange', 'addOnStageChange', 'removeOnStageChange'),
    onStageSelected: listen('process.onStageSelected', 'addOnStageSelected', 'removeOnStageSelected'),
  };
  return Object.freeze(api);
}
