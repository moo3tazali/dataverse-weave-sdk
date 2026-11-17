/**
 * Grid and subgrid handles. A selected row is lightweight host evidence (a normalized EntityRef plus the host's primary-name text), never a
 * retrieved record: no ETag, formatted value, exact numeric or complete row is ever invented here. Fetch the row with `xrm.client`.
 */
import { applied, call, disposer, has, isObject, part, read, type Disposer } from './host.js';
import { xrmError, capabilityUnavailable, invalidResult, invalidArgument } from './errors.js';
import { guidOf, hostGuid, isText, refOf } from './values.js';

type Rec = Readonly<Record<string, unknown>>;

/** The GridControl behind a ribbon/grid event context or the control itself. */
export function gridControl(context: unknown): unknown {
  if (has(context, 'getGrid')) return context;
  if (has(context, 'getFormContext')) {
    const control = call<unknown>(context, 'getFormContext');
    if (has(control, 'getGrid')) return control;
  }
  throw xrmError('HOST_CONTEXT_INVALID', 'grid');
}

function gridOf(control: unknown, operation: string): unknown {
  const grid = call<unknown>(control, 'getGrid');
  if (!isObject(grid)) throw capabilityUnavailable(operation);
  return grid;
}

/** Items of a host collection (`getSelectedRows`, `getRows`), read through its documented `get()`. */
function itemsOf(control: unknown, method: 'getSelectedRows' | 'getRows', operation: string): readonly unknown[] {
  const rows = call<unknown>(gridOf(control, operation), method);
  const list = isObject(rows) ? call<unknown>(rows, 'get') : undefined;
  if (!Array.isArray(list)) throw invalidResult(operation);
  return list;
}

/** A host string that must be non-empty text; anything else is a host result error for the operation. */
function textOf(value: unknown, operation: string): string {
  if (typeof value !== 'string' || value === '') throw invalidResult(operation);
  return value;
}

/** A documented String host value, such as `gridEntity.getPrimaryAttributeValue()`; an empty string is valid, a non-string is a host result error. */
function stringOf(value: unknown, operation: string): string {
  if (typeof value !== 'string') throw invalidResult(operation);
  return value;
}

/**
 * The logical names of a row entity's columns: `gridEntity.columns.get()` returns the GridAttribute objects and each `getName()` returns the
 * logical name. Cell values are never read.
 */
function columnNamesOf(entity: object): readonly string[] {
  const columns = call<unknown>(part(entity, 'columns'), 'get');
  if (!Array.isArray(columns)) throw invalidResult('grid.columnNames');
  return Object.freeze(columns.map((column) => {
    if (!isObject(column)) throw invalidResult('grid.columnNames');
    return textOf(call(column, 'getName'), 'grid.columnNames');
  }));
}

function viewSelectorOf(control: unknown): unknown {
  const selector = call<unknown>(control, 'getViewSelector');
  if (!isObject(selector)) throw capabilityUnavailable('grid.viewSelector');
  return selector;
}

/**
 * `target` is the descriptor entity name when one was supplied (every selected row must match it); without one the evidence stays explicitly
 * dynamic. A row whose reference is not a valid EntityRef is a host result error, never a guess.
 */
