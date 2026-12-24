/// <reference types="xrm" preserve="true" />
/** dataverse-weave/xrm: the isolated, optional XRM entry. Not imported by the root, /node or the generated core; importing it has no effects. */
export { currentUserId, type XrmGlobalHost, type XrmUserHost } from './xrm/current-user.js';
export { currentUser, environment, organization } from './xrm/info.js';
export { loading, type XrmLoadingHost } from './xrm/loading.js';
export { app, copilot, device, encoding, navigation, utility } from './xrm/modules.js';
export { openUrl, type XrmNavigationHost } from './xrm/open-url.js';
export { createCoreXrmContext, createXrmContext } from './xrm/context.js';
export { defineForm } from './xrm/descriptor.js';
export { createMobileOffline } from './xrm/offline.js';
export type { MobileOfflinePage, MobileOfflineReference, MobileOfflineRow, MobileOfflineStore } from './xrm/offline.js';
export type { AnyFormDescriptor, AttributeSpec, ControlSpec, DefinedForm, DefineForm, FormDefinition, FormDescriptor, HostFieldKeys, HostFieldKind, PartyListSpec, QuickViewSpec, SectionSpec, SubgridSpec, TabSpec } from './xrm/descriptor-types.js';
export type {
  AppModule, AppNotificationInput, AppNotificationLevel, AppNotificationsModule, AppProperties, BooleanField, ChoiceField, ControlHandle, ControlNotification, ControlNotifications, CustomPage, DataLoadHandler, DateField,
  DateTimeBehavior, DecimalField, DeviceFile, DeviceModule, DevicePosition, DialogSize, Disposer, EntityListPage, EntityRecordPage, EnvironmentModule, EventHandler, ExecutionHandle, FieldCommon, FieldHandleOf, FieldNotifications,
  FormHandle, FormNotification, FormNotifications, GridHandle, GridRow, HostExecutionOptions, LoadingModule, LookupDialogInput, LookupFilters, LookupSetOptions, MoneyField, MultiChoiceField, NavigationModule, NavigationOptions,
  NavigationPage, NotificationAction, NotificationResult, NumberField, OpenFileInput, OpenFormOptions, OpenFormResult, OrganizationModule, OrganizationSettings, PartyListField, PartyListSetOptions, PolymorphicLookupField,
  QuickViewFieldFor, QuickViewHandle, RefreshOptions, RequiredLevel, RuntimeEvidence, SaveHandler, SaveOptions, SectionHandle, SetOptions, SidePaneHandle, SidePaneOptions, SidePanesModule, SingleLookupField, SubmitMode, TabHandle,
  TextField, UserModule, UserRole, UtilityModule, WebResourcePage, CoreXrmContext, XrmContext, XrmContextOptions,
  FormType, UnrecognizedValue, ProcessModule, ProcessStage, ProcessSummary, ProcessInstanceSummary, ProcessReference, ProcessResult, ProcessOutcome, ProcessStatus, ProcessDisplayState, StageStatus,
  PostSaveResult, PostSaveHandler, ProcessStatusHandler, StageChangeHandler,
  CommandContext, FormCommandContext, GridCommandContext, EditableGridRow, EditableGridAttribute, EditableGridCell, EditableGridValue, EditableGridLookupValue, LookupCustomView,
} from './xrm/types.js';
/* Type-only re-exports of named types that public signatures reference (erased at runtime; no value is imported). */
export type { ChoiceValue, ChoiceWrite, EntityRef, Guid, UnknownChoice } from './base.js';
export type { EntityOf } from './schema/types.js';
export type { ClientConnectionOptions, DataverseClient } from './client-core.js';
export type { BoundFieldOf, ControlAttribute, ControlExtensionOf, ControlHandleOf } from './xrm/types.js';
export type {
  ChoiceAttributeMembers, ChoiceControlMembers, ChoiceOption, ControlType, FieldAttributeMembers, FieldFormat, FieldUserPrivilege, IFrameControlMembers, InitialValueMembers, KnowledgeBaseResult,
  KnowledgeBaseSearchMembers, LookupAttributeMembers, LookupControlMembers, LookupTag, LookupTagClick, NumericAttributeMembers, OpenSearchOutcome, RefreshableControlMembers, SpecialControlMembers,
  StandardControlMembers, TextAttributeMembers, TimerControlMembers, TimerState,
} from './xrm/types-controls.js';
export type { ControlKey, CurrencyReference, FieldKey, GridRelationship, GridViewSelector, QuickViewKey, SecurityRolePrivilegeInfo, SubgridKey, TabKey } from './xrm/types.js';
export type { CopilotActionHandler, CopilotCurrentAgent, CopilotModule, CopilotPromptOptions, EncodingModule } from './xrm/types-app-services.js';
export type { FormRecordEntity, FormSelectorHandle, FormSelectorItemHandle, GridType, NavigationItemHandle, StatusInput, StatusValue, TabContentType } from './xrm/types.js';
export type { ProcessInstanceRecord, ProcessStatusResult, ProcessStep, ProcessStepProgress, ProcessStepUpdate } from './xrm/types-process.js';
