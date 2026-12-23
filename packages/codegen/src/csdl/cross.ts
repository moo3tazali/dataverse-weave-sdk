/**
 * JSON-metadata / CSDL cross-validation (planning/13, 41): the entity-metadata IR stays authoritative; when the CSDL document is read,
 * the facts that become URLs or `$select` names in generated code must agree with it. Disagreement fails generation with a stable code
 * and per-fact paths; nothing is reconciled by guessing.
 */
import { fail } from '../errors.js';
import type { AttributeIr, SchemaIr } from '../ir/schema.js';
import { compareCodeUnits } from '../util/json.js';
import type { CsdlEntityType, CsdlModel } from './parse.js';

const MAX_REPORTED = 25;

/** Entity types of the document by unqualified name. A name held by more than one type is ambiguous, and the callers below never guess between them. */
export function typesByName(model: CsdlModel): Map<string, CsdlEntityType[]> {
  const byName = new Map<string, CsdlEntityType[]>();
  for (const type of model.entityTypes.values()) {
    const list = byName.get(type.name) ?? [];
    list.push(type);
    byName.set(type.name, list);
  }
  return byName;
}

/** A type followed by its base types, nearest first. A cycle in the document ends the walk. */
export function typeChain(model: CsdlModel, type: CsdlEntityType): CsdlEntityType[] {
  const chain: CsdlEntityType[] = [];
  const seen = new Set<string>();
  for (let current: CsdlEntityType | undefined = type; current !== undefined && !seen.has(current.qualifiedName); current = current.baseType === undefined ? undefined : model.entityTypes.get(current.baseType)) {
    seen.add(current.qualifiedName);
    chain.push(current);
  }
  return chain;
}

function lookup<Value>(model: CsdlModel, type: CsdlEntityType, pick: (type: CsdlEntityType) => Value | undefined): Value | undefined {
  const seen = new Set<string>();
  let current: CsdlEntityType | undefined = type;
  while (current !== undefined && !seen.has(current.qualifiedName)) {
    const found = pick(current);
    if (found !== undefined) return found;
    seen.add(current.qualifiedName);
    current = current.baseType === undefined ? undefined : model.entityTypes.get(current.baseType);
  }
  return undefined;
}

/**
 * The Edm types a column kind may have in `$metadata` (OData CSDL 4.01 section 3.3; Dataverse maps whole numbers to Int32, currency and decimals to Decimal, floating point to Double). Only kinds with an
 * unambiguous scalar mapping are checked: the check exists because a wrong width or category changes how a value is held (an Int64 read as a number loses digits), so a contradiction stops generation.
 * Choice columns are Int32 (or an enum type of the document); multi-select and lookup-wrapper types are not asserted.
 */
const EDM_TYPES: Readonly<Record<string, readonly string[]>> = {
  string: ['Edm.String'], memo: ['Edm.String'], boolean: ['Edm.Boolean'], integer: ['Edm.Int32'], bigint: ['Edm.Int64'],
  double: ['Edm.Double', 'Edm.Single'], decimal: ['Edm.Decimal'], money: ['Edm.Decimal'], guid: ['Edm.Guid'],
};
function scalarProblem(model: CsdlModel, attribute: AttributeIr, type: string): string | undefined {
  if (attribute.kind === 'datetime') return (attribute.behavior === 'DateOnly' ? ['Edm.Date', 'Edm.DateTimeOffset'] : ['Edm.DateTimeOffset']).includes(type) ? undefined : `its date-time column is typed ${type}`;
  if (attribute.kind === 'choice') return type === 'Edm.Int32' || model.enumTypes.has(type) ? undefined : `its choice column is typed ${type}`;
  const expected = EDM_TYPES[attribute.kind];
  return expected === undefined || expected.includes(type) ? undefined : `its ${attribute.kind} column is typed ${type}, not ${expected.join(' or ')}`;
}

/** A navigation property of declared type `declared` (collection or single) can hold `target` when `declared` is the target type or one of its base types (`ownerid` is a `principal`). */
function navigationProblem(model: CsdlModel, declared: string, target: string, collection: boolean): string | undefined {
  const match = /^Collection\((.+)\)$/.exec(declared);
  if ((match !== null) !== collection) return collection ? 'it is single-valued in the document but collection-valued in the metadata' : 'it is a collection in the document but single-valued in the metadata';
  const named = match === null ? declared : match[1] as string;
  const candidates = [...model.entityTypes.values()].filter((type) => type.name === target);
  if (candidates.length !== 1) return undefined;
  const seen = new Set<string>();
  for (let current: CsdlEntityType | undefined = candidates[0]; current !== undefined && !seen.has(current.qualifiedName); current = current.baseType === undefined ? undefined : model.entityTypes.get(current.baseType)) {
    if (current.qualifiedName === named) return undefined;
    seen.add(current.qualifiedName);
  }
  return `it targets ${named}, not ${target}`;
}

