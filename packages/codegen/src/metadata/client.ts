import { fail } from '../errors.js';
import { compareCodeUnits } from '../util/json.js';
import {
  LOGICAL, METADATA_LIMITS, NAME, PUBLISHER_PREFIX, boundOf, isRec, labelFields, listOf, optBool, optInt, optStr, parseAttribute, parseKey, parseManyToMany, parseOptionSet, parseRelationship, recOf, strOf,
  type NamingMode, type RawAttribute, type RawEntity, type RawFacetSources, type RawHeader, type RawMetadata, type RawTable,
} from './wire.js';

/** The origin (`https://host[:port]`, no path) and Web API version (`v9.2`) a metadata source is bound to. */
export interface MetadataEndpoint { readonly origin: string; readonly apiVersion: string }

/** Read-only metadata transport. Implementations perform authenticated GETs against the Web API. */
export interface MetadataSource {
  /** The trusted organization origin and Web API version this source talks to. Continuation links are followed only when they stay on exactly this origin and version; a source without it cannot follow one. */
  readonly endpoint?: MetadataEndpoint;
  getJson(path: string, query?: Readonly<Record<string, string>>): Promise<unknown>;
  /** Follows an admitted continuation as literal wire text; no query reconstruction. */
  getContinuation?(url: string): Promise<unknown>;
  /** Bounded text of the organization's CSDL document (`$metadata`). Only needed when the config selects operations. */
  getCsdlText?(): Promise<string>;
}

const CRM = 'Microsoft.Dynamics.CRM';
const ATTRIBUTE_SELECT = 'LogicalName,SchemaName,IsCustomAttribute,AttributeType,AttributeTypeName,IsValidForRead,IsValidForCreate,IsValidForUpdate,IsValidForAdvancedFind,IsValidODataAttribute,RequiredLevel,AttributeOf,SourceType,IsPrimaryId,IsLogical';
/** Display label columns. Requested only when labels were asked for, so the default requests stay byte-identical. */
const LABEL_SELECT = ',DisplayName,Description';
const RELATIONSHIP_SELECT = 'SchemaName,ReferencedEntity,ReferencingEntity,ReferencingAttribute,ReferencedEntityNavigationPropertyName,ReferencingEntityNavigationPropertyName';
const MANY_TO_MANY_SELECT = 'SchemaName,Entity1LogicalName,Entity2LogicalName,Entity1NavigationPropertyName,Entity2NavigationPropertyName,IntersectEntityName';
const ENTITY_SELECT = 'LogicalName,SchemaName,IsCustomEntity,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute,TableType,IsOptimisticConcurrencyEnabled,DataProviderId,DataSourceId';
const PUBLISHER_SELECT = 'customizationprefix';
const POOL_SIZE = 4;

const entityPath = (logicalName: string): string => `EntityDefinitions(LogicalName='${logicalName}')`;

/** Counts and bounds requests. Wraps a MetadataSource and follows only validated, same-origin next links. */
export function boundedSource(source: MetadataSource): { readonly pages: (path: string, query?: Readonly<Record<string, string>>) => Promise<readonly unknown[]>; readonly one: (path: string, query?: Readonly<Record<string, string>>) => Promise<unknown>; readonly requests: () => number } {
  let requests = 0;
  const count = (): void => {
    requests += 1;
    if (requests > METADATA_LIMITS.maxRequests) throw fail('metadata', 'CODEGEN_METADATA_LIMIT', 'The metadata request budget was exceeded.');
  };
  const call = async (path: string, query?: Readonly<Record<string, string>>): Promise<unknown> => {
    count();
    return source.getJson(path, query);
  };
  return {
    requests: () => requests,
    one: call,
    async pages(path, query) {
      const rows: unknown[] = [];
      let next: string | undefined;
      let more = true;
      for (let page = 0; more; page += 1) {
        if (page >= METADATA_LIMITS.maxPagesPerQuery) throw fail('metadata', 'CODEGEN_METADATA_LIMIT', 'A metadata collection exceeded the page limit.');
        let response: unknown;
        if (next === undefined) response = await call(path, query);
        else {
          if (source.getContinuation === undefined) throw fail('metadata', 'CODEGEN_METADATA_INVALID', 'The metadata source cannot follow an opaque continuation.');
          count();
          response = await source.getContinuation(next);
        }
        const body = recOf(response, 'response');
        rows.push(...listOf(body.value, 'response.value', METADATA_LIMITS.maxEntityHeaders));
        if (rows.length > METADATA_LIMITS.maxEntityHeaders) throw fail('metadata', 'CODEGEN_METADATA_LIMIT', 'A metadata collection exceeded the row limit.');
        const link = body['@odata.nextLink'];
        more = link !== undefined && link !== null;
        if (more) {
          const target = nextLinkTarget(link, source.endpoint);
          if (target.path !== path) throw invalidLink();
          next = target.url;
        }
      }
      return rows;
    },
  };
}

