/**
 * FormXML ingestion (planning 12/13, SHOULD path of 21). A published form's `FormXml` becomes the same statically known membership
 * (`FormIr`) the manual declarations produce, so everything downstream (validation, emission, `defineForm`) is shared.
 *
 * Contract relied on (Microsoft Learn, retrieved 2026-10-06; see docs/xrm/formxml.md for the exact sources):
 *  - the FormXml schema: `form > tabs > tab > columns > column > sections > section > rows > row > cell > control`, plus `header`,
 *    `footer` (rows of cells of controls) and `hiddencontrols > data`; attributes `id`, `name`, `classid`, `datafieldname`,
 *    `isunbound`, `indicationOfSubgrid`; subgrid parameter `TargetEntityType`;
 *  - the documented ClassId table of the `control` element;
 *  - the SystemForm property mapping (`FormXml` is `<form>`, `FormId` is `<formid>`).
 *
 * Deliberately NOT interpreted (and never guessed): events, navigation, display conditions, form libraries, custom control parameters,
 * quick view targets (the fields come from a different form), party list targets (they come from attribute metadata) and any control
 * whose ClassId is not a documented field control. Those controls stay addressable but opaque: a control with no attribute binding.
 * The reader is the shared hardened XML scanner (no DTD, no entities, bounded), never a regular expression over the document.
 */
import { fail } from '../errors.js';
import { FORM_NAME, IR_FORM_LIMITS, LOGICAL_NAME, MEMBER_NAME, HOST_FORM_KINDS, type EntityIr, type FormIr } from '../ir/schema.js';
import { readXml, FORMXML_PROFILE, type XmlElement } from '../csdl/xml.js';
import { compareCodeUnits } from '../util/json.js';

/** Documented ClassIds (uppercase, no braces) of the `control` element reference. Only these field controls are bound to an attribute. */
const FIELD_CLASS_IDS: ReadonlySet<string> = new Set([
  'B0C6723A-8503-4FD7-BB28-C8A06AC933C2', // CheckBoxControl
  '5B773807-9FB2-42DB-97C3-7A91EFF8ADFF', // DateTimeControl
  'C3EFE0C3-0EC6-42BE-8349-CBD9079DFD8E', // DecimalControl
  'AA987274-CE4E-4271-A803-66164311A958', // DurationControl
  'ADA2203E-B4CD-49BE-9DDF-234642B43B52', // EmailAddressControl
  '0D2C745A-E5A8-4C8F-BA63-C6D3BB604660', // FloatControl
  'C6D124CA-7EDA-4A60-AEA9-7FB8D318B68F', // IntegerControl
  '270BD3DB-D9AF-4782-9025-509E298DEC0A', // LookupControl
  '533B9E00-756B-4312-95A0-DC888637AC78', // MoneyControl
  '8C10015A-B339-4982-9474-A95FE05631A5', // PhoneNumberControl
  '3EF39988-22BB-4F0B-BBBE-64B5A3748AEE', // PicklistControl
  '5D68B988-0661-4DB2-BC3E-17598AD3BE6C', // PicklistStatusControl
  '67FAC785-CD58-4F9F-ABB3-4B7DDC6ED5ED', // RadioControl
  'F3015350-44A2-4AA0-97B5-00166532B5E9', // RegardingControl
  'E0DECE4B-6FC8-4A8F-A065-082708572369', // TextAreaControl
  '4273EDBD-AC1D-40D3-9FB2-095C621B552D', // TextBoxControl
  '7C624A0B-F59E-493D-9583-638D34759266', // TimeZonePicklistControl
  '71716B6C-711E-476C-8AB8-5D11542BFB47', // UrlControl
]);
const GRID_CLASS_ID = 'E7A81278-8635-4D9E-8D4D-59480B391C5B'; // GridControl
const PARTY_LIST_CLASS_ID = 'CBFB742C-14E7-4A17-96BB-1A13F7F64AA2'; // PartyListControl
const GUID = /^\{?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\}?$/i;

/** One form read from a FormXML file, plus the manual additions FormXML alone cannot express. */
export interface FormXmlSource {
  readonly name: string;
  readonly entity: string;
  /** The FormXML document text (already read, bounded and decoded by the caller). */
  readonly xml: string;
  /** Config-relative file path, used in messages only. */
  readonly file: string;
  readonly id?: string;
  readonly partyLists: FormIr['partyLists'];
  readonly quickViews: FormIr['quickViews'];
}

