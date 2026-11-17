/**
 * Public member types of control handles beyond presentation: standard output members, choice, lookup, iframe, knowledge base search, timer and timeline.
 * Declarations only; the runtime lives in `control-ext.ts`. Each member is documented by the Client API control reference page it cites.
 */
import type { ChoiceValue } from '../index.js';

/** The control types `control.getControlType()` documents (controls reference, getControlType). */
export type ControlType =
  | 'standard' | 'iframe' | 'kbsearch' | 'lookup' | 'choices' | 'notes' | 'choice' | 'quickform' | 'formcomponent' | 'subgrid' | 'timercontrol' | 'timelinewall' | 'webresource'
  | `customcontrol:${string}` | `customsubgrid:${string}`;

/** Output properties and event members of a standard control (controls reference, Standard control type). */
export interface StandardControlMembers {
  /** Returns the control type `control.getControlType()` reports, validated against {@link ControlType}. */
  getControlType(): ControlType;
  /** Returns a frozen copy of `control.getOutputs()`, a dictionary of output property values. Values are the host's and are not validated. */
  getOutputs(): Readonly<Record<string, unknown>>;
  /**
   * Adds an OnOutputChange handler with `control.addOnOutputChange`. The handler receives the execution context the host passes.
   * @returns A disposer that removes the handler.
   */
  addOnOutputChange(handler: (context: unknown) => void): () => void;
  /** Removes an OnOutputChange handler with `control.removeOnOutputChange`. */
  removeOnOutputChange(handler: (context: unknown) => void): void;
  /**
   * Returns the name of the section that contains the control: `control.getParent()` returns the section object, and the SDK returns its validated `getName()`.
   * The section object itself is never exposed.
   */
  getParent(): string;
}

/** One option of a Choice or Choices control. */
export interface ChoiceOption<Value extends number = number> {
  /** The option label. */
  readonly text: string;
  /** The option value. */
  readonly value: Value;
}

/**
 * Members of a Choice or Choices control. The bound field's choice domain fixes the value type when the control is bound to a choice column.
 * The SDK checks only the shape at runtime; the domain check is type-level.
 */
export interface ChoiceControlMembers<Value extends number = number> {
  /**
   * Adds an option with `control.addOption`.
   * @param option - The option text and value.
   * @param index - The position to insert at. Omit to append.
   */
  addOption(option: ChoiceOption<Value>, index?: number): void;
  /** Removes the option with the given value with `control.removeOption`. */
  removeOption(value: Value): void;
  /** Removes every option with `control.clearOptions()`. */
  clearOptions(): void;
  /** Returns the available options with `control.getOptions()`, including the blank option and excluding removed options. */
  getOptions(): readonly ChoiceOption<Value>[];
}

/** The tag a user clicked in a lookup control (lookup control, OnLookupTagClick: getTagValue). */
export interface LookupTag {
  /** The name of the tag. */
  readonly name: string;
  /** The ID of the tag. */
  readonly id: string;
  /** The table type of the tag. */
  readonly entityType: string;
  /** The originating lookup column that raised the event. */
  readonly fieldName: string;
}

/** The argument of a lookup tag-click handler. */
export interface LookupTagClick {
  /** The tag from `getEventArgs().getTagValue()`. */
  readonly tag: LookupTag;
}

/**
 * Members of a lookup control. The target type is the generated lookup target union when the bound field is known to the type model.
 * Runtime checks only that the value is an array of non-empty strings; the generated-target check is type-level only.
 */
export interface LookupControlMembers<Target extends string = string> {
  /** Sets the table types allowed in the lookup with `control.setEntityTypes`. */
  setEntityTypes(entityLogicalNames: readonly Target[]): void;
  /** Returns the table types allowed in the lookup with `control.getEntityTypes()`. */
  getEntityTypes(): readonly Target[];
  /**
   * Adds a tag-click handler with `control.addOnLookupTagClick`.
   * @returns A disposer that removes the handler.
   */
  addOnLookupTagClick(handler: (event: LookupTagClick) => void): () => void;
  /** Removes a tag-click handler with `control.removeOnLookupTagClick`. */
  removeOnLookupTagClick(handler: (event: LookupTagClick) => void): void;
}