const invalidLink = () => fail('metadata', 'CODEGEN_METADATA_INVALID', 'A metadata next link is invalid.');
const MAX_LINK_CHARS = 8_192;
const MAX_CONTINUATION_PARAMETERS = 32;
const MAX_CONTINUATION_PART_CHARS = 4_096;

/**
 * Parses solely to validate the continuation; the original URL is retained for the request and the query is never rebuilt.
 * The link must be a printable-ASCII string that begins with the trusted organization origin and Web API root of this source (`<origin>/api/data/<version>/`,
 * origin and version both equal; that rules out other origins, other API versions, user information, ports, look-alike hosts and backslash tricks). It carries no
 * fragment; its path has no empty, `.` or `..` segment (also when percent-encoded) and no encoded separator; every percent-escape must decode; and a query
 * parameter name must not repeat, preserving the admitted metadata continuation profile. Anything else is `CODEGEN_METADATA_INVALID`; nothing is requested.
 */
export function nextLinkTarget(link: unknown, endpoint: MetadataEndpoint | undefined): { path: string; url: string } {
  if (endpoint === undefined) throw fail('metadata', 'CODEGEN_METADATA_INVALID', 'A metadata next link cannot be followed because this source does not name its trusted origin.');
  if (typeof link !== 'string' || link.length === 0 || link.length > MAX_LINK_CHARS || !/^[\x21-\x7e]+$/.test(link) || link.includes('\\')) throw invalidLink();
  const root = `${endpoint.origin}/api/data/${endpoint.apiVersion}/`;
  if (link.slice(0, root.length).toLowerCase() !== root.toLowerCase() || link.includes('#')) throw invalidLink();
  const rest = link.slice(root.length);
  const split = rest.indexOf('?');
  const rawPath = split < 0 ? rest : rest.slice(0, split);
  const rawQuery = split < 0 ? '' : rest.slice(split + 1);
  if (rawPath.length === 0) throw invalidLink();
  const decode = (text: string, plus: boolean): string => {
    try { return decodeURIComponent(plus ? text.replace(/\+/g, ' ') : text); } catch { throw invalidLink(); }
  };
  const segments = rawPath.split('/').map((segment) => {
    if (segment.length === 0 || /%(?:2f|5c|00)/i.test(segment)) throw invalidLink();
    const decoded = decode(segment, false);
    if (decoded === '.' || decoded === '..' || /[\\/?#\u0000-\u001f\u007f]/.test(decoded)) throw invalidLink();
    return decoded;
  });
  const names = new Set<string>();
  if (rawQuery.length > 0) {
    const pairs = rawQuery.split('&');
    if (pairs.length > MAX_CONTINUATION_PARAMETERS) throw invalidLink();
    for (const pair of pairs) {
      const equals = pair.indexOf('=');
      const rawName = equals < 0 ? pair : pair.slice(0, equals);
      const rawValue = equals < 0 ? '' : pair.slice(equals + 1);
      if (rawName.length === 0 || rawName.length > MAX_CONTINUATION_PART_CHARS || rawValue.length > MAX_CONTINUATION_PART_CHARS) throw invalidLink();
      const name = decode(rawName, true);
      if (names.has(name)) throw fail('metadata', 'CODEGEN_METADATA_INVALID', 'A metadata next link repeats a query parameter.');
      names.add(name);
      decode(rawValue, true);
    }
  }
  return { path: segments.join('/'), url: link };
}

async function mapPool<Item, Result>(items: readonly Item[], work: (item: Item) => Promise<Result>): Promise<Result[]> {
  const results = new Array<Result>(items.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await work(items[index] as Item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(POOL_SIZE, items.length) }, worker));
  return results;
}

function bounds(row: Record<string, unknown>, entity: string): { min?: string; max?: string } {
  const min = boundOf(row.MinValue, `${entity}.${String(row.LogicalName)}.MinValue`);
  const max = boundOf(row.MaxValue, `${entity}.${String(row.LogicalName)}.MaxValue`);
  return { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}

/** Table kind facts as the response carried them: nothing is defaulted here (absent stays absent), interpretation belongs to normalization. */
function tableOf(definition: Record<string, unknown>, entity: string): RawTable {
  const type = optStr(definition.TableType, `${entity}.TableType`);
  const provider = definition.DataProviderId === undefined ? undefined : definition.DataProviderId === null ? false : (strOf(definition.DataProviderId, `${entity}.DataProviderId`), true);
  const flag = isRec(definition.IsOptimisticConcurrencyEnabled) ? definition.IsOptimisticConcurrencyEnabled.Value : definition.IsOptimisticConcurrencyEnabled;
  const concurrency = optBool(flag, `${entity}.IsOptimisticConcurrencyEnabled`);
  return { ...(type === undefined ? {} : { type }), ...(provider === undefined ? {} : { provider }), ...(concurrency === undefined ? {} : { concurrency }) };
}

async function acquireAttributes(bounded: ReturnType<typeof boundedSource>, logicalName: string, labelLanguage: number | undefined): Promise<RawAttribute[]> {
  const base = `${entityPath(logicalName)}/Attributes`;
  const rows = await bounded.pages(base, { $select: ATTRIBUTE_SELECT + (labelLanguage === undefined ? '' : LABEL_SELECT) });
  if (rows.length > METADATA_LIMITS.maxAttributesPerEntity) throw fail('metadata', 'CODEGEN_METADATA_LIMIT', `Entity ${logicalName} exceeds the attribute limit.`);
  const attributes = new Map<string, RawAttribute>();
  rows.forEach((row, index) => {
    const attribute = parseAttribute(row, `${logicalName}.Attributes[${index}]`, labelLanguage);
    if (attributes.has(attribute.logicalName)) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Entity ${logicalName} repeats attribute ${attribute.logicalName}.`);
    attributes.set(attribute.logicalName, attribute);
  });
  const merge = (name: string, extra: Partial<Record<keyof RawAttribute, unknown>>): void => {
    const current = attributes.get(name);
    if (current) attributes.set(name, { ...current, ...extra } as RawAttribute);
  };
  const cast = async (type: string, select: string, expand?: string): Promise<readonly Record<string, unknown>[]> => {
    const result = await bounded.pages(`${base}/${CRM}.${type}`, { $select: select, ...(expand ? { $expand: expand } : {}) });
    return result.map((row, index) => recOf(row, `${logicalName}.${type}[${index}]`));
  };
  for (const row of await cast('StringAttributeMetadata', 'LogicalName,MaxLength')) merge(strOf(row.LogicalName, 'LogicalName', LOGICAL), { maxLength: optInt(row.MaxLength, 'MaxLength') });
  for (const row of await cast('MemoAttributeMetadata', 'LogicalName,MaxLength')) merge(strOf(row.LogicalName, 'LogicalName', LOGICAL), { maxLength: optInt(row.MaxLength, 'MaxLength') });
  for (const row of await cast('DecimalAttributeMetadata', 'LogicalName,Precision,MinValue,MaxValue')) merge(strOf(row.LogicalName, 'LogicalName', LOGICAL), { precision: optInt(row.Precision, 'Precision'), ...bounds(row, logicalName) });
  for (const row of await cast('MoneyAttributeMetadata', 'LogicalName,Precision,PrecisionSource,MinValue,MaxValue')) merge(strOf(row.LogicalName, 'LogicalName', LOGICAL), { precision: optInt(row.Precision, 'Precision'), precisionSource: optInt(row.PrecisionSource, 'PrecisionSource'), ...bounds(row, logicalName) });
  for (const type of ['IntegerAttributeMetadata', 'BigIntAttributeMetadata', 'DoubleAttributeMetadata']) for (const row of await cast(type, 'LogicalName,MinValue,MaxValue')) merge(strOf(row.LogicalName, 'LogicalName', LOGICAL), bounds(row, logicalName));
  for (const row of await cast('ImageAttributeMetadata', 'LogicalName,CanStoreFullImage,IsPrimaryImage')) merge(strOf(row.LogicalName, 'LogicalName', LOGICAL), { canStoreFullImage: optBool(row.CanStoreFullImage, 'CanStoreFullImage'), isPrimaryImage: optBool(row.IsPrimaryImage, 'IsPrimaryImage') });
  for (const row of await cast('DateTimeAttributeMetadata', 'LogicalName,DateTimeBehavior')) {
    const behavior = row.DateTimeBehavior === null || row.DateTimeBehavior === undefined ? undefined : optStr(recOf(row.DateTimeBehavior, 'DateTimeBehavior').Value, 'DateTimeBehavior.Value');
    merge(strOf(row.LogicalName, 'LogicalName', LOGICAL), { dateTimeBehavior: behavior });
  }
  for (const row of await cast('LookupAttributeMetadata', 'LogicalName,Targets')) {
    const targets = listOf(row.Targets, 'Targets', 64).map((item, index) => strOf(item, `Targets[${index}]`, LOGICAL));
    merge(strOf(row.LogicalName, 'LogicalName', LOGICAL), { targets });
  }
  for (const type of ['PicklistAttributeMetadata', 'StateAttributeMetadata', 'StatusAttributeMetadata', 'MultiSelectPicklistAttributeMetadata']) {
    for (const row of await cast(type, 'LogicalName', 'OptionSet')) {
      const name = strOf(row.LogicalName, 'LogicalName', LOGICAL);
      merge(name, { optionSet: row.OptionSet === null || row.OptionSet === undefined ? undefined : parseOptionSet(row.OptionSet, `${logicalName}.${name}.OptionSet`) });
    }
  }
  if ([...attributes.values()].some((attribute) => attribute.attributeType === 'ManagedProperty')) {
    for (const row of await cast('ManagedPropertyAttributeMetadata', 'LogicalName,ValueAttributeTypeCode')) {
      merge(strOf(row.LogicalName, 'LogicalName', LOGICAL), { managedPropertyValueType: optStr(row.ValueAttributeTypeCode, 'ValueAttributeTypeCode') });
    }
  }
  return [...attributes.values()];
}

async function acquireEntity(bounded: ReturnType<typeof boundedSource>, logicalName: string, labelLanguage: number | undefined): Promise<RawEntity> {
  let definition: Record<string, unknown>;
  try {
    definition = recOf(await bounded.one(entityPath(logicalName), { $select: ENTITY_SELECT + (labelLanguage === undefined ? '' : LABEL_SELECT) }), logicalName);
  } catch (error) {
    if (error instanceof Error && error.name === 'DataverseError' && (error as { details?: { status?: number } }).details?.status === 404) throw fail('metadata', 'CODEGEN_ENTITY_NOT_FOUND', `Selected entity ${logicalName} was not found in the environment metadata.`);
    throw error;
  }
  if (definition.LogicalName !== logicalName) throw fail('metadata', 'CODEGEN_METADATA_INVALID', `Metadata for ${logicalName} names a different entity.`);
  const schemaName = optStr(definition.SchemaName, `${logicalName}.SchemaName`, NAME);
  if (schemaName === undefined || typeof definition.IsCustomEntity !== 'boolean') throw fail('metadata', 'CODEGEN_METADATA_INCOMPLETE', `Metadata for ${logicalName} does not report its SchemaName or IsCustomEntity; the environment response is incomplete.`);
  const attributes = await acquireAttributes(bounded, logicalName, labelLanguage);
  const relationshipRows = async (collection: string, select: string) => bounded.pages(`${entityPath(logicalName)}/${collection}`, { $select: select });
  const manyToOne = (await relationshipRows('ManyToOneRelationships', RELATIONSHIP_SELECT)).map((row, index) => parseRelationship(row, `${logicalName}.ManyToOne[${index}]`));
  const oneToMany = (await relationshipRows('OneToManyRelationships', RELATIONSHIP_SELECT)).map((row, index) => parseRelationship(row, `${logicalName}.OneToMany[${index}]`));
  const manyToMany = (await relationshipRows('ManyToManyRelationships', MANY_TO_MANY_SELECT)).map((row, index) => parseManyToMany(row, `${logicalName}.ManyToMany[${index}]`));
  const keys = (await bounded.pages(`${entityPath(logicalName)}/Keys`, { $select: 'LogicalName,SchemaName,KeyAttributes,EntityKeyIndexStatus' })).map((row, index) => parseKey(row, `${logicalName}.Keys[${index}]`));
  if (manyToOne.length + oneToMany.length + manyToMany.length > METADATA_LIMITS.maxRelationshipsPerEntity || keys.length > METADATA_LIMITS.maxKeysPerEntity) throw fail('metadata', 'CODEGEN_METADATA_LIMIT', `Entity ${logicalName} exceeds the relationship or key limit.`);
  const primaryNameAttribute = optStr(definition.PrimaryNameAttribute, `${logicalName}.PrimaryNameAttribute`, LOGICAL);
  return {
    logicalName,
    schemaName,
    custom: definition.IsCustomEntity,
    table: tableOf(definition, logicalName),
    entitySetName: strOf(definition.EntitySetName, `${logicalName}.EntitySetName`),
    primaryIdAttribute: strOf(definition.PrimaryIdAttribute, `${logicalName}.PrimaryIdAttribute`, LOGICAL),
    ...(primaryNameAttribute === undefined ? {} : { primaryNameAttribute }),
    ...labelFields(definition, labelLanguage),
    attributes, manyToOne, oneToMany, manyToMany, keys,
  };
}

/**
 * The email facet binds party columns through the relationships of `activityparty.partyid`. When `email` is selected but `activityparty` is not, those relationship rows are read here
 * (one read-only request, selected columns only); a missing table leaves the sources absent and normalization reports the unresolved navigation instead of guessing it.
 */
async function acquireFacetSources(bounded: ReturnType<typeof boundedSource>, selected: readonly string[]): Promise<RawFacetSources | undefined> {
  if (!selected.includes('email') || selected.includes('activityparty')) return undefined;
  try {
    const rows = await bounded.pages(`${entityPath('activityparty')}/ManyToOneRelationships`, { $select: RELATIONSHIP_SELECT });
    const activityPartyRelationships = rows.map((row, index) => parseRelationship(row, `activityparty.ManyToOne[${index}]`)).filter((row) => row.referencingEntity === 'activityparty' && row.referencingAttribute === 'partyid');
    return { activityPartyRelationships };
  } catch (error) {
    if (error instanceof Error && error.name === 'DataverseError' && (error as { details?: { status?: number } }).details?.status === 404) return undefined;
    throw error;
  }
}

/**
 * Reads selected metadata through a read-only source. Never writes, never follows links outside the Web API.
 * `labelLanguage` is passed only when labels were requested (`jsdoc` on); then the entity and column reads also ask for DisplayName and Description.
 */
export async function acquireRawMetadata(source: MetadataSource, selected: readonly string[], naming: NamingMode, labelLanguage?: number): Promise<RawMetadata> {
  const bounded = boundedSource(source);
  // The publisher table is read only in strip mode; preserve mode never sends that request.
  const publisherPrefixes = naming === 'strip' ? await acquirePublisherPrefixes(bounded) : undefined;
  const headerRows = await bounded.pages('EntityDefinitions', { $select: 'LogicalName,EntitySetName,PrimaryIdAttribute' });
  const headers: RawHeader[] = headerRows.map((row, index) => {
    const item = recOf(row, `EntityDefinitions[${index}]`);
    return { logicalName: strOf(item.LogicalName, `EntityDefinitions[${index}].LogicalName`, LOGICAL), entitySetName: strOf(item.EntitySetName, `EntityDefinitions[${index}].EntitySetName`), primaryIdAttribute: strOf(item.PrimaryIdAttribute, `EntityDefinitions[${index}].PrimaryIdAttribute`, LOGICAL) };
  });
  const known = new Set(headers.map((header) => header.logicalName));
  const missing = selected.filter((name) => !known.has(name));
  if (missing.length > 0) throw fail('metadata', 'CODEGEN_ENTITY_NOT_FOUND', `Selected entities were not found in the environment metadata: ${missing.join(', ')}.`);
  const entities = await mapPool(selected, (name) => acquireEntity(bounded, name, labelLanguage));
  const facetSources = await acquireFacetSources(bounded, selected);
  return { headers, entities, ...(facetSources === undefined ? {} : { facetSources }), ...(publisherPrefixes === undefined ? {} : { publisherPrefixes }) };
}

/** Customization prefixes of every publisher in the environment, sorted and unique. Used only to strip a custom component's publisher prefix. */
async function acquirePublisherPrefixes(bounded: ReturnType<typeof boundedSource>): Promise<string[]> {
  const rows = await bounded.pages('publishers', { $select: PUBLISHER_SELECT });
  const prefixes = new Set<string>();
  rows.forEach((row, index) => {
    const raw = recOf(row, `publishers[${index}]`);
    const val = raw.customizationprefix ?? raw.CustomizationPrefix;
    if (typeof val === 'string' && val.length > 0) {
      const prefix = strOf(val, `publishers[${index}].customizationprefix`, PUBLISHER_PREFIX);
      prefixes.add(prefix);
    }
  });
  return [...prefixes].sort(compareCodeUnits);
}
