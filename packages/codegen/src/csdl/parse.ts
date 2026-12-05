/**
 * The CSDL facts the Dataverse Weave operation contract and the metadata cross-checks need, and nothing else: entity types (names, base
 * type, properties, navigation properties), entity sets, complex and enum types, and Action / Function signatures. XML nodes never
 * leave this module; the rest of codegen sees only this plain model.
 */
import { fail } from '../errors.js';
import { compareCodeUnits } from '../util/json.js';
import { readXml, type XmlElement } from './xml.js';

const EDMX_NS = 'http://docs.oasis-open.org/odata/ns/edmx';
const EDM_NS = 'http://docs.oasis-open.org/odata/ns/edm';

export const CSDL_LIMITS = Object.freeze({
  maxSchemas: 64,
  maxEntityTypes: 40_000,
  maxProperties: 12_000,
  maxEntitySets: 40_000,
  maxOperations: 60_000,
  maxParameters: 256,
  maxEnumMembers: 10_000,
});

export interface CsdlProperty { readonly name: string; readonly type: string; readonly nullable: boolean }
export interface CsdlNavigation { readonly name: string; readonly type: string }
export interface CsdlEntityType {
  /** Namespace-qualified name. */
  readonly qualifiedName: string;
  readonly name: string;
  readonly baseType?: string;
  readonly properties: ReadonlyMap<string, CsdlProperty>;
  readonly navigations: ReadonlyMap<string, CsdlNavigation>;
}
export interface CsdlComplexType {
  readonly qualifiedName: string;
  readonly baseType?: string;
  readonly properties: readonly CsdlProperty[];
}
export interface CsdlEnumType {
  readonly qualifiedName: string;
  readonly isFlags: boolean;
  readonly members: readonly { readonly name: string; readonly value: number }[];
}
/** `optional` is true when the parameter carries the OData Core `OptionalParameter` annotation: it may be left out whatever its `Nullable` facet says (OData Protocol 4.01 sections 11.5.4.1 and 11.5.5.1). */
export interface CsdlParameter { readonly name: string; readonly type: string; readonly nullable: boolean; readonly optional: boolean }
export interface CsdlOperation {
  readonly kind: 'action' | 'function';
  readonly namespace: string;
  readonly name: string;
  readonly isBound: boolean;
  readonly isComposable: boolean;
  /** Includes the binding parameter first when bound. */
  readonly parameters: readonly CsdlParameter[];
  readonly returnType?: { readonly type: string; readonly nullable: boolean };
}
export interface CsdlModel {
  readonly entityTypes: ReadonlyMap<string, CsdlEntityType>;
  readonly complexTypes: ReadonlyMap<string, CsdlComplexType>;
  readonly enumTypes: ReadonlyMap<string, CsdlEnumType>;
  /** Entity set name -> qualified entity type. */
  readonly entitySets: ReadonlyMap<string, string>;
  readonly operations: readonly CsdlOperation[];
}

const invalid = (element: XmlElement, reason: string) => fail('metadata', 'CODEGEN_CSDL_INVALID', `The CSDL document is invalid at line ${element.line}, column ${element.column} (${element.name}): ${reason}.`);
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NAMESPACE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
// Live Dataverse $metadata declares platform collection wrappers such as `Collection_String_String[]`. The name is only a lookup key here (never an
// emitted identifier), so a single trailing `[]` is admitted for complex types; everything else keeps the strict identifier rule.
const COMPLEX_TYPE_NAME = /^[A-Za-z_][A-Za-z0-9_]*(?:\[\])?$/;

function attribute(element: XmlElement, name: string, pattern?: RegExp): string {
  const value = element.attributes[name];
  if (value === undefined || value.length === 0 || value.length > 1_024 || (pattern !== undefined && !pattern.test(value))) throw invalid(element, `attribute ${name} is missing or invalid`);
  return value;
}
function optionalAttribute(element: XmlElement, name: string, pattern?: RegExp): string | undefined {
  return element.attributes[name] === undefined ? undefined : attribute(element, name, pattern);
}
function booleanAttribute(element: XmlElement, name: string, fallback: boolean): boolean {
  const value = element.attributes[name];
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw invalid(element, `attribute ${name} must be true or false`);
}
const edm = (element: XmlElement): boolean => element.ns === EDM_NS;

/** Resolves an alias-qualified type reference to a namespace-qualified one, preserving `Collection(...)`. */
export function resolveTypeReference(reference: string, aliases: ReadonlyMap<string, string>): string {
  const collection = /^Collection\((.+)\)$/.exec(reference);
  if (collection) return `Collection(${resolveTypeReference(collection[1] as string, aliases)})`;
  const dot = reference.lastIndexOf('.');
  if (dot === -1) return reference;
  const namespace = reference.slice(0, dot);
  const mapped = aliases.get(namespace);
  return mapped === undefined ? reference : `${mapped}.${reference.slice(dot + 1)}`;
}

