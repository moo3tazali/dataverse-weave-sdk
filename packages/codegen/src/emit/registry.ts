import type { ChoiceDomainIr, EntityIr, FacetsIr } from '../ir/schema.js';
import { operationKey as operationKeyOf, type OperationIr } from '../operations/ir.js';
import { RUNTIME_PACKAGE } from '../version.js';
import { BANNER, inline, propertyKey, stringLiteral, typeLiteral } from './literals.js';
import type { NamePlan } from './names.js';
import { registryOrder } from './operations.js';

export const FINGERPRINT_PLACEHOLDER = 'sha256:__GENERATION_FINGERPRINT_PLACEHOLDER__';

/** schema.ts: the selected registry. Direct descriptor imports bypass it. */
/** The runtime shape of the facets (`schema.facets`): maps from table to bind navigation, built with `fromEntries` so every name is an own key. */
export function facetsValue(facets: FacetsIr): Record<string, unknown> {
  const targets = (list: readonly { readonly entity: string; readonly navigation: string }[]) => Object.fromEntries(list.map((target) => [target.entity, target.navigation]));
  const email = facets.email;
  return email === undefined ? {} : { activities: { email: { version: 1, regarding: targets(email.regarding), parties: Object.fromEntries(email.parties.map((party) => [party.role, targets(party.targets)])) } } };
}

export function emitSchema(entities: readonly EntityIr[], plan: NamePlan, operations?: readonly OperationIr[], facets?: FacetsIr): string {
  let text = BANNER;
  text += `import { createSchema, type RegisteredDescriptors } from '${RUNTIME_PACKAGE}';\n`;
  for (const entity of entities) {
    const names = plan.entities.get(entity.logicalName)!;
    text += `import { ${names.descriptor} } from './entities/${names.file}.js';\n`;
  }
  const ordered = operations === undefined ? [] : registryOrder(operations, plan.operations);
  for (const operation of ordered) {
    const names = plan.operations.get(operationKeyOf(operation))!;
    text += `import { ${names.descriptor} } from './operations/${names.file}.js';\n`;
  }
  // The schema constant is ANNOTATED with its exact type, spelled from lazily resolved `typeof` references, so a type query for `schema` (and for the client built from it) does not infer
  // `createSchema`'s generic arguments from every table at once (finding I3: 500 tables took about one second per edit). The call below receives the same type arguments explicitly, so the
  // definition is still checked against `RegisteredDescriptors` (an entry whose key differs from its descriptor's logical name stays a compile-time error).
  text += `\ntype SchemaEntities = {${entities.map((entity) => ` readonly ${propertyKey(entity.logicalName)}: typeof ${plan.entities.get(entity.logicalName)!.descriptor};`).join('')} };\n`;
  // Present exactly when the consumer selected operations (possibly none after filtering); the key is the `client.operations.<method>` name.
  const operationsType = ordered.length === 0 ? '{}' : `{${ordered.map((operation) => { const names = plan.operations.get(operationKeyOf(operation))!; return ` readonly ${propertyKey(names.method)}: typeof ${names.descriptor};`; }).join('')} }`;
  text += `type SchemaOperations = ${operationsType};\n`;
  // Present only when the metadata established at least one facet; the key and shape are the runtime's `SchemaFacets`.
  const facetsPresent = facets?.email !== undefined;
  text += `type SchemaFacets = ${facetsPresent ? typeLiteral(facetsValue(facets as FacetsIr)) : '{}'};\n`;
  text += `\nexport const schema: { readonly abi: 1; readonly fingerprint: string; readonly entities: RegisteredDescriptors<SchemaEntities>; readonly operations: SchemaOperations; readonly facets: SchemaFacets } = /* @__PURE__ */ createSchema<SchemaEntities, SchemaOperations, SchemaFacets>({\n  abi: 1,\n  fingerprint: ${stringLiteral(FINGERPRINT_PLACEHOLDER)},\n  entities: {\n`;
  for (const entity of entities) text += `    ${propertyKey(entity.logicalName)}: ${plan.entities.get(entity.logicalName)!.descriptor},\n`;
  text += '  },\n';
  if (operations !== undefined) {
    text += ordered.length === 0 ? '  operations: {},\n' : `  operations: {\n${ordered.map((operation) => { const names = plan.operations.get(operationKeyOf(operation))!; return `    ${propertyKey(names.method)}: ${names.descriptor},\n`; }).join('')}  },\n`;
  }
  if (facetsPresent) text += `  facets: ${inline(facetsValue(facets as FacetsIr))},\n`;
  text += '});\n\nexport type Schema = { readonly [Key in keyof typeof schema]: (typeof schema)[Key] };\n';
  return text;
}

