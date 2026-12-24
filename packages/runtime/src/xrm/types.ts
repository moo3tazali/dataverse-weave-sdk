/**
 * Public handle and module types of the isolated /xrm entry. Declarations only: this file has no runtime and never reaches a bundle.
 * Host values stay host-native (numbers, Dates); the SDK adds correlation, never a second copy of the Client API declarations.
 */
import type { ChoiceValue, ChoiceWrite, ClientConnectionOptions, DataverseClient, EntityRef, Guid, UnknownChoice } from '../base.js';
import type { ClientEngine, CoreClient } from '../client-core.js';
import type { Capability } from '../capability.js';
import type { AnyEntityDescriptorShape, ChoiceDomain, EntityOf, FieldsOf, LookupTargets } from '../schema/types.js';
import type { EntityDescriptorIn, EntityNameOf } from '../read/types.js';
import type { ChoiceAttributeMembers, ChoiceControlMembers, ChoiceOption, FieldAttributeMembers, InitialValueMembers, LookupAttributeMembers, LookupControlMembers, NumericAttributeMembers, SpecialControlMembers, StandardControlMembers, TextAttributeMembers } from './types-controls.js';
import type { AnyFormDescriptor, FormMembers, HostFieldKeys } from './descriptor-types.js';
import type { Disposer, HostExecutionOptions } from './host.js';
import type { CopilotModule, EncodingModule } from './types-app-services.js';
import type { FormRecordEntity, FormSelectorHandle, GridType, NavigationItemHandle, TabContentType } from './types-form-ui.js';
import type { ProcessInstanceRecord, ProcessStatusResult, ProcessStep } from './types-process.js';

export type { Disposer, HostExecutionOptions };

/* ---------------------------------------------------------------- shared */
/** Requirement level of a field: `'none'`, `'required'` or `'recommended'`. These are the Client API's own strings (`Xrm.Attributes.RequirementLevel`), passed to `attribute.setRequiredLevel` unchanged. */
export type RequiredLevel = Xrm.Attributes.RequirementLevel;
/** When the host submits a field's value on save: `'always'`, `'dirty'` or `'never'`. These are the Client API's own strings (`Xrm.SubmitMode`), passed to `attribute.setSubmitMode` unchanged. */
export type SubmitMode = Xrm.SubmitMode;
/** How the platform interprets a date and time field's value, copied from the generated descriptor. The SDK never converts the host `Date` to another representation. */
export type DateTimeBehavior = 'UserLocal' | 'DateOnly' | 'TimeZoneIndependent';
/** Host handlers receive the native event context; reacquire the typed handles inside the callback. */
export type EventHandler = (context: Xrm.Events.EventContext) => void;
/** A native form save handler, synchronous or asynchronous, registered with `form.onSave`. It receives the native save event context; wrap it with `xrm.execution(context)` for the typed handle. */
export type SaveHandler = Xrm.Events.SaveEventHandler | Xrm.Events.SaveEventHandlerAsync;
/** A native form data load handler, registered with `form.onLoad`. It receives the native event context of the load event. */
export type DataLoadHandler = Xrm.Events.DataLoadEventHandler;
/** `applied` is the host's own boolean evidence. The documented host notification calls (`setNotification`, `addNotification`, `clearNotification`) return a boolean; only an answer of exactly `true` is reported as applied. */
export interface NotificationResult {
  /** `true` only when the host answered `true`. A `false`, a missing answer or any other value is `false`: the SDK does not invent success. */
  readonly applied: boolean
}
/** One recommendation button group: the text shown to the user and the callbacks the host runs when it is chosen. */
export interface NotificationAction {
  /** Text of the recommendation action shown to the user. */
  readonly message: string;
  /** Callbacks the host invokes when the user chooses this action; at most 16 per action. */
  readonly actions: readonly (() => void)[]
}
/** A form-level notification, shown with `formContext.ui.setFormNotification` and identified by its id. */
export interface FormNotification {
  /** Unique id of the notification, used later to clear it; 1 to 256 characters. Ids are scoped to form notifications, not to fields or controls. */
  readonly id: string;
  /** Severity shown by the host: `'ERROR'`, `'WARNING'` or `'INFO'`. */
  readonly level: 'ERROR' | 'WARNING' | 'INFO';
  /** Text shown to the user; 1 to 5,000 characters. */
  readonly message: string
}
/** A control or field notification: an `ERROR`, or a `RECOMMENDATION` that may carry action buttons. Level `ERROR` cannot have actions. */
export type ControlNotification =
  | {
    /** Unique id of the notification, used later to clear it; 1 to 256 characters. */
    readonly id: string;
    /** `'ERROR'` is sent through the host's `control.setNotification(message, id)`. */
    readonly level: 'ERROR';
    /** Text shown to the user; 1 to 5,000 characters. */
    readonly message: string;
    /** Never present on an `ERROR`; use a `RECOMMENDATION` for action buttons. */
    readonly actions?: never
  }
  | {
    /** Unique id of the notification, used later to clear it; 1 to 256 characters. */
    readonly id: string;
    /** `'RECOMMENDATION'` is always sent through the host's `control.addNotification` with the recommendation level, with or without `actions`. It is advisory: it never uses the save-blocking `setNotification`. */
    readonly level: 'RECOMMENDATION';
    /** Text shown to the user; 1 to 5,000 characters. */
    readonly message: string;
    /** Buttons shown with the recommendation (at most 16 groups). Omit them for a recommendation with no buttons; the `actions` property is then not sent to the host. */
    readonly actions?: readonly NotificationAction[]
  };
/** Notifications of the form itself (`formContext.ui.setFormNotification` and `clearFormNotification`). */
export interface FormNotifications {
  /**
   * Shows a form notification.
   * @param notification - Id, level and message; any other key is rejected with `XRM_ARGUMENT_INVALID` before the host is called.
   * @returns The host's own answer as `applied`.
   */
  set(notification: FormNotification): NotificationResult;
  /**
   * Clears a form notification with `clearFormNotification`.
   * @param id - Id given to `set`; 1 to 256 characters, otherwise `XRM_ARGUMENT_INVALID`.
   * @returns The host's own answer as `applied`.
   */
  clear(id: string): NotificationResult
}
/** Notifications of one host control, separate from form, field and app notifications. */
export interface ControlNotifications {
  /**
   * Shows a notification on the control: `setNotification` for an `ERROR` or an action-less recommendation, `addNotification` for a recommendation with actions.
   * @param notification - Invalid input (unknown key, id or message out of range, actions on an `ERROR`) is `XRM_ARGUMENT_INVALID`.
   * @returns `applied` is the host's boolean for `setNotification`; `addNotification` returns nothing, so it reports `true` when it did not throw.
   */
  set(notification: ControlNotification): NotificationResult;
  /**
   * Clears the notification with the given id through `control.clearNotification`.
   * @param id - Id given to `set`; 1 to 256 characters, otherwise `XRM_ARGUMENT_INVALID`.
   * @returns The host's own answer as `applied`.
   */
  clear(id: string): NotificationResult
}
/** A field notification fans out over the controls actually bound to the attribute and reports one outcome per control. */
export interface FieldNotifications {
  /**
   * Shows the notification on every control bound to the attribute (`attribute.controls.get()`).
   * @param notification - Same shape and validation as {@link ControlNotifications}.
   * @returns One result per bound control, in host order; an empty array when the attribute has no control.
   */
  set(notification: ControlNotification): readonly NotificationResult[];
  /**
   * Clears the notification with the given id on every control bound to the attribute.
   * @param id - Id given to `set`; 1 to 256 characters, otherwise `XRM_ARGUMENT_INVALID`.
   * @returns One result per bound control, in host order.
   */
  clear(id: string): readonly NotificationResult[]
}