function properties(owner: XmlElement, aliases: ReadonlyMap<string, string>): CsdlProperty[] {
  const result: CsdlProperty[] = [];
  const seen = new Set<string>();
  for (const child of owner.children) {
    if (!edm(child) || child.name !== 'Property') continue;
    const name = attribute(child, 'Name', IDENTIFIER);
    if (seen.has(name)) throw invalid(child, `property ${name} is declared twice`);
    seen.add(name);
    result.push({ name, type: resolveTypeReference(attribute(child, 'Type'), aliases), nullable: booleanAttribute(child, 'Nullable', true) });
    if (result.length > CSDL_LIMITS.maxProperties) throw invalid(child, 'too many properties');
  }
  return result;
}

/** Parses CSDL text into the plain model. Throws `CodegenError` (area metadata) with a source-local position. */
export function parseCsdl(text: string): CsdlModel {
  const root = readXml(text);
  if (root.name !== 'Edmx' || root.ns !== EDMX_NS) throw invalid(root, 'the root element must be edmx:Edmx in the OData edmx namespace');
  const services = root.children.filter((child) => child.name === 'DataServices' && child.ns === EDMX_NS);
  if (services.length !== 1) throw invalid(root, 'exactly one edmx:DataServices element is required');
  const schemas = (services[0] as XmlElement).children.filter((child) => child.name === 'Schema' && edm(child));
  if (schemas.length === 0 || schemas.length > CSDL_LIMITS.maxSchemas) throw invalid(services[0] as XmlElement, 'one or more Schema elements are required');

  const aliases = new Map<string, string>();
  const namespaces = new Set<string>();
  // The names the OData Core vocabulary may be written with: its namespace, and any alias an `edmx:Include` gives it.
  const coreNames = new Set<string>(['Org.OData.Core.V1']);
  for (const reference of root.children) {
    if (reference.name !== 'Reference' || reference.ns !== EDMX_NS) continue;
    for (const include of reference.children) if (include.name === 'Include' && include.ns === EDMX_NS && include.attributes.Namespace === 'Org.OData.Core.V1' && include.attributes.Alias !== undefined) coreNames.add(include.attributes.Alias);
  }
  const isOptional = (parameter: XmlElement): boolean => parameter.children.some((child) => edm(child) && child.name === 'Annotation' && [...coreNames].some((name) => child.attributes.Term === `${name}.OptionalParameter`));
  for (const schema of schemas) {
    const namespace = attribute(schema, 'Namespace', NAMESPACE);
    if (namespaces.has(namespace)) throw invalid(schema, `namespace ${namespace} is declared twice`);
    namespaces.add(namespace);
    const alias = optionalAttribute(schema, 'Alias', IDENTIFIER);
    if (alias !== undefined) {
      if (aliases.has(alias)) throw invalid(schema, `alias ${alias} is declared twice`);
      aliases.set(alias, namespace);
    }
  }

  const entityTypes = new Map<string, CsdlEntityType>();
  const complexTypes = new Map<string, CsdlComplexType>();
  const enumTypes = new Map<string, CsdlEnumType>();
  const entitySets = new Map<string, string>();
  const operations: CsdlOperation[] = [];

  for (const schema of schemas) {
    const namespace = attribute(schema, 'Namespace', NAMESPACE);
    for (const element of schema.children) {
      if (!edm(element)) continue;
      switch (element.name) {
        case 'EntityType': {
          const name = attribute(element, 'Name', IDENTIFIER);
          const qualifiedName = `${namespace}.${name}`;
          if (entityTypes.has(qualifiedName)) throw invalid(element, `entity type ${qualifiedName} is declared twice`);
          if (entityTypes.size >= CSDL_LIMITS.maxEntityTypes) throw invalid(element, 'too many entity types');
          const base = optionalAttribute(element, 'BaseType');
          const navigations = new Map<string, CsdlNavigation>();
          for (const child of element.children) {
            if (!edm(child) || child.name !== 'NavigationProperty') continue;
            const navigation = attribute(child, 'Name', IDENTIFIER);
            if (navigations.has(navigation)) throw invalid(child, `navigation property ${navigation} is declared twice`);
            navigations.set(navigation, { name: navigation, type: resolveTypeReference(attribute(child, 'Type'), aliases) });
          }
          const props = properties(element, aliases);
          entityTypes.set(qualifiedName, { qualifiedName, name, ...(base === undefined ? {} : { baseType: resolveTypeReference(base, aliases) }), properties: new Map(props.map((property) => [property.name, property])), navigations });
          break;
        }
        case 'ComplexType': {
          const qualifiedName = `${namespace}.${attribute(element, 'Name', COMPLEX_TYPE_NAME)}`;
          if (complexTypes.has(qualifiedName)) throw invalid(element, `complex type ${qualifiedName} is declared twice`);
          const base = optionalAttribute(element, 'BaseType');
          complexTypes.set(qualifiedName, { qualifiedName, ...(base === undefined ? {} : { baseType: resolveTypeReference(base, aliases) }), properties: properties(element, aliases) });
          break;
        }
        case 'EnumType': {
          const qualifiedName = `${namespace}.${attribute(element, 'Name', IDENTIFIER)}`;
          if (enumTypes.has(qualifiedName)) throw invalid(element, `enum type ${qualifiedName} is declared twice`);
          const members: { name: string; value: number }[] = [];
          let next = 0;
          for (const child of element.children) {
            if (!edm(child) || child.name !== 'Member') continue;
            const name = attribute(child, 'Name', IDENTIFIER);
            const rawValue = child.attributes.Value;
            let value = next;
            if (rawValue !== undefined) {
              if (!/^-?\d{1,10}$/.test(rawValue)) throw invalid(child, 'an enum member value must be an integer');
              value = Number(rawValue);
              if (!Number.isSafeInteger(value) || value < -2_147_483_648 || value > 2_147_483_647) throw invalid(child, 'an enum member value is out of range');
            }
            if (members.some((member) => member.name === name)) throw invalid(child, `enum member ${name} is declared twice`);
            members.push({ name, value });
            next = value + 1;
            if (members.length > CSDL_LIMITS.maxEnumMembers) throw invalid(child, 'too many enum members');
          }
          enumTypes.set(qualifiedName, { qualifiedName, isFlags: booleanAttribute(element, 'IsFlags', false), members });
          break;
        }
        case 'Action':
        case 'Function': {
          const name = attribute(element, 'Name', IDENTIFIER);
          const isBound = booleanAttribute(element, 'IsBound', false);
          const parameters: CsdlParameter[] = [];
          let returnType: CsdlOperation['returnType'];
          for (const child of element.children) {
            if (!edm(child)) continue;
            if (child.name === 'Parameter') {
              const parameterName = attribute(child, 'Name', IDENTIFIER);
              if (parameters.some((parameter) => parameter.name === parameterName)) throw invalid(child, `parameter ${parameterName} is declared twice`);
              parameters.push({ name: parameterName, type: resolveTypeReference(attribute(child, 'Type'), aliases), nullable: booleanAttribute(child, 'Nullable', true), optional: isOptional(child) });
              if (parameters.length > CSDL_LIMITS.maxParameters) throw invalid(child, 'too many parameters');
            } else if (child.name === 'ReturnType') {
              if (returnType !== undefined) throw invalid(child, 'an operation has at most one return type');
              returnType = { type: resolveTypeReference(attribute(child, 'Type'), aliases), nullable: booleanAttribute(child, 'Nullable', true) };
            }
          }
          if (isBound && parameters.length === 0) throw invalid(element, 'a bound operation needs a binding parameter');
          if (element.name === 'Function' && returnType === undefined) throw invalid(element, 'a function needs a return type');
          if (operations.length >= CSDL_LIMITS.maxOperations) throw invalid(element, 'too many operations');
          operations.push({
            kind: element.name === 'Action' ? 'action' : 'function', namespace, name, isBound,
            isComposable: element.name === 'Function' && booleanAttribute(element, 'IsComposable', false),
            parameters, ...(returnType === undefined ? {} : { returnType }),
          });
          break;
        }
        case 'EntityContainer': {
          for (const child of element.children) {
            if (!edm(child) || child.name !== 'EntitySet') continue;
            const name = attribute(child, 'Name', IDENTIFIER);
            if (entitySets.has(name)) throw invalid(child, `entity set ${name} is declared twice`);
            if (entitySets.size >= CSDL_LIMITS.maxEntitySets) throw invalid(child, 'too many entity sets');
            entitySets.set(name, resolveTypeReference(attribute(child, 'EntityType'), aliases));
          }
          break;
        }
        default: break;
      }
    }
  }
  operations.sort((left, right) => compareCodeUnits(`${left.namespace}.${left.name}`, `${right.namespace}.${right.name}`) || compareCodeUnits(left.parameters.map((parameter) => parameter.type).join(','), right.parameters.map((parameter) => parameter.type).join(',')));
  return { entityTypes, complexTypes, enumTypes, entitySets, operations };
}
