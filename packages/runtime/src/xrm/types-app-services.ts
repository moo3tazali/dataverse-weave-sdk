/**
 * Public types of the C3 XRM members: `Xrm.Encoding` and `Xrm.Copilot`. Declarations only, like `types.ts`, which re-exports them.
 * Host data that the documented Client API leaves open is `unknown` here; the wrappers decode what they can and never invent a richer type.
 */
import type { HostExecutionOptions } from './host.js';

/* ------------------------------------------------------------- encoding */
/**
 * Encoding helpers (`Xrm.Encoding`). Each member is synchronous and takes a string and returns a string, as the Client API documents.
 * An argument that is not a string is `XRM_ARGUMENT_INVALID`; a host result that is not a string is `HOST_RESULT_INVALID`. A missing host member is `HOST_CAPABILITY_UNAVAILABLE`.
 */
export interface EncodingModule {
  /** Encodes a value for use inside an HTML attribute (`Xrm.Encoding.htmlAttributeEncode`). */
  htmlAttributeEncode(value: string): string;
  /** Decodes HTML character references (`Xrm.Encoding.htmlDecode`). */
  htmlDecode(value: string): string;
  /** Encodes a value as HTML text (`Xrm.Encoding.htmlEncode`). */
  htmlEncode(value: string): string;
  /** Encodes a value for use inside an XML attribute (`Xrm.Encoding.xmlAttributeEncode`). */
  xmlAttributeEncode(value: string): string;
  /** Encodes a value as XML text (`Xrm.Encoding.xmlEncode`). */
  xmlEncode(value: string): string;
}

/* ------------------------------------------------------------- copilot */
/**
 * A handler for a Copilot action (`Xrm.Copilot.addActionHandler`). The host decides what it passes; the SDK keeps that value as `unknown`
 * and does not decode it. The handler's result is passed back to the host unchanged.
 */
export type CopilotActionHandler = (actionContext: unknown) => unknown;

/** Options for `sendPromptToM365Copilot`. Any other key is `XRM_ARGUMENT_INVALID`. */
export interface CopilotPromptOptions extends HostExecutionOptions {
  /** The id of the Microsoft 365 Copilot agent to send the prompt to, at most 256 UTF-16 code units. */
  readonly gptId?: string;
  /** Whether the host submits the prompt immediately. */
  readonly autoSubmit?: boolean;
}

/** The agent Copilot reports for the current page (`Xrm.Copilot.getCurrentAgent`). `agentId` is `null` when no agent is attached. */
export interface CopilotCurrentAgent {
  /** The agent id, or `null` when no agent is attached. */
  readonly agentId: string | null;
  /** How the agent is attached: on its own page, or mentioned in the conversation. `null` when the host reports none. */
  readonly mode?: 'agentPage' | 'mentioned' | null;
}

/**
 * Microsoft 365 Copilot and app Copilot members (`Xrm.Copilot`). Every member is promise-based and GA. Preview members that the documented
 * Client API marks as preview are not part of this surface.
 */
export interface CopilotModule {
  /**
   * Registers a handler for an action id with `Xrm.Copilot.addActionHandler`.
   * @param actionId - A nonempty id of at most 256 UTF-16 code units, otherwise `XRM_ARGUMENT_INVALID`.
   * @param handler - The handler; a non-function is `XRM_ARGUMENT_INVALID`.
   * @returns Resolves when the host has registered the handler.
   */
  addActionHandler(actionId: string, handler: CopilotActionHandler, options?: HostExecutionOptions): Promise<void>;
  /**
   * Removes a handler previously registered with `addActionHandler`, using the same function reference, with `Xrm.Copilot.removeActionHandler`.
   * @param actionId - The action id the handler was registered for.
   * @param handler - The exact handler function to remove.
   */
  removeActionHandler(actionId: string, handler: CopilotActionHandler, options?: HostExecutionOptions): Promise<void>;
  /** Registers the host's default handlers for an action id (`Xrm.Copilot.addDefaultActionHandlers`). */
  addDefaultActionHandlers(actionId: string, options?: HostExecutionOptions): Promise<void>;
  /** Removes the host's default handlers for an action id (`Xrm.Copilot.removeDefaultActionHandlers`). */
  removeDefaultActionHandlers(actionId: string, options?: HostExecutionOptions): Promise<void>;
  /**
   * The current agent (`Xrm.Copilot.getCurrentAgent`). Resolves with `undefined` when the host reports none. An `agentId` that is neither `null` nor
   * nonempty text, or a `mode` outside the documented values, is `HOST_RESULT_INVALID`.
   */
  getCurrentAgent(options?: HostExecutionOptions): Promise<CopilotCurrentAgent | undefined>;
  /** Whether Microsoft 365 Copilot is enabled for this user (`Xrm.Copilot.isM365CopilotEnabled`). A non-boolean result is `HOST_RESULT_INVALID`. */
  isM365CopilotEnabled(options?: HostExecutionOptions): Promise<boolean>;
  /** Opens the Microsoft 365 Copilot panel (`Xrm.Copilot.openM365CopilotPanel`). */
  openM365CopilotPanel(options?: HostExecutionOptions): Promise<void>;
  /**
   * Sends a prompt to Microsoft 365 Copilot (`Xrm.Copilot.sendPromptToM365Copilot`).
   * @param promptText - The prompt, nonempty text of at most 32,768 UTF-16 code units; anything else is `XRM_ARGUMENT_INVALID`.
   * @param options - `gptId`, `autoSubmit` and an `AbortSignal`; any other key is `XRM_ARGUMENT_INVALID`.
   */
  sendPromptToM365Copilot(promptText: string, options?: CopilotPromptOptions): Promise<void>;
  /**
   * Sends context to Copilot (`Xrm.Copilot.updateContext`). The SDK checks only that the context is a plain object; the host validates its members.
   * @param context - The context object; anything else is `XRM_ARGUMENT_INVALID`.
   */
  updateContext(context: Readonly<Record<string, unknown>>, options?: HostExecutionOptions): Promise<void>;
}