/**
 * The client a generated factory creates. `engines` absent: the complete client. Present: a core client with exactly those engines, so a bundle carries no other.
 * The complete form is byte-identical to the output of earlier generators.
 */
export function clientParts(engines: readonly string[] | undefined) {
  if (engines === undefined) return { imports: 'createDataverseClient, type Capability, type ClientConnectionOptions, type DataverseClient', constant: '', type: 'DataverseClient<Schema, Caps>', create: 'createDataverseClient<Schema, Caps>', extra: '' };
  const constants = engines.map((engine) => `${engine}Engine`);
  return {
    imports: ['createCoreClient', ...constants, 'type Capability', 'type ClientConnectionOptions', 'type CoreClient'].join(', '),
    constant: `\nconst engines = [${constants.join(', ')}] as const;\n`,
    type: 'CoreClient<Schema, typeof engines, Caps>', create: 'createCoreClient<Schema, typeof engines, Caps>', extra: ', engines',
  };
}

/** client.ts: thin schema-bound factory. The schema is applied last so callers cannot override it. */
export function emitClient(engines?: readonly string[]): string {
  const client = clientParts(engines);
  return `${BANNER}import { ${client.imports} } from '${RUNTIME_PACKAGE}';
import { schema, type Schema } from './schema.js';
${client.constant}
export function createClient<const Caps extends readonly Capability[] = []>(options: ClientConnectionOptions & { readonly capabilities?: Caps }): ${client.type} {
  return ${client.create}({ ...options, schema${client.extra} });
}
`;
}

/**
 * server.ts: the server entry. Its `createClient` shadows the star re-export of index.ts. Explicit `url` and `auth` always win; otherwise the connection is read from the one named
 * variable at call time (see `resolveServerConnection` in dataverse-weave/node). Only the variable name is written here, never a value.
 */
export function emitServer(variable: string, engines?: readonly string[]): string {
  const client = clientParts(engines);
  return `${BANNER}import { ${client.imports} } from '${RUNTIME_PACKAGE}';
import { resolveServerConnection } from '${RUNTIME_PACKAGE}/node';
import { schema, type Schema } from './schema.js';

export * from './index.js';
${client.constant}
type ServerClientOptions = Omit<ClientConnectionOptions, 'url' | 'auth'> & (
  | { readonly url: string; readonly auth: NonNullable<ClientConnectionOptions['auth']> }
  | { readonly url?: undefined; readonly auth?: undefined });

/**
 * Server-only client factory. Pass \`url\` and \`auth\` together to use them exactly as given (the environment is never read), or pass neither to read the
 * connection string from the environment variable \`${variable}\` when this function is called. Giving only one of them is a type error and a configuration error.
 */
export function createClient<const Caps extends readonly Capability[] = []>(options?: ServerClientOptions & { readonly capabilities?: Caps }): ${client.type} {
  return ${client.create}({ ...resolveServerConnection(options, ${stringLiteral(variable)}), schema${client.extra} });
}
`;
}

/**
 * operations/index.ts: the advanced operation descriptors (planning/36 section 2). The default `index.ts` does not export them: a descriptor is needed only by `createOperations(client).execute`;
 * the generated `client.operations` methods reach theirs through `schema.ts`. Present exactly when operations are selected.
 */
export function emitOperationsIndex(operations: readonly OperationIr[], plan: NamePlan): string {
  const ordered = registryOrder(operations, plan.operations);
  if (ordered.length === 0) return `${BANNER}export {};\n`;
  return `${BANNER}${ordered.map((operation) => { const names = plan.operations.get(operationKeyOf(operation))!; return `export { ${names.descriptor} } from './${names.file}.js';\n`; }).join('')}`;
}

/** index.ts: explicit named exports only, so unused descriptors stay shakeable. Operation descriptors live in `operations/index.ts`. */
export function emitIndex(entities: readonly EntityIr[], choices: readonly ChoiceDomainIr[], plan: NamePlan): string {
  let text = `${BANNER}export { createClient } from './client.js';\nexport { schema } from './schema.js';\nexport type { Schema } from './schema.js';\n`;
  for (const entity of entities) {
    const names = plan.entities.get(entity.logicalName)!;
    text += `export { ${names.descriptor} } from './entities/${names.file}.js';\n`;
    text += `export type { ${names.create}, ${names.row}, ${names.update} } from './entities/${names.file}.js';\n`;
  }
  for (const choice of choices) {
    const names = plan.choices.get(choice.id)!;
    text += `export { ${names.constant}, ${names.domain} } from './choices/${names.file}.js';\n`;
  }
  return text;
}
