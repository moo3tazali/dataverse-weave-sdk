/**
 * Shared-navigation reconciliation. Dataverse metadata may name ONE single-valued navigation for several targets of one lookup column
 * (`email.acceptingentityid` binds queue and systemuser through one navigation), while the CSDL document types that navigation as ONE of
 * those targets and exposes no partner navigation on the other. The navigation cannot bind the other target, so it is removed from that
 * target only: the target stays in `targets` (readable), the compatible targets are untouched, and the one-to-many partner relationship on
 * the removed target goes with it when the document does not expose it. Every other disagreement stays for `crossValidate`, which runs on the
 * reconciled IR with unchanged strictness. Pure: the same IR and document always give the same result.
 */
import { diagnosticKey, type DiagnosticIr, type EntityIr, type FacetTargetIr, type FacetsIr, type LookupTargetIr, type RelationshipIr, type SchemaIr } from '../ir/schema.js';
import { FACET_LOOKUPS } from '../normalize/facets.js';
import { compareCodeUnits } from '../util/json.js';
import { typeChain, typesByName } from './cross.js';
import type { CsdlEntityType, CsdlModel, CsdlNavigation } from './parse.js';

/** The diagnostic recorded once for each lookup column whose shared navigation was reconciled. */
export const SHARED_NAVIGATION_REASON = 'shared-navigation-reconciled';

/** One target of one lookup column that lost its navigation. */
interface Removal { readonly entity: string; readonly attribute: string; readonly target: string; readonly navigation: string }

/** The entity type with this name, only when exactly one type of the document has it. */
function uniqueType(byName: ReadonlyMap<string, readonly CsdlEntityType[]>, name: string): CsdlEntityType | undefined {
  const found = byName.get(name);
  return found !== undefined && found.length === 1 ? found[0] : undefined;
}

