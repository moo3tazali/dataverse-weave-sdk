// #region formxml-imports
import type { FormHandle, XrmContext } from 'dataverse-weave/xrm';
import type { Schema } from '../../../dataverse.generated/index.js';
import { AccountFormxmlForm } from '../../../dataverse.generated/forms/account-formxml.js';
// #endregion formxml-imports
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { schema } from '../../../dataverse.generated/index.js';

// #region formxml-use
export function useDerivedForm(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext): number {
  const form = xrm.form(executionContext, AccountFormxmlForm); // generated from a FormXML file, used like any other form
  form.field('name').setValue('Example Account');
  form.control('header_name').setDisabled(true); // a control read from the form's header
  form.control('timeline').setVisible(false); // an opaque control: addressable by id, bound to no field
  form.tab('SUMMARY').section('GENERAL').setVisible(true); // tab and section names come from the document
  return form.subgrid('Contacts').selectedCount(); // the subgrid target (contact) came from TargetEntityType
}
// #endregion formxml-use

// #region formxml-negative
export function whatTheDocumentDidNotDeclare(form: FormHandle<typeof AccountFormxmlForm>): void {
  // @ts-expect-error revenue is bound by no control of this FormXML, so the derived form has no such field.
  form.field('revenue');
  // @ts-expect-error quick views cannot be derived from one FormXML; declare them under quickViews in the config.
  form.quickView('PrimaryContact');
  // @ts-expect-error the document has no section named NOPE.
  form.tab('SUMMARY').section('NOPE');
}
// #endregion formxml-negative

// #region formxml-test
export function derivedFormInTest(): number {
  const host = createXrmTestHost({ schema, form: AccountFormxmlForm });
  const form = host.context.form(host.form.context, AccountFormxmlForm);
  form.control('timeline').setVisible(false);
  return host.form.subgrid('Contacts').handlers; // 0: the derived form is usable with the fake host, no document is read
}
// #endregion formxml-test