/* ---------------------------------------------------------------- fields */
/** Options for `setValue` on any field. */
export interface SetOptions {
  /** `true` calls `attribute.fireOnChange()` once after a successful set. The default is not to fire; a failed set never fires. */
  readonly fireOnChange?: boolean
}
/** Options for `setValue` on a single or polymorphic lookup. */
export interface LookupSetOptions extends SetOptions {
  /** Display name passed to the host as is; no read is made to resolve it. How the host shows an omitted name is not specified by Microsoft, so check a real client. */
  readonly name?: string
}
/** Options for `setValue` on a party list. */
export interface PartyListSetOptions extends SetOptions {
  /** Display names matched to the written references by index; an entry may be `undefined`. Passed to the host as is, with no hidden read. */
  readonly names?: readonly (string | undefined)[]
}
/** Members shared by every field handle: dirty state, requirement level, submit mode, change events and notifications. All of them act on one host attribute. */
export interface FieldCommon extends FieldAttributeMembers {
  /** Whether the host reports the value changed since load (`attribute.getIsDirty()`); `true` only when the host answers `true`. */
  isDirty(): boolean;
  /**
   * Reads the field's requirement level with `attribute.getRequiredLevel()`.
   * @returns `'none'`, `'required'` or `'recommended'`; any other host answer is `XRM_ARGUMENT_INVALID`.
   */
  getRequiredLevel(): RequiredLevel;
  /**
   * Sets the field's requirement level with `attribute.setRequiredLevel`.
   * @param level - One of the three level strings, otherwise `XRM_ARGUMENT_INVALID`.
   */
  setRequiredLevel(level: RequiredLevel): void;
  /**
   * Reads the field's submit mode with `attribute.getSubmitMode()`.
   * @returns `'always'`, `'dirty'` or `'never'`; any other host answer is `XRM_ARGUMENT_INVALID`.
   */
  getSubmitMode(): SubmitMode;
  /**
   * Sets the field's submit mode with `attribute.setSubmitMode`.
   * @param mode - One of the three mode strings, otherwise `XRM_ARGUMENT_INVALID`.
   */
  setSubmitMode(mode: SubmitMode): void;
  /**
   * Registers the handler with `attribute.addOnChange`. Handlers are not deduplicated.
   * @param handler - Receives the native event context of the change event; a non-function is `XRM_ARGUMENT_INVALID`.
   * @returns A disposer that removes the exact function with `removeOnChange`; it runs once and later calls do nothing.
   */
  onChange(handler: EventHandler): Disposer;
  /** Fires the field's OnChange handlers through `attribute.fireOnChange()` without setting a value. */
  fireOnChange(): void;
  /** Notifications shown on every control bound to this field (`attribute.controls.get()`). */
  readonly notifications: FieldNotifications
}
/** Handle on a text or memo field. */
export interface TextField extends FieldCommon, TextAttributeMembers {
  /** Discriminant: always `'text'` for string and memo columns. */
  readonly kind: 'text';
  /** The attribute's string, or `null` when empty. A non-string host value is `HOST_RESULT_INVALID`. */
  getValue(): string | null;
  /**
   * Calls `attribute.setValue` after validating the value.
   * @param value - A string within the generated maximum length, or `null` to clear; otherwise `FIELD_VALUE_INVALID`.
   * @param options - `fireOnChange` is the only option.
   * @throws `FIELD_READONLY` when the host does not allow setting the field (`statecode`, or a descriptor with `settable: false`).
   */
  setValue(value: string | null, options?: SetOptions): void
}
/** Handle on a boolean (Two Options) field. */
export interface BooleanField extends FieldCommon, InitialValueMembers {
  /** Discriminant: always `'boolean'`. */
  readonly kind: 'boolean';
  /** The attribute's boolean, or `null` when empty. A non-boolean host value is `HOST_RESULT_INVALID`. */
  getValue(): boolean | null;
  /**
   * Calls `attribute.setValue` after validating the value.
   * @param value - A boolean, or `null` to clear; otherwise `FIELD_VALUE_INVALID`.
   * @param options - `fireOnChange` is the only option.
   * @throws `FIELD_READONLY` when the host does not allow setting the field.
   */
  setValue(value: boolean | null, options?: SetOptions): void
}
/** Handle on an integer or floating point field. Values are host-native numbers. */
export interface NumberField extends FieldCommon, NumericAttributeMembers {
  /** Discriminant: `'integer'` for whole-number columns, `'number'` for floating point columns. */
  readonly kind: 'integer' | 'number';
  /** The attribute's number, or `null` when empty. A non-finite or non-number host value is `HOST_RESULT_INVALID`. */
  getValue(): number | null;
  /**
   * Calls `attribute.setValue` after validating the value.
   * @param value - A finite number, or `null` to clear. An integer field also requires an integer within the 32-bit range; otherwise `FIELD_VALUE_INVALID`.
   * @param options - `fireOnChange` is the only option.
   * @throws `FIELD_READONLY` when the host does not allow setting the field.
   */
  setValue(value: number | null, options?: SetOptions): void
}
/** Host-native Money and Decimal numbers, not the exact data-client wrappers. Convert deliberately with `decimalToNumber(value)` (it rejects unsafe conversion unless `allowLoss` is chosen). */
export interface MoneyField extends FieldCommon {
  /** Discriminant: always `'money'`. */
  readonly kind: 'money';
  /** The attribute's number, or `null` when empty. A non-finite or non-number host value is `HOST_RESULT_INVALID`. */
  getValue(): number | null;
  /**
   * Calls `attribute.setValue` after validating the value.
   * @param value - A finite number, or `null` to clear; otherwise `FIELD_VALUE_INVALID`.
   * @param options - `fireOnChange` is the only option.
   * @throws `FIELD_READONLY` when the host does not allow setting the field.
   */
  setValue(value: number | null, options?: SetOptions): void
}
/** Host-native Decimal number field; same caveat as {@link MoneyField}: no exact arithmetic is claimed. */
export interface DecimalField extends FieldCommon, NumericAttributeMembers {
  /** Discriminant: always `'decimal'`. */
  readonly kind: 'decimal';
  /** The attribute's number, or `null` when empty. A non-finite or non-number host value is `HOST_RESULT_INVALID`. */
  getValue(): number | null;
  /**
   * Calls `attribute.setValue` after validating the value.
   * @param value - A finite number, or `null` to clear; otherwise `FIELD_VALUE_INVALID`.
   * @param options - `fireOnChange` is the only option.
   * @throws `FIELD_READONLY` when the host does not allow setting the field.
   */
  setValue(value: number | null, options?: SetOptions): void
}
/** The native host Date with its behavior metadata; never silently an Instant, DateOnly or WallClock. */
export interface DateField extends FieldCommon {
  /** Discriminant: always `'datetime'`. */
  readonly kind: 'datetime';
  /** How the platform interprets the value, taken from the generated descriptor; the SDK does not convert between behaviors. */
  readonly behavior: DateTimeBehavior;
  /** The attribute's native `Date` (the host's own object, never copied or converted), or `null` when empty. A host value that is not a genuine, valid `Date` is `HOST_RESULT_INVALID`; a `Date` created in another JavaScript realm (an iframe or parent window) is genuine. */
  getValue(): Date | null;
  /**
   * Calls `attribute.setValue` after validating the value.
   * @param value - A genuine, valid `Date` (from any realm; a lookalike object, an invalid Date or a Proxy is rejected), or `null` to clear; otherwise `FIELD_VALUE_INVALID`.
   * @param options - `fireOnChange` is the only option.
   * @throws `FIELD_READONLY` when the host does not allow setting the field.
   */
  setValue(value: Date | null, options?: SetOptions): void
}
/** Handle on a single-select choice field, typed to its generated domain. */
export interface ChoiceField<Domain extends string, Values extends number = number> extends FieldCommon, InitialValueMembers, ChoiceAttributeMembers<Domain, Values> {
  /** Discriminant: always `'choice'`. */
  readonly kind: 'choice';
  /** The selected constant of the field's domain, `UnknownChoice` evidence when the host holds a number the schema does not list, or `null` when empty. Reading never throws on an unlisted number. */
  getValue(): ChoiceValue<Domain, Values> | UnknownChoice<Domain> | null;
  /**
   * Calls `attribute.setValue` with the plain number after validating the choice.
   * @param value - A constant of this field's own domain, an explicit `ChoiceWrite` for a number the schema does not list, or `null` to clear. A number outside the domain or another domain's constant is `CHOICE_DOMAIN_INVALID`.
   * @param options - `fireOnChange` is the only option.
   * @throws `FIELD_READONLY` when the host does not allow setting the field.
   */
  setValue(value: ChoiceValue<Domain, Values> | ChoiceWrite<Domain> | null, options?: SetOptions): void;
  /**
   * Returns the selected option with `attribute.getSelectedOption()`, or `null` when nothing is selected. Its value must belong to this field's domain.
   * See [attribute.getSelectedOption](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getselectedoption).
   */
  getSelectedOption(): ChoiceOption<ChoiceValue<Domain, Values>> | null;
}
/** Handle on a multi-select choice field, typed to its generated domain. */
export interface MultiChoiceField<Domain extends string, Values extends number = number> extends FieldCommon, ChoiceAttributeMembers<Domain, Values> {
  /** Discriminant: always `'multichoice'`. */
  readonly kind: 'multichoice';
  /** The selected values as known constants or `UnknownChoice` evidence, or `null` when nothing is selected (an empty host array also reads as `null`). */
  getValue(): readonly (ChoiceValue<Domain, Values> | UnknownChoice<Domain>)[] | null;
  /**
   * Calls `attribute.setValue` with the plain numbers after validating each choice.
   * @param value - A non-empty array without duplicates (otherwise `FIELD_VALUE_INVALID`), or `null` to clear. An entry outside the domain is `CHOICE_DOMAIN_INVALID`.
   * @param options - `fireOnChange` is the only option.
   * @throws `FIELD_READONLY` when the host does not allow setting the field.
   */
  setValue(value: readonly (ChoiceValue<Domain, Values> | ChoiceWrite<Domain>)[] | null, options?: SetOptions): void;
  /**
   * Returns the selected options with `attribute.getSelectedOption()`, or `null` when nothing is selected (an empty host array also reads as `null`).
   * Each option's value must belong to this field's domain.
   * See [attribute.getSelectedOption](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getselectedoption).
   */
  getSelectedOption(): readonly ChoiceOption<ChoiceValue<Domain, Values>>[] | null;
}
/** Search filtering shared by the lookup field handles, applied to every lookup control bound to the attribute. */
export interface LookupFilters<Targets extends string> {
  /**
   * Registers on every lookup control of the attribute and returns one disposer that removes the exact handler from each.
   * @param handler - Receives the native event context of the search; a non-function is `XRM_ARGUMENT_INVALID`.
   * @returns The disposer; a partial registration failure removes the handler from the controls already added before it rethrows.
   * @throws `HOST_CAPABILITY_UNAVAILABLE` when no bound control supports `addPreSearch`.
   */
  preSearch(handler: EventHandler): Disposer;
  /**
   * Advanced: raw FetchXML filter text for the host. Valid inside a preSearch handler; no query builder is implied.
   * @param filter - FilterXML text, at most 16,384 characters; DOCTYPE and ENTITY declarations are refused with `XRM_ARGUMENT_INVALID`.
   * @param entity - One of the lookup's target tables; defaults to the only target when there is exactly one.
   * @throws `HOST_CAPABILITY_UNAVAILABLE` when no bound control supports `addCustomFilter`.
   */
  addCustomFilter(filter: string, entity?: Targets): void;
  /**
   * Adds a custom view to the lookup dialog of every bound lookup control.
   * @param view - The view; `entityName` must be one of the lookup's target tables.
   * @throws `XRM_ARGUMENT_INVALID` for a malformed view, a non-GUID `viewId`, or FetchXML/LayoutXML with DOCTYPE or ENTITY declarations.
   * @throws `LOOKUP_TARGET_INVALID` when `entityName` is not a target of this lookup.
   * @throws `HOST_CAPABILITY_UNAVAILABLE` when no bound control supports `addCustomView`.
   */
  addCustomView(view: LookupCustomView<Targets>): void;
  /** The default view GUID of the lookup dialog, or `null` when the host has none. */
  getDefaultView(): Guid<string> | null;
  /**
   * Sets the default view of every bound lookup control.
   * @throws `XRM_ARGUMENT_INVALID` when `viewId` is not a GUID.
   */
  setDefaultView(viewId: Guid<string>): void;
}
/** A lookup dialog view. `viewId` is never saved to Dataverse and must be unique among the views shown. */
export interface LookupCustomView<Targets extends string> {
  /** GUID string that identifies the view in the lookup dialog. It is never saved and must differ from the other views shown. */
  readonly viewId: Guid<string>;
  /** Logical name of the view's table; it must be one of the lookup's target tables. */
  readonly entityName: Targets;
  /** Name of the view as shown in the lookup dialog. */
  readonly viewDisplayName: string;
  /** FetchXML query that selects the rows of the view. */
  readonly fetchXml: string;
  /** LayoutXML that defines the columns of the view. */
  readonly layoutXml: string;
  /** Whether the view becomes the default view of the lookup dialog. */
  readonly isDefault: boolean;
}
/** Handle on a lookup that targets one table; the value is the related record's id. */
export interface SingleLookupField<Target extends string> extends FieldCommon, LookupFilters<Target>, LookupAttributeMembers {
  /** Discriminant: always `'lookup'`. */
  readonly kind: 'lookup';
  /** The related record's id, or `null` when empty. A host value with an unknown target, a nil id or more than one entry is `HOST_RESULT_INVALID`. */
  getValue(): Guid<Target> | null;
  /**
   * Calls `attribute.setValue` with the brace-delimited native lookup value built from the id; the value you pass is never mutated.
   * @param value - The target table's `Guid`, or `null` to clear; otherwise `FIELD_VALUE_INVALID`.
   * @param options - `fireOnChange` and the display `name`.
   * @throws `FIELD_READONLY` when the host does not allow setting the field.
   */
  setValue(value: Guid<Target> | null, options?: LookupSetOptions): void;
}
/** Handle on a lookup that can target several tables (owner, customer, regarding); the value names its table. */
export interface PolymorphicLookupField<Targets extends string> extends FieldCommon, LookupFilters<Targets>, LookupAttributeMembers {
  /** Discriminant: always `'polymorphic-lookup'`. */
  readonly kind: 'polymorphic-lookup';
  /** The related record as an `EntityRef`, or `null` when empty. A host value with an unknown target, a nil id or more than one entry is `HOST_RESULT_INVALID`. */
  getValue(): EntityRef<Targets> | null;
  /**
   * Calls `attribute.setValue` with the native lookup value built from the reference.
   * @param value - A reference naming one permitted target (`LOOKUP_TARGET_INVALID` otherwise), or `null` to clear; a malformed reference is `FIELD_VALUE_INVALID`.
   * @param options - `fireOnChange` and the display `name`.
   * @throws `FIELD_READONLY` when the host does not allow setting the field.
   */
  setValue(value: EntityRef<Targets> | null, options?: LookupSetOptions): void;
}
/** Handle on a party list (such as the `to` of an email); it always carries every party, never just the first. */
export interface PartyListField<Targets extends string> extends FieldCommon, LookupFilters<Targets>, LookupAttributeMembers {
  /** Discriminant: always `'partylist'`. */
  readonly kind: 'partylist';
  /** Every party as an `EntityRef`, or `null` when the list is empty. An unknown target or nil id is `HOST_RESULT_INVALID`. */
  getValue(): readonly EntityRef<Targets>[] | null;
  /**
   * Calls `attribute.setValue` with one native lookup value per reference.
   * @param value - A non-empty array of at most 1,000 permitted references (`FIELD_VALUE_INVALID` otherwise, and `LOOKUP_TARGET_INVALID` for a table that is not allowed), or `null` to clear; an empty array is rejected.
   * @param options - `fireOnChange` and the display `names`.
   * @throws `FIELD_READONLY` when the host does not allow setting the field.
   */
  setValue(value: readonly EntityRef<Targets>[] | null, options?: PartyListSetOptions): void;
}

type ReadOnly<Handle> = Handle extends unknown ? { readonly [Key in keyof Handle as Key extends 'setValue' ? never : Key]: Handle[Key] } : never;
type Writable<Handle, Settable> = Settable extends false ? ReadOnly<Handle> : Handle;
type DomainId<Domain> = Domain extends ChoiceDomain<infer Id, number> ? Id : never;
type DomainValues<Domain> = Domain extends ChoiceDomain<string, infer Values> ? Values : never;
type LookupFor<Header> = Header extends { readonly kind: 'single' } ? SingleLookupField<LookupTargets<Header>> : PolymorphicLookupField<LookupTargets<Header>>;
/** Field handle by entity field kind; `Settable` carries the form-level host fact. */
export type FieldFor<Field, Settable = true> = Writable<
  Field extends { readonly kind: 'string' | 'memo' } ? TextField
  : Field extends { readonly kind: 'boolean' } ? BooleanField
  : Field extends { readonly kind: 'integer' | 'double' } ? NumberField
  : Field extends { readonly kind: 'money' } ? MoneyField
  : Field extends { readonly kind: 'decimal' } ? DecimalField
  : Field extends { readonly kind: 'datetime' } ? DateField
  : Field extends { readonly kind: 'choice'; readonly domain: infer Domain } ? ChoiceField<DomainId<Domain>, DomainValues<Domain>>
  : Field extends { readonly kind: 'multichoice'; readonly domain: infer Domain } ? MultiChoiceField<DomainId<Domain>, DomainValues<Domain>>
  : Field extends { readonly kind: 'lookup'; readonly lookup: infer Header } ? LookupFor<Header>
  : never,
  Settable
>;
type PartyTargets<Spec> = Spec extends { readonly targets: readonly (infer Entity)[] } ? EntityOf<Entity> : never;
type SettableOf<Spec> = Spec extends { readonly settable: false } ? false : true;

type Members<Form> = Form extends { readonly attributes: infer A; readonly partyLists: infer P; readonly controls: infer C; readonly tabs: infer T; readonly quickViews: infer Q; readonly subgrids: infer S } ? { A: A; P: P; C: C; T: T; Q: Q; S: S } : never;
/** Names of the fields (attributes and party lists) a form descriptor declares; anything else does not compile. */
export type FieldKey<Form> = Extract<keyof Members<Form>['A'] | keyof Members<Form>['P'], string>;
/** Names of the controls a form descriptor declares; a control is not assumed to exist just because its column does. */
export type ControlKey<Form> = Extract<keyof Members<Form>['C'], string>;
/** Names of the tabs a form descriptor declares. */
export type TabKey<Form> = Extract<keyof Members<Form>['T'], string>;
/** Names of the quick views a form descriptor declares. */
export type QuickViewKey<Form> = Extract<keyof Members<Form>['Q'], string>;
/** Names of the subgrids a form descriptor declares. */
export type SubgridKey<Form> = Extract<keyof Members<Form>['S'], string>;
type EntityOfForm<Form> = Form extends { readonly entity: infer Entity } ? Entity : never;
/** The field handle for one name of a form descriptor: a party list handle for a party list, otherwise the handle of the entity field's kind, without `setValue` when the form declares the attribute `settable: false`. */
export type FieldHandleOf<Form, Key extends string> =
  Key extends keyof Members<Form>['P'] ? PartyListField<PartyTargets<Members<Form>['P'][Key]>>
  : Key extends keyof Members<Form>['A'] ? FieldFor<FieldsOf<EntityOfForm<Form>>[Key & keyof FieldsOf<EntityOfForm<Form>>], SettableOf<Members<Form>['A'][Key]>>
  : never;

/** The attribute logical name a form control is bound to, or never for an unbound control. */
export type ControlAttribute<Form, Key extends string> = Key extends keyof Members<Form>['C'] ? (Members<Form>['C'][Key] extends { readonly attribute: infer Attribute extends string } ? Attribute : never) : never;
/** The field descriptor a form control is bound to, or undefined for an unbound control. */
export type BoundFieldOf<Form, Key extends string> = [ControlAttribute<Form, Key>] extends [never] ? undefined
  : ControlAttribute<Form, Key> extends keyof FieldsOf<EntityOfForm<Form>> ? FieldsOf<EntityOfForm<Form>>[ControlAttribute<Form, Key>] : undefined;
/** Control members by the bound field's kind: Choice and Choices members for a choice field, lookup members for a lookup field, the special-control members for an unbound control. */
export type ControlExtensionOf<Field> =
  Field extends { readonly kind: 'choice' | 'multichoice'; readonly domain: infer Domain } ? ChoiceControlMembers<ChoiceValue<DomainId<Domain>, DomainValues<Domain>>>
  : Field extends { readonly kind: 'lookup'; readonly lookup: infer Header } ? LookupControlMembers<LookupTargets<Header>>
  : unknown;
/** The control handle for one descriptor control: the presentation members plus the standard, choice, lookup and special-control members that its bound field's kind allows. */
export type ControlHandleOf<Form, Key extends string> = ControlHandle<Key> & StandardControlMembers & ControlExtensionOf<BoundFieldOf<Form, Key>> & ([ControlAttribute<Form, Key>] extends [never] ? SpecialControlMembers : unknown);