/** Members of an iframe or web resource control (controls reference, getInitialUrl, getSrc, setSrc). */
export interface IFrameControlMembers {
  /** Returns the default URL configured for the IFRAME with `control.getInitialUrl()`. */
  getInitialUrl(): string;
  /** Returns the URL the IFRAME or web resource displays with `control.getSrc()`. */
  getSrc(): string;
  /** Sets the URL the IFRAME or web resource displays with `control.setSrc`. */
  setSrc(url: string): void;
}

/** The selected knowledge base search result (`getSelectedResults`, KBSearchResult properties). */
export interface KnowledgeBaseResult {
  /** The HTML markup containing the content of the article. */
  readonly answer: string;
  /** The article ID used as an alternate key. */
  readonly articleId: string;
  /** The unique article ID used as an alternate key. */
  readonly articleUid: string;
  /** The number of attachments in the article. */
  readonly attachmentCount: number;
  /** The date the article was created, in the current user's time zone. */
  readonly createdOn: Date;
  /** The date the article was or will be expired, in the current user's time zone. */
  readonly expiredDate: Date;
  /** The link to the folder path of the article. */
  readonly folderHref: string;
  /** The direct link to the article. */
  readonly href: string;
  /** Whether the article is associated with the parent record. */
  readonly isAssociated: boolean;
  /** The date the article was last modified, in the current user's time zone. */
  readonly lastModifiedOn: Date;
  /** The Support Portal URL of the article; blank when the portal URL option is off. */
  readonly publicUrl: string;
  /** Whether the article is in the published state. */
  readonly published: boolean;
  /** The title of the article. */
  readonly question: string;
  /** The rating of the article. */
  readonly rating: number;
  /** A short snippet of article content containing the search hits. */
  readonly searchBlurb: string;
  /** The link to the article. */
  readonly serviceDeskUri: string;
  /** The number of times the article is viewed on the portal. */
  readonly timesViewed: number;
}

/**
 * The outcome of `openSearchResult` (controls reference, openSearchResult, Return Value). The page's header states Type Boolean, while its Description
 * states 1, 0 and -1. The SDK accepts both forms and maps them to one outcome: 1 or `true` is `"opened"`, 0 or `false` is `"not-opened"`, and -1 is `"not-found"`
 * (the result number is absent or the mode is invalid). Any other host value is a host-result error.
 */
export type OpenSearchOutcome = 'opened' | 'not-opened' | 'not-found';

/** Members of a knowledge base search control whose documented shape the controls reference states. */
export interface KnowledgeBaseSearchMembers {
  /** Returns the text used as the search criteria with `control.getSearchQuery()`. */
  getSearchQuery(): string;
  /** Sets the text used as the search criteria with `control.setSearchQuery`. */
  setSearchQuery(text: string): void;
  /** Returns the number of search results with `control.getTotalResultCount()`. */
  getTotalResultCount(): number;
  /**
   * Adds a handler that runs after a search completes (`control.addOnPostSearch`). The handler receives the execution context the host passes.
   * @returns A disposer that removes the handler.
   */
  addOnPostSearch(handler: (context: unknown) => void): () => void;
  /** Removes a post-search handler with `control.removeOnPostSearch`. */
  removeOnPostSearch(handler: (context: unknown) => void): void;
  /**
   * Adds a handler that runs when a search result opens (`control.addOnResultOpened`).
   * @returns A disposer that removes the handler.
   */
  addOnResultOpened(handler: (context: unknown) => void): () => void;
  /** Removes a result-opened handler with `control.removeOnResultOpened`. */
  removeOnResultOpened(handler: (context: unknown) => void): void;
  /**
   * Adds a handler that runs when a search result is selected (`control.addOnSelection`).
   * @returns A disposer that removes the handler.
   */
  addOnSelection(handler: (context: unknown) => void): () => void;
  /** Removes a selection handler with `control.removeOnSelection`. */
  removeOnSelection(handler: (context: unknown) => void): void;
  /** Returns the selected search result with `control.getSelectedResults()`; the result properties are typed as {@link KnowledgeBaseResult}. */
  getSelectedResults(): KnowledgeBaseResult;
  /**
   * Opens a search result with `control.openSearchResult`.
   * @param resultNumber - The result to open, starting from 1.
   * @param mode - `"Inline"` (the default) or `"Popout"`.
   * @returns The outcome: `"opened"`, `"not-opened"`, or `"not-found"` when the result is absent or the mode is invalid. See {@link OpenSearchOutcome}.
   */
  openSearchResult(resultNumber: number, mode?: 'Inline' | 'Popout'): OpenSearchOutcome;
}

