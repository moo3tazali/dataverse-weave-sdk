import type { EntityHeaderIr } from '../ir/schema.js';
import { operationKey, type OperationIr, type TypeIr } from '../operations/ir.js';
import { RUNTIME_PACKAGE } from '../version.js';
import { BANNER, inline, propertyKey } from './literals.js';
import type { OperationNames } from './names.js';

type Plain = Record<string, unknown>;

const header = (entity: EntityHeaderIr): Plain => ({ logicalName: entity.logicalName, entitySetName: entity.entitySetName, primaryIdField: entity.primaryIdAttribute });

/** Runtime operation-type projection of one IR type (the descriptor ABI of `dataverse-weave/operations`). */
function projectType(type: TypeIr, headers: ReadonlyMap<string, EntityHeaderIr>): Plain {
  switch (type.kind) {
    case 'primitive': return { kind: 'primitive', primitive: type.primitive, ...(type.edm === undefined ? {} : { edm: type.edm }) };
    case 'entity': return type.entity === undefined ? { kind: 'entity' } : { kind: 'entity', entity: header(headers.get(type.entity) as EntityHeaderIr) };
    case 'enum': return { kind: 'enum', type: type.type, members: Object.fromEntries(type.members.map((member) => [member.name, member.value])) };
    case 'complex': return { kind: 'complex', type: type.type, properties: Object.fromEntries(type.properties.map((property) => [property.name, { type: projectType(property.type, headers), ...(property.nullable ? { nullable: true } : {}) }])) };
    case 'collection': return { kind: 'collection', of: projectType(type.of, headers), ...(type.itemsNullable ? { itemsNullable: true } : {}) };
  }
}

/** Plain descriptor of one operation. Carries no retry classification: CSDL cannot prove replay safety. */
export function projectOperation(operation: OperationIr, headers: ReadonlyMap<string, EntityHeaderIr>): Plain {
  return {
    kind: operation.kind,
    name: operation.name,
    namespace: operation.namespace,
    ...(operation.composable ? { composable: true } : {}),
    ...(operation.binding === undefined ? {} : { binding: { ...header(headers.get(operation.binding.entity) as EntityHeaderIr), ...(operation.binding.collection === true ? { collection: true } : {}) } }),
    // `required` is presence, `nullable` is value. The descriptor states a value rule only where it differs from the default (a required parameter is non-null, an optional one may be null).
    parameters: Object.fromEntries(operation.parameters.map((parameter) => [parameter.name, {
      type: projectType(parameter.type, headers),
      ...(parameter.required ? { required: true } : {}),
      ...(parameter.required && parameter.nullable ? { nullable: true } : {}),
      ...(!parameter.required && !parameter.nullable ? { nullable: false } : {}),
    }])),
    ...(operation.result === undefined ? {} : { result: { type: projectType(operation.result.type, headers), ...(operation.result.nullable ? { nullable: true } : {}) } }),
  };
}

export function emitOperation(model: Plain, names: OperationNames, entity?: { descriptor: string; file: string }): string {
  const parameters = model.parameters as Record<string, unknown>;
  const keys = Object.keys(parameters);
  const body = keys.length === 0 ? '{}' : `{\n${keys.map((key) => `    ${propertyKey(key)}: ${inline(parameters[key])},\n`).join('')}  }`;
  let text = `${BANNER}import type { OperationDescriptor } from '${RUNTIME_PACKAGE}/operations';\n\n`;
  text += `export const ${names.descriptor} = {\n`;
  for (const key of ['kind', 'name', 'namespace', 'composable', 'binding']) if (model[key] !== undefined) text += `  ${key}: ${inline(model[key])},\n`;
  text += `  parameters: ${body},\n`;
  if (model.result !== undefined) text += `  result: ${inline(model.result)},\n`;
  text += '} as const satisfies OperationDescriptor;\n';
  const result = model.result as { type: { kind: string; of?: { kind: string } } } | undefined;
  if (model.kind === 'function' && model.composable === true && result?.type.kind === 'collection' && (result.type.of?.kind !== 'entity' || entity !== undefined)) {
    text += `\nimport { registerOperationResultFacts } from '${RUNTIME_PACKAGE}/query';\n`;
    if (entity !== undefined) text += `import { ${entity.descriptor} } from '../entities/${entity.file}.js';\n`;
    text += `\nconst resultFacts = { operation: ${names.descriptor}, result: ${names.descriptor}.result.type${entity === undefined ? '' : `, entity: ${entity.descriptor}`} } as const;\nregisterOperationResultFacts(resultFacts);\n`;
  }
  return text;
}

/** Deterministic registry order: by method name, so adding an operation never reorders existing entries. */
export const registryOrder = (operations: readonly OperationIr[], names: ReadonlyMap<string, OperationNames>): readonly OperationIr[] =>
  [...operations].sort((left, right) => {
    const a = (names.get(operationKey(left)) as OperationNames).method;
    const b = (names.get(operationKey(right)) as OperationNames).method;
    return a < b ? -1 : a > b ? 1 : 0;
  });