/* -------------------------------------------------- controls and structure */
/** Presentation handle on one form control. A control has no value methods; those belong to the field. A control with no attribute behind it (timeline, spacer, custom control) is addressable by name with only these members. */
export interface ControlHandle<Name extends string = string> {
  /** The control's name as declared in the form descriptor and passed to `formContext.getControl(name)`. */
  readonly name: Name;
  /** Reads `control.getVisible()`; `true` only when the host answers `true`. */
  getVisible(): boolean;
  /**
   * Shows or hides the control with `control.setVisible`.
   * @param visible - A boolean, otherwise `XRM_ARGUMENT_INVALID`.
   */
  setVisible(visible: boolean): void;
  /** Reads `control.getDisabled()`; `true` only when the host answers `true`. */
  getDisabled(): boolean;
  /**
   * Enables or disables the control with `control.setDisabled`.
   * @param disabled - A boolean, otherwise `XRM_ARGUMENT_INVALID`.
   */
  setDisabled(disabled: boolean): void;
  /** Reads `control.getLabel()`. A host answer that is not a string is `HOST_RESULT_INVALID`. */
  getLabel(): string;
  /**
   * Changes the control's label with `control.setLabel`.
   * @param label - A string of at most 4,096 characters, otherwise `XRM_ARGUMENT_INVALID`.
   */
  setLabel(label: string): void;
  /** Moves keyboard focus to the control with `control.setFocus()`. */
  setFocus(): void;
  /** Notifications scoped to this one control (`setNotification`, `addNotification`, `clearNotification`), separate from field notifications. */
  readonly notifications: ControlNotifications
}
/** Handle on one section of a tab. */
export interface SectionHandle<Controls extends string = string> {
  /** Reads `section.getVisible()`; `true` only when the host answers `true`. */
  getVisible(): boolean;
  /**
   * Shows or hides the section with `section.setVisible`.
   * @param visible - A boolean, otherwise `XRM_ARGUMENT_INVALID`.
   */
  setVisible(visible: boolean): void;
  /**
   * The controls the descriptor lists for this section, each read from `section.controls.get(name)` on every call.
   * @returns A frozen snapshot array.
   * @throws `FORM_CONTROL_MISSING` when the host section lacks a control the descriptor lists.
   */
  controls(): readonly ControlHandle<Controls>[];
  /** The section name from `section.getName()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getName(): string;
  /** The section label from `section.getLabel()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getLabel(): string;
  /** Sets the section label with `section.setLabel()`. A non-string or label over 4,096 characters is `XRM_ARGUMENT_INVALID`. */
  setLabel(label: string): void;
  /** The name of the containing tab from `section.getParent().getName()`, the tab that holds this section; a non-text host answer is `HOST_RESULT_INVALID`. */
  parentTab(): string;
}
/** Handle on one form tab: visibility, expansion and access to its sections. */
export interface TabHandle<Sections extends string = string, Controls extends string = string> {
  /** Reads `tab.getVisible()`; `true` only when the host answers `true`. */
  getVisible(): boolean;
  /**
   * Shows or hides the tab with `tab.setVisible`.
   * @param visible - A boolean, otherwise `XRM_ARGUMENT_INVALID`.
   */
  setVisible(visible: boolean): void;
  /** `true` when `tab.getDisplayState()` is `'expanded'`; any other host answer reads as `false`. */
  getExpanded(): boolean;
  /**
   * Calls `tab.setDisplayState` with `'expanded'` or `'collapsed'`.
   * @param expanded - A boolean, otherwise `XRM_ARGUMENT_INVALID`.
   */
  setExpanded(expanded: boolean): void;
  /**
   * A section of this tab, looked up with `tab.sections.get(name)`. Section names belong to their tab.
   * @param name - A section of this tab in the descriptor; a JavaScript caller passing another name gets `FORM_MEMBER_UNKNOWN`.
   * @throws `FORM_SECTION_MISSING` when the host tab lacks the section; use {@link TabHandle.trySection} to get `undefined` instead.
   */
  section<Name extends Sections>(name: Name): SectionHandle<Controls>;
  /**
   * Like {@link TabHandle.section}, but returns `undefined` when the host tab lacks the section.
   * @param name - A section of this tab in the descriptor.
   */
  trySection<Name extends Sections>(name: Name): SectionHandle<Controls> | undefined;
  /**
   * Registers the handler with `tab.addTabStateChange`, which the host fires when the tab is shown, hidden, expanded or collapsed.
   * @param handler - Receives the native event context; a non-function is `XRM_ARGUMENT_INVALID`.
   * @returns A disposer that removes the exact function with `removeTabStateChange`; it runs once.
   */
  onStateChange(handler: EventHandler): Disposer;
  /** The tab name from `tab.getName()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getName(): string;
  /** The tab label from `tab.getLabel()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getLabel(): string;
  /** Sets the tab label with `tab.setLabel()`. A non-string or label over 4,096 characters is `XRM_ARGUMENT_INVALID`. */
  setLabel(label: string): void;
  /** Moves focus to the tab with `tab.setFocus()`. */
  setFocus(): void;
  /** The content type from `tab.getContentType()`: `'cardSections'` or `'singleComponent'`; any other host answer is `HOST_RESULT_INVALID`. */
  getContentType(): TabContentType;
  /** Sets the content type with `tab.setContentType()`. Any value other than the two documented ones is `XRM_ARGUMENT_INVALID`. */
  setContentType(type: TabContentType): void;
}
/** Read-only quick-view value: only the kind and the typed getter exist; there is no setter. */
export type QuickViewFieldFor<Field> = Pick<FieldFor<Field, false>, 'kind' | 'getValue'>;
/** Handle on one quick view control, limited to the fields the descriptor declares for it. Treat it as host evidence, not as a data source: fetch the full record with the data client. */
export interface QuickViewHandle<Entity, Fields extends string> {
  /** Reads `quickForm.isLoaded()`; `true` only when the host answers `true`. Check it before reading a field. */
  isLoaded(): boolean;
  /**
   * Throws FORM_QUICKVIEW_NOT_LOADED while the quick view has not loaded: unloaded data is never reported as a value.
   * @param name - A field the descriptor declares for this quick view, otherwise `FORM_MEMBER_UNKNOWN`. Read from the quick view's own control (`getControl(name).getAttribute()`); `FORM_CONTROL_MISSING` or `FORM_ATTRIBUTE_MISSING` when the host lacks either.
   */
  field<Name extends Fields>(name: Name): QuickViewFieldFor<FieldsOf<Entity>[Name & keyof FieldsOf<Entity>]>;
  /** The quick view name from `quickForm.getName()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getName(): string;
  /** The name of the section that contains the quick view, from `quickForm.getParent().getName()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getParent(): string;
  /** The control type from `quickForm.getControlType()`, the host text (for example `'quickform'`); a non-text answer is `HOST_RESULT_INVALID`. */
  getControlType(): string;
  /** The label from `quickForm.getLabel()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getLabel(): string;
  /** Sets the label with `quickForm.setLabel()`. A non-string or label over 4,096 characters is `XRM_ARGUMENT_INVALID`. */
  setLabel(label: string): void;
  /** Reads `quickForm.getVisible()`; `true` only when the host answers `true`. */
  getVisible(): boolean;
  /** Shows or hides the quick view with `quickForm.setVisible()`. A non-boolean is `XRM_ARGUMENT_INVALID`. */
  setVisible(visible: boolean): void;
  /** Reads `quickForm.getDisabled()`; `true` only when the host answers `true`. */
  getDisabled(): boolean;
  /** Enables or disables the quick view with `quickForm.setDisabled()`. A non-boolean is `XRM_ARGUMENT_INVALID`. */
  setDisabled(disabled: boolean): void;
  /** Reloads the quick view with `quickForm.refresh()`. */
  refresh(): void;
  /** Moves focus to the quick view with `quickForm.setFocus()`. */
  setFocus(): void;
}
type SectionKeys<Tab> = Tab extends { readonly sections: infer Sections } ? Extract<keyof Sections, string> : never;
type TabHandleOf<Form, Key extends string> = TabHandle<SectionKeys<Members<Form>['T'][Key & keyof Members<Form>['T']]>, ControlKey<Form>>;
type QuickViewHandleOf<Form, Key extends string> = Members<Form>['Q'][Key & keyof Members<Form>['Q']] extends { readonly entity: infer Entity; readonly fields: readonly (infer Fields extends string)[] } ? QuickViewHandle<Entity, Fields> : never;
type SubgridTarget<Form, Key extends string> = Members<Form>['S'][Key & keyof Members<Form>['S']] extends { readonly target: infer Target } ? EntityOf<Target> : string;

/* ----------------------------------------------------------------- grids */
/** Lightweight selected-row evidence. It is never a retrieved record: fetch the complete row with `xrm.client.entity(...).get(...)`. */
export type GridRow<Target extends string = string> = Target extends string
  ? {
    /** The row's table; when the grid is typed, every selected row is checked against its target (a mismatch is `HOST_RESULT_INVALID`). */
    readonly entity: Target;
    /** The row's id, normalized from the host's brace-delimited value. A nil or malformed id is `HOST_RESULT_INVALID`. */
    readonly id: Guid<Target>;
    /** The same table and id as an `EntityRef`. */
    readonly ref: EntityRef<Target>;
    /** The primary column value from `gridEntity.getPrimaryAttributeValue()` (a documented String on read-only grids), read on demand. A non-string host value is `HOST_RESULT_INVALID`; a missing method is `HOST_CAPABILITY_UNAVAILABLE`. */
    primaryAttributeValue(): string;
    /** The logical names of the row's columns from `gridEntity.columns.get()` and each column's `getName()`, read on demand. Cell values are never read. */
    columnNames(): readonly string[];
  }
  : never;
/** `Target` is the descriptor entity when one was supplied; the default `string` is explicitly dynamic host evidence. */
export interface GridHandle<Target extends string = string> {
  /**
   * The rows currently selected, read from `grid.getSelectedRows()` and each row's `data.entity.getEntityReference()` (the documented `GridRow.data` and `GridRowData.entity` properties).
   * @returns A frozen snapshot of lightweight evidence, never complete records.
   * @throws `HOST_CAPABILITY_UNAVAILABLE` when the control has no grid yet (a subgrid that has not loaded); retry on the grid's load event. `HOST_RESULT_INVALID` when a row has no valid reference or does not match the typed target.
   */
  selectedRows(): readonly GridRow<Target>[];
  /** The number of selected rows (the length of `grid.getSelectedRows()`); same errors as {@link GridHandle.selectedRows}, without reading each row's reference. */
  selectedCount(): number;
  /** Total record count read live from `grid.getTotalRecordCount()` on every access. A host answer that is not a non-negative safe integer is `HOST_RESULT_INVALID`; `HOST_CAPABILITY_UNAVAILABLE` while the grid is not ready. */
  readonly rowCount: number;
  /** Asks the host to reload the grid with `control.refresh()`. It returns immediately with no completion signal; use {@link GridHandle.onLoad} to learn when rows are loaded. */
  refresh(): void;
  /**
   * Registers the handler with `control.addOnLoad`, which fires when the grid has loaded rows.
   * @param handler - Receives the native event context; a non-function is `XRM_ARGUMENT_INVALID`.
   * @returns A disposer that removes the exact function with `removeOnLoad`; it runs once.
   */
  onLoad(handler: EventHandler): Disposer;
  /**
   * Every loaded row, read from `grid.getRows()`; the same evidence and errors as {@link GridHandle.selectedRows}.
   */
  rows(): readonly GridRow<Target>[];
  /** The table the grid displays, from `control.getEntityName()`. */
  entityName(): string;
  /** The FetchXML of the current data (filtered and sorted), from `control.getFetchXml()`. */
  fetchXml(): string;
  /** The grid's URL from `control.getUrl()`. The URL is not logged by the SDK. */
  url(): string;
  /** The subgrid's relationship from `control.getRelationship()`, or `null` when the host has none (a standalone grid). */
  relationship(): GridRelationship | null;
  /** Reloads the grid ribbon with `control.refreshRibbon()`. */
  refreshRibbon(): void;
  /**
   * The grid type from `control.getGridType()`: `'home-page'` for the home-page grid, `'subgrid'` for a subgrid.
   * @throws `HOST_RESULT_INVALID` for any host value other than the documented 1 or 2 (never guessed).
   */
  gridType(): GridType;
  /**
   * Displays the related grid with `control.openRelatedGrid()`. The host does nothing when the grid is not filtered by a relationship; no result is returned.
   */
  openRelatedGrid(): void;
  /** The view selector from `control.getViewSelector()`; `HOST_CAPABILITY_UNAVAILABLE` when the grid is not configured to show views. */
  viewSelector(): GridViewSelector;
  /** The control's name from `control.getName()`. A non-string or empty host value is `HOST_RESULT_INVALID`. */
  name(): string;
  /** The control type from `control.getControlType()`, for example `subgrid`. A non-string or empty host value is `HOST_RESULT_INVALID`. */
  controlType(): string;
  /** Whether the control is disabled, from `control.getDisabled()`. A non-boolean host value is `HOST_RESULT_INVALID`. */
  disabled(): boolean;
  /** `control.setDisabled()`; a non-boolean is `XRM_ARGUMENT_INVALID`. */
  setDisabled(disabled: boolean): void;
  /** Whether the control is visible, from `control.getVisible()`. A non-boolean host value is `HOST_RESULT_INVALID`. */
  getVisible(): boolean;
  /** `control.setVisible()`; a non-boolean is `XRM_ARGUMENT_INVALID`. */
  setVisible(visible: boolean): void;
  /** Moves focus to the grid with `control.setFocus()`. */
  setFocus(): void;
  /**
   * The name of the section that contains the control: `control.getParent()` returns the section object, and its `getName()` string is returned.
   * No host object leaves the SDK. A missing section is `HOST_CAPABILITY_UNAVAILABLE`; a non-string or empty name is `HOST_RESULT_INVALID`.
   */
  parentSectionName(): string;
}
/** The relationship a subgrid is filtered by. */
export interface GridRelationship {
  /** The lookup attribute the subgrid filters on, from `relationship.attributeName`. */
  readonly attributeName: string;
  /** The navigation property name of the relationship, from `relationship.navigationPropertyName`. */
  readonly navigationPropertyName: string;
}
/** The grid's view selector. `setCurrent` takes a view reference that must be a GUID. */
export interface GridViewSelector {
  /** The view currently shown, from `viewSelector.getCurrentView()`; a host value that is not a valid reference is `HOST_RESULT_INVALID`. */
  current(): EntityRef<string>;
  /** Whether the view selector is visible, from `viewSelector.isVisible()`. */
  isVisible(): boolean;
  /** Switches the grid to the view with `viewSelector.setCurrentView`; a non-GUID id or a non-text entity is `XRM_ARGUMENT_INVALID`. */
  setCurrent(view: EntityRef<string>): void;
}

/* ------------------------------------------------------------------ form */
/** Options for `form.save`. */
export interface SaveOptions {
  /** The host save mode (a value of `XrmEnum.SaveMode`; 1 is the plain Save). Passed as `saveMode` to `formContext.data.save`; a non-integer is `XRM_ARGUMENT_INVALID`. */
  readonly saveMode: XrmEnum.SaveMode;
  /**
   * Passed to the host as `useSchedulingEngine` in the save options object, independently of `saveMode`. Microsoft documents it only for appointment,
   * recurring appointment and service activity records and states it is not supported in Unified Interface; the SDK forwards it and cannot tell whether
   * a particular host honored it.
   */
  readonly useSchedulingEngine?: boolean;
  /** Aborting stops the wait with `REQUEST_ABORTED` and outcome `unknown`; it does not cancel a save the host has already started. An already-aborted signal never reaches the host. */
  readonly signal?: AbortSignal
}
/** Options for `form.refresh`. */
export interface RefreshOptions {
  /** `true` saves the form before refreshing, as the `save` argument of `formContext.data.refresh`. Defaults to `false`. */
  readonly save?: boolean;
  /** Aborting stops the wait with `REQUEST_ABORTED` and outcome `unknown`; it does not cancel a refresh the host has already started. */
  readonly signal?: AbortSignal
}
/**
 * The typed view of one host form for the duration of one event. Membership comes from the descriptor, presence from the host: a required member the host lacks fails with a `FORM_*_MISSING` error, and the `try*` variants return `undefined` for it. Nothing is cached.
 * @example
 * ```ts
 * const form = xrm.form(executionContext, AccountMainForm);
 * form.field('name').setValue('Example Account');
 * ```
 */
