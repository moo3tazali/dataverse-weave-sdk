// #region host-imports
import { isDataverseError } from 'dataverse-weave';
import { createXrmContext } from '../../../dataverse.generated/xrm.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
// #endregion host-imports
import { guid } from 'dataverse-weave';
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { Account, schema } from '../../../dataverse.generated/index.js';

// #region host-zero-argument
import { bulkOperations } from 'dataverse-weave/batch';

// In a model-driven form script the host, fetch and origin are discovered when the factory is called.
export async function bulkCreate() {
  const context = createXrmContext({ capabilities: [bulkOperations] });
  return context.client.entity(Account).createMany([{ newExternalref: 'SYN-020', name: 'Example Account' }]);
}
// #endregion host-zero-argument

// #region host-factory
// One context per form script or web resource, built from the host object the page was given.
export function createContext(xrm: Xrm.XrmStatic) {
  return createXrmContext({ xrm, fetch, origin: location.origin });
}
// #endregion host-factory

// #region host-form-script
// Registered on the form's OnLoad event with "Pass execution context as first parameter".
export function onLoad(executionContext: Xrm.Events.EventContext): void {
  const xrm = createContext(Xrm);
  const form = xrm.form(executionContext, AccountMainForm);
  form.field('name').setValue('Example Account');
}
// #endregion host-form-script

// #region host-recover
export function bindOrSkip(executionContext: Xrm.Events.EventContext) {
  try {
    return createContext(Xrm).form(executionContext, AccountMainForm);
  } catch (error) {
    if (!isDataverseError(error) || error.details.feature !== 'xrm') throw error;
    switch (error.details.code) {
      case 'HOST_ORIGIN_MISMATCH': // the page runs in an organization other than the one it was configured for
      case 'FORM_ENTITY_MISMATCH': // the script is registered on a form it was not generated for
      case 'HOST_CONTEXT_INVALID': // the handler was not given the execution context
        return undefined; // skip this form's behavior and let the user keep working
      default:
        throw error; // anything else is a defect to surface, not to hide
    }
  }
}
// #endregion host-recover

// #region host-origin-failure
export function originMismatchCode(): string | undefined {
  const host = createXrmTestHost({ schema });
  try {
    createXrmContext({ xrm: host.xrm, fetch: host.fetch, origin: 'https://other.crm.dynamics.com' });
    return undefined;
  } catch (error) {
    return isDataverseError(error) ? error.details.code : undefined; // 'HOST_ORIGIN_MISMATCH'
  }
}
// #endregion host-origin-failure

// #region host-offline
export async function readWhileOffline() {
  const host = createXrmTestHost({ schema, environment: { offline: true } });
  try {
    await host.context.client.entity(Account).get(guid(Account, '00000000-0000-0000-0000-000000000001'));
    return undefined;
  } catch (error) {
    if (!isDataverseError(error)) throw error;
    // HOST_OFFLINE with outcome 'not-submitted': no request was formed, so retrying later is safe.
    return { code: error.details.code, outcome: error.details.outcome, requests: host.evidence.fetchCalls.length };
  }
}
// #endregion host-offline

// #region host-node-test
export function renameInTest(): string | null {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const form = host.context.form(host.form.context, AccountMainForm);
  form.field('name').setValue('Example Account');
  return form.field('name').getValue();
}
// #endregion host-node-test

// #region host-missing-capability
export async function openHelpPane() {
  const host = createXrmTestHost({ schema, omit: ['App.sidePanes'] });
  try {
    return await host.context.app.sidePanes.create({ title: 'Help' });
  } catch (error) {
    if (isDataverseError(error) && error.details.code === 'HOST_CAPABILITY_UNAVAILABLE') return undefined;
    throw error;
  }
}
// #endregion host-missing-capability
