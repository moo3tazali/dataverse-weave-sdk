/**
 * Public types of lane C4: process instance records, process step handles, the status result of `setStatus`, and the grid control type.
 * They are re-exported from `types.ts`; the implementation lives in `process.ts` and `grid.ts`.
 */

/** One process instance from `getProcessInstances`, copied when read. */
export interface ProcessInstanceRecord {
  /** GUID of the business process the instance belongs to, as a string. */
  readonly processDefinitionId: string;
  /** Display name of that business process. */
  readonly processDefinitionName: string;
  /** GUID of the process instance, as a string. */
  readonly instanceId: string;
  /** Display name of the process instance. */
  readonly instanceName: string;
  /** Localized status name of the instance, as the host reports it. */
  readonly statusCodeName: string;
  /** Creation time from the host `CreatedOnDate` value; a non-Date value is `HOST_RESULT_INVALID`. */
  readonly createdOn: Date;
}

/**
 * The result of `setStatus` on the active process instance: the status now set, or `'invalid'` when the host reports the change was refused.
 * A refusal is a typed result, not a rejection.
 */
export type ProcessStatusResult = 'active' | 'aborted' | 'finished' | 'invalid';

/** A step progress value: 0 not started, 1 in progress, 2 complete, 3 failed, 4 skipped, as the host defines them. */
export type ProcessStepProgress = 0 | 1 | 2 | 3 | 4;

/** Outcome of `Step.setProgress`: `'success'` or `'invalid'` when the host refuses the update. */
export type ProcessStepUpdate = 'success' | 'invalid';

/**
 * A business process step of a stage, read from `stage.getSteps()`. Each member calls the host step when it is used; the handle keeps no state.
 */
export interface ProcessStep {
  /** The step's display name, from `step.getName()`. */
  name(): string;
  /** The attribute logical name the step is bound to, from `step.getAttribute()`, or `undefined` when the host reports none. */
  attribute(): string | undefined;
  /** The current progress, from `step.getProgress()`; any value outside 0 to 4 is `HOST_RESULT_INVALID`. */
  progress(): ProcessStepProgress;
  /** Whether the step is required, from `step.isRequired()`. */
  isRequired(): boolean;
  /**
   * `step.setProgress(progress, message?)`. Any progress outside 0 to 4 is `XRM_ARGUMENT_INVALID`; a message that is not a string is too.
   * @returns `'success'` or `'invalid'` as the host reports.
   */
  setProgress(progress: ProcessStepProgress, message?: string): ProcessStepUpdate;
}