export interface FormHandle<Form extends AnyFormDescriptor = AnyFormDescriptor> {
  /**
   * The typed handle on one attribute or party list, from `formContext.getAttribute(name)`.
   * @param name - A field of the descriptor; a JavaScript caller passing another name gets `FORM_MEMBER_UNKNOWN`.
   * @throws `FORM_ATTRIBUTE_MISSING` when the host form lacks the attribute, `FORM_ATTRIBUTE_MISMATCH` when its host type contradicts the descriptor.
   */
  field<Key extends FieldKey<Form>>(name: Key): FieldHandleOf<Form, Key>;
  /**
   * Like {@link FormHandle.field}, but returns `undefined` when the host form has no such attribute. Descriptor drift (`FORM_ATTRIBUTE_MISMATCH`) still throws.
   * @param name - A field of the descriptor.
   */
  tryField<Key extends FieldKey<Form>>(name: Key): FieldHandleOf<Form, Key> | undefined;
  /**
   * The presentation handle on one control, from `formContext.getControl(name)`.
   * @param name - A control of the descriptor; a JavaScript caller passing another name gets `FORM_MEMBER_UNKNOWN`.
   * @throws `FORM_CONTROL_MISSING` when the host form lacks the control.
   */
  control<Key extends ControlKey<Form>>(name: Key): ControlHandleOf<Form, Key>;
  /**
   * Like {@link FormHandle.control}, but returns `undefined` when the host form has no such control.
   * @param name - A control of the descriptor.
   */
  tryControl<Key extends ControlKey<Form>>(name: Key): ControlHandleOf<Form, Key> | undefined;
  /**
   * The handle on one tab, from `formContext.ui.tabs.get(name)`.
   * @param name - A tab of the descriptor; a JavaScript caller passing another name gets `FORM_MEMBER_UNKNOWN`.
   * @throws `FORM_TAB_MISSING` when the host form lacks the tab.
   */
  tab<Key extends TabKey<Form>>(name: Key): TabHandleOf<Form, Key>;
  /**
   * Like {@link FormHandle.tab}, but returns `undefined` when the host form has no such tab.
   * @param name - A tab of the descriptor.
   */
  tryTab<Key extends TabKey<Form>>(name: Key): TabHandleOf<Form, Key> | undefined;
  /**
   * The handle on one quick view, from `formContext.ui.quickForms.get(name)`. The quick view may exist before its data has loaded; check `isLoaded()` before reading fields.
   * @param name - A quick view of the descriptor; a JavaScript caller passing another name gets `FORM_MEMBER_UNKNOWN`.
   * @throws `FORM_QUICKVIEW_MISSING` when the host form lacks the quick view.
   */
  quickView<Key extends QuickViewKey<Form>>(name: Key): QuickViewHandleOf<Form, Key>;
  /**
   * Like {@link FormHandle.quickView}, but returns `undefined` when the host form has no such quick view.
   * @param name - A quick view of the descriptor.
   */
  tryQuickView<Key extends QuickViewKey<Form>>(name: Key): QuickViewHandleOf<Form, Key> | undefined;
  /**
   * The grid handle on one subgrid control, from `formContext.getControl(name)`. The handle is typed to the descriptor's target table when it names one. The control's grid may not be ready right after the form loads; use its `onLoad` for work that needs rows.
   * @param name - A subgrid of the descriptor; a JavaScript caller passing another name gets `FORM_MEMBER_UNKNOWN`.
   * @throws `FORM_SUBGRID_MISSING` when the host form lacks the control or the control is not a grid control.
   */
  subgrid<Key extends SubgridKey<Form>>(name: Key): GridHandle<SubgridTarget<Form, Key>>;
  /**
   * Like {@link FormHandle.subgrid}, but returns `undefined` when the host form has no such subgrid control.
   * @param name - A subgrid of the descriptor.
   */
  trySubgrid<Key extends SubgridKey<Form>>(name: Key): GridHandle<SubgridTarget<Form, Key>> | undefined;
  /** Whether the form has unsaved changes (`formContext.data.getIsDirty()`); `true` only when the host answers `true`. */
  isDirty(): boolean;
  /** Whether all form data is valid (`formContext.data.isValid()`). The host shows control-level error notifications for empty required columns. A non-boolean host answer is `HOST_RESULT_INVALID`. */
  isValid(): boolean;
  /** The open record through `formContext.data.entity`: reads only, the record is saved with `form.save`. A missing host member is `HOST_CAPABILITY_UNAVAILABLE`. */
  readonly entity: FormRecordEntity;
  /** Sets the form entity name with `formContext.ui.setFormEntityName()`. A non-text or over-long name is `XRM_ARGUMENT_INVALID`. */
  setFormEntityName(name: string): void;
  /**
   * The form navigation item named `name`, from `formContext.ui.navigation.items.get(name)`.
   * @throws `FORM_CONTROL_MISSING` when the host form has no such navigation item; use {@link FormHandle.tryNavigationItem} to get `undefined` instead.
   */
  navigationItem(name: string): NavigationItemHandle;
  /** Like {@link FormHandle.navigationItem}, but returns `undefined` when the host form has no such navigation item. */
  tryNavigationItem(name: string): NavigationItemHandle | undefined;
  /** The form selector (`formContext.ui.formSelector`): the current form item and the items the host lists by name. */
  readonly formSelector: FormSelectorHandle;
  /** The form type from `formContext.ui.getFormType()`; a host answer that is not an integer is `HOST_RESULT_INVALID`. */
  getFormType(): FormType;
  /** The browser viewport height in pixels (`formContext.ui.getViewPortHeight()`); a host answer that is not a non-negative finite number is `HOST_RESULT_INVALID`. */
  getViewPortHeight(): number;
  /** The browser viewport width in pixels (`formContext.ui.getViewPortWidth()`); a host answer that is not a non-negative finite number is `HOST_RESULT_INVALID`. */
  getViewPortWidth(): number;
  /** The Business Process Flow of this form. */
  readonly process: ProcessModule;
  /**
   * Saves the form with `formContext.data.save`. Resolves when the host operation completes; a host failure rejects.
   * @param options - Save mode, scheduling flag and an `AbortSignal`; an unknown key, a non-integer `saveMode` or a malformed `signal` is `XRM_ARGUMENT_INVALID` and the host is not called. The host receives `saveMode` and `useSchedulingEngine` independently, and no options object when neither was given.
   * @throws `HOST_OPERATION_FAILED` (outcome `unknown`) when the host save rejects after invocation; `REQUEST_ABORTED` (outcome `unknown`) when the signal aborts the wait.
   */
  save(options?: SaveOptions): Promise<void>;
  /**
   * Reloads the form data with `formContext.data.refresh`. Resolves when the host operation completes; a host failure rejects.
   * @param options - Whether to save first and an `AbortSignal`; an unknown key is `XRM_ARGUMENT_INVALID`.
   * @throws `HOST_OPERATION_FAILED` (outcome `unknown`) when the host rejects after invocation; `REQUEST_ABORTED` (outcome `unknown`) when the signal aborts the wait.
   */
  refresh(options?: RefreshOptions): Promise<void>;
  /** Closes the form with `formContext.ui.close()`; a synchronous host call with no result. */
  close(): void;
  /** The form ribbon. */
  readonly ribbon: {
    /**
     * Refreshes the ribbon with `formContext.ui.refreshRibbon`.
     * @param refreshAll - Passed to the host; a non-boolean is `XRM_ARGUMENT_INVALID`.
     */
    refresh(refreshAll?: boolean): void
  };
  /** Form-level notifications (`ui.setFormNotification`), separate from field, control and app notifications. */
  readonly notifications: FormNotifications;
  /**
   * Registers the handler with `formContext.ui.addOnLoad`, the form OnLoad event (fires when the form loads). See Microsoft's [Form OnLoad event](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/events/form-onload).
   * @param handler - Receives the native event context; a non-function is `XRM_ARGUMENT_INVALID`.
   * @returns A disposer that removes the exact function with `removeOnLoad`; it runs once.
   */
  onLoad(handler: DataLoadHandler): Disposer;
  /**
   * Registers the handler with `formContext.data.addOnLoad`, the form data OnLoad event (fires when form data loads and on refresh). See Microsoft's [Form data OnLoad event](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/formcontext-data/addonload).
   * @param handler - Receives the native event context; a non-function is `XRM_ARGUMENT_INVALID`.
   * @returns A disposer that removes the exact function with `removeOnLoad`; it runs once.
   */
  onDataLoad(handler: DataLoadHandler): Disposer;
  /**
   * Registers the handler with `formContext.data.entity.addOnSave`. Use `xrm.execution(context)` inside it for `preventDefault` and the save mode.
   * @param handler - Receives the native save event context; a non-function is `XRM_ARGUMENT_INVALID`.
   * @returns A disposer that removes the exact function with `removeOnSave`; it runs once.
   */
  onSave(handler: SaveHandler): Disposer;
  /**
   * Registers the handler with `formContext.data.entity.addOnPostSave`. Read the outcome inside it with `xrm.execution(context).postSaveResult()`.
   * @param handler - Receives the native post-save context; a non-function is `XRM_ARGUMENT_INVALID`.
   * @returns A disposer that removes the exact function with `removeOnPostSave`; it runs once.
   */
  onPostSave(handler: PostSaveHandler): Disposer;
  /** The actual native FormContext. */
  readonly native: Xrm.FormContext;
}

/* ------------------------------------------------------------- execution */
/** A host value the SDK does not recognize: kept as the raw value, never guessed into a known member. */
export interface UnrecognizedValue<Raw> {
  /** Discriminant: always `'unrecognized'`. */
  readonly kind: 'unrecognized';
  /** The raw host value, unchanged. */
  readonly value: Raw;
}
/** The form type from `ui.getFormType()`: undefined (0), create (1), update (2), readOnly (3), disabled (4), bulkEdit (6). Quick Create forms report 1 (create). Any other number, including 5, is `UnrecognizedValue<number>`. */
export type FormType = 'undefined' | 'create' | 'update' | 'readOnly' | 'disabled' | 'bulkEdit' | UnrecognizedValue<number>;

/** Display state of a process flow control. */
export type ProcessDisplayState = 'collapsed' | 'expanded';
/** Status of a process or process instance. */
export type ProcessStatus = 'active' | 'aborted' | 'finished';
/** Status of a stage. */
export type StageStatus = 'active' | 'inactive';
/** A stage snapshot, copied when read. */
export interface ProcessStage {
  /** GUID of the stage, as a string. */
  readonly id: string;
  /** Display name of the stage. */
  readonly name: string;
  /** Logical name of the table the stage belongs to. */
  readonly entityName: string;
  /** Status of the stage: `active` or `inactive`. */
  readonly status: StageStatus;
  /** Numeric value of the stage category, as the host reports it. */
  readonly category: number;
}
/** A process snapshot with its stages, in host order. */
export interface ProcessSummary {
  /** GUID of the process, as a string. */
  readonly id: string;
  /** Display name of the process. */
  readonly name: string;
  /** Status of the process: `active`, `aborted` or `finished`. */
  readonly status: ProcessStatus;
  /** The stages of the process, in host order. */
  readonly stages: readonly ProcessStage[];
}
/** The active process instance. */
export interface ProcessInstanceSummary {
  /** GUID of the process instance, as a string. */
  readonly id: string;
  /** Display name of the process instance. */
  readonly name: string;
  /** Status of the process instance: `active`, `aborted` or `finished`. */
  readonly status: ProcessStatus;
}
/** A process or instance reference from `getEnabledProcesses` or `getProcessInstances`. */
export interface ProcessReference {
  /** GUID of the process or instance, as a string. */
  readonly id: string;
  /** Display name of the process or instance. */
  readonly name: string;
}
/** Outcome of a move or selection: `beginning` and `end` are path limits; `dirtyForm`, `stageGate` and `preventDefault` are host refusals. */
export type ProcessOutcome = 'success' | 'beginning' | 'end' | 'crossEntity' | 'dirtyForm' | 'stageGate' | 'preventDefault' | 'invalid' | 'unreachable';
/** A process outcome, or the raw host string when the SDK does not recognize it. */
export type ProcessResult = ProcessOutcome | UnrecognizedValue<string>;
/** Handler of a process status change event; it receives the host event context. */
export type ProcessStatusHandler = Xrm.Events.ProcessStatusChangeHandler;
/** Handler of a stage change event; it receives the host event context. */
export type StageChangeHandler = Xrm.Events.StageChangeEventHandler;
/** Handler of the form's post-save event; read the save outcome with `xrm.execution(context).postSaveResult()`. */
export type PostSaveHandler = Xrm.Events.PostSaveEventHandler;
/** The save outcome, read from the post-save event arguments. */
export interface PostSaveResult {
  /** Whether the save succeeded, read from `getIsSaveSuccess()` on the post-save arguments. */
  readonly isSuccess: boolean;
  /** The saved record, or `undefined` when the host reports none. */
  readonly entityReference: { readonly id: string; readonly entityType: string; readonly name?: string } | undefined;
  /** The host error object of a failed save, or `undefined`. */
  readonly errorInfo: object | undefined;
}
/**
 * Business Process Flow of one form: `data.process` for the active process, path and instance, `ui.process` for display state and visibility.
 * Snapshots are copied at read time. Asynchronous methods resolve when the host callback arrives; a callback value the SDK cannot read rejects with `HOST_RESULT_INVALID`.
 */
