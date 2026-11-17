import { fail } from '../errors.js';
import { diagnosticKey, type EntityHeaderIr, type SchemaIr } from '../ir/schema.js';
import { canonicalCompact, compareCodeUnits } from '../util/json.js';

/** Facets are derived from the email activity and its party relationships; no other table can change them. */
const FACET_SOURCES = new Set(['email', 'activityparty']);

const same = (left: unknown, right: unknown) => canonicalCompact(left ?? null) === canonicalCompact(right ?? null);

/**
 * Merges freshly read metadata for one selected table into the saved snapshot (CG-19, CG-28). Entities other than the target
 * keep their snapshot content. Shared artifacts (choices, lookup targets, facets, diagnostics) are recomputed from the merged
 * entities. A shared artifact that cannot be recomputed from snapshot plus fresh data is an error: full generation is never
 * silently widened.
 */
export function mergeTargeted(snapshot: SchemaIr, fresh: SchemaIr, target: string): SchemaIr {
  const freshEntity = fresh.entities.find((entity) => entity.logicalName === target);
  if (freshEntity === undefined || fresh.entities.length !== 1) throw fail('metadata', 'CODEGEN_ENTITY_NOT_FOUND', `The environment metadata did not return the entity ${target}.`);
  if (FACET_SOURCES.has(target) && !same(fresh.facets, snapshot.facets)) throw sharedDependency('the schema-level email facets');
  // Strip-mode names depend on the environment-wide prefix list; a changed list would rename tables this run does not read (P7-012).
  if (snapshot.naming.publisherPrefix === 'strip' && !same(fresh.naming.prefixes, snapshot.naming.prefixes)) throw sharedDependency('the publisher prefix list used to strip names');

  const others = snapshot.entities.filter((entity) => entity.logicalName !== target);
  const entities = [...others, freshEntity].sort((left, right) => compareCodeUnits(left.logicalName, right.logicalName));
  const domainsOf = (list: readonly { readonly attributes: readonly { readonly domain?: string }[] }[]) => new Set(list.flatMap((entity) => entity.attributes.flatMap((attribute) => (attribute.domain === undefined ? [] : [attribute.domain]))));
  const usedByOthers = domainsOf(others);
  const touchedByTarget = new Set([...domainsOf(snapshot.entities.filter((entity) => entity.logicalName === target)), ...domainsOf([freshEntity])]);
  const freshChoices = new Map(fresh.choices.map((choice) => [choice.id, choice] as const));
  for (const choice of snapshot.choices) {
    // A choice the fresh target no longer uses is absent from the fresh read, so nothing shows it changed: the snapshot copy is kept (DW-REVIEW-002 F2).
    if (usedByOthers.has(choice.id) && touchedByTarget.has(choice.id) && freshChoices.has(choice.id) && !same(freshChoices.get(choice.id), choice)) throw sharedDependency(`the global choice ${choice.id}`);
  }
  const choiceById = new Map([...snapshot.choices, ...fresh.choices].map((choice) => [choice.id, choice] as const));
  const used = new Set(entities.flatMap((entity) => entity.attributes.flatMap((attribute) => (attribute.domain === undefined ? [] : [attribute.domain]))));
  const choices = [...used].sort(compareCodeUnits).map((id) => {
    const choice = choiceById.get(id);
    if (choice === undefined) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `The choice ${id} is used but has no metadata.`);
    return choice;
  });

  const headers = new Map<string, EntityHeaderIr>();
  for (const header of [...snapshot.targets, ...fresh.targets, ...entities]) headers.set(header.logicalName, { logicalName: header.logicalName, entitySetName: header.entitySetName, primaryIdAttribute: header.primaryIdAttribute });
  const referenced = new Set(entities.flatMap((entity) => entity.attributes.flatMap((attribute) => (attribute.targets ?? []).map((target) => target.entity))));
  const selectedNames = new Set(entities.map((entity) => entity.logicalName));
  const targets = [...referenced].filter((name) => !selectedNames.has(name)).sort(compareCodeUnits).map((name) => {
    const header = headers.get(name);
    if (header === undefined) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Lookup target ${name} has no metadata.`);
    return header;
  });

  const diagnostics = [...snapshot.diagnostics.filter((entry) => entry.entity !== target), ...fresh.diagnostics.filter((entry) => entry.entity === target)]
    .sort((left, right) => compareCodeUnits(diagnosticKey(left), diagnosticKey(right)));
  return {
    irVersion: snapshot.irVersion,
    selection: snapshot.selection,
    naming: snapshot.naming,
    entities,
    targets,
    choices,
    diagnostics,
    ...(snapshot.operations === undefined ? {} : { operations: snapshot.operations }),
    ...(snapshot.facets === undefined ? {} : { facets: snapshot.facets }),
    ...(snapshot.labelLanguage === undefined ? {} : { labelLanguage: snapshot.labelLanguage }),
  };
}

/**
 * Kept tables whose lookups or relationships point at the target (CG-23). A targeted run reads only the target, so these tables keep
 * their snapshot content even when the target's relationships changed. Sorted; empty when no other table references the target.
 */
export function staleDependents(snapshot: SchemaIr, target: string): string[] {
  return snapshot.entities
    .filter((entity) => entity.logicalName !== target)
    .filter((entity) => entity.relationships.some((relationship) => relationship.target === target)
      || entity.attributes.some((attribute) => (attribute.targets ?? []).some((lookup) => lookup.entity === target)))
    .map((entity) => entity.logicalName)
    .sort(compareCodeUnits);
}

function sharedDependency(what: string) {
  return fail('state', 'CODEGEN_TARGET_SHARED', `Targeted regeneration cannot update ${what}: other configured tables that use it are known only from the saved snapshot. Run dvwe generate (full) to refresh every table.`);
}