export interface FormXmlDerivation {
  readonly form: FormIr;
  /** Deterministic, human-readable notes about what was deliberately left opaque or omitted. */
  readonly notes: readonly string[];
}

const invalid = (source: FormXmlSource, reason: string) => fail('configuration', 'CODEGEN_FORMXML_INVALID', `FormXML ${source.file} (form ${source.name}) is not usable: ${reason}.`);
const named = (element: XmlElement, tag: string): XmlElement[] => element.children.filter((child) => child.name === tag);
const first = (element: XmlElement | undefined, tag: string): XmlElement | undefined => (element === undefined ? undefined : named(element, tag)[0]);
const truthy = (value: string | undefined): boolean => value !== undefined && value.toLowerCase() === 'true';

/** Controls of one `header`, `footer` or `section`: `rows > row > cell > control`, in document order. */
function controlsIn(container: XmlElement): XmlElement[] {
  const found: XmlElement[] = [];
  for (const rows of named(container, 'rows')) for (const row of named(rows, 'row')) for (const cell of named(row, 'cell')) found.push(...named(cell, 'control'));
  return found;
}

function normalizedClass(control: XmlElement): string | undefined {
  const raw = control.attributes.classid;
  if (raw === undefined) return undefined;
  const match = GUID.exec(raw.trim());
  return match === null ? undefined : (match[1] as string).toUpperCase();
}