/** Throws `CODEGEN_CSDL_MISMATCH` listing (sorted, bounded) every disagreement between the selected-entity IR and the CSDL document. */
export function crossValidate(model: CsdlModel, ir: SchemaIr): void {
  const byName = typesByName(model);
  const problems: string[] = [];
  for (const entity of ir.entities) {
    const types = byName.get(entity.logicalName);
    if (types === undefined || types.length !== 1) {
      problems.push(`${entity.logicalName}: ${types === undefined ? 'the entity type is not defined in the CSDL document' : 'the entity type is defined in more than one namespace'}`);
      continue;
    }
    const type = types[0] as CsdlEntityType;
    const setType = model.entitySets.get(entity.entitySetName);
    if (setType === undefined) problems.push(`${entity.logicalName}: entity set ${entity.entitySetName} is not exposed by the CSDL document`);
    else if (setType !== type.qualifiedName) problems.push(`${entity.logicalName}: entity set ${entity.entitySetName} exposes ${setType}, not ${type.qualifiedName}`);
    const sets = [...model.entitySets].filter(([, exposed]) => exposed === type.qualifiedName).map(([name]) => name);
    if (setType !== undefined && sets.length > 0 && !sets.includes(entity.entitySetName)) problems.push(`${entity.logicalName}: the CSDL entity set differs from ${entity.entitySetName}`);
    const hasProperty = (name: string): boolean => lookup(model, type, (candidate) => candidate.properties.get(name)) !== undefined;
    const hasNavigation = (name: string): boolean => lookup(model, type, (candidate) => candidate.navigations.get(name)) !== undefined;
    if (!hasProperty(entity.primaryIdAttribute)) problems.push(`${entity.logicalName}.${entity.primaryIdAttribute}: the primary id property is not exposed`);
    const navigation = (name: string) => lookup(model, type, (candidate) => candidate.navigations.get(name));
    for (const relationship of entity.relationships) {
      const found = navigation(relationship.navigation);
      if (found === undefined) { problems.push(`${entity.logicalName}.${relationship.navigation}: the navigation property is not exposed`); continue; }
      const problem = navigationProblem(model, found.type, relationship.target, relationship.kind !== 'many-to-one');
      if (problem !== undefined) problems.push(`${entity.logicalName}.${relationship.navigation}: ${problem}`);
    }
    for (const attribute of entity.attributes) {
      if (attribute.kind === 'file' || attribute.kind === 'image') continue;
      if (attribute.kind === 'lookup') {
        if (attribute.read && !hasProperty(`_${attribute.logicalName}_value`)) problems.push(`${entity.logicalName}.${attribute.logicalName}: the lookup value property _${attribute.logicalName}_value is not exposed`);
        if (attribute.read) { const wrapper = lookup(model, type, (candidate) => candidate.properties.get(`_${attribute.logicalName}_value`)); if (wrapper !== undefined && wrapper.type !== 'Edm.Guid') problems.push(`${entity.logicalName}.${attribute.logicalName}: the lookup value property is typed ${wrapper.type}, not Edm.Guid`); }
        for (const target of attribute.targets ?? []) {
          const found = target.navigation === undefined ? undefined : navigation(target.navigation);
          const problem = found === undefined ? undefined : navigationProblem(model, found.type, target.entity, false);
          if (problem !== undefined) problems.push(`${entity.logicalName}.${attribute.logicalName}: the lookup navigation property ${target.navigation} is invalid: ${problem}`);
        }
        for (const target of attribute.targets ?? []) if (target.navigation !== undefined && !hasNavigation(target.navigation)) problems.push(`${entity.logicalName}.${attribute.logicalName}: the lookup navigation property ${target.navigation} is not exposed`);
      } else if (attribute.read) {
        const property = lookup(model, type, (candidate) => candidate.properties.get(attribute.logicalName));
        if (property === undefined) problems.push(`${entity.logicalName}.${attribute.logicalName}: the property is not exposed`);
        else { const problem = scalarProblem(model, attribute, property.type); if (problem !== undefined) problems.push(`${entity.logicalName}.${attribute.logicalName}: ${problem}`); }
      }
    }
  }
  if (problems.length === 0) return;
  problems.sort(compareCodeUnits);
  const shown = problems.slice(0, MAX_REPORTED);
  throw fail('metadata', 'CODEGEN_CSDL_MISMATCH', `The CSDL document and the entity metadata disagree (${problems.length} fact${problems.length === 1 ? '' : 's'}): ${shown.join('; ')}${problems.length > shown.length ? `; and ${problems.length - shown.length} more` : ''}.`);
}
