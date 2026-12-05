import { fail } from '../errors.js';
import type { DiagnosticIr, RelationshipIr } from '../ir/schema.js';
import type { RawEntity } from '../metadata/wire.js';
import { compareCodeUnits } from '../util/json.js';

/**
 * Relationships keyed by Web API navigation property. Only relationships whose
 * target is selected are kept; unselected targets are never traversed.
 */
export function normalizeRelationships(entity: RawEntity, selected: ReadonlySet<string>, diagnostics: DiagnosticIr[]): RelationshipIr[] {
  const found = new Map<string, RelationshipIr>();
  // A navigation that cannot be a relationship descriptor, which names exactly one target and whose expanded rows are projected from that target's table metadata, is left out of `relationships` with a
  // `polymorphic-navigation` diagnostic and its lookup column stays a typed field (its per-target bind navigation is on the field). Two shapes qualify, both decided from ALL the metadata rows of the table and
  // never from the current selection:
  //  1. several different tables share ONE navigation through one lookup column (a shared `ownerid`: user_account and team_account);
  //  2. the navigation belongs to an Owner-type column. Microsoft documents that navigation (`ownerid`) as typed to the base type `principal`, whose only property is `ownerid`, while the default projection of an
  //     expansion is the target table's primary key plus its PrimaryNameAttribute (the `owner` table reports `name`). A relationship would therefore select a column the Web API type does not have, and ABI v1
  //     cannot restrict a relationship's columns. The documented per-table navigations (`owninguser`, `owningteam`) are unaffected and stay ordinary typed relationships.
  // A navigation with one target per name (`parentcustomerid_account`, `parentcustomerid_contact`) is unaffected, and any other repeated navigation (the same target twice, or different lookup columns) is genuinely
  // ambiguous metadata and fails.
  const shared = sharedNavigations(entity);
  // Logical lookups (live `owninguser` and `owningteam` report IsLogical) are not emitted as fields (see normalizeAttribute), so a many-to-one relationship
  // through one keeps its navigation but cannot name a field as its referencing attribute.
  const logicalLookups = new Set(entity.attributes.filter((attribute) => attribute.isLogical && (attribute.attributeType === 'Lookup' || attribute.attributeType === 'Customer')).map((attribute) => attribute.logicalName));
  const diagnosed = new Set<string>();
  const add = (relationship: RelationshipIr): void => {
    if (!selected.has(relationship.target)) return;
    // `__proto__` cannot be a plain own key of a generated map; the relationship is left out with an actionable diagnostic instead of being silently lost.
    if (relationship.navigation === '__proto__') { diagnostics.push({ entity: entity.logicalName, subject: `relationship:${relationship.schemaName}`, reason: 'reserved-name' }); return; }
    if (relationship.kind === 'many-to-one' && shared.has(relationship.navigation)) {
      if (!diagnosed.has(relationship.navigation)) diagnostics.push({ entity: entity.logicalName, subject: `relationship:${relationship.navigation}`, reason: 'polymorphic-navigation' });
      diagnosed.add(relationship.navigation);
      return;
    }
    const duplicate = found.get(relationship.navigation);
    if (duplicate) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Entity ${entity.logicalName} has two relationships on navigation ${relationship.navigation} (${duplicate.schemaName}, ${relationship.schemaName}).`);
    found.set(relationship.navigation, relationship);
  };
  for (const row of entity.manyToOne) {
    if (row.referencingEntity !== entity.logicalName || row.referencingNavigation === undefined) continue;
    add({ navigation: row.referencingNavigation, kind: 'many-to-one', schemaName: row.schemaName, target: row.referencedEntity, ...(row.referencingAttribute === undefined || logicalLookups.has(row.referencingAttribute) ? {} : { referencingAttribute: row.referencingAttribute }) });
  }
  for (const row of entity.oneToMany) {
    if (row.referencedEntity !== entity.logicalName || row.referencedNavigation === undefined) continue;
    add({ navigation: row.referencedNavigation, kind: 'one-to-many', schemaName: row.schemaName, target: row.referencingEntity, ...(row.referencingAttribute === undefined ? {} : { referencingAttribute: row.referencingAttribute }) });
  }
  for (const row of entity.manyToMany) {
    if (row.entity1 === entity.logicalName && row.navigation1 !== undefined) add({ navigation: row.navigation1, kind: 'many-to-many', schemaName: row.schemaName, target: row.entity2, intersectEntity: row.intersectEntity });
    if (row.entity2 === entity.logicalName && row.navigation2 !== undefined) add({ navigation: row.navigation2, kind: 'many-to-many', schemaName: row.schemaName, target: row.entity1, intersectEntity: row.intersectEntity });
  }
  return [...found.values()].sort((left, right) => compareCodeUnits(left.navigation, right.navigation));
}

/** Single-valued navigations that cannot be one-target relationships: shared by two or more different tables through one lookup column, or the navigation of an Owner-type column (base-typed `principal`), from every metadata row of the table. */
function sharedNavigations(entity: RawEntity): ReadonlySet<string> {
  const rows = new Map<string, { readonly targets: Set<string>; readonly attributes: Set<string | undefined> }>();
  const ownerColumns = new Set(entity.attributes.filter((attribute) => attribute.attributeType === 'Owner').map((attribute) => attribute.logicalName));
  for (const row of entity.manyToOne) {
    if (row.referencingEntity !== entity.logicalName || row.referencingNavigation === undefined) continue;
    const entry = rows.get(row.referencingNavigation) ?? { targets: new Set<string>(), attributes: new Set<string | undefined>() };
    entry.targets.add(row.referencedEntity);
    entry.attributes.add(row.referencingAttribute);
    rows.set(row.referencingNavigation, entry);
  }
  // One lookup column only: a navigation also claimed by another column stays genuinely ambiguous metadata.
  const ofOneColumn = (entry: { readonly attributes: Set<string | undefined> }) => entry.attributes.size === 1 && !entry.attributes.has(undefined);
  return new Set([...rows].filter(([, entry]) => ofOneColumn(entry) && (entry.targets.size > 1 || ownerColumns.has([...entry.attributes][0] as string))).map(([navigation]) => navigation));
}