/** Refresh members shared by the timer and timeline control types (controls reference, Timer and Timeline wall). */
export interface RefreshableControlMembers {
  /** Refreshes the data the control displays with `control.refresh()`. */
  refresh(): void;
}

/**
 * The state of a timer control (controls reference, Timer getState): 1 Not Set, 2 In progress, 3 Warning, 4 Violated, 5 Success, 6 Expired, 7 Canceled, 8 Paused.
 */
export type TimerState = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/** Members of a timer control. */
export interface TimerControlMembers {
  /** Returns the current state of the timer with `control.getState()`. */
  getState(): TimerState;
}

/** Members available on an unbound control (iframe, web resource, knowledge base search, timer, timeline) reached by name. */
export type SpecialControlMembers = IFrameControlMembers & KnowledgeBaseSearchMembers & RefreshableControlMembers & TimerControlMembers;

/* ---------------------------------------------------------------- attribute members */
/** Format names `attribute.getFormat()` documents. The SDK rejects any other host answer with `HOST_RESULT_INVALID`. */
export type FieldFormat = 'date' | 'datetime' | 'duration' | 'email' | 'language' | 'none' | 'phone' | 'text' | 'textarea' | 'tickersymbol' | 'timezone' | 'url';

/** The current user's field-level security privileges on one field, as `attribute.getUserPrivilege()` reports them. The object is frozen. */
export interface FieldUserPrivilege {
  /** Whether the user may read the field. */
  readonly canRead: boolean;
  /** Whether the user may change the field. */
  readonly canUpdate: boolean;
  /** Whether the user may set the field when creating a record. */
  readonly canCreate: boolean;
}

/** Attribute members that every field handle has. Each one reads or sets a single host attribute. */
export interface FieldAttributeMembers {
  /**
   * Returns the format of the field with `attribute.getFormat()`: a {@link FieldFormat}, or `null` when the column has none.
   * Any other host answer is `HOST_RESULT_INVALID`. See [attribute.getFormat](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getformat).
   */
  getFormat(): FieldFormat | null;
  /**
   * Returns the logical name of the field with `attribute.getName()`. An empty or non-string host answer is `HOST_RESULT_INVALID`.
   * See [attribute.getName](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getname).
   */
  getName(): string;
  /**
   * Returns the user's privileges on the field with `attribute.getUserPrivilege()`, as a frozen {@link FieldUserPrivilege}. A non-boolean flag is `HOST_RESULT_INVALID`.
   * See [attribute.getUserPrivilege](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getuserprivilege).
   */
  getUserPrivilege(): FieldUserPrivilege;
  /**
   * Returns whether the field is valid with `attribute.isValid()`. A non-boolean host answer is `HOST_RESULT_INVALID`.
   * See [attribute.isValid](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/isvalid).
   */
  isValid(): boolean;
  /**
   * Sets the validity of the field with `attribute.setIsValid(valid, message)`, shown to the user when the field is invalid.
   * @param valid - `true` or `false`; otherwise `XRM_ARGUMENT_INVALID`.
   * @param message - Optional error text, 1 to 1,024 characters; an empty or non-string message is `XRM_ARGUMENT_INVALID`.
   * See [attribute.setIsValid](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/setisvalid).
   */
  setIsValid(valid: boolean, message?: string): void;
}