export function createGrid(control: unknown, target?: string): Rec {
  const row = (host: unknown, operation: string): Rec => {
    /* GridRow.data and GridRowData.entity are the documented properties; getData() and getEntity() are deprecated and never called. */
    const entity = part(part(host, 'data'), 'entity');
    const ref = refOf(call<unknown>(entity, 'getEntityReference'));
    if (ref === undefined || (target !== undefined && ref.entity !== target)) throw invalidResult(operation);
    return Object.freeze({
      entity: ref.entity, id: ref.id, ref,
      /* Lazy reads of the documented GridEntity members; the row never derives these from the reference name. */
      primaryAttributeValue: () => stringOf(call(entity, 'getPrimaryAttributeValue'), 'grid.primaryAttributeValue'),
      columnNames: () => columnNamesOf(entity),
    });
  };
  const handle = {
    selectedRows: () => Object.freeze(itemsOf(control, 'getSelectedRows', 'grid.selectedRows').map((entry) => row(entry, 'grid.selectedRows'))),
    selectedCount: () => itemsOf(control, 'getSelectedRows', 'grid.selectedCount').length,
    rows: () => Object.freeze(itemsOf(control, 'getRows', 'grid.rows').map((entry) => row(entry, 'grid.rows'))),
    get rowCount(): number {
      const count = call<unknown>(gridOf(control, 'grid.rowCount'), 'getTotalRecordCount');
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw invalidResult('grid.rowCount');
      return count;
    },
    refresh: () => { call(control, 'refresh'); },
    onLoad(handler: unknown): Disposer {
      if (typeof handler !== 'function') throw invalidArgument('grid.onLoad');
      call(control, 'addOnLoad', handler);
      return disposer(() => { call(control, 'removeOnLoad', handler); });
    },
    entityName: () => textOf(call(control, 'getEntityName'), 'grid.entityName'),
    fetchXml: () => textOf(call(control, 'getFetchXml'), 'grid.fetchXml'),
    url: () => textOf(call(control, 'getUrl'), 'grid.url'),
    relationship(): Rec | null {
      const relationship = call<unknown>(control, 'getRelationship');
      if (relationship === null || relationship === undefined) return null;
      const attributeName = textOf(read(relationship, 'attributeName', 'grid.relationship'), 'grid.relationship');
      const navigationPropertyName = textOf(read(relationship, 'navigationPropertyName', 'grid.relationship'), 'grid.relationship');
      return Object.freeze({ attributeName, navigationPropertyName });
    },
    refreshRibbon: () => { call(control, 'refreshRibbon'); },
    /* GridControl.getGridType(): 1 is a home-page grid, 2 a subgrid; any other host value is a result error, never guessed. */
    gridType: () => {
      const value = call<unknown>(control, 'getGridType');
      if (value === 1) return 'home-page';
      if (value === 2) return 'subgrid';
      throw invalidResult('grid.gridType');
    },
    openRelatedGrid: () => { call(control, 'openRelatedGrid'); },
    /* control.getParent() returns the section object; only its getName() string leaves the SDK. */
    parentSectionName: () => {
      const section = call<unknown>(control, 'getParent');
      if (!isObject(section)) throw capabilityUnavailable('grid.parentSectionName');
      return textOf(call(section, 'getName'), 'grid.parentSectionName');
    },
    /* Control.getName() and getControlType() are documented strings; a non-string or empty host value is HOST_RESULT_INVALID. */
    name: () => textOf(call(control, 'getName'), 'grid.name'),
    controlType: () => textOf(call(control, 'getControlType'), 'grid.controlType'),
    disabled: () => applied(call(control, 'getDisabled'), 'grid.disabled'),
    setDisabled(disabled: boolean): void {
      if (typeof disabled !== 'boolean') throw invalidArgument('grid.setDisabled');
      call(control, 'setDisabled', disabled);
    },
    /* Control.getVisible() and setVisible() are documented booleans; a non-boolean host value is HOST_RESULT_INVALID. */
    getVisible: () => applied(call(control, 'getVisible'), 'grid.getVisible'),
    setVisible(visible: boolean): void {
      if (typeof visible !== 'boolean') throw invalidArgument('grid.setVisible');
      call(control, 'setVisible', visible);
    },
    setFocus: (): void => { call(control, 'setFocus'); },
    viewSelector(): Rec {
      const selector = viewSelectorOf(control);
      return Object.freeze({
        current: () => {
          const ref = refOf(call(selector, 'getCurrentView'));
          if (ref === undefined) throw invalidResult('grid.viewSelector.current');
          return ref;
        },
        isVisible: () => call<unknown>(selector, 'isVisible') === true,
        setCurrent: (view: unknown) => {
          const id = isObject(view) ? guidOf((view as Rec).id) : undefined;
          const entity = isObject(view) ? (view as Rec).entity : undefined;
          if (id === undefined || !isText(entity, 256)) throw invalidArgument('grid.viewSelector.setCurrent');
          call(selector, 'setCurrentView', { id: hostGuid(id), entityType: entity });
        },
      });
    },
  };
  return Object.freeze(handle);
}
