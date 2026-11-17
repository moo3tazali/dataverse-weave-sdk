/**
 * Event-scoped execution handle. It holds only the host execution context it was given and reads event arguments fresh on every call:
 * nothing is cached across events and nothing is fabricated. A capability the event arguments do not have (preventDefault outside a save
 * event, async-save controls without async OnSave support) is the stable HOST_CAPABILITY_UNAVAILABLE error, never a silent success.
 */
import { applied, call, has, isObject, read } from './host.js';
import { xrmError, invalidResult, invalidArgument, capabilityUnavailable } from './errors.js';
import { isText } from './values.js';
import { PROCESS_STATUSES, stageOf } from './process.js';
import type { PostSaveResult, ProcessStage, ProcessStatus } from './types.js';

const DATA_LOAD_STATES: readonly number[] = [1, 2, 3];
const STAGE_DIRECTIONS: readonly string[] = ['next', 'previous'];

/** The stage-change direction. The host documents `Next` or `Previous`; it is read case-insensitively and returned lowercase. */
function directionOf(value: unknown, operation: string): 'next' | 'previous' {
  const direction = typeof value === 'string' ? value.toLowerCase() : undefined;
  if (direction === undefined || !STAGE_DIRECTIONS.includes(direction)) throw invalidResult(operation);
  return direction as 'next' | 'previous';
}

/** The lookup of a post-save result: `undefined` when the host has none; a present lookup needs a string id and entity type. */
function referenceOf(value: unknown): PostSaveResult['entityReference'] {
  if (value === null || value === undefined) return undefined;
  const operation = 'execution.postSaveResult';
  const id = read(value, 'id', operation);
  const entityType = read(value, 'entityType', operation);
  const name = read(value, 'name', operation);
  if (typeof id !== 'string' || typeof entityType !== 'string' || (name !== undefined && name !== null && typeof name !== 'string')) throw invalidResult(operation);
  return typeof name === 'string' ? { id, entityType, name } : { id, entityType };
}

function postSaveOf(found: unknown): PostSaveResult {
  const operation = 'execution.postSaveResult';
  const isSuccess = applied(call(found, 'getIsSaveSuccess'), operation);
  const errorInfo = call<unknown>(found, 'getSaveErrorInfo');
  if (errorInfo !== null && errorInfo !== undefined && !isObject(errorInfo)) throw invalidResult(operation);
  return { isSuccess, entityReference: referenceOf(call(found, 'getEntityReference')), errorInfo: isObject(errorInfo) ? errorInfo : undefined };
}

export function createExecution(context: unknown): Readonly<Record<string, unknown>> {
  if (!has(context, 'getFormContext')) throw xrmError('HOST_CONTEXT_INVALID', 'execution');
  const args = (operation: string): unknown => {
    const found = call<unknown>(context, 'getEventArgs');
    if (!isObject(found)) throw capabilityUnavailable(operation);
    return found;
  };
  return Object.freeze({
    getFormContext: () => call(context, 'getFormContext'),
    getEventSource: () => call(context, 'getEventSource'),
    getEventArgs: () => args('execution.getEventArgs'),
    get saveMode(): number | undefined {
      if (!has(context, 'getEventArgs')) return undefined;
      const found = call<unknown>(context, 'getEventArgs');
      if (!has(found, 'getSaveMode')) return undefined;
      const mode = call<unknown>(found, 'getSaveMode');
      if (typeof mode !== 'number' || !Number.isSafeInteger(mode)) throw invalidResult('execution.saveMode');
      return mode;
    },
    preventDefault: () => { call(args('execution.preventDefault'), 'preventDefault'); },
    preventDefaultOnError: () => { call(args('execution.preventDefaultOnError'), 'preventDefaultOnError'); },
    disableAsyncTimeout: () => { call(args('execution.disableAsyncTimeout'), 'disableAsyncTimeout'); },
    isDefaultPrevented: () => applied(call(args('execution.isDefaultPrevented'), 'isDefaultPrevented'), 'execution.isDefaultPrevented'),
    postSaveResult: () => postSaveOf(args('execution.postSaveResult')),
    /* The four stage and process readers below each read getEventArgs() afresh. A member the event does not carry is HOST_CAPABILITY_UNAVAILABLE (from call); a value outside the documented set is HOST_RESULT_INVALID. */
    dataLoadState(): 1 | 2 | 3 {
      const operation = 'execution.dataLoadState';
      const state = call<unknown>(args(operation), 'getDataLoadState');
      if (typeof state !== 'number' || !DATA_LOAD_STATES.includes(state)) throw invalidResult(operation);
      return state as 1 | 2 | 3;
    },
    stage(): ProcessStage {
      const operation = 'execution.stage';
      const value = call<unknown>(args(operation), 'getStage');
      if (!isObject(value)) throw invalidResult(operation);
      return stageOf(value, operation);
    },
    stageDirection(): 'next' | 'previous' {
      const operation = 'execution.stageDirection';
      return directionOf(call(args(operation), 'getDirection'), operation);
    },
    processStatus(): ProcessStatus {
      const operation = 'execution.processStatus';
      const status = call<unknown>(args(operation), 'getStatus');
      const normalized = typeof status === 'string' ? status.toLowerCase() : undefined;
      if (normalized === undefined || !PROCESS_STATUSES.includes(normalized)) throw invalidResult(operation);
      return normalized as ProcessStatus;
    },
    /* `getDepth()` is the handler order (0 first), a non-negative safe integer; anything else is HOST_RESULT_INVALID. */
    getDepth(): number {
      const depth = call<unknown>(context, 'getDepth');
      if (typeof depth !== 'number' || !Number.isSafeInteger(depth) || depth < 0) throw invalidResult('execution.getDepth');
      return depth;
    },
    /* Shared variables are typed by the caller: the key is a non-empty string of at most 256 characters, the value is whatever the host stores. */
    getSharedVariable(key: unknown): unknown {
      if (!isText(key, 256)) throw invalidArgument('execution.getSharedVariable');
      return call(context, 'getSharedVariable', key);
    },
    setSharedVariable(key: unknown, value: unknown): void {
      if (!isText(key, 256)) throw invalidArgument('execution.setSharedVariable');
      call(context, 'setSharedVariable', key, value);
    },
  });
}