/** The navigation a type exposes, its own or inherited from a base type. */
function navigationOf(model: CsdlModel, type: CsdlEntityType, name: string): CsdlNavigation | undefined {
  for (const current of typeChain(model, type)) {
    const found = current.navigations.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The targets of one shared navigation that the document cannot support. Decided only when the declared type is a single-valued entity
 * type of the document, every target resolves to exactly one type, and the targets split into compatible (the declared type is the target
 * type or one of its base types) and incompatible. Otherwise nothing is reconciled and the strict check reports the lookup.
 */
function incompatibleTargets(model: CsdlModel, byName: ReadonlyMap<string, readonly CsdlEntityType[]>, owner: CsdlEntityType, navigation: string, group: readonly LookupTargetIr[]): string[] {
  const declared = navigationOf(model, owner, navigation);
  if (declared === undefined || declared.type.startsWith('Collection(') || !model.entityTypes.has(declared.type)) return [];
  const resolved = group.map((target) => uniqueType(byName, target.entity));
  if (resolved.some((type) => type === undefined)) return [];
  const compatible = resolved.map((type) => typeChain(model, type as CsdlEntityType).some((candidate) => candidate.qualifiedName === declared.type));
  if (!compatible.some(Boolean) || compatible.every(Boolean)) return [];
  return group.filter((_target, index) => compatible[index] !== true).map((target) => target.entity);
}

/** Removes the navigation of each incompatible shared target from one lookup column. Returns undefined when nothing applies. */
function reconcileLookup(model: CsdlModel, byName: ReadonlyMap<string, readonly CsdlEntityType[]>, owner: CsdlEntityType, targets: readonly LookupTargetIr[]): Map<string, string> | undefined {
  const groups = new Map<string, LookupTargetIr[]>();
  for (const target of targets) {
    if (target.navigation === undefined) continue;
    groups.set(target.navigation, [...(groups.get(target.navigation) ?? []), target]);
  }
  const dropped = new Map<string, string>();
  for (const [navigation, group] of [...groups].sort(([left], [right]) => compareCodeUnits(left, right))) {
    // A navigation names one target on its own: nothing is shared, so there is nothing to reconcile.
    if (group.length < 2) continue;
    for (const target of incompatibleTargets(model, byName, owner, navigation, group)) dropped.set(target, navigation);
  }
  return dropped.size === 0 ? undefined : dropped;
}

/** Drops the facet targets whose navigation was removed through the facet's own lookup column. Only the email facet exists, and only through `FACET_LOOKUPS`. */
function withoutRemovedFacetTargets(facets: FacetsIr | undefined, removals: readonly Removal[]): FacetsIr | undefined {
  const email = facets?.email;
  if (facets === undefined || email === undefined) return facets;
  const removedFor = (owner: string, attribute: string): ReadonlySet<string> => new Set(removals.filter((removal) => removal.entity === owner && removal.attribute === attribute).map((removal) => `${removal.target}\u0000${removal.navigation}`));
  const regardingGone = removedFor(FACET_LOOKUPS.regarding.owner, FACET_LOOKUPS.regarding.attribute);
  const partyGone = removedFor(FACET_LOOKUPS.party.owner, FACET_LOOKUPS.party.attribute);
  const kept = (gone: ReadonlySet<string>) => (target: FacetTargetIr): boolean => !gone.has(`${target.entity}\u0000${target.navigation}`);
  return { ...facets, email: { regarding: email.regarding.filter(kept(regardingGone)), parties: email.parties.map((party) => ({ role: party.role, targets: party.targets.filter(kept(partyGone)) })) } };
}

/**
 * Reconciles the shared navigations of the selected lookups against the CSDL document. Returns the same IR object when nothing applies.
 * The reverse relationship (one-to-many on the removed target, referencing this lookup column) is removed only when the document does not
 * expose that navigation on the target's type or its base types. The facets lose a target only when its navigation was removed.
 */
export function reconcileSharedNavigations(model: CsdlModel, ir: SchemaIr): SchemaIr {
  const byName = typesByName(model);
  const removals: Removal[] = [];
  const entities: EntityIr[] = ir.entities.map((entity) => {
    const owner = uniqueType(byName, entity.logicalName);
    if (owner === undefined) return entity;
    let changed = false;
    const attributes = entity.attributes.map((attribute) => {
      if (attribute.kind !== 'lookup' || attribute.targets === undefined) return attribute;
      const dropped = reconcileLookup(model, byName, owner, attribute.targets);
      if (dropped === undefined) return attribute;
      changed = true;
      for (const [target, navigation] of [...dropped].sort(([left], [right]) => compareCodeUnits(left, right))) removals.push({ entity: entity.logicalName, attribute: attribute.logicalName, target, navigation });
      return { ...attribute, targets: attribute.targets.map((target) => (dropped.has(target.entity) ? { entity: target.entity } : target)) };
    });
    return changed ? { ...entity, attributes } : entity;
  });
  if (removals.length === 0) return ir;

  // Reverse relationships: only the one-to-many that references the removed lookup column, and only when the document does not expose it.
  const relationships = new Map<string, RelationshipIr[]>(entities.map((entity) => [entity.logicalName, [...entity.relationships]]));
  for (const removal of removals) {
    const list = relationships.get(removal.target);
    const type = uniqueType(byName, removal.target);
    if (list === undefined || type === undefined) continue;
    const partners = list.filter((relationship) => relationship.kind === 'one-to-many' && relationship.target === removal.entity && relationship.referencingAttribute === removal.attribute);
    if (partners.length !== 1) continue;
    const partner = partners[0] as RelationshipIr;
    if (navigationOf(model, type, partner.navigation) !== undefined) continue;
    relationships.set(removal.target, list.filter((relationship) => relationship !== partner));
  }
  const reconciled = entities.map((entity) => {
    const list = relationships.get(entity.logicalName) ?? entity.relationships;
    return list.length === entity.relationships.length ? entity : { ...entity, relationships: list };
  });

  // One diagnostic per affected lookup, merged with the existing ones and kept in the snapshot's sorted order.
  const lookups = removals.map((removal): DiagnosticIr => ({ entity: removal.entity, subject: removal.attribute, reason: SHARED_NAVIGATION_REASON }));
  const diagnostics = [...new Map([...ir.diagnostics, ...lookups].map((entry) => [diagnosticKey(entry), entry])).values()]
    .sort((left, right) => compareCodeUnits(diagnosticKey(left), diagnosticKey(right)));
  const facets = withoutRemovedFacetTargets(ir.facets, removals);
  return { ...ir, entities: reconciled, diagnostics, ...(facets === undefined ? {} : { facets }) };
}
