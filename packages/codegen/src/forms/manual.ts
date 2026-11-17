/**
 * Manual form declarations (planning 13: checked manual form descriptors are the v1 source). The consumer states which attributes, controls,
 * tabs, sections, quick views and subgrids a form has; codegen correlates them with the selected entities and refuses anything a host form
 * cannot hold. No form metadata is ever invented or fetched: a form is exactly what the config says, validated.
 */
import { fail } from '../errors.js';
import { FORM_NAME, MEMBER_NAME, IR_FORM_LIMITS, LOGICAL_NAME, validateIr, type FormIr, type SchemaIr } from '../ir/schema.js';
import { compareCodeUnits } from '../util/json.js';
import { deriveFormFromXml, type FormXmlSource } from './formxml.js';

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);
const invalid = (at: string, reason: string) => fail('configuration', 'CODEGEN_FORM_INVALID', `Form declaration is invalid at ${at}: ${reason}.`);
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

function keysOf(value: unknown, at: string, allowed?: readonly string[]): string[] {
  if (!isRec(value)) throw invalid(at, 'expected an object');
  const keys = Object.keys(value);
  if (keys.length > IR_FORM_LIMITS.maxMembers) throw invalid(at, 'too many members');
  for (const key of keys) {
    if (UNSAFE.has(key)) throw invalid(`${at}.${key}`, 'reserved name');
    if (allowed && !allowed.includes(key)) throw invalid(`${at}.${key}`, 'unknown field');
  }
  return keys.sort(compareCodeUnits);
}
function text(value: unknown, at: string, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw invalid(at, 'invalid name');
  return value;
}
function list(value: unknown, at: string, pattern: RegExp, max: number = IR_FORM_LIMITS.maxMembers, nonEmpty = false): string[] {
  if (!Array.isArray(value) || value.length > max || (nonEmpty && value.length === 0)) throw invalid(at, 'expected a bounded array of names');
  return value.map((entry, index) => text(entry, `${at}[${index}]`, pattern));
}

