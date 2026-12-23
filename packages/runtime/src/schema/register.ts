import { DataverseError, type RegisteredDescriptors } from '../index.js';
import { dataGraph, deepFreeze, validateSchemaDefinition } from './validate.js';
import type { AnyEntityDescriptorShape, Schema, SchemaDefinition, SchemaFacets } from './types.js';

const SEALED: unique symbol = Symbol.for('dataverse-weave.schema.abi') as never;
/** Schemas this module sealed. They are deeply frozen, so a client accepts them without walking them again. */
const sealed = new WeakSet<object>();

/**
 * Validates and seals one generated (or hand-authored) schema. Validation is synchronous, offline and bounded (at most 5,000 entities, 5,000 fields and 5,000 relationships per entity, 10,000 choice members, names up to 128 characters).
 * The sealed result is deeply frozen and is the only kind of schema a client accepts. Generated code calls this for you.
 * Own getters and setters (including constant getters) are rejected before evaluation. Fact graphs must be bounded acyclic data; registered entity and field objects keep their original identity and are deeply frozen. This does not promise safety against arbitrary hostile Proxies.
 *
 * @param definition - The schema definition: descriptor ABI `1`, a `sha256:` fingerprint, entity descriptors keyed by logical name, and optional operation descriptors and capability facets.
 * @returns The sealed, frozen schema; `operations` and `facets` are empty objects when the definition has none.
 * @throws `DataverseError` of kind `configuration` (outcome `not-submitted`) with code `SCHEMA_ABI_UNSUPPORTED` when `abi` is not `1`, `SCHEMA_FACET_UNSUPPORTED` when a capability facet is not one this version understands, or `SCHEMA_INVALID` when a name, key, header, profile, field, bound, relationship, choice domain or facet is invalid; the message names the offending path.
 */
export function createSchema<const Entities extends Readonly<Record<string, AnyEntityDescriptorShape>>, const Operations extends Readonly<Record<string, object>> = {}, const Facets extends SchemaFacets = {}>(
  definition: SchemaDefinition<RegisteredDescriptors<Entities>, Operations, Facets>,
): Schema<RegisteredDescriptors<Entities>, Operations, Facets> {
  dataGraph(definition);
  validateSchemaDefinition(definition);
  const schema = { abi: definition.abi, fingerprint: definition.fingerprint, entities: definition.entities, operations: (definition.operations ?? {}) as Operations, facets: (definition.facets ?? {}) as Facets };
  Object.defineProperty(schema, SEALED, { value: 1, enumerable: false });
  sealed.add(deepFreeze(schema));
  return schema;
}

const NO_SCHEMA: object = Object.freeze({});

/**
 * Client-side schema admission. A sealed schema passes unchanged. `{}` (no keys) is the approved "no generated schema" client and is replaced by a frozen empty object, so it cannot be filled in
 * after the client exists. Anything else is refused: an object that claims an ABI without being sealed by `createSchema`, and a non-empty object with no ABI (it was never validated, so it could carry
 * anything into the first unsafe use). Build a schema with `createSchema`.
 *
 * @param schema - The value passed as `schema` when creating a client.
 * @returns The schema the client must use.
 * @throws `DataverseError` of kind `configuration` with code `SCHEMA_ABI_UNSUPPORTED` (outcome `not-submitted`) when `schema` is not an object, or is neither sealed nor empty.
 */
export function admitSchema(schema: unknown): object {
  const value = schema as { readonly [SEALED]?: unknown; readonly abi?: unknown } | null;
  if (typeof value === 'object' && value !== null) {
    if (sealed.has(value)) return value;
    try { dataGraph(value); } catch { throw abiError(); }
    if (value[SEALED] === 1 && value.abi === 1) return value;
    // An array always has an own `length`, so it never counts as empty.
    const prototype = Object.getPrototypeOf(value);
    if (Reflect.ownKeys(value).length === 0 && (prototype === Object.prototype || prototype === null)) return NO_SCHEMA;
  }
  throw abiError();
}

function abiError(): DataverseError {
  return new DataverseError('Client configuration or transport is invalid.', { kind: 'configuration', code: 'SCHEMA_ABI_UNSUPPORTED', outcome: 'not-submitted' });
}
