import type { DiagnosticIr, EmailFacetIr, FacetTargetIr, FacetsIr, PartyRole } from '../ir/schema.js';
import { PARTY_ROLES } from '../ir/schema.js';
import type { RawEntity, RawMetadata, RawRelationship } from '../metadata/wire.js';
import { compareCodeUnits } from '../util/json.js';

/**
 * The email facet (planning/07 Revision 3, "ActivityParty target domains"): environment facts, never conventions.
 *  - regarding: the `Targets` of `email.regardingobjectid`, bound through the navigation of the `email -> <target>` many-to-one relationship on that attribute;
 *  - parties: the `Targets` of each party column (`from`, `to`, `cc`, `bcc`), bound through the many-to-one relationships of `activityparty.partyid`.
 * A target is kept only when it is a selected table AND its navigation name is established; every other target is reported as a diagnostic (selecting the table or the
 * missing relationship would admit it) and is never guessed. `unresolvedaddress` is a pseudo-target for unresolved e-mail addresses, not a table, and is not a facet target.
 */
const PSEUDO_TARGETS: ReadonlySet<string> = new Set(['unresolvedaddress']);

/** The lookup columns the facets are derived from (owner table and attribute). A CSDL reconciliation may remove a facet target only through these columns. */
export const FACET_LOOKUPS = {
  regarding: { owner: 'email', attribute: 'regardingobjectid' },
  party: { owner: 'activityparty', attribute: 'partyid' },
} as const;

function navigationOf(rows: readonly RawRelationship[], owner: string, attribute: string, target: string): string | undefined {
  const names = [...new Set(rows.filter((row) => row.referencingEntity === owner && row.referencingAttribute === attribute && row.referencedEntity === target && row.referencingNavigation !== undefined).map((row) => row.referencingNavigation as string))];
  return names.length === 1 ? names[0] : undefined;
}

function targetsOf(
  owner: string, attribute: string, subject: string, targets: readonly string[], selected: ReadonlySet<string>, rows: readonly RawRelationship[] | undefined, diagnostics: DiagnosticIr[],
): FacetTargetIr[] {
  const kept: FacetTargetIr[] = [];
  for (const target of [...new Set(targets)].filter((name) => !PSEUDO_TARGETS.has(name)).sort(compareCodeUnits)) {
    if (!selected.has(target)) { diagnostics.push({ entity: 'email', subject: `${subject}:${target}`, reason: 'facet-target-not-selected' }); continue; }
    const navigation = rows === undefined ? undefined : navigationOf(rows, owner, attribute, target);
    if (navigation === undefined) { diagnostics.push({ entity: 'email', subject: `${subject}:${target}`, reason: 'facet-navigation-unresolved' }); continue; }
    kept.push({ entity: target, navigation });
  }
  return kept;
}

export function deriveFacets(raw: RawMetadata, selected: ReadonlySet<string>, diagnostics: DiagnosticIr[]): FacetsIr | undefined {
  const email = raw.entities.find((entity) => entity.logicalName === 'email');
  if (email === undefined) return undefined;
  const attribute = (entity: RawEntity, name: string) => entity.attributes.find((candidate) => candidate.logicalName === name);
  const regardingTargets = attribute(email, 'regardingobjectid')?.targets;
  if (regardingTargets === undefined) { diagnostics.push({ entity: 'email', subject: 'regardingobjectid', reason: 'facet-source-unavailable' }); return undefined; }
  const partyRows = raw.entities.find((entity) => entity.logicalName === 'activityparty')?.manyToOne ?? raw.facetSources?.activityPartyRelationships;
  const regarding = targetsOf(FACET_LOOKUPS.regarding.owner, FACET_LOOKUPS.regarding.attribute, 'regardingobjectid', regardingTargets, selected, email.manyToOne, diagnostics);
  const parties: EmailFacetIr['parties'][number][] = [];
  for (const role of PARTY_ROLES as readonly PartyRole[]) {
    const targets = attribute(email, role)?.targets;
    if (targets === undefined) { diagnostics.push({ entity: 'email', subject: role, reason: 'facet-source-unavailable' }); continue; }
    parties.push({ role, targets: targetsOf(FACET_LOOKUPS.party.owner, FACET_LOOKUPS.party.attribute, role, targets, selected, partyRows, diagnostics) });
  }
  // Roles are stored in code-unit order, like every other collection of the IR, so the snapshot bytes do not depend on the order this function walks them.
  parties.sort((left, right) => compareCodeUnits(left.role, right.role));
  return { email: { regarding, parties } };
}