export interface ProcessModule {
  /** The active process, or `undefined` when the host reports none. */
  activeProcess(): ProcessSummary | undefined;
  /** The active stage, or `undefined`. */
  activeStage(): ProcessStage | undefined;
  /** The selected stage, or `undefined`. */
  selectedStage(): ProcessStage | undefined;
  /** The stages of the active path, in order. */
  activePath(): readonly ProcessStage[];
  /** The steps of the active stage from `stage.getSteps()`, or `undefined` when there is no active stage. */
  activeStageSteps(): readonly ProcessStep[] | undefined;
  /**
   * Sets the documented `allowCreateNew` function on the object returned by `stage.getNavigationBehavior()` for the active stage, so the host calls
   * the handler to decide whether the Create button is available in a cross-table business process flow navigation.
   * Source: https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/formcontext-data-process/stage/getnavigationbehavior
   * ("This method is available only for Unified Interface."; `allowCreateNew` "will return undefined for business process flow records that do not implement cross-table navigation.")
   * A non-function is `XRM_ARGUMENT_INVALID`; no active stage is `HOST_CAPABILITY_UNAVAILABLE`.
   */
  setActiveStageAllowCreateNew(handler: () => boolean): void;
  /** The active process instance, or `undefined`. */
  instance(): ProcessInstanceSummary | undefined;
  /** The display state of the process flow control, read from `ui.process.getDisplayState()`. */
  displayState(): ProcessDisplayState;
  /** `ui.process.setDisplayState()`; any value other than `collapsed` or `expanded` is `XRM_ARGUMENT_INVALID`. */
  setDisplayState(state: ProcessDisplayState): void;
  /** `data.process.Process.isRendered()` on the active process: `false` when there is no active process. */
  isRendered(): boolean;
  /** Whether the process flow control is visible, read from `ui.process.getVisible()`. */
  isVisible(): boolean;
  /** `ui.process.setVisible()`; a non-boolean is `XRM_ARGUMENT_INVALID`. */
  setVisible(visible: boolean): void;
  /**
   * `ui.process.reflow(updateUI?, parentStage?, nextStage?)`: arguments are passed only as far as the last one given. A non-boolean `updateUI` or non-string stage is `XRM_ARGUMENT_INVALID`.
   */
  reflow(updateUI?: boolean, parentStage?: string, nextStage?: string): void;
  /** `moveNext`; resolves with the host outcome. */
  moveNext(options?: HostExecutionOptions): Promise<ProcessResult>;
  /** `movePrevious`; resolves with the host outcome. */
  movePrevious(options?: HostExecutionOptions): Promise<ProcessResult>;
  /** `setActiveStage`; resolves with the host outcome. */
  setActiveStage(stageId: string, options?: HostExecutionOptions): Promise<ProcessResult>;
  /** `setActiveProcess`; resolves with the host outcome. */
  setActiveProcess(processId: string, options?: HostExecutionOptions): Promise<ProcessResult>;
  /** `setActiveProcessInstance`; resolves with the host outcome. */
  setActiveProcessInstance(instanceId: string, options?: HostExecutionOptions): Promise<ProcessResult>;
  /** `setStatus` on the active instance; resolves with the status now set, or `'invalid'` when the host refuses the change. */
  setStatus(status: ProcessStatus, options?: HostExecutionOptions): Promise<ProcessStatusResult>;
  /** Lists the business processes enabled for the form's table, through the host callback. Resolves with the references in host order. */
  getEnabledProcesses(options?: HostExecutionOptions): Promise<readonly ProcessReference[]>;
  /** Lists the process instances of the current record, through the host callback. Accepts one documented record or an index-keyed collection of them ("0", "1", ...); resolves with the instance records in host order (`CreatedOnDate` is read as a Date). The exact multi-instance shape is to be confirmed by Live E2E. */
  getProcessInstances(options?: HostExecutionOptions): Promise<readonly ProcessInstanceRecord[]>;
  /** Registers with `data.process.addOnPreProcessStatusChange`; the disposer removes that handler once. */
  onPreProcessStatusChange(handler: ProcessStatusHandler): Disposer;
  /** Registers with `data.process.addOnProcessStatusChange`; the disposer removes that handler once. */
  onProcessStatusChange(handler: ProcessStatusHandler): Disposer;
  /** Registers with `data.process.addOnPreStageChange`; the disposer removes that handler once. */
  onPreStageChange(handler: StageChangeHandler): Disposer;
  /** Registers with `data.process.addOnStageChange`; the disposer removes that handler once. */
  onStageChange(handler: StageChangeHandler): Disposer;
  /** Registers with `data.process.addOnStageSelected`; the disposer removes that handler once. */
  onStageSelected(handler: EventHandler): Disposer;
}

/** Event-scoped: valid only inside the host event that supplied the context. Do not retain it. */
export interface ExecutionHandle<Context extends Xrm.Events.EventContext = Xrm.Events.EventContext> {
  /** The native form context of the event (`context.getFormContext()`), the same object `xrm.form` accepts. */
  getFormContext(): Xrm.FormContext;
  /** The native event source, as returned by `context.getEventSource()`. */
  getEventSource(): ReturnType<Xrm.Events.EventContext['getEventSource']>;
  /**
   * The arguments of this event kind (`unknown` for a context whose declaration has none). Read fresh on every call.
   * @throws `HOST_CAPABILITY_UNAVAILABLE` when the host event carries no arguments object.
   */
  getEventArgs(): Context extends { getEventArgs(): infer Args } ? Args : unknown;
  /** The host save mode; `undefined` outside a save event (never fabricated). A host save mode that is not an integer is `HOST_RESULT_INVALID`. */
  readonly saveMode: XrmEnum.SaveMode | undefined;
  /** Cancels the save through the event arguments' `preventDefault()`. Call it synchronously, before any `await`. `HOST_CAPABILITY_UNAVAILABLE` outside a save event. */
  preventDefault(): void;
  /** Makes a failure in an asynchronous save handler stop the save (`preventDefaultOnError()`). `HOST_CAPABILITY_UNAVAILABLE` where the event has no asynchronous save arguments. */
  preventDefaultOnError(): void;
  /** Disables the host's timeout for an asynchronous save handler (`disableAsyncTimeout()`). Call it before the first `await`. `HOST_CAPABILITY_UNAVAILABLE` where the event has no asynchronous save arguments. */
  disableAsyncTimeout(): void;
  /** Whether a save handler already cancelled the save (`isDefaultPrevented()`). `HOST_CAPABILITY_UNAVAILABLE` outside a save event. */
  isDefaultPrevented(): boolean;
  /** The save outcome of a post-save event. `HOST_CAPABILITY_UNAVAILABLE` outside a post-save event. */
  postSaveResult(): PostSaveResult;
  /** The form data load kind of an OnDataLoad event (`getDataLoadState()`): 1 InitialLoad, 2 Save, 3 Refresh. Any other host value is `HOST_RESULT_INVALID`; `HOST_CAPABILITY_UNAVAILABLE` outside that event. */
  dataLoadState(): 1 | 2 | 3;
  /** The stage of a stage-change event (`getStage()`), copied when read. `HOST_CAPABILITY_UNAVAILABLE` outside a stage event; a missing stage is `HOST_RESULT_INVALID`. */
  stage(): ProcessStage;
  /** The direction of a stage change (`getDirection()`): `next` or `previous`. The host's `Next` and `Previous` are accepted and returned lowercase. Other values are `HOST_RESULT_INVALID`. */
  stageDirection(): 'next' | 'previous';
  /** The status of a process-status-change event (`getStatus()`): `active`, `aborted` or `finished`. The host's capitalised values are accepted and returned lowercase. Other values are `HOST_RESULT_INVALID`. */
  processStatus(): ProcessStatus;
  /** The depth of the execution context (`executionContext.getDepth()`), a non-negative safe integer; any other host answer is `HOST_RESULT_INVALID`. */
  getDepth(): number;
  /** The shared variable under `key` (`executionContext.getSharedVariable()`). A key that is not text of 1 to 256 characters is `XRM_ARGUMENT_INVALID`. */
  getSharedVariable(key: string): unknown;
  /** Sets a shared variable (`executionContext.setSharedVariable()`). A key that is not text of 1 to 256 characters is `XRM_ARGUMENT_INVALID`. */
  setSharedVariable(key: string, value: unknown): void;
}

/* ------------------------------------------------------------ navigation */
/** Window size for `openUrl` and `openWebResource`. */
export interface DialogSize {
  /** Window height passed to the host; a non-negative finite number, otherwise `XRM_ARGUMENT_INVALID`. */
  readonly height?: number;
  /** Window width passed to the host; a non-negative finite number, otherwise `XRM_ARGUMENT_INVALID`. */
  readonly width?: number
}
/** Options for `navigation.openForm`; each is translated to the matching native `openForm` option. Unknown keys are `XRM_ARGUMENT_INVALID`. */
export interface OpenFormOptions<Entity extends string = string, Registered extends string = string> {
  /** Id of the record to open, correlated with the entity's table; omit to open a new record. Combining it with `useQuickCreateForm` is `XRM_ARGUMENT_INVALID`. */
  readonly id?: Guid<Entity>;
  /** Id of the form to open. It must be a GUID, otherwise `XRM_ARGUMENT_INVALID`. */
  readonly formId?: string;
  /** Record to create the new record from, sent to the host as a lookup value (`createFromEntity`). */
  readonly createFromEntity?: EntityRef<Registered>;
  /** `true` opens the quick create form instead of the main form. */
  readonly useQuickCreateForm?: boolean;
  /** `true` opens the form in a new window. */
  readonly openInNewWindow?: boolean;
  /** Window position code, `1` or `2` as the host defines it; any other number is `XRM_ARGUMENT_INVALID`. */
  readonly windowPosition?: 1 | 2;
  /** Window height passed to the host; a non-negative finite number. */
  readonly height?: number;
  /** Window width passed to the host; a non-negative finite number. */
  readonly width?: number;
  /** Navigation bar display passed to the host: `'on'`, `'off'` or `'entity'`. */
  readonly navBar?: 'on' | 'off' | 'entity';
  /** Whether the host shows the command bar. */
  readonly cmdbar?: boolean;
  /** Id of the business process to display on the form; a GUID, otherwise `XRM_ARGUMENT_INVALID`. */
  readonly processId?: string;
  /** Id of the business process instance to display on the form; a GUID. */
  readonly processInstanceId?: string;
  /** Id of the process stage to select; a GUID. */
  readonly selectedStageId?: string;
  /** Native form parameters (the second `openForm` argument): a flat map of at most 100 strings, numbers, booleans or `null`; prototype keys are refused. */
  readonly parameters?: Readonly<Record<string, string | number | boolean | null>>;
}
/** What `navigation.openForm` resolves with. */
export interface OpenFormResult {
  /** References of the records the host saved while the form was open. Empty when the host reported none; a malformed entry is `HOST_RESULT_INVALID`. */
  readonly savedEntityReference: readonly EntityRef<string>[]
}
/** Navigation target: a table's record form. */
export interface EntityRecordPage<Entity = AnyEntityDescriptorShape> {
  /** Discriminant that selects the record form shape: `'entityrecord'`. */
  readonly pageType: 'entityrecord';
  /** The table descriptor, which must belong to this context's schema (`FORM_SCHEMA_MISMATCH` otherwise). */
  readonly entity: Entity;
  /** Id of the record to open, correlated with the table; omit to open a new record. */
  readonly id?: Guid<EntityOf<Entity>>;
  /** Id of the form to open; a GUID, otherwise `XRM_ARGUMENT_INVALID`. */
  readonly formId?: string;
  /** Name of the tab to focus. */
  readonly tabName?: string;
  /** Native page `data`: a flat map of at most 100 strings, numbers, booleans or `null`. */
  readonly data?: Readonly<Record<string, string | number | boolean | null>>;
}
/** Navigation target: a table's list (view). */
export interface EntityListPage<Entity = AnyEntityDescriptorShape> {
  /** Discriminant that selects the table list shape: `'entitylist'`. */
  readonly pageType: 'entitylist';
  /** The table descriptor, which must belong to this context's schema (`FORM_SCHEMA_MISMATCH` otherwise). */
  readonly entity: Entity;
  /** Id of the view to show; a GUID, otherwise `XRM_ARGUMENT_INVALID`. */
  readonly viewId?: string;
  /** Whether `viewId` is a system view (`'savedquery'`) or a personal view (`'userquery'`). */
  readonly viewType?: 'savedquery' | 'userquery'
}
/** Navigation target: an HTML web resource. */
export interface WebResourcePage {
  /** Discriminant that selects the web resource shape: `'webresource'`. */
  readonly pageType: 'webresource';
  /** Name of the web resource, up to 256 characters. */
  readonly name: string;
  /** Data string passed to the web resource, up to 8,192 characters. */
  readonly data?: string
}
/** Navigation target: a custom page. */
export interface CustomPage {
  /** Discriminant that selects the custom page shape: `'custom'`. */
  readonly pageType: 'custom';
  /** Logical name of the custom page, up to 256 characters. */
  readonly name: string;
  /** Logical name of the table the page is bound to, if any. */
  readonly entityName?: string;
  /** Id of the record the page is bound to; a GUID, otherwise `XRM_ARGUMENT_INVALID`. */
  readonly recordId?: string
}
/** One of the four discriminated pages `navigateTo` and a side pane's `navigate` accept. A property that belongs to another page type is rejected (`XRM_ARGUMENT_INVALID` for a JavaScript caller). */
export type NavigationPage<Entity = AnyEntityDescriptorShape> = EntityRecordPage<Entity> | EntityListPage<Entity> | WebResourcePage | CustomPage;
/** Options for `navigation.navigateTo`; validated and translated to the native navigation options. */
export interface NavigationOptions {
  /** 1 = inline, 2 = dialog. */
  readonly target: 1 | 2;
  /** Dialog position code, `1` or `2` as the host defines it; any other number is `XRM_ARGUMENT_INVALID`. */
  readonly position?: 1 | 2;
  /** Dialog width: a positive number, or a size with unit `'%'` or `'px'`. */
  readonly width?: number | { readonly value: number; readonly unit: '%' | 'px' };
  /** Dialog height: a positive number, or a size with unit `'%'` or `'px'`. */
  readonly height?: number | { readonly value: number; readonly unit: '%' | 'px' };
  /** Dialog title, up to 512 characters. */
  readonly title?: string;
}
/** File content for `navigation.openFile`. */
export interface OpenFileInput {
  /** Name shown to the user, up to 256 characters. */
  readonly fileName: string;
  /** The file bytes as base64 text. It must be non-empty, valid base64 and at most 48 Mi characters, otherwise `XRM_ARGUMENT_INVALID`. */
  readonly fileContent: string;
  /** MIME type of the content, such as `text/csv`. */
  readonly mimeType: string;
  /** In KB, as the host defines it; derived from the content when absent. */
  readonly fileSize?: number
}
/** Host navigation and dialogs, wrapping `Xrm.Navigation`. Nothing here performs a Dataverse request, and no call takes an `AbortSignal` because the host cannot cancel a dialog or navigation in flight. */
export interface NavigationModule<Schema = unknown> {
  /**
   * Opens a record form with `Xrm.Navigation.openForm`.
   * @param entity - A table descriptor from this context's schema, otherwise `FORM_SCHEMA_MISMATCH`.
   * @param options - See {@link OpenFormOptions}; invalid input is `XRM_ARGUMENT_INVALID` and never reaches the host.
   * @returns Resolves with the references the host saved, an empty array when nothing was saved. Rejects with `HOST_OPERATION_FAILED` when the host fails and `HOST_RESULT_INVALID` for a malformed result.
   * @example
   * ```ts
   * const opened = await xrm.navigation.openForm(Contact, { id: contactId });
   * opened.savedEntityReference; // EntityRef[], empty when nothing was saved
   * ```
   */
  openForm<Entity extends EntityDescriptorIn<Schema>>(entity: Entity, options?: OpenFormOptions<EntityOf<Entity>, EntityNameOf<Schema>>): Promise<OpenFormResult>;
  /**
   * Host navigation: the resolved value is the host's own (inline and dialog navigation differ).
   * @param page - One of the four page shapes, translated to the native page input.
   * @param options - Inline or dialog target and sizing; omit for the host default.
   * @returns Resolves with whatever `Xrm.Navigation.navigateTo` resolves with; rejects with `HOST_OPERATION_FAILED` when the host rejects.
   */
  navigateTo<Entity extends EntityDescriptorIn<Schema>>(page: NavigationPage<Entity>, options?: NavigationOptions): Promise<unknown>;
  /**
   * Opens a URL with `Xrm.Navigation.openUrl`, a synchronous host call with no result; the SDK makes no request.
   * @param url - Scheme `http`, `https`, `mailto` or `tel`, or an absolute path starting with a single `/`. Anything else (`javascript:`, `data:`, `file:`, `blob:`, protocol-relative) is `XRM_ARGUMENT_INVALID`.
   * @param options - Optional window size.
   */
  openUrl(url: string, options?: DialogSize): void;
  /**
   * Opens a web resource with `Xrm.Navigation.openWebResource`, a synchronous host call with no result.
   * @param name - Web resource name made of letters, digits and `_`, `.`, `/`, `-`; absolute names and names containing `..` are `XRM_ARGUMENT_INVALID`.
   * @param parameters - Converted into the single query string the host expects as its third argument.
   * @param options - Optional window size and `openInNewWindow`.
   */
  openWebResource(name: string, parameters?: Readonly<Record<string, string | number | boolean>>, options?: DialogSize & { readonly openInNewWindow?: boolean }): void;
  /**
   * Opens or saves a file with `Xrm.Navigation.openFile`, a synchronous host call with no result.
   * @param file - Name, base64 content and MIME type; invalid input is `XRM_ARGUMENT_INVALID`.
   * @param options - `openMode` `'open'` or `'save'`; omit for the host default.
   */
  openFile(file: OpenFileInput, options?: { readonly openMode?: 'open' | 'save' }): void;
  /**
   * Shows an alert dialog with `Xrm.Navigation.openAlertDialog`.
   * @param input - Text (required), optional title and confirm button label.
   * @returns Resolves when the user closes the dialog; rejects with `HOST_OPERATION_FAILED` when the host fails.
   */
  alert(input: { readonly text: string; readonly title?: string; readonly confirmLabel?: string }): Promise<void>;
  /**
   * Shows a confirm dialog with `Xrm.Navigation.openConfirmDialog`.
   * @param input - Text (required), optional title and button labels.
   * @returns Resolves with `{ confirmed }`; cancelling is an answer (`confirmed: false`), not a failure. A host result in any other shape is `HOST_RESULT_INVALID`.
   */
  confirm(input: { readonly text: string; readonly title?: string; readonly confirmLabel?: string; readonly cancelLabel?: string }): Promise<{ readonly confirmed: boolean }>;
  /**
   * Shows an error dialog with `Xrm.Navigation.openErrorDialog`.
   * @param input - Message (required), optional details and a numeric host error code.
   * @returns Resolves when the user closes the dialog; rejects with `HOST_OPERATION_FAILED` when the host fails.
   */
  error(input: { readonly message: string; readonly details?: string; readonly errorCode?: number }): Promise<void>;
}

