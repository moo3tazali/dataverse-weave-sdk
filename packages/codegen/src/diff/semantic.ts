import type { AttributeIr, ChoiceDomainIr, EntityIr, SchemaIr } from '../ir/schema.js';
import { operationKey, type OperationIr } from '../operations/ir.js';
import { canonicalCompact, compareCodeUnits } from '../util/json.js';

/** One reviewable difference between two normalized schemas. `breaking` follows doc 13's drift classes. */
export interface SemanticChange {
  readonly category: string;
  readonly subject: string;
  readonly detail: string;
  readonly breaking: boolean;
}

const change = (category: string, subject: string, detail: string, breaking: boolean): SemanticChange => ({ category, subject, detail, breaking });

function attributeFacts(attribute: AttributeIr): Record<string, string> {
  return {
    kind: attribute.kind,
    source: attribute.source,
    read: String(attribute.read), create: String(attribute.create), update: String(attribute.update),
    required: String(attribute.required), clearable: String(attribute.clearable), filter: String(attribute.filter),
    maxLength: String(attribute.maxLength ?? ''), precision: String(attribute.precision ?? ''), precisionSource: String(attribute.precisionSource ?? ''),
    behavior: attribute.behavior ?? '', domain: attribute.domain ?? '',
    targets: canonicalCompact(attribute.targets ?? []),
  };
}

const BREAKING_FACTS = new Set(['kind', 'read', 'create', 'update', 'required', 'clearable', 'behavior', 'domain', 'targets', 'precision', 'source']);

function diffEntity(before: EntityIr, after: EntityIr, out: SemanticChange[]): void {
  for (const key of ['entitySetName', 'primaryIdAttribute', 'primaryNameAttribute'] as const) {
    if (before[key] !== after[key]) out.push(change('entity-changed', after.logicalName, `${key}: ${before[key] ?? '(none)'} -> ${after[key] ?? '(none)'}`, true));
  }
  const old = new Map(before.attributes.map((attribute) => [attribute.logicalName, attribute]));
  const next = new Map(after.attributes.map((attribute) => [attribute.logicalName, attribute]));
  for (const [name, attribute] of next) {
    const previous = old.get(name);
    if (!previous) { out.push(change('field-added', `${after.logicalName}.${name}`, attribute.kind, false)); continue; }
    const a = attributeFacts(previous);
    const b = attributeFacts(attribute);
    for (const fact of Object.keys(b)) if (a[fact] !== b[fact]) out.push(change('field-changed', `${after.logicalName}.${name}`, `${fact}: ${a[fact] || '(none)'} -> ${b[fact] || '(none)'}`, BREAKING_FACTS.has(fact)));
  }
  for (const name of old.keys()) if (!next.has(name)) out.push(change('field-removed', `${before.logicalName}.${name}`, (old.get(name) as AttributeIr).kind, true));
  const oldRelationships = new Map(before.relationships.map((relationship) => [relationship.navigation, relationship]));
  const nextRelationships = new Map(after.relationships.map((relationship) => [relationship.navigation, relationship]));
  for (const [name, relationship] of nextRelationships) {
    const previous = oldRelationships.get(name);
    if (!previous) out.push(change('relationship-added', `${after.logicalName}.${name}`, `${relationship.kind} -> ${relationship.target}`, false));
    else if (canonicalCompact(previous) !== canonicalCompact(relationship)) out.push(change('relationship-changed', `${after.logicalName}.${name}`, `${previous.kind} -> ${previous.target} became ${relationship.kind} -> ${relationship.target}`, true));
  }
  for (const [name, relationship] of oldRelationships) if (!nextRelationships.has(name)) out.push(change('relationship-removed', `${before.logicalName}.${name}`, `${relationship.kind} -> ${relationship.target}`, true));
  const oldKeys = new Map(before.keys.map((key) => [key.logicalName, key]));
  const nextKeys = new Map(after.keys.map((key) => [key.logicalName, key]));
  for (const [name, key] of nextKeys) {
    const previous = oldKeys.get(name);
    if (!previous) out.push(change('key-added', `${after.logicalName}.${name}`, key.fields.join(','), false));
    else if (previous.fields.join(',') !== key.fields.join(',')) out.push(change('key-changed', `${after.logicalName}.${name}`, `${previous.fields.join(',')} -> ${key.fields.join(',')}`, true));
  }
  for (const name of oldKeys.keys()) if (!nextKeys.has(name)) out.push(change('key-removed', `${before.logicalName}.${name}`, (oldKeys.get(name)?.fields ?? []).join(','), true));
}