/** Attribute members of a text field (string and memo). */
export interface TextAttributeMembers {
  /**
   * Returns the maximum length of the text with `attribute.getMaxLength()`, or `null` when the host has none. A negative or fractional host answer is `HOST_RESULT_INVALID`.
   * See [attribute.getMaxLength](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getmaxlength).
   */
  getMaxLength(): number | null;
}

/** Attribute member of a boolean or single-select choice field. */
export interface InitialValueMembers {
  /**
   * Returns the value the field had when the form opened, with `attribute.getInitialValue()`, as the host's finite number. A non-number host answer is `HOST_RESULT_INVALID`.
   * See [attribute.getInitialValue](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getinitialvalue).
   */
  getInitialValue(): number;
}

/** Limit and precision members of an integer, floating point or decimal field. */
export interface NumericAttributeMembers {
  /**
   * Returns the maximum allowed value with `attribute.getMax()`, or `null` when the host has none. A non-finite host answer is `HOST_RESULT_INVALID`.
   * See [attribute.getMax](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getmax).
   */
  getMax(): number | null;
  /**
   * Returns the minimum allowed value with `attribute.getMin()`, or `null` when the host has none. A non-finite host answer is `HOST_RESULT_INVALID`.
   * See [attribute.getMin](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getmin).
   */
  getMin(): number | null;
  /**
   * Returns the digits allowed after the decimal point with `attribute.getPrecision()`, or `null` when the host has none. A host answer that is not a non-negative integer is `HOST_RESULT_INVALID`.
   * See [attribute.getPrecision](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getprecision).
   */
  getPrecision(): number | null;
  /**
   * Sets the digits allowed after the decimal point with `attribute.setPrecision`.
   * @param precision - A non-negative safe integer; otherwise `XRM_ARGUMENT_INVALID`.
   * See [attribute.setPrecision](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/setprecision).
   */
  setPrecision(precision: number): void;
}

/** Option members of a single-select or multi-select choice field, typed to the field's own domain. */
export interface ChoiceAttributeMembers<Domain extends string, Values extends number = number> {
  /**
   * Returns the valid options with `attribute.getOptions()`, a frozen array. Each option's value must belong to the field's domain; otherwise `HOST_RESULT_INVALID`.
   * See [attribute.getOptions](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getoptions).
   */
  getOptions(): readonly ChoiceOption<ChoiceValue<Domain, Values>>[];
  /**
   * Returns the option with the given value or label with `attribute.getOption()`, or `null` when no option has that label.
   * @param valueOrText - A constant of this field's domain, or a non-empty label of at most 1,024 characters. A number outside the domain is `CHOICE_DOMAIN_INVALID`.
   * See [attribute.getOption](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getoption).
   */
  getOption(valueOrText: ChoiceValue<Domain, Values> | string): ChoiceOption<ChoiceValue<Domain, Values>> | null;
  /**
   * Returns the text of the selected option or options with `attribute.getText()`, or `null` when nothing is selected.
   * See [attribute.getText](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/gettext).
   */
  getText(): string | null;
}

/** Attribute member of a lookup, polymorphic lookup or party list field. */
export interface LookupAttributeMembers {
  /**
   * Returns whether the lookup is a party list lookup with `attribute.getIsPartyList()`. A non-boolean host answer is `HOST_RESULT_INVALID`.
   * See [attribute.getIsPartyList](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getispartylist).
   */
  getIsPartyList(): boolean;
}