/** Derives the typed form membership. `entities` is the selected-entity IR; anything outside it is reported, not guessed. */
export function deriveFormFromXml(source: FormXmlSource, entities: ReadonlyMap<string, EntityIr>): FormXmlDerivation {
  if (!FORM_NAME.test(source.name) || !LOGICAL_NAME.test(source.entity)) throw invalid(source, 'the form name or entity name is not valid');
  const entity = entities.get(source.entity);
  if (entity === undefined) throw invalid(source, `${source.entity} is not a selected entity`);
  const fields = new Map(entity.attributes.map((attribute) => [attribute.logicalName, attribute]));
  const root = readXml(source.xml, FORMXML_PROFILE);
  let form = root;
  let formId: string | undefined;
  if (root.name === 'systemform') {
    const inner = first(root, 'form');
    if (inner === undefined) throw invalid(source, 'a systemform document must contain a form element');
    form = inner;
    const raw = first(root, 'formid')?.text;
    if (raw !== undefined && raw !== '') {
      const match = GUID.exec(raw);
      if (match === null) throw invalid(source, 'formid is not a GUID');
      formId = (match[1] as string).toLowerCase();
    }
  } else if (root.name !== 'form') throw invalid(source, `the root element must be form (or systemform wrapping form), found ${root.name}`);
  if (formId !== undefined && source.id !== undefined && formId !== source.id) throw invalid(source, 'the configured id differs from the formid in the document');
  const id = formId ?? source.id;

  const notes: string[] = [];
  const note = (message: string): void => { notes.push(`form ${source.name}: ${message}`); };
  const partyNames = new Set(source.partyLists.map((list) => list.name));
  const attributes = new Set<string>();
  const controls = new Map<string, { name: string; attribute?: string }>();
  const subgrids = new Map<string, { name: string; target?: string }>();
  const limit = IR_FORM_LIMITS.maxMembers;

  /** Registers one control and returns its name when it is addressable. */
  const addControl = (control: XmlElement): string | undefined => {
    const name = control.attributes.id;
    if (name === undefined || !MEMBER_NAME.test(name)) { note(`a control at line ${control.line} has no usable id and was skipped`); return undefined; }
    if (controls.has(name)) throw invalid(source, `control id ${name} appears more than once`);
    if (controls.size >= limit) throw invalid(source, 'too many controls');
    const classId = normalizedClass(control);
    const dataField = control.attributes.datafieldname;
    const unbound = truthy(control.attributes.isunbound);
    if (classId === GRID_CLASS_ID || truthy(control.attributes.indicationOfSubgrid)) {
      const raw = first(first(control, 'parameters'), 'TargetEntityType')?.text.toLowerCase();
      const target = raw !== undefined && LOGICAL_NAME.test(raw) && entities.has(raw) ? raw : undefined;
      if (raw !== undefined && raw !== '' && target === undefined) note(`subgrid ${name} targets ${raw.slice(0, 64)}, which is not a selected entity; its target stays untyped`);
      subgrids.set(name, { name, ...(target === undefined ? {} : { target }) });
      controls.set(name, { name });
      return name;
    }
    if (dataField === undefined || unbound) { controls.set(name, { name }); return name; }
    if (classId === PARTY_LIST_CLASS_ID) {
      if (partyNames.has(dataField)) controls.set(name, { name, attribute: dataField });
      else { controls.set(name, { name }); note(`party list control ${name} (${dataField.slice(0, 64)}) stays opaque; declare partyLists in the config to type it`); }
      return name;
    }
    const attribute = fields.get(dataField);
    const exposable = attribute !== undefined && HOST_FORM_KINDS.has(attribute.kind);
    if (exposable) attributes.add(dataField);
    else note(`control ${name} is bound to ${dataField.slice(0, 64)}, which is not a selected host-exposable field; it stays opaque`);
    if (exposable && classId !== undefined && FIELD_CLASS_IDS.has(classId)) controls.set(name, { name, attribute: dataField });
    else {
      if (exposable) note(`control ${name} (${classId === undefined ? 'no classid' : classId}) is not a documented field control; it stays opaque`);
      controls.set(name, { name });
    }
    return name;
  };

  const tabs = new Map<string, Map<string, string[]>>();
  const tabRoot = first(form, 'tabs');
  for (const tab of tabRoot === undefined ? [] : named(tabRoot, 'tab')) {
    const tabName = tab.attributes.name;
    const sectionsOfTab: XmlElement[] = [];
    for (const columns of named(tab, 'columns')) for (const column of named(columns, 'column')) for (const sections of named(column, 'sections')) sectionsOfTab.push(...named(sections, 'section'));
    const members = new Map<string, string[]>();
    for (const section of sectionsOfTab) {
      const sectionName = section.attributes.name;
      const ids: string[] = [];
      for (const control of controlsIn(section)) { const added = addControl(control); if (added !== undefined) ids.push(added); }
      if (sectionName === undefined || !MEMBER_NAME.test(sectionName)) { note(`a section at line ${section.line} has no usable name; its controls stay form controls only`); continue; }
      if (members.has(sectionName)) throw invalid(source, `section name ${sectionName} appears twice in one tab`);
      members.set(sectionName, ids);
    }
    if (tabName === undefined || !MEMBER_NAME.test(tabName)) { note(`a tab at line ${tab.line} has no usable name; it is not addressable and was skipped`); continue; }
    if (tabs.has(tabName)) throw invalid(source, `tab name ${tabName} appears more than once`);
    tabs.set(tabName, members);
  }
  for (const part of ['header', 'footer']) for (const container of named(form, part)) for (const control of controlsIn(container)) addControl(control);
  for (const hidden of named(form, 'hiddencontrols')) {
    for (const data of named(hidden, 'data')) {
      const dataField = data.attributes.datafieldname;
      const attribute = dataField === undefined ? undefined : fields.get(dataField);
      if (dataField !== undefined && attribute !== undefined && HOST_FORM_KINDS.has(attribute.kind)) attributes.add(dataField);
    }
  }

  const result: FormIr = {
    name: source.name,
    entity: source.entity,
    ...(id === undefined ? {} : { id }),
    attributes: [...attributes].sort(compareCodeUnits).map((name) => ({ name })),
    partyLists: [...source.partyLists].sort((left, right) => compareCodeUnits(left.name, right.name)),
    controls: [...controls.values()].sort((left, right) => compareCodeUnits(left.name, right.name)),
    tabs: [...tabs.entries()].sort(([left], [right]) => compareCodeUnits(left, right)).map(([name, sections]) => ({
      name,
      sections: [...sections.entries()].sort(([left], [right]) => compareCodeUnits(left, right)).map(([sectionName, members]) => ({ name: sectionName, controls: members })),
    })),
    quickViews: [...source.quickViews].sort((left, right) => compareCodeUnits(left.name, right.name)),
    subgrids: [...subgrids.values()].sort((left, right) => compareCodeUnits(left.name, right.name)),
  };
  return { form: result, notes: notes.sort(compareCodeUnits) };
}