function diffChoice(before: ChoiceDomainIr, after: ChoiceDomainIr, out: SemanticChange[]): void {
  const old = new Map(before.members.map((member) => [member.value, member]));
  const next = new Map(after.members.map((member) => [member.value, member]));
  for (const [value, member] of next) {
    const previous = old.get(value);
    if (!previous) out.push(change('choice-member-added', `${after.id}=${value}`, member.label ?? '(unlabeled)', false));
    else if (previous.label !== member.label) out.push(change('choice-member-renamed', `${after.id}=${value}`, `${previous.label ?? '(unlabeled)'} -> ${member.label ?? '(unlabeled)'}`, false));
  }
  for (const [value, member] of old) if (!next.has(value)) out.push(change('choice-member-removed', `${before.id}=${value}`, member.label ?? '(unlabeled)', true));
}

function operationLabel(operation: OperationIr): string {
  return `${operation.namespace}.${operation.name}${operation.binding ? `@${operation.binding.entity}` : ''}`;
}

/** Operations are keyed by namespace, name and binding entity. Any change to kind, binding shape, parameters or result can break a call site. */
function diffOperations(before: readonly OperationIr[] | undefined, after: readonly OperationIr[] | undefined, out: SemanticChange[]): void {
  const old = new Map((before ?? []).map((operation) => [operationKey(operation), operation]));
  const next = new Map((after ?? []).map((operation) => [operationKey(operation), operation]));
  for (const [key, operation] of next) {
    const previous = old.get(key);
    if (!previous) { out.push(change('operation-added', operationLabel(operation), `${operation.kind}, ${operation.parameters.length} parameters`, false)); continue; }
    const facts = (item: OperationIr): Record<string, string> => ({
      kind: item.kind, composable: String(item.composable),
      parameters: canonicalCompact(item.parameters), result: canonicalCompact(item.result ?? null),
    });
    const a = facts(previous);
    const b = facts(operation);
    for (const fact of Object.keys(b)) if (a[fact] !== b[fact]) out.push(change('operation-changed', operationLabel(operation), `${fact} changed`, true));
  }
  for (const [key, operation] of old) if (!next.has(key)) out.push(change('operation-removed', operationLabel(operation), operation.kind, true));
}

/** Semantic comparison of two normalized schemas, ordered deterministically. */
export function semanticDiff(before: SchemaIr | undefined, after: SchemaIr): SemanticChange[] {
  const out: SemanticChange[] = [];
  const oldEntities = new Map((before?.entities ?? []).map((entity) => [entity.logicalName, entity]));
  for (const entity of after.entities) {
    const previous = oldEntities.get(entity.logicalName);
    if (!previous) out.push(change('entity-added', entity.logicalName, `${entity.attributes.length} fields`, false));
    else diffEntity(previous, entity, out);
  }
  const nextEntities = new Set(after.entities.map((entity) => entity.logicalName));
  for (const name of oldEntities.keys()) if (!nextEntities.has(name)) out.push(change('entity-removed', name, '', true));
  const oldChoices = new Map((before?.choices ?? []).map((choice) => [choice.id, choice]));
  for (const choice of after.choices) {
    const previous = oldChoices.get(choice.id);
    if (!previous) out.push(change('choice-added', choice.id, `${choice.members.length} members`, false));
    else diffChoice(previous, choice, out);
  }
  const nextChoices = new Set(after.choices.map((choice) => choice.id));
  for (const id of oldChoices.keys()) if (!nextChoices.has(id)) out.push(change('choice-removed', id, '', true));
  diffOperations(before?.operations, after.operations, out);
  return out.sort((left, right) => compareCodeUnits(`${left.subject}\u0000${left.category}\u0000${left.detail}`, `${right.subject}\u0000${right.category}\u0000${right.detail}`));
}
