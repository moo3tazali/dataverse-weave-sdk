// #region forms-imports
import { isDataverseError } from 'dataverse-weave';
import { defineForm, type FormHandle, type XrmContext } from 'dataverse-weave/xrm';
import { Account, type Schema } from '../../../dataverse.generated/index.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
// #endregion forms-imports
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { schema } from '../../../dataverse.generated/index.js';

// #region form-bind
export function bindAccountForm(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext) {
  const form = xrm.form(executionContext, AccountMainForm);
  form.field('name').setValue('Example Account'); // only members of the descriptor type-check
  form.field('numberofemployees').setValue(25);
  return form;
}
// #endregion form-bind

// #region form-save
export async function saveWhenDirty(form: FormHandle<typeof AccountMainForm>): Promise<boolean> {
  if (!form.isDirty()) return false;
  await form.save(); // resolves when the host settles; a host failure rejects with HOST_OPERATION_FAILED
  await form.refresh();
  return true;
}
// #endregion form-save

// #region form-save-cancel
export async function saveWithin(form: FormHandle<typeof AccountMainForm>, milliseconds: number): Promise<void> {
  const signal = AbortSignal.timeout(milliseconds);
  // 1 is the Xrm "Save" save mode. Aborting stops the wait only; whether the host already saved is unknown.
  await form.save({ saveMode: 1, signal });
}
// #endregion form-save-cancel

// #region form-manual
export function defineSummaryForm() {
  return defineForm({
    entity: Account,
    attributes: { name: true, numberofemployees: true, statuscode: { settable: false } },
    controls: { name: { attribute: 'name' }, headline: {} },
    tabs: { General: { sections: { Main: { controls: ['name', 'headline'] } } } },
  });
}
// #endregion form-manual

// #region form-optional-member
export function optionalCreditLimit(form: FormHandle<typeof AccountMainForm>): number | null | undefined {
  const field = form.tryField('creditlimit'); // undefined only when this host form has no such attribute
  return field?.getValue(); // null means the attribute is present and empty
}
// #endregion form-optional-member

// #region form-notifications
export function flagForm(form: FormHandle<typeof AccountMainForm>): boolean {
  const { applied } = form.notifications.set({ id: 'review', level: 'WARNING', message: 'Review the credit limit.' });
  return applied; // the host's own answer: true when the notification was shown
}
// #endregion form-notifications

// #region form-failure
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
// #endregion form-failure

// #region form-failure-test
export function missingAttributeInTest(): string {
  // The fake host is built from a narrower form than the descriptor the code binds.
  const narrow = defineForm({ entity: Account, attributes: { name: true } });
  const host = createXrmTestHost({ schema, form: narrow });
  return describeBinding(host.context, host.createExecutionContext().context); // 'the form lacks creditlimit'
}
// #endregion form-failure-test
