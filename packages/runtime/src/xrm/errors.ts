/**
 * Stable XRM error codes. Every failure is the one DataverseError family with `feature: 'xrm'`; messages are SDK-authored, fixed text.
 * Nothing host-provided (field values, ids, notification text, URLs, native error objects) is ever put in an error or a diagnostic.
 */
import { DataverseError, type ErrorKind, type ErrorOutcome } from '../index.js';

/** Code -> [base kind, message]. Capability and membership drift is `configuration`, rejected caller input `query`, a host result that breaks its documented shape `mapping`. */
const CODES = {
  HOST_CAPABILITY_UNAVAILABLE: ['configuration', 'Host capability unavailable.'],
  HOST_ORIGIN_MISMATCH: ['configuration', 'Origin does not match the host organization.'],
  HOST_CONTEXT_INVALID: ['configuration', 'Invalid host context.'],
  HOST_OFFLINE: ['transport', 'Host client is offline.'],
  HOST_OPERATION_FAILED: ['transport', 'Host operation failed.'],
  HOST_RESULT_INVALID: ['mapping', 'Invalid host result.'],
  FORM_DESCRIPTOR_INVALID: ['configuration', 'Invalid form descriptor.'],
  FORM_ENTITY_MISMATCH: ['configuration', 'Host form does not match the descriptor.'],
  FORM_SCHEMA_MISMATCH: ['configuration', 'Descriptor is not part of this schema.'],
  FORM_ATTRIBUTE_MISMATCH: ['configuration', 'Host attribute type contradicts the descriptor.'],
  FORM_MEMBER_UNKNOWN: ['query', 'Not a member of the form descriptor.'],
  FORM_ATTRIBUTE_MISSING: ['configuration', 'Host form lacks the attribute.'],
  FORM_CONTROL_MISSING: ['configuration', 'Host form lacks the control.'],
  FORM_NAVIGATION_ITEM_MISSING: ['configuration', 'Host form lacks the navigation item.'],
  FORM_TAB_MISSING: ['configuration', 'Host form lacks the tab.'],
  FORM_SECTION_MISSING: ['configuration', 'Host form lacks the section.'],
  FORM_QUICKVIEW_MISSING: ['configuration', 'Host form lacks the quick view.'],
  FORM_QUICKVIEW_NOT_LOADED: ['configuration', 'The quick view is not loaded.'],
  FORM_SUBGRID_MISSING: ['configuration', 'Host form lacks the subgrid.'],
  FIELD_VALUE_INVALID: ['query', 'Invalid field value.'],
  FIELD_READONLY: ['query', 'The host does not allow setting this field.'],
  LOOKUP_TARGET_INVALID: ['query', 'Lookup target not permitted.'],
  CHOICE_DOMAIN_INVALID: ['query', 'Choice value not in the field domain.'],
  XRM_ARGUMENT_INVALID: ['query', 'Invalid argument.'],
  REQUEST_ABORTED: ['cancelled', 'The operation was cancelled.'],
} as const satisfies Readonly<Record<string, readonly [ErrorKind, string]>>;

export type XrmErrorCode = keyof typeof CODES;

/** Approved observational methods. Device and dialog methods are deliberately absent even when their names start with get. */
const READS = new Set(('badge get getActivePath getActiveProcess getActiveStage getAll getAllPanes getAllowedStatusTransitions getAttribute getAttributeType getCategory getClient getClientUrl getControl getCurrentAppProperties getCurrentItem getCurrentProperties getCurrentView getData getDataLoadState getDirection getDisabled getDisplayState getEnabledProcesses getEntity getEntityMainFormDescriptor getEntityMetadata getEntityName getEntityReference getEventArgs getEventSource getFetchXml getFormContext getFormFactor getFormType getGlobalContext getGrid getId getInstanceId getInstanceName getIsDirty getLabel getPageContext getPane getProcessInstances getRelationship getRequiredLevel getResourceString getRows getSaveMode getSelected getSelectedPane getSelectedRows getSelectedStage getStage getStages getStatus getSubmitMode getTotalRecordCount getUrl getValue getVersion getViewSelector getVisible hidden isLoaded isOffline isRendered isVisible rowCount saveMode selectedCount selectedRows state title width').split(' '));
export function hostOutcome(operation: string | undefined): 'failed' | 'unknown' {
  return operation !== undefined && (READS.has(operation.split('.').pop()!) || /^(user|organization|environment)(\.|$)/.test(operation)) ? 'failed' : 'unknown';
}

export function xrmError(code: XrmErrorCode, operation?: string, fieldPath?: readonly string[], outcome: ErrorOutcome = code === 'HOST_RESULT_INVALID' ? hostOutcome(operation) : 'not-submitted'): DataverseError {
  const [kind, message] = CODES[code];
  return new DataverseError(message, { kind, feature: 'xrm', code, outcome, ...(operation === undefined ? {} : { operation }), ...(fieldPath === undefined ? {} : { fieldPath }) });
}

/** The shared error shapes. Each is exactly `xrmError` with the code fixed, so a call site reads as its meaning and keeps the same error. */
export const invalidResult = (operation?: string, fieldPath?: readonly string[]) => xrmError('HOST_RESULT_INVALID', operation, fieldPath);
export const invalidArgument = (operation?: string, fieldPath?: readonly string[]) => xrmError('XRM_ARGUMENT_INVALID', operation, fieldPath);
export const capabilityUnavailable = (operation?: string, fieldPath?: readonly string[]) => xrmError('HOST_CAPABILITY_UNAVAILABLE', operation, fieldPath);