/* --------------------------------------------------------------- loading */
/** Progress indicator lifecycle over `Xrm.Utility.showProgressIndicator` and `closeProgressIndicator`. */
export interface LoadingModule {
  /**
   * Shows the host progress indicator directly, without the coordination `run` provides.
   * @param message - Text shown with the indicator, 1 to 1,024 characters, otherwise `XRM_ARGUMENT_INVALID`.
   */
  show(message: string): void;
  /** Closes the host progress indicator directly, even if `run` calls are still active. */
  close(): void;
  /**
   * Shows, awaits the callback, closes in `finally` and propagates the original callback error. Concurrent calls on one host close only after the last.
   * @param message - Text shown by the first concurrent call.
   * @param work - The work to await; a non-function is `XRM_ARGUMENT_INVALID`.
   * @returns The value `work` resolves with. When `work` throws, that error wins over a failure to close.
   * @example
   * ```ts
   * await xrm.loading.run('Saving...', save);
   * ```
   */
  run<Result>(message: string, work: () => Result | PromiseLike<Result>): Promise<Result>;
}

/* ------------------------------------------------- user, org, environment */
/** One security role of the current user. */
export interface UserRole {
  /** The role's id. */
  readonly id: Guid<'role'>;
  /** The role's name; absent when the host did not report one. */
  readonly name?: string
}
/** The current user, read on each access from `getGlobalContext().userSettings`. A missing or malformed host value throws `HOST_RESULT_INVALID`; nothing is invented. */
export interface UserModule {
  /** The user's security role privilege names (`userSettings.securityRolePrivileges`). Non-string entries are `HOST_RESULT_INVALID`. */
  readonly securityRolePrivileges: readonly string[];
  /** The user's id (`userSettings.userId`), normalized to a typed `Guid`. */
  readonly id: Guid<'systemuser'>;
  /** The user's display name (`userSettings.userName`). */
  readonly name: string;
  /** The user's language id (`userSettings.languageId`), a non-negative integer. */
  readonly languageId: number;
  /** Whether the user's language is read right to left (`userSettings.isRTL`). */
  readonly isRTL: boolean;
  /** Whether guided help is enabled for the user (`userSettings.isGuidedHelpEnabled`). */
  readonly isGuidedHelpEnabled: boolean;
  /** Whether high contrast is enabled for the user (`userSettings.isHighContrastEnabled`). */
  readonly isHighContrastEnabled: boolean;
  /** The user's offset from UTC in minutes (`userSettings.getTimeZoneOffsetMinutes()`); a non-integer host answer is `HOST_RESULT_INVALID`. */
  getTimeZoneOffsetMinutes(): number;
  /** The date and time format strings (`userSettings.dateFormattingInfo`), a frozen map of text values. */
  readonly dateFormattingInfo: Readonly<Record<string, string>>;
  /** The id of the user's default dashboard (`userSettings.defaultDashboardId`). */
  readonly defaultDashboardId: Guid<'systemform'>;
  /** The user's transaction currency lookup (`userSettings.transactionCurrency`). */
  readonly transactionCurrency: CurrencyReference;
  /**
   * The user's security role privileges keyed by privilege id (`userSettings.getSecurityRolePrivilegesInfo()`). Asynchronous: the host
   * returns a Promise, which resolves with the frozen map or rejects. A malformed entry is `HOST_RESULT_INVALID`.
   */
  getSecurityRolePrivilegesInfo(options?: HostExecutionOptions): Promise<Readonly<Record<string, SecurityRolePrivilegeInfo>>>;
  /** Runtime evidence of the current user's roles. There is deliberately no hasRole(name): authorization policy is application-owned. */
  readonly roles: readonly UserRole[];
}
/** A currency lookup the host reports: the id is required, the name only when the host reports text. */
export interface CurrencyReference {
  /** The transaction currency id. */
  readonly id: Guid<'transactioncurrency'>;
  /** The currency's display name, when reported. */
  readonly name?: string;
}
/** One security role privilege the user holds, as `getSecurityRolePrivilegesInfo()` reports it. */
export interface SecurityRolePrivilegeInfo {
  /** The privilege id. */
  readonly id: Guid<'privilege'>;
  /** The business unit the privilege applies to. */
  readonly businessUnitId: Guid<'businessunit'>;
  /** The privilege's name. */
  readonly privilegeName: string;
  /** The access depth the host reports (a safe integer). */
  readonly depth: number;
}
/** Organization settings the host reported. Every member is optional: a setting the host did not report stays absent. */
export interface OrganizationSettings {
  /** The organization's id. */
  readonly organizationId?: Guid<'organization'>;
  /** The organization's unique name. */
  readonly uniqueName?: string;
  /**
   * The organization's LCID language id (`organizationSettings.languageId`). Microsoft documents this as a string; the SDK accepts a host number or a
   * decimal-integer string and returns a number. Any other value is `HOST_RESULT_INVALID`. The number is kept because the LCID is a safe integer.
   */
  readonly languageId?: number;
  /** Whether auto save is enabled for the organization. */
  readonly isAutoSaveEnabled?: boolean;
  /** The organization's default country or region code. */
  readonly defaultCountryCode?: string;
  /**
   * Id of the organization's base currency.
   * @deprecated Microsoft's Client API reference marks `organizationSettings.baseCurrencyId` as deprecated ("Use baseCurrency property instead"). Use `baseCurrency`.
   */
  readonly baseCurrencyId?: Guid<'transactioncurrency'>;
  /**
   * The organization's base currency lookup (`organizationSettings.baseCurrency`). Microsoft documents this member for the Unified Interface only.
   */
  readonly baseCurrency?: CurrencyReference;
  /**
   * The organization settings attributes (`organizationSettings.attributes`), keyed by column logical name. Values are kept as the host reports them and are
   * not decoded; a key that is not nonempty text is `HOST_RESULT_INVALID`.
   */
  readonly attributes?: Readonly<Record<string, unknown>>;
  /** The full-name format code (`organizationSettings.fullNameConventionCode`), 0 to 7 as Microsoft lists them. */
  readonly fullNameConventionCode?: number;
  /** Whether the organization is a trial environment. */
  readonly isTrialOrganization?: boolean;
  /** The trial expiry date, or `null` when the organization is not a trial. */
  readonly organizationExpiryDate?: Date | null;
  /** Whether the Skype protocol is used for phone links. */
  readonly useSkypeProtocol?: boolean;
}
/** The organization the host runs in, read on each access from `getGlobalContext()`. */
export interface OrganizationModule {
  /** The organization URL from `getClientUrl()`; it equals the trusted origin given to `createXrmContext`. */
  readonly url: string;
  /** The organization version from `getVersion()`. */
  readonly version: string;
  /** Whether the instance is hosted on-premises (`getGlobalContext().isOnPremises()`). */
  readonly isOnPremises: boolean;
  /** The relative URL with the caching token for a web resource (`getGlobalContext().getWebResourceUrl(name)`). An empty name is `XRM_ARGUMENT_INVALID`. */
  getWebResourceUrl(name: string): string;
  /** Prefixes the organization's unique name to a local path (`getGlobalContext().prependOrgName(path)`). */
  prependOrgName(path: string): string;
  /** An advanced configuration value (`getGlobalContext().getAdvancedConfigSetting(name)`). Microsoft supports only two names; the value is a non-negative safe integer. */
  getAdvancedConfigSetting(setting: 'MaxChildIncidentNumber' | 'MaxIncidentMergeNumber'): number;
  /** Returns a frozen snapshot of `organizationSettings` containing only the documented settings the host actually reported. */
  getSettings(): OrganizationSettings;
}
/** Client evidence from `getGlobalContext().client`, read on each access. */
export interface EnvironmentModule {
  /** The client type from `client.getClient()`, as the host names it. */
  readonly clientType: string;
  /** The form factor from `client.getFormFactor()`, mapped from the host's number; a number outside 0 to 3 is `HOST_RESULT_INVALID`. */
  readonly formFactor: 'unknown' | 'desktop' | 'tablet' | 'phone';
  /** Host evidence only: it does not promise typed offline data parity. */
  readonly isOnline: boolean;
  /** Whether the network is available, regardless of client mode (`client.isNetworkAvailable()`). Not available on on-premises instances: a missing host method is `HOST_CAPABILITY_UNAVAILABLE`. */
  readonly isNetworkAvailable: boolean;
  /** The client state from `client.getClientState()`: `'Online'` or `'Offline'`. Anything else is `HOST_RESULT_INVALID`. */
  readonly clientState: 'Online' | 'Offline';
  /** The current app's URL from `getGlobalContext().getCurrentAppUrl()`. */
  readonly currentAppUrl: string;
  /**
   * The current app's name from `getGlobalContext().getCurrentAppName()`, which Microsoft documents as Promise-based.
   * @param options - An `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`).
   * @returns Resolves with the name; `HOST_RESULT_INVALID` for anything but nonempty text of at most 1,024 units.
   */
  getCurrentAppName(options?: HostExecutionOptions): Promise<string>;
}