/** Turns one config form object into the normalized, sorted FormIr. Cross references are checked later against the selected entities. */
export function readFormConfig(value: unknown, at: string): FormIr {
  const source = value as Rec;
  keysOf(source, at, ['name', 'entity', 'id', 'attributes', 'partyLists', 'controls', 'tabs', 'quickViews', 'subgrids']);
  const attributes = (() => {
    if (!Array.isArray(source.attributes) || source.attributes.length > IR_FORM_LIMITS.maxMembers) throw invalid(`${at}.attributes`, 'expected an array of attributes');
    return source.attributes.map((entry, index) => {
      if (typeof entry === 'string') return { name: text(entry, `${at}.attributes[${index}]`, LOGICAL_NAME) };
      keysOf(entry, `${at}.attributes[${index}]`, ['name', 'settable']);
      const item = entry as Rec;
      if (item.settable !== undefined && item.settable !== false) throw invalid(`${at}.attributes[${index}].settable`, 'only false can be declared');
      return { name: text(item.name, `${at}.attributes[${index}].name`, LOGICAL_NAME), ...(item.settable === false ? { settable: false as const } : {}) };
    }).sort((left, right) => compareCodeUnits(left.name, right.name));
  })();
  const partyLists = source.partyLists === undefined ? [] : keysOf(source.partyLists, `${at}.partyLists`).map((name) => ({ name: text(name, `${at}.partyLists.${name}`, MEMBER_NAME), targets: list((source.partyLists as Rec)[name], `${at}.partyLists.${name}`, LOGICAL_NAME, 64, true).sort(compareCodeUnits) }));
  const controls = source.controls === undefined ? [] : keysOf(source.controls, `${at}.controls`).map((name) => {
    const attribute = (source.controls as Rec)[name];
    if (attribute !== null && typeof attribute !== 'string') throw invalid(`${at}.controls.${name}`, 'expected an attribute name or null');
    return { name: text(name, `${at}.controls.${name}`, MEMBER_NAME), ...(attribute === null ? {} : { attribute: text(attribute, `${at}.controls.${name}`, MEMBER_NAME) }) };
  });
  const tabs = source.tabs === undefined ? [] : keysOf(source.tabs, `${at}.tabs`).map((tab) => ({
    name: text(tab, `${at}.tabs.${tab}`, MEMBER_NAME),
    sections: keysOf((source.tabs as Rec)[tab], `${at}.tabs.${tab}`).map((section) => ({ name: text(section, `${at}.tabs.${tab}.${section}`, MEMBER_NAME), controls: list(((source.tabs as Rec)[tab] as Rec)[section], `${at}.tabs.${tab}.${section}`, MEMBER_NAME) })),
  }));
  const quickViews = source.quickViews === undefined ? [] : keysOf(source.quickViews, `${at}.quickViews`).map((name) => {
    const view = (source.quickViews as Rec)[name];
    keysOf(view, `${at}.quickViews.${name}`, ['entity', 'fields']);
    return { name: text(name, `${at}.quickViews.${name}`, MEMBER_NAME), entity: text((view as Rec).entity, `${at}.quickViews.${name}.entity`, LOGICAL_NAME), fields: list((view as Rec).fields, `${at}.quickViews.${name}.fields`, LOGICAL_NAME, IR_FORM_LIMITS.maxMembers, true).sort(compareCodeUnits) };
  });
  const subgrids = source.subgrids === undefined ? [] : keysOf(source.subgrids, `${at}.subgrids`).map((name) => {
    const target = (source.subgrids as Rec)[name];
    if (target !== null && typeof target !== 'string') throw invalid(`${at}.subgrids.${name}`, 'expected a target entity name or null');
    return { name: text(name, `${at}.subgrids.${name}`, MEMBER_NAME), ...(target === null ? {} : { target: text(target, `${at}.subgrids.${name}`, LOGICAL_NAME) }) };
  });
  const id = source.id === undefined ? undefined : text(typeof source.id === 'string' ? source.id.toLowerCase() : source.id, `${at}.id`, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  return { name: text(source.name, `${at}.name`, FORM_NAME), entity: text(source.entity, `${at}.entity`, LOGICAL_NAME), ...(id === undefined ? {} : { id }), attributes, partyLists, controls, tabs, quickViews, subgrids };
}

/**
 * Attaches the declared forms to a metadata IR and validates the result as a whole. A failure is a configuration problem, not a corrupt snapshot.
 * Manual forms and FormXML-derived forms share one namespace and one validation; FormXML notes (what stayed opaque) are appended to `notes`.
 */
export function withForms(ir: SchemaIr, forms: readonly FormIr[] | undefined, sources: readonly FormXmlSource[] = [], notes: string[] = []): SchemaIr {
  const base: SchemaIr = { irVersion: ir.irVersion, selection: ir.selection, naming: ir.naming, entities: ir.entities, targets: ir.targets, choices: ir.choices, diagnostics: ir.diagnostics, ...(ir.operations === undefined ? {} : { operations: ir.operations }), ...(ir.facets === undefined ? {} : { facets: ir.facets }), ...(ir.labelLanguage === undefined ? {} : { labelLanguage: ir.labelLanguage }) };
  if (forms === undefined) return base;
  const byName = new Map(ir.entities.map((entity) => [entity.logicalName, entity]));
  const derived = sources.map((source) => deriveFormFromXml(source, byName));
  for (const item of derived) notes.push(...item.notes);
  const ordered = [...forms, ...derived.map((item) => item.form)].sort((left, right) => compareCodeUnits(left.name.toLowerCase(), right.name.toLowerCase()));
  try { return validateIr({ ...base, forms: ordered }); }
  catch (error) {
    const message = error instanceof Error ? error.message.replace(/^Snapshot is invalid at /, 'Form declaration is invalid at ').replace(/\. Regenerate from live metadata or restore the reviewed snapshot\.$/, '.') : 'invalid';
    throw fail('configuration', 'CODEGEN_FORM_INVALID', message);
  }
}
