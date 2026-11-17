// #region fields-imports
import { choiceNumber, decimal, decimalToNumber, guid, isDataverseError, ref, type Guid } from 'dataverse-weave';
import type { FormHandle } from 'dataverse-weave/xrm';
import { AccountIndustry, AccountNewTags, AccountStatus } from '../../../dataverse.generated/index.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
// The handle type of one generated form: every method below is checked against its members.
type AccountForm = FormHandle<typeof AccountMainForm>;
// #endregion fields-imports
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { schema } from '../../../dataverse.generated/index.js';

// #region fields-scalars
export function fillScalars(form: AccountForm): void {
  form.field('name').setValue('Example Account'); // string | null, the generated maximum length is enforced
  form.field('numberofemployees').setValue(25); // integer: int32 range checked
  form.field('revenue').setValue(decimalToNumber(decimal('1250.25'))); // Money is a host number, not exact text
  form.field('newFoundeddate').setValue(new Date(2026, 0, 31)); // a native Date; the field reports its behavior
}
// #endregion fields-scalars

// #region fields-date-behavior
export function dateBehaviors(form: AccountForm): readonly string[] {
  return [form.field('newFoundeddate').behavior, form.field('newAlarm').behavior]; // 'DateOnly', 'TimeZoneIndependent'
}
// #endregion fields-date-behavior

// #region fields-choice
export function chooseIndustry(form: AccountForm): number | null {
  const industry = form.field('industrycode');
  industry.setValue(AccountIndustry.Accounting); // only constants of this field's own domain
  form.field('newTags').setValue([AccountNewTags.Red, AccountNewTags.Blue]); // multi-select keeps every value
  const current = industry.getValue(); // known constant, UnknownChoice evidence or null
  return current === null ? null : choiceNumber(current);
}
// #endregion fields-choice

// #region fields-lookups
export function assignRelations(form: AccountForm, contactId: Guid<'contact'>, userId: Guid<'systemuser'>): void {
  form.field('primarycontactid').setValue(contactId, { name: 'Example Contact' }); // single target: a Guid
  form.field('ownerid').setValue(ref('systemuser', userId)); // polymorphic: a reference that names its target
  form.field('to').setValue([ref('contact', contactId)]); // party list: every permitted reference, never first-only
  form.field('primarycontactid').setValue(null); // null clears every kind of field
}
// #endregion fields-lookups

// #region fields-read-only
export function readOnlyStatus(form: AccountForm): number | null {
  const status = form.field('statuscode').getValue(); // reading is always available
  // @ts-expect-error statuscode is declared settable: false in this form, so the handle has no setValue.
  form.field('statuscode').setValue(AccountStatus.Active);
  return status === null ? null : choiceNumber(status);
}
// #endregion fields-read-only

// #region fields-required-submit
export function requireName(form: AccountForm): void {
  const name = form.field('name');
  name.setRequiredLevel('required'); // 'none' | 'required' | 'recommended'
  name.setSubmitMode('always'); // 'always' | 'dirty' | 'never'
}
// #endregion fields-required-submit

// #region controls-basic
export function lockNameControl(form: AccountForm): void {
  const control = form.control('name'); // a control, not a field: one attribute can have several controls
  control.setDisabled(true);
  control.setLabel('Account name');
  control.notifications.set({ id: 'name-hint', level: 'ERROR', message: 'The name is locked.' });
  form.field('name').notifications.set({ id: 'name-field', level: 'ERROR', message: 'Check the name.' }); // every control of the field
}
// #endregion controls-basic

// #region controls-opaque
export function hideTimeline(form: AccountForm): void {
  form.control('timeline').setVisible(false); // addressable by name, with no attribute behind it
}
// #endregion controls-opaque

// #region tabs-sections
export function revealContact(form: AccountForm): readonly string[] {
  const tab = form.tab('SUMMARY');
  tab.setVisible(true);
  tab.setExpanded(true);
  const section = tab.section('CONTACT'); // section names belong to their tab
  section.setVisible(true);
  return section.controls().map((control) => control.name);
}
// #endregion tabs-sections

// #region tabs-optional
export function collapseDetails(form: AccountForm): boolean {
  const tab = form.tryTab('DETAILS'); // undefined when the host form has no such tab
  if (tab === undefined) return false;
  tab.setExpanded(false);
  return true;
}
// #endregion tabs-optional

// #region fields-in-test
export function fieldsInTest() {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const form = host.context.form(host.form.context, AccountMainForm);
  fillScalars(form);
  assignRelations(form, guid<'contact'>('00000000-0000-0000-0000-000000000002'), guid<'systemuser'>('00000000-0000-0000-0000-000000000003'));
  return host.form.attribute('name').setCalls; // what the host actually received
}
// #endregion fields-in-test

// #region fields-unknown-choice
export function describeIndustry(form: AccountForm): string {
  const value = form.field('industrycode').getValue();
  if (value === null) return 'empty';
  // A number the generated domain does not list is evidence to show, never a value to write back.
  return typeof value === 'object' ? `unlisted ${value.value}` : `known ${value}`;
}
// #endregion fields-unknown-choice

// #region fields-failure
export function trySetName(form: AccountForm, value: string): boolean {
  try {
    form.field('name').setValue(value);
    return true;
  } catch (error) {
    // FIELD_VALUE_INVALID: longer than the generated maximum length. The host was never called.
    if (isDataverseError(error) && error.details.code === 'FIELD_VALUE_INVALID') return false;
    throw error;
  }
}
// #endregion fields-failure

// #region fields-failure-test
export function fieldFailuresInTest(): readonly (boolean | string)[] {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const form = host.context.form(host.form.context, AccountMainForm);
  host.form.userEdit('industrycode', 99); // a value this schema does not list
  return [trySetName(form, 'Example Account'), trySetName(form, 'x'.repeat(161)), describeIndustry(form)]; // [true, false, 'unlisted 99']
}
// #endregion fields-failure-test