/* ------------------------------------------------------------------- app */
/** Properties of the current model-driven app from `getGlobalContext().getCurrentAppProperties()`. Every member is optional: only text members the host reported are present. */
export interface AppProperties {
  /** The app's id. */
  readonly appId?: string;
  /** The app's display name. */
  readonly displayName?: string;
  /** The app's unique name. */
  readonly uniqueName?: string;
  /** The app's URL. */
  readonly url?: string;
  /** The host's `webResourceId` for the app; absent when the host did not report it. */
  readonly webResourceId?: string;
  /** The host's `webResourceName` for the app; absent when the host did not report it. */
  readonly webResourceName?: string;
  /** The host's `welcomePageId` for the app; absent when the host did not report it. */
  readonly welcomePageId?: string;
  /** The host's `welcomePageName` for the app; absent when the host did not report it. */
  readonly welcomePageName?: string;
}
/** Level of a global app notification; mapped to the host's numeric level (`success` 1, `error` 2, `warning` 3, `info` 4). */
export type AppNotificationLevel = 'success' | 'error' | 'warning' | 'info';
/** A global app notification for `app.notifications.show`. Unknown keys are `XRM_ARGUMENT_INVALID`. */
export interface AppNotificationInput {
  /** Text shown to the user; 1 to 5,000 characters. */
  readonly message: string;
  /** Severity of the notification. */
  readonly level: AppNotificationLevel;
  /** Whether the notification shows a close button. */
  readonly showCloseButton?: boolean;
  /** A button on the notification: its label (up to 256 characters) and the handler the host runs when it is chosen. */
  readonly action?: {
    /** Button label. */
    readonly actionLabel: string;
    /** Called by the host when the user chooses the action. */
    readonly eventHandler: () => void
  };
}
/** Global app notifications (`Xrm.App.addGlobalNotification`), separate from form, field and control notifications. */
export interface AppNotificationsModule {
  /**
   * Resolves with the notification id the host assigned.
   * @param input - The notification; sent to the host as a toast-type global notification.
   * @param options - An `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`); it does not retract a notification the host already showed.
   * @throws `HOST_RESULT_INVALID` when the host's id is not a non-empty string.
   */
  show(input: AppNotificationInput, options?: HostExecutionOptions): Promise<string>;
  /**
   * Clears a notification with `Xrm.App.clearGlobalNotification`.
   * @param id - The id `show` resolved with, otherwise `XRM_ARGUMENT_INVALID` for an empty or oversized id.
   * @param options - An `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`).
   */
  clear(id: string, options?: HostExecutionOptions): Promise<void>;
}
/** Options for `sidePanes.create`. Native options are forwarded to `createPane`; `badge` is an SDK initializer applied after creation. Unknown keys are `XRM_ARGUMENT_INVALID`. */
export interface SidePaneOptions {
  /** Title of the pane. */
  readonly title?: string;
  /** Image source for the pane's icon. */
  readonly imageSrc?: string;
  /** SDK-bound id: a nonempty string of at most 256 UTF-16 code units; the host assigns one when omitted. This is not a Microsoft maximum. */
  readonly paneId?: string;
  /** Whether the user can close the pane. */
  readonly canClose?: boolean;
  /** Width of the pane; a positive finite number. */
  readonly width?: number;
  /** Whether the pane and its tab are hidden. */
  readonly hidden?: boolean;
  /** Whether the pane header is hidden. */
  readonly hideHeader?: boolean;
  /** Whether the pane is selected when created. */
  readonly isSelected?: boolean;
  /** Whether the pane's content stays rendered while it is not selected. */
  readonly alwaysRender?: boolean;
  /** Whether the badge stays after the pane is selected. */
  readonly keepBadgeOnSelect?: boolean;
  /** SDK-only initializer: a boolean or finite number, validated before creation and assigned afterward. Omitted/undefined performs no write; no clearing or visual meaning is promised. */
  readonly badge?: boolean | number;
}
/** Handle on one side pane. It reads and writes the host pane directly, so `width` and `badge` always reflect the host. */
export interface SidePaneHandle {
  /** The pane's id (the host's `paneId`). */
  readonly id: string;
  /**
   * Navigates the pane with the pane's own `navigate`, taking the same page shapes as `navigation.navigateTo` but no `NavigationOptions`.
   * @param page - One of the four page shapes.
   * @param options - An `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`).
   * @returns Resolves with whatever the host resolves with.
   */
  navigate(page: NavigationPage, options?: HostExecutionOptions): Promise<unknown>;
  /**
   * Closes the pane with the pane's own `close`.
   * @param options - An `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`).
   */
  close(options?: HostExecutionOptions): Promise<void>;
  /** The pane title, shown in the header and as the tooltip. Assigning a non-string or a string over 5,000 code units is `XRM_ARGUMENT_INVALID`. */
  title: string;
  /** Whether the pane and its tab are hidden. Assigning a non-boolean is `XRM_ARGUMENT_INVALID`. */
  hidden: boolean;
  /** Whether the user can close the pane. Assigning a non-boolean is `XRM_ARGUMENT_INVALID`. */
  canClose: boolean;
  /** The pane header image source. Assigning a non-string or a string over 2,048 code units is `XRM_ARGUMENT_INVALID`. */
  imageSrc: string;
  /** Whether the pane content is rendered while the pane is not selected. Assigning a non-boolean is `XRM_ARGUMENT_INVALID`. */
  alwaysRender: boolean;
  /** Whether the badge stays after the pane is selected. Assigning a non-boolean is `XRM_ARGUMENT_INVALID`. */
  keepBadgeOnSelect: boolean;
  /** Selects the pane (the host's `select`): the pane is expanded and becomes the selected pane. */
  select(): void;
  /** The pane width. Reading throws `HOST_CAPABILITY_UNAVAILABLE` when the host reports no finite number; assigning a non-positive or non-finite number is `XRM_ARGUMENT_INVALID`. */
  width: number;
  /**
   * The pane badge, or `undefined` when the host reports none. Assigning anything but a boolean or a finite number is `XRM_ARGUMENT_INVALID`.
   * Microsoft documents the badge as a simple dot (`true`), a count (a number) or an image. Source: https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/create-app-side-panes
   */
  get badge(): boolean | number | undefined;
  set badge(value: boolean | number);
}
/** Side panes (`Xrm.App.sidePanes`). They exist only in some clients; a host without them gives `HOST_CAPABILITY_UNAVAILABLE`. */
export interface SidePanesModule {
  /**
   * Creates a pane with the host's `createPane`, then applies a supplied SDK badge initializer.
   * If initialization fails, the pane may remain. The existing sanitized host error propagates with uncertain outcome; there is no automatic close or retry.
   * A caller-supplied id can be inspected through `get`; an autogenerated id may be unavailable on failure.
   * @param options - Pane options; omit for the host defaults.
   * @param hostOptions - An `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`); it does not remove a pane the host already created.
   * @returns Resolves with a handle on the new pane; `HOST_RESULT_INVALID` when the host's pane has no id.
   * @throws `HOST_CAPABILITY_UNAVAILABLE` when the host has no side panes.
   */
  create(options?: SidePaneOptions, hostOptions?: HostExecutionOptions): Promise<SidePaneHandle>;
  /**
   * Looks up a pane by id with the host's `getPane`.
   * @param id - A nonempty pane id of at most 256 UTF-16 code units (SDK bound), otherwise `XRM_ARGUMENT_INVALID`.
   * @returns The pane's handle, or `undefined` when the host has no such pane.
   */
  get(id: string): SidePaneHandle | undefined;
  /** The selected pane from the host's `getSelectedPane`, or `undefined` when none is selected. */
  getSelected(): SidePaneHandle | undefined;
  /** Every open pane from the host's `getAllPanes`, as a frozen snapshot. */
  getAll(): readonly SidePaneHandle[];
  /** Whether the side pane area is `'expanded'` or `'collapsed'`, mapped from the host's numeric state; assigning any other string is `XRM_ARGUMENT_INVALID`. */
  state: 'collapsed' | 'expanded';
}
/** The model-driven app: current properties, global notifications and side panes. */
export interface AppModule {
  /**
   * Reads the current app's properties with `getGlobalContext().getCurrentAppProperties()`.
   * @param options - An `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`).
   * @returns Resolves with a frozen object holding only the text members the host reported; `HOST_RESULT_INVALID` when the host answers with a non-object.
   */
  getCurrentProperties(options?: HostExecutionOptions): Promise<AppProperties>;
  /** Global app notifications, separate from form, field and control notifications. */
  readonly notifications: AppNotificationsModule;
  /** Side panes; present only in clients that support them. */
  readonly sidePanes: SidePanesModule;
}

/* --------------------------------------------------------------- utility */
type TargetOf<Entities extends readonly unknown[]> = EntityOf<Entities[number]>;
/** Input for `utility.lookup`. */
export interface LookupDialogInput<Entities extends readonly unknown[]> {
  /** One to sixteen distinct table descriptors from this context's schema the user may pick from. */
  readonly entities: Entities;
  /** `true` allows selecting several records; otherwise a result with more than one record is `HOST_RESULT_INVALID`. Defaults to `false`. */
  readonly multiple?: boolean;
  /** The table shown first; one of `entities`. Defaults to the first entry. */
  readonly defaultEntity?: Entities[number];
  /** FetchXML filters per table, at most 16. Each `entity` must be one of `entities`; each `filterXml` is at most 16,384 characters and DOCTYPE and ENTITY declarations are refused. */
  readonly filters?: readonly {
    /** The table the filter applies to. */
    readonly entity: Entities[number];
    /** FetchXML filter text passed to the host as is. */
    readonly filterXml: string
  }[];
}
type StatusDomain<Entity> = FieldsOf<Entity> extends { readonly statuscode: infer Field } ? Field : never;
/** The status choice values an entity's `statuscode` accepts, plus the unknown-choice form a host may return. */
export type StatusValue<Entity> = StatusDomain<Entity> extends { readonly kind: 'choice'; readonly domain: infer Domain } ? ChoiceValue<DomainId<Domain>, DomainValues<Domain>> | UnknownChoice<DomainId<Domain>> : never;
/** The status choice values an entity's `statuscode` accepts as input to a status transition query. */
export type StatusInput<Entity> = StatusDomain<Entity> extends { readonly kind: 'choice'; readonly domain: infer Domain } ? ChoiceValue<DomainId<Domain>, DomainValues<Domain>> : never;
/** Host runtime evidence has the certainty of the running organization, not of the generated schema. It is never merged into the schema. */
export type RuntimeEvidence = Readonly<Record<string, unknown>>;
/** `Xrm.Utility` helpers where typing or normalization adds value. */
export interface UtilityModule<Schema = unknown> {
  /**
   * Opens the host lookup dialog with `Xrm.Utility.lookupObjects`.
   * @param input - The tables to offer and optional default, multi-select and filters; invalid input is `XRM_ARGUMENT_INVALID`, a descriptor outside the schema `FORM_SCHEMA_MISMATCH`.
   * @param options - An `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`); it does not close the dialog.
   * @returns Resolves with typed references; an empty array means the user cancelled. A result that names a table that was not offered is `HOST_RESULT_INVALID`.
   */
  lookup<const Entities extends readonly [EntityDescriptorIn<Schema>, ...EntityDescriptorIn<Schema>[]]>(input: LookupDialogInput<Entities>, options?: HostExecutionOptions): Promise<readonly EntityRef<TargetOf<Entities>>[]>;
  /**
   * Refreshes the grid that opened the current form with `Xrm.Utility.refreshParentGrid`, a synchronous host call with no result.
   * @param record - The record whose parent grid to refresh; its id must be a valid GUID.
   * @param options - Optional display `name` of the record, passed to the host as is.
   */
  refreshParentGrid(record: EntityRef<EntityNameOf<Schema>>, options?: { readonly name?: string }): void;
  /** Reads `Xrm.Utility.getPageContext()` and returns a frozen shallow copy as runtime evidence; never merged into the schema. */
  getPageContext(): RuntimeEvidence;
  /**
   * Reads the running organization's table metadata with `Xrm.Utility.getEntityMetadata`.
   * @param entity - A table descriptor from this context's schema.
   * @param options - An `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`).
   * @returns Resolves with a frozen shallow copy of the host's answer as dynamic evidence, with no generated typing.
   */
  getEntityMetadata(entity: EntityDescriptorIn<Schema>, options?: HostExecutionOptions): Promise<RuntimeEvidence>;
  /**
   * Reads the table's main form descriptor with `Xrm.Utility.getEntityMainFormDescriptor`. Microsoft documents it but the `@types/xrm` 9.0.97 declarations omit it, so it is checked at runtime.
   * @param entity - A table descriptor from this context's schema.
   * @param options - An optional `formId` (a form GUID, sent as Microsoft's second argument only when given) and an `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`). A malformed `formId` is `XRM_ARGUMENT_INVALID`.
   * @returns Resolves with a frozen shallow copy of the host's answer as dynamic evidence.
   * @throws `HOST_CAPABILITY_UNAVAILABLE` where the host lacks the method.
   */
  getEntityMainFormDescriptor(entity: EntityDescriptorIn<Schema>, options?: HostExecutionOptions & { readonly formId?: string }): Promise<RuntimeEvidence>;
  /** The learning path attribute name from `Xrm.Utility.getLearningPathAttributeName`. A missing host member is `HOST_CAPABILITY_UNAVAILABLE`. */
  getLearningPathAttributeName(): string;
  /**
   * Reads a localized string from a RESX web resource with `Xrm.Utility.getResourceString`. The host picks the string for the user's language and falls back to the organization's base language. The web resource must be a dependency of the calling web resource.
   * @param webResourceName - Name of the RESX web resource, up to 256 characters.
   * @param key - Resource key, up to 256 characters.
   * @returns The localized string, or `null` when the host has none for the key; a non-string answer is `HOST_RESULT_INVALID`.
   * @throws `XRM_ARGUMENT_INVALID` when either argument is not text of 1 to 256 characters.
   */
  getResourceString(webResourceName: string, key: string): string | null;
  /**
   * Reads the allowed status transitions with `Xrm.Utility.getAllowedStatusTransitions`. It takes a status code, never a record id.
   * @param entity - A table descriptor from this context's schema whose `statuscode` is a choice, otherwise `XRM_ARGUMENT_INVALID`.
   * @param statusCode - A constant of the table's status domain; a number outside it is `CHOICE_DOMAIN_INVALID`.
   * @param options - An `AbortSignal` that stops the wait with `REQUEST_ABORTED` (outcome `unknown`).
   * @returns Resolves with generated status constants, or `UnknownChoice` evidence for a number the schema does not list.
   */
  getAllowedStatusTransitions<Entity extends EntityDescriptorIn<Schema>>(entity: Entity, statusCode: StatusInput<Entity>, options?: HostExecutionOptions): Promise<readonly StatusValue<Entity>[]>;
}

/* ---------------------------------------------------------------- device */
/** A file returned by a device capture or picker, normalized by the SDK. */
export interface DeviceFile {
  /** File name the host reported. */
  readonly name: string;
  /** MIME type the host reported. */
  readonly contentType: string;
  /** Decoded byte length of `data`. The host reports size in KB and the SDK does not reuse that number. */
  readonly sizeBytes: number;
  /** The decoded file bytes. Files larger than 32 MiB are refused with `HOST_RESULT_INVALID` before they are decoded. */
  readonly data: Uint8Array
}
/** A position fix from `device.getCurrentPosition`, in the shape of the web Geolocation position. */
export interface DevicePosition {
  /** The coordinates; latitude, longitude and accuracy are required, the rest are `null` when the host did not report them. */
  readonly coords: {
    /** Latitude in decimal degrees. */
    readonly latitude: number;
    /** Longitude in decimal degrees. */
    readonly longitude: number;
    /** Accuracy of the position as the host reports it. */
    readonly accuracy: number;
    /** Altitude, or `null` when not reported. */
    readonly altitude: number | null;
    /** Accuracy of the altitude, or `null` when not reported. */
    readonly altitudeAccuracy: number | null;
    /** Direction of travel, or `null` when not reported. */
    readonly heading: number | null;
    /** Speed, or `null` when not reported. */
    readonly speed: number | null
  };
  /** Timestamp the host reported for the fix. */
  readonly timestamp: number;
}
/**
 * `Xrm.Device`: capture, barcode, position and file picking. The methods exist only in clients with the hardware: a missing one is `HOST_CAPABILITY_UNAVAILABLE`. Every call accepts `{ signal }`; an already-aborted signal never reaches the host, and one that fires while the host works rejects with `REQUEST_ABORTED` and outcome `unknown`, because the capture is not cancelled. The SDK recognizes no host error as a user cancellation, so a refused permission or a cancelled capture is `HOST_OPERATION_FAILED`.
 */
