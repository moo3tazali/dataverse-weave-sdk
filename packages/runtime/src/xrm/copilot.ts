/**
 * `Xrm.Copilot`: the promise-based GA members. Arguments are validated before the host is called; results are decoded with the documented
 * shape or kept as `unknown` when the host owns the meaning. Host capability is read at call time, so a missing member is
 * `HOST_CAPABILITY_UNAVAILABLE` for that call only.
 */
import { applied, callAsync, checkSignal, isObject, part, read as member } from './host.js';
import { invalidArgument, invalidResult } from './errors.js';
import { isText, onlyKeys, signalOf } from './values.js';
import type { CopilotActionHandler, CopilotCurrentAgent, CopilotModule, CopilotPromptOptions } from './types-app-services.js';

const ACTION_ID_MAX = 256;
const PROMPT_MAX = 32_768;
const GPT_ID_MAX = 256;
const AGENT_ID_MAX = 1_024;
const PROMPT_KEYS: readonly string[] = ['gptId', 'autoSubmit', 'signal'];

/** A nonempty action id of at most 256 units, otherwise `XRM_ARGUMENT_INVALID` for the named operation. */
function actionIdOf(value: unknown, operation: string): string {
  if (!isText(value, ACTION_ID_MAX)) throw invalidArgument(operation);
  return value;
}

/** Decodes `getCurrentAgent`'s result: absent means no agent; otherwise `agentId` is `null` or text and `mode` is one of the documented values. */
function agentOf(raw: unknown, operation: string): CopilotCurrentAgent | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isObject(raw)) throw invalidResult(operation);
  const agentId = member(raw, 'agentId', operation);
  const mode = member(raw, 'mode', operation);
  if (agentId !== null && !isText(agentId, AGENT_ID_MAX)) throw invalidResult(operation);
  if (mode !== undefined && mode !== null && mode !== 'agentPage' && mode !== 'mentioned') throw invalidResult(operation);
  return Object.freeze(mode === undefined ? { agentId } as CopilotCurrentAgent : { agentId, mode } as CopilotCurrentAgent);
}

/** Validates the prompt options: only `gptId`, `autoSubmit` and `signal` are accepted, and only the keys the caller set reach the host. */
function promptOptionsOf(options: unknown, operation: string): { readonly host: Readonly<Record<string, unknown>>; readonly signal: AbortSignal | undefined } {
  if (options === undefined) return { host: Object.freeze({}), signal: undefined };
  if (!isObject(options) || Array.isArray(options)) throw invalidArgument(operation);
  onlyKeys(options, PROMPT_KEYS, operation);
  const { gptId, autoSubmit, signal } = options as CopilotPromptOptions;
  if (gptId !== undefined && !isText(gptId, GPT_ID_MAX)) throw invalidArgument(operation);
  if (autoSubmit !== undefined && typeof autoSubmit !== 'boolean') throw invalidArgument(operation);
  const host: Record<string, unknown> = {};
  if (gptId !== undefined) host.gptId = gptId;
  if (autoSubmit !== undefined) host.autoSubmit = autoSubmit;
  return Object.freeze({ host: Object.freeze(host), signal: checkSignal(signal, operation) });
}

/** The Copilot module over the injected host. Nothing is read from the host until a member is called. */
export function createCopilot(host: unknown): CopilotModule {
  const owner = (): unknown => part(host, 'Copilot');
  return Object.freeze({
    addActionHandler(actionId: string, handler: CopilotActionHandler, options?: unknown): Promise<void> {
      const operation = 'copilot.addActionHandler';
      const id = actionIdOf(actionId, operation);
      if (typeof handler !== 'function') throw invalidArgument(operation);
      const signal = signalOf(options, operation);
      return callAsync<unknown>(signal, owner(), 'addActionHandler', id, handler).then(() => undefined);
    },
    removeActionHandler(actionId: string, handler: CopilotActionHandler, options?: unknown): Promise<void> {
      const operation = 'copilot.removeActionHandler';
      const id = actionIdOf(actionId, operation);
      if (typeof handler !== 'function') throw invalidArgument(operation);
      const signal = signalOf(options, operation);
      return callAsync<unknown>(signal, owner(), 'removeActionHandler', id, handler).then(() => undefined);
    },
    addDefaultActionHandlers(actionId: string, options?: unknown): Promise<void> {
      const operation = 'copilot.addDefaultActionHandlers';
      const id = actionIdOf(actionId, operation);
      const signal = signalOf(options, operation);
      return callAsync<unknown>(signal, owner(), 'addDefaultActionHandlers', id).then(() => undefined);
    },
    removeDefaultActionHandlers(actionId: string, options?: unknown): Promise<void> {
      const operation = 'copilot.removeDefaultActionHandlers';
      const id = actionIdOf(actionId, operation);
      const signal = signalOf(options, operation);
      return callAsync<unknown>(signal, owner(), 'removeDefaultActionHandlers', id).then(() => undefined);
    },
    getCurrentAgent(options?: unknown): Promise<CopilotCurrentAgent | undefined> {
      const operation = 'copilot.getCurrentAgent';
      const signal = signalOf(options, operation);
      return callAsync<unknown>(signal, owner(), 'getCurrentAgent').then((raw) => agentOf(raw, operation));
    },
    isM365CopilotEnabled(options?: unknown): Promise<boolean> {
      const operation = 'copilot.isM365CopilotEnabled';
      const signal = signalOf(options, operation);
      return callAsync<unknown>(signal, owner(), 'isM365CopilotEnabled').then((value) => applied(value, operation));
    },
    openM365CopilotPanel(options?: unknown): Promise<void> {
      const operation = 'copilot.openM365CopilotPanel';
      const signal = signalOf(options, operation);
      return callAsync<unknown>(signal, owner(), 'openM365CopilotPanel').then(() => undefined);
    },
    sendPromptToM365Copilot(promptText: string, options?: unknown): Promise<void> {
      const operation = 'copilot.sendPromptToM365Copilot';
      if (!isText(promptText, PROMPT_MAX)) throw invalidArgument(operation);
      const prompt = promptOptionsOf(options, operation);
      return callAsync<unknown>(prompt.signal, owner(), 'sendPromptToM365Copilot', promptText, prompt.host).then(() => undefined);
    },
    updateContext(context: Readonly<Record<string, unknown>>, options?: unknown): Promise<void> {
      const operation = 'copilot.updateContext';
      if (!isObject(context) || Array.isArray(context)) throw invalidArgument(operation);
      const signal = signalOf(options, operation);
      return callAsync<unknown>(signal, owner(), 'updateContext', context).then(() => undefined);
    },
  });
}
