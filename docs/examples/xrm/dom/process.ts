// #region process-imports
import { isDataverseError } from 'dataverse-weave';
import type { FormHandle, ProcessResult } from 'dataverse-weave/xrm';
import { type Schema } from '../../../dataverse.generated/index.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { schema } from '../../../dataverse.generated/index.js';
// #endregion process-imports

// #region process-read
export function currentStageName(form: FormHandle<typeof AccountMainForm>): string | undefined {
  // Each call reads the host: the active stage of the business process flow, or undefined when the form has no active process.
  return form.process.activeStage()?.name;
}
// #endregion process-read

// #region process-move
export async function advanceStage(form: FormHandle<typeof AccountMainForm>): Promise<boolean> {
  // The outcome is the host's answer. Only 'success' means the stage changed; any other value is reported, never assumed.
  const outcome: ProcessResult = await form.process.moveNext();
  return outcome === 'success';
}
// #endregion process-move

// #region process-events
export function watchStages(form: FormHandle<typeof AccountMainForm>, log: (message: string) => void): () => void {
  // Each registration returns a disposer. Calling it removes the host handler, so the watcher leaves no live handler behind.
  const stop = form.process.onStageChange(() => log('stage changed'));
  return () => { stop(); };
}
// #endregion process-events

// #region process-test
export async function advanceAndReport(): Promise<string> {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const execution = host.createExecutionContext('plain');
  const form = host.context.form(execution.context, AccountMainForm);
  const before = currentStageName(form);
  const outcome = await advanceStage(form);
  try {
    await form.process.moveNext();
  } catch (error) {
    if (isDataverseError(error)) return `failed: ${error.details.code}`;
    throw error;
  }
  return `${before} -> ${outcome ? 'advanced' : 'stayed'}`;
}
// #endregion process-test