export interface DeviceModule {
  /**
   * Records audio with `Xrm.Device.captureAudio`.
   * @param options - An optional `AbortSignal`.
   * @returns Resolves with the normalized file; `HOST_RESULT_INVALID` for a malformed or oversized result.
   */
  captureAudio(options?: HostExecutionOptions): Promise<DeviceFile>;
  /**
   * Takes a photo with `Xrm.Device.captureImage`.
   * @param imageOptions - `quality` is an integer from 0 to 100, `width` and `height` positive integers that must be given together; invalid input is `XRM_ARGUMENT_INVALID`.
   * @param options - An optional `AbortSignal`.
   * @returns Resolves with the normalized file; `HOST_RESULT_INVALID` for a malformed or oversized result.
   */
  captureImage(imageOptions?: { readonly allowEdit?: boolean; readonly quality?: number; readonly width?: number; readonly height?: number }, options?: HostExecutionOptions): Promise<DeviceFile>;
  /**
   * Records video with `Xrm.Device.captureVideo`.
   * @param options - An optional `AbortSignal`.
   * @returns Resolves with the normalized file; `HOST_RESULT_INVALID` for a malformed or oversized result.
   */
  captureVideo(options?: HostExecutionOptions): Promise<DeviceFile>;
  /**
   * Scans a barcode with `Xrm.Device.getBarcodeValue`.
   * @param options - An optional `AbortSignal`.
   * @returns Resolves with the scanned text; `HOST_RESULT_INVALID` when it is not a non-empty string.
   */
  getBarcodeValue(options?: HostExecutionOptions): Promise<string>;
  /**
   * Reads the device position with `Xrm.Device.getCurrentPosition`.
   * @param options - An optional `AbortSignal`.
   * @returns Resolves with a frozen position; `HOST_RESULT_INVALID` when required coordinates or the timestamp are missing.
   */
  getCurrentPosition(options?: HostExecutionOptions): Promise<DevicePosition>;
  /**
   * Opens the host file picker with `Xrm.Device.pickFile`.
   * @param fileOptions - `accept` kind, `allowMultipleFiles` and a positive `maximumAllowedFileSize`; invalid input is `XRM_ARGUMENT_INVALID`.
   * @param options - An optional `AbortSignal`.
   * @returns Resolves with the normalized files (at most 100); `HOST_RESULT_INVALID` for a malformed or oversized result.
   */
  pickFile(fileOptions?: { readonly accept?: 'audio' | 'video' | 'image'; readonly allowMultipleFiles?: boolean; readonly maximumAllowedFileSize?: number }, options?: HostExecutionOptions): Promise<readonly DeviceFile[]>;
}

/* --------------------------------------------------------------- context */
type FormDescriptorIn<Schema> = FormMembersOf<EntityDescriptorIn<Schema>>;
interface FormMembersOf<Entity> { readonly kind: 'form'; readonly entity: Entity; readonly attributes: object; readonly partyLists: object; readonly controls: object; readonly tabs: object; readonly quickViews: object; readonly subgrids: object }
/** Options for `createXrmContext`: the connection options of the data client, the schema, and optionally the host, fetch and origin. The data client's `url`, `auth` and `transport` are not accepted: the SDK sets them from the host. */
export type XrmContextOptions<Schema, Caps extends readonly Capability[] = []> = Omit<ClientConnectionOptions, 'url' | 'auth' | 'transport'> & {
  /** The generated schema the context's descriptors and data client are bound to. */
  readonly schema: Schema;
  /** Optional client capabilities of the data client, for example `[bulkOperations]` from `dataverse-weave/batch`. */
  readonly capabilities?: Caps;
  /** The host object. Omitted (or `undefined`), it is `globalThis.Xrm`, else the immediate parent frame's `Xrm`, read when the factory is called. An explicit value is used as given. */
  readonly xrm?: Xrm.XrmStatic | undefined;
  /** Fetch used by the data client; same-origin credentials are applied by the SDK. Omitted, it is `globalThis.fetch` read when the factory is called. */
  readonly fetch?: typeof fetch | undefined;
  /** The trusted browser origin. Omitted, it is the running frame's `location.origin`. It must equal the organization origin the host reports. */
  readonly origin?: string | undefined;
};
/** The ribbon command context when the primary control is a form: no grid handle, and the selected item ids normalized to unbraced lower-case GUIDs. */
export interface FormCommandContext {
  /** Always `undefined` for a form primary control. */
  readonly grid: undefined;
  /** The selected item ids, each normalized to an unbraced lower-case GUID. */
  readonly selectedItemIds: readonly Guid<string>[];
}
/** The ribbon command context when the primary control is a grid: the grid handle, and the selected item ids normalized to unbraced lower-case GUIDs. */
export interface GridCommandContext {
  /** The grid handle over the primary grid control. */
  readonly grid: GridHandle;
  /** The selected item ids, each normalized to an unbraced lower-case GUID. */
  readonly selectedItemIds: readonly Guid<string>[];
}
/** The ribbon command context: a form or a grid context, chosen by the primary control. */
export type CommandContext = FormCommandContext | GridCommandContext;
/**
 * One lookup value of an editable grid column, as `attribute.getValue` and `setValue` document it. On read, `id` is the normalized unbraced
 * lower-case GUID; on write the SDK sends it in the braced form the host documents.
 * @deprecated Microsoft deprecates the editable grid control in favour of the Power Apps grid control. Kept for existing forms.
 */
export interface EditableGridLookupValue {
  /** The referenced record's id: a validated GUID, branded like every other id the SDK returns (`Guid<string>`). */
  readonly id: Guid<string>;
  /** The display name of the referenced record. */
  readonly name: string;
  /** The logical name of the referenced table. */
  readonly entityType: string;
}
/**
 * The editable grid column value types the SDK reads and writes: text, number, boolean, `Date` (datetime, UTC on write), `null` to clear,
 * the choice number, an array of choice numbers (multi-choice), or an array of lookup values (lookup, always an array).
 * The same union applies to every column: values are not typed per column, because the descriptor names the form's table while an editable subgrid's rows usually belong to another.
 * @deprecated Microsoft deprecates the editable grid control in favour of the Power Apps grid control. Kept for existing forms.
 */
export type EditableGridValue = string | number | boolean | Date | null | readonly number[] | readonly EditableGridLookupValue[];
/**
 * One cell of a selected row of an editable grid (`GridCell`); the Client API documents these members only.
 * @deprecated Microsoft deprecates the editable grid control in favour of the Power Apps grid control. Kept for existing forms.
 */
export interface EditableGridCell {
  /** The label of the cell's column, as the host reports it. */
  getLabel(): string;
  /** Whether the cell is disabled. */
  getDisabled(): boolean;
  /** Enables or disables the cell. */
  setDisabled(disabled: boolean): void;
  /** Displays an error message for the cell. The Client API documents only the error level for cells. */
  setNotification(message: string, id: string): void;
  /** Removes the error message with the given identifier from the cell. */
  clearNotification(id: string): void;
}
/**
 * One column of the selected row of an editable grid (`GridAttribute`). Valid only for the selected row.
 * @deprecated Microsoft deprecates the editable grid control in favour of the Power Apps grid control. Kept for existing forms.
 */
export interface EditableGridAttribute {
  /** The logical name of the column, as the host reports it. */
  getName(): string;
  /** The current value of the column in the selected row. */
  getValue(): EditableGridValue;
  /** Sets the column value in the selected row. */
  setValue(value: EditableGridValue): void;
  /** The requirement level of the column: `none`, `required` or `recommended`. */
  getRequiredLevel(): 'none' | 'required' | 'recommended';
  /** Sets the requirement level of the column. */
  setRequiredLevel(level: 'none' | 'required' | 'recommended'): void;
  /** The cells of this column for the selected row, from `attribute.controls.get()`. */
  cells(): readonly EditableGridCell[];
}
/**
 * The selected row of an editable grid. `Key` is the column names: any string without a form descriptor, or the descriptor's attributes with one.
 * @deprecated Microsoft deprecates the editable grid control in favour of the Power Apps grid control. Kept for existing forms.
 */
export interface EditableGridRow<Key extends string = string> {
  /** The column of the selected row, from `formContext.getAttribute(name)`; `FORM_ATTRIBUTE_MISSING` when the host has no such column, `FORM_MEMBER_UNKNOWN` for a name outside the descriptor. */
  attribute(name: Key): EditableGridAttribute;
}

/** The typed facade over one injected host: forms, grids, navigation and the rest of the Client API groups, plus the schema-bound data client. Creating it performs no request and registers no event. */
export interface XrmContext<Schema = unknown, Caps extends readonly Capability[] = []> {
  /** The ordinary schema-bound data client. It sends through the injected `fetch` with session credentials and rejects with `HOST_OFFLINE` (outcome `not-submitted`) while the host reports offline. */
  readonly client: DataverseClient<Schema, Caps>;
  /** The injected host object itself, the explicit escape for capabilities that are not first-class. */
  readonly native: Xrm.XrmStatic;
  /**
   * Accepts the event execution context or the FormContext itself.
   * @param context - The context the host gave the handler.
   * @param descriptor - A form descriptor made with `defineForm` from this schema.
   * @returns The typed form handle for this event.
   * @throws `HOST_CONTEXT_INVALID` for a context that is neither; `FORM_DESCRIPTOR_INVALID` for a literal that did not come from `defineForm`; `FORM_SCHEMA_MISMATCH` for a descriptor outside this schema; `FORM_ENTITY_MISMATCH` when the host form is for another table or form id.
   */
  form<Form extends AnyFormDescriptor & FormDescriptorIn<Schema>>(context: Xrm.Events.EventContext | Xrm.FormContext, descriptor: Form): FormHandle<Form>;
  /**
   * An untyped grid handle whose selected rows keep a plain-string entity name.
   * @param context - The grid control, or the event context of a ribbon command on a grid; anything else is `HOST_CONTEXT_INVALID`.
   */
  grid(context: Xrm.Controls.GridControl | Xrm.Events.EventContext): GridHandle;
  /**
   * A grid handle typed to a table; every selected row must match it, otherwise `HOST_RESULT_INVALID`.
   * @param context - The grid control, or the event context of a ribbon command on a grid.
   * @param descriptor - A table descriptor from this context's schema, otherwise `FORM_SCHEMA_MISMATCH`.
   */
  grid<Entity extends EntityDescriptorIn<Schema>>(context: Xrm.Controls.GridControl | Xrm.Events.EventContext, descriptor: Entity): GridHandle<EntityOf<Entity>>;
  /**
   * The ribbon command context for a form primary control: `grid` is `undefined`.
   * @param primaryControl - The form passed as the command's PrimaryControl; anything else is `HOST_CONTEXT_INVALID`.
   * @param selectedItemIds - The selected item ids; each entry must be a GUID, otherwise `XRM_ARGUMENT_INVALID`. Omitted means none.
   */
  commandContext(primaryControl: Xrm.FormContext, selectedItemIds?: readonly string[]): FormCommandContext;
  /**
   * The ribbon command context for a grid primary control: `grid` is the grid handle.
   * @param primaryControl - The grid control passed as the command's PrimaryControl; anything else is `HOST_CONTEXT_INVALID`.
   * @param selectedItemIds - The selected item ids; each entry must be a GUID, otherwise `XRM_ARGUMENT_INVALID`. Omitted means none.
   */
  commandContext(primaryControl: Xrm.Controls.GridControl, selectedItemIds?: readonly string[]): GridCommandContext;
  /**
   * The ribbon command context when the primary control type is only known at runtime.
   * @param primaryControl - The form or grid control passed as the command's PrimaryControl; anything else is `HOST_CONTEXT_INVALID`.
   * @param selectedItemIds - The selected item ids; each entry must be a GUID, otherwise `XRM_ARGUMENT_INVALID`. Omitted means none.
   */
  commandContext(primaryControl: Xrm.FormContext | Xrm.Controls.GridControl, selectedItemIds?: readonly string[]): CommandContext;
  /**
   * The selected row of an editable grid, read from the event's form context. Use it inside an editable grid's OnRecordSelect or OnChange handler,
   * where a row is selected. Microsoft deprecates editable grids in favour of the Power Apps grid control.
   * @param context - The event context of the editable grid handler; a context without `getFormContext` is `HOST_CONTEXT_INVALID`.
   */
  editableGridRow(context: Xrm.Events.EventContext): EditableGridRow;
  /**
   * The selected row of an editable grid, with column names typed by a form descriptor of this schema. A name outside the descriptor's attributes is a
   * compile error, and `FORM_MEMBER_UNKNOWN` at runtime for JavaScript callers.
   * @param context - The event context of the editable grid handler.
   * @param descriptor - A form descriptor made with `defineForm` from this schema; anything else is `FORM_DESCRIPTOR_INVALID`.
   */
  editableGridRow<Form extends AnyFormDescriptor & FormDescriptorIn<Schema>>(context: Xrm.Events.EventContext, descriptor: Form): EditableGridRow<Extract<keyof Form['attributes'], string>>;
  /** Host navigation and dialogs (`Xrm.Navigation`). */
  readonly navigation: NavigationModule<Schema>;
  /** Progress indicator lifecycle (`Xrm.Utility` progress indicator). */
  readonly loading: LoadingModule;
  /** The current user, read lazily from the global context. */
  readonly user: UserModule;
  /** The organization the host runs in, read lazily from the global context. */
  readonly organization: OrganizationModule;
  /** Client type, form factor and online state, read lazily from the global context. */
  readonly environment: EnvironmentModule;
  /** The model-driven app: properties, global notifications and side panes. */
  readonly app: AppModule;
  /** Helpers from `Xrm.Utility`. */
  readonly utility: UtilityModule<Schema>;
  /** Device capture, barcode, position and file picking (`Xrm.Device`). */
  readonly device: DeviceModule;
  /** The synchronous string encoding helpers (`Xrm.Encoding`). */
  readonly encoding: EncodingModule;
  /** The promise-based Copilot members (`Xrm.Copilot`). */
  readonly copilot: CopilotModule;
  /**
   * The typed handle on one host event, valid only inside that event.
   * @param context - The execution context the host passed to the handler; one without `getFormContext` is `HOST_CONTEXT_INVALID`.
   */
  execution<Context extends Xrm.Events.EventContext>(context: Context): ExecutionHandle<Context>;
}
/** The context of `createCoreXrmContext`: {@link XrmContext} whose `client` is a core client with only the installed engines. */
export type CoreXrmContext<Schema = unknown, Engines extends readonly ClientEngine[] = [], Caps extends readonly Capability[] = []> = Omit<XrmContext<Schema, Caps>, 'client'> & {
  /** The schema-bound data client with only the installed engines. It sends like the client of {@link XrmContext}. */
  readonly client: CoreClient<Schema, Engines, Caps>;
};
export type { FormMembers, HostFieldKeys };
export type { CopilotActionHandler, CopilotCurrentAgent, CopilotModule, CopilotPromptOptions, EncodingModule } from './types-app-services.js';
export * from './types-controls.js';
export type { FormRecordEntity, FormSelectorHandle, FormSelectorItemHandle, GridType, NavigationItemHandle, TabContentType } from './types-form-ui.js';
export type { ProcessInstanceRecord, ProcessStatusResult, ProcessStep, ProcessStepProgress, ProcessStepUpdate } from './types-process.js';
