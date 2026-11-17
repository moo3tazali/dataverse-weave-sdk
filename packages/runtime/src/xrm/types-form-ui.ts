/**
 * Public types added by lane DW-V2-003C2 (grid and subgrid members, form record entity). Re-exported from `types.ts` by a single line.
 */
import type { EntityRef } from '../index.js';

/** The documented `GridControl.getGridType()` values: `home-page` for the home-page grid (host value 1), `subgrid` for a subgrid (host value 2). */
export type GridType = 'home-page' | 'subgrid';

/**
 * The open record, read through `formContext.data.entity`. Every member is a synchronous host read; none saves, refreshes or retrieves the record.
 */
export interface FormRecordEntity {
  /** The table's logical name from `entity.getEntityName()`; an empty or non-text host answer is `HOST_RESULT_INVALID`. */
  entityName(): string;
  /** The record GUID from `entity.getId()`, lower-case without braces. A host answer that is not a non-nil GUID is `HOST_RESULT_INVALID`. */
  id(): string;
  /** A reference to the record from `entity.getEntityReference()`. A host answer that is not a valid reference is `HOST_RESULT_INVALID`. */
  reference(): EntityRef<string>;
  /** The primary column value from `entity.getPrimaryAttributeValue()`, as the host text (display evidence, possibly formatted). */
  primaryAttributeValue(): string;
  /** Whether any column of the record changed (`entity.getIsDirty()`). A non-boolean host answer is `HOST_RESULT_INVALID`. */
  isDirty(): boolean;
  /** Whether all table data is valid (`entity.isValid()`). A non-boolean host answer is `HOST_RESULT_INVALID`. */
  isValid(): boolean;
  /** The XML the host would send on save (`entity.getDataXml()`); only changed or always-submit columns appear. */
  dataXml(): string;
}

/** The tab content type from `tab.getContentType()` and accepted by `tab.setContentType()`. Unified Interface only. */
export type TabContentType = 'cardSections' | 'singleComponent';

/** A navigation item of `formContext.ui.navigation.items`, read and set through its documented members. */
export interface NavigationItemHandle {
  /** The name the caller used to look the item up. */
  readonly name: string;
  /** The item id from `navigationItem.getId()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getId(): string;
  /** The item label from `navigationItem.getLabel()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getLabel(): string;
  /** Sets the label with `navigationItem.setLabel()`. A non-string or label over 4,096 characters is `XRM_ARGUMENT_INVALID`. */
  setLabel(label: string): void;
  /** Reads `navigationItem.getVisible()`; `true` only when the host answers `true`. */
  getVisible(): boolean;
  /** Shows or hides the item with `navigationItem.setVisible()`. A non-boolean is `XRM_ARGUMENT_INVALID`. */
  setVisible(visible: boolean): void;
  /** Moves focus to the item with `navigationItem.setFocus()`. */
  setFocus(): void;
}

/** An item of the form selector (`formContext.ui.formSelector`), read through its documented members. */
export interface FormSelectorItemHandle {
  /** The form id from `item.getId()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getId(): string;
  /** The form label from `item.getLabel()`; a non-text host answer is `HOST_RESULT_INVALID`. */
  getLabel(): string;
  /** Reads `item.getVisible()`; `true` only when the host answers `true`. */
  getVisible(): boolean;
  /** Shows or hides the item with `item.setVisible()`. A non-boolean is `XRM_ARGUMENT_INVALID`. */
  setVisible(visible: boolean): void;
  /** Navigates to the form with `formItem.navigate()`, which takes no arguments and returns nothing. A missing host method is `HOST_CAPABILITY_UNAVAILABLE`. */
  navigate(): void;
}

/** The form selector: the current form and the items the host lists by name. The host answers no current item when only one form exists. */
export interface FormSelectorHandle {
  /** The current form item from `formSelector.getCurrentItem()`, or `undefined` when the host answers no item (one form only). */
  getCurrentItem(): FormSelectorItemHandle | undefined;
  /** The items the host lists, looked up by name with `formSelector.items.get(name)`. */
  readonly items: {
    /** Returns the named item, or `undefined` when the host lists none under that name. */
    get(name: string): FormSelectorItemHandle | undefined;
  };
}
