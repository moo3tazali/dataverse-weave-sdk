import type { HttpRequest, HttpResponse, HttpTransport } from 'dataverse-weave';

/** Synthetic Dataverse metadata in Web API wire shape. No real tenant, user or business data. */
export interface WireOption { value: number; label?: string; labels?: Record<number, string>; userLabel?: string; /** Status options: the state the status belongs to. */ state?: number }
/** A DisplayName or Description: the English text, other languages, and a caller-dependent UserLocalizedLabel decoy that codegen must never read. */
export interface LabelSpec { text?: string; languages?: Record<number, string>; userLabel?: string }
/** A numeric bound; `{ raw }` is serialized as the bare JSON number token so digits beyond a double's precision reach the client exactly. */
export type WireBound = number | { raw: string } | string | null;
export interface WireAttribute {
  name: string;
  /** SchemaName (default: the logical name) and IsCustomAttribute (default false). */
  schemaName?: string; custom?: boolean;
  type: string;
  typeName?: string;
  read?: boolean; create?: boolean; update?: boolean; advancedFind?: boolean; validForOData?: boolean;
  required?: string;
  attributeOf?: string;
  sourceType?: number;
  logical?: boolean;
  maxLength?: number;
  precision?: number;
  precisionSource?: number;
  /** MinValue / MaxValue of numeric columns; the transport supplies Dataverse-shaped defaults when absent. */
  min?: WireBound; max?: WireBound;
  /** Image columns: CanStoreFullImage (default true) and IsPrimaryImage (default false). */
  full?: boolean | null; primaryImage?: boolean | null;
  /** ManagedProperty columns: ValueAttributeTypeCode (default null so unconfigured fixtures stay opaque). */
  managedPropertyValueType?: string | null;
  behavior?: string;
  targets?: string[];
  options?: { name?: string; isGlobal: boolean; items: WireOption[] };
  /** DisplayName and Description, served only when `$select` asks for them (labels on). */
  displayName?: LabelSpec; description?: LabelSpec;
}
export interface WireRelationship { schemaName: string; referenced: string; referencing: string; attribute?: string; referencedNav?: string | null; referencingNav?: string | null }
export interface WireManyToMany { schemaName: string; entity1: string; entity2: string; nav1?: string | null; nav2?: string | null; intersect: string }
export interface WireKey { name: string; attributes: string[]; status?: string }
/** Table-level metadata. Default: a standard table with concurrency on. `omit` leaves the properties out of the response (an older server). */
export interface WireTable { type?: string | null; provider?: string | null; concurrency?: boolean | null; omit?: boolean }
export interface WireEntity {
  table?: WireTable;
  logicalName: string; entitySetName: string; primaryId: string; primaryName?: string;
  /** Defaults: SchemaName = logicalName, IsCustomEntity = false. */
  schemaName?: string; custom?: boolean;
  attributes: WireAttribute[];
  manyToOne?: WireRelationship[]; oneToMany?: WireRelationship[]; manyToMany?: WireManyToMany[];
  keys?: WireKey[];
  displayName?: LabelSpec; description?: LabelSpec;
}
/** `publishers` are the CustomizationPrefix values served by the `publishers` table; empty by default. */
export interface Tenant { entities: WireEntity[]; publishers?: string[] }

const CRM = 'Microsoft.Dynamics.CRM';
/** `userLabel` simulates the caller-dependent `UserLocalizedLabel`, which codegen must never read. */
const label = (text: string | undefined, languages: Record<number, string> = {}, userLabel?: string) => (text === undefined && Object.keys(languages).length === 0 && userLabel === undefined
  ? null
  : {
    LocalizedLabels: [...(text === undefined ? [] : [{ Label: text, LanguageCode: 1033 }]), ...Object.entries(languages).map(([code, value]) => ({ Label: value, LanguageCode: Number(code) }))],
    ...(userLabel === undefined ? {} : { UserLocalizedLabel: { Label: userLabel, LanguageCode: 1036 } }),
  });

function baseAttribute(attribute: WireAttribute) {
  return {
    LogicalName: attribute.name,
    SchemaName: attribute.schemaName ?? attribute.name,
    IsCustomAttribute: attribute.custom ?? false,
    AttributeType: attribute.type,
    AttributeTypeName: { Value: attribute.typeName ?? `${attribute.type}Type` },
    IsValidForRead: attribute.read ?? true,
    IsValidForCreate: attribute.create ?? true,
    IsValidForUpdate: attribute.update ?? true,
    IsValidForAdvancedFind: { Value: attribute.advancedFind ?? true, CanBeChanged: false },
    IsValidODataAttribute: attribute.validForOData ?? true,
    RequiredLevel: { Value: attribute.required ?? 'None' },
    AttributeOf: attribute.attributeOf ?? null,
    SourceType: attribute.sourceType ?? null,
    IsPrimaryId: false,
    IsLogical: attribute.logical ?? false,
  };
}

const labelFor = (spec?: LabelSpec) => label(spec?.text, spec?.languages, spec?.userLabel);
/** DisplayName and Description of a table or column, in Dataverse wire shape. */
const labelsOf = (item: { displayName?: LabelSpec; description?: LabelSpec }) => ({ DisplayName: labelFor(item.displayName), Description: labelFor(item.description) });

const optionSet = (set: NonNullable<WireAttribute['options']>) => ({
  Name: set.name ?? null,
  IsGlobal: set.isGlobal,
  Options: set.items.map((item) => ({ Value: item.value, ...(item.state === undefined ? {} : { State: item.state }), Label: label(item.label, item.labels, item.userLabel) })),
});

const RAW = '__RAW__';
const bound = (value: WireBound | undefined, fallback: WireBound): unknown => { const chosen = value === undefined ? fallback : value; return typeof chosen === 'object' && chosen !== null ? `${RAW}${chosen.raw}` : chosen; };
/** Dataverse-shaped defaults for the bounds of each numeric type. */
const DEFAULT_BOUNDS: Record<string, [WireBound, WireBound]> = {
  Integer: [-2147483648, 2147483647],
  BigInt: [{ raw: '-9223372036854775808' }, { raw: '9223372036854775807' }],
  Double: [-100000000000, 100000000000],
  Decimal: [-100000000000, 100000000000],
  Money: [0, { raw: '922337203685477' }],
};
const tableProperties = (table: WireTable | undefined) => (table?.omit ? {} : {
  TableType: table?.type === undefined ? 'Standard' : table.type,
  IsOptimisticConcurrencyEnabled: table?.concurrency === undefined ? true : table.concurrency,
  DataProviderId: table?.provider === undefined ? null : table.provider,
  DataSourceId: null,
});

/** Tiny deterministic PRNG so shuffles are reproducible. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<Item>(items: readonly Item[], random: () => number): Item[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap] as Item, copy[index] as Item];
  }
  return copy;
}

export interface TransportOptions { shuffleSeed?: number; log?: string[]; failWith?: { match: RegExp; status: number }; extra?: (path: string) => unknown; /** CSDL text served at `$metadata`. */ csdl?: string }

/** An in-memory Web API metadata endpoint served through the runtime's HttpTransport contract. */
export function tenantTransport(tenant: Tenant, options: TransportOptions = {}): HttpTransport {
  const random = options.shuffleSeed === undefined ? undefined : mulberry32(options.shuffleSeed);
  const order = <Item,>(items: readonly Item[]): Item[] => (random ? shuffled(items, random) : [...items]);
  const respond = (request: HttpRequest, body: unknown, status = 200): HttpResponse => {
    const bodyText = JSON.stringify(body).replace(/"__RAW__([-0-9.eE+]+)"/g, '$1');
    // Like the real transports, never deliver more than the caller allowed.
    if (Buffer.byteLength(bodyText) > request.maxResponseBytes) throw new RangeError('Response exceeds maxResponseBytes');
    return { status, headers: { 'content-type': 'application/json' }, bodyText, finalUrl: request.url };
  };
  return {
    capabilities: { rawText: true, abort: true, headers: true, redirects: 'reject' },
    async send(request) {
      const url = new URL(request.url);
      const path = decodeURIComponent(url.pathname.replace(/^\/api\/data\/v9\.2\//, ''));
      options.log?.push(`${request.method} ${path}${url.search}`);
      // Like Dataverse, labels are returned only when the request selects them.
      const wantsLabels = url.searchParams.get('$select')?.split(',').includes('DisplayName') === true;
      if (!Object.keys(request.headers).some((name) => name.toLowerCase() === 'authorization')) return respond(request, { error: { code: '0x80072560', message: 'missing token' } }, 401);
      if (path === '$metadata' && options.csdl !== undefined) return { status: 200, headers: { 'content-type': 'application/xml' }, bodyText: options.csdl, finalUrl: request.url };
      if (options.failWith?.match.test(path)) return respond(request, { error: { code: '0x1', message: 'synthetic failure' } }, options.failWith.status);
      const extra = options.extra?.(path);
      if (extra !== undefined) return respond(request, extra);
      if (path === 'publishers') return respond(request, { value: (tenant.publishers ?? []).map((prefix) => ({ customizationprefix: prefix, CustomizationPrefix: prefix })) });
      if (path === 'EntityDefinitions') return respond(request, { value: order(tenant.entities).map((entity) => ({ LogicalName: entity.logicalName, EntitySetName: entity.entitySetName, PrimaryIdAttribute: entity.primaryId })) });
      const match = /^EntityDefinitions\(LogicalName='([^']+)'\)(?:\/(.+))?$/.exec(path);
      const entity = match && tenant.entities.find((candidate) => candidate.logicalName === match[1]);
      if (!match || !entity) return respond(request, { error: { code: '0x80060888', message: 'not found' } }, 404);
      const rest = match[2];
      if (rest === undefined) return respond(request, { LogicalName: entity.logicalName, SchemaName: entity.schemaName ?? entity.logicalName, IsCustomEntity: entity.custom ?? false, EntitySetName: entity.entitySetName, PrimaryIdAttribute: entity.primaryId, PrimaryNameAttribute: entity.primaryName ?? null, ...tableProperties(entity.table), ...(wantsLabels ? labelsOf(entity) : {}) });
      const attributes = order(entity.attributes);
      const cast = /^Attributes\/Microsoft\.Dynamics\.CRM\.(\w+)$/.exec(rest);
      if (rest === 'Attributes') return respond(request, { value: [...attributes.map((attribute) => ({ ...baseAttribute(attribute), ...(wantsLabels ? labelsOf(attribute) : {}) })), { ...baseAttribute({ name: entity.primaryId, type: 'Uniqueidentifier' }), IsPrimaryId: true }] });
      if (cast) {
        const type = cast[1] as string;
        const rows = attributes.flatMap((attribute) => {
          const row: Record<string, unknown> = { LogicalName: attribute.name };
          if (type === 'StringAttributeMetadata' && attribute.type === 'String') row.MaxLength = attribute.maxLength ?? 100;
          else if (type === 'MemoAttributeMetadata' && attribute.type === 'Memo') row.MaxLength = attribute.maxLength ?? 2000;
          else if (type === 'DecimalAttributeMetadata' && attribute.type === 'Decimal') { row.Precision = attribute.precision ?? 2; row.MinValue = bound(attribute.min, DEFAULT_BOUNDS.Decimal![0]); row.MaxValue = bound(attribute.max, DEFAULT_BOUNDS.Decimal![1]); }
          else if (type === 'MoneyAttributeMetadata' && attribute.type === 'Money') { row.Precision = attribute.precision ?? 2; row.PrecisionSource = attribute.precisionSource ?? 2; row.MinValue = bound(attribute.min, DEFAULT_BOUNDS.Money![0]); row.MaxValue = bound(attribute.max, DEFAULT_BOUNDS.Money![1]); }
          else if (['IntegerAttributeMetadata', 'BigIntAttributeMetadata', 'DoubleAttributeMetadata'].includes(type) && type === `${attribute.type}AttributeMetadata`) { row.MinValue = bound(attribute.min, DEFAULT_BOUNDS[attribute.type]![0]); row.MaxValue = bound(attribute.max, DEFAULT_BOUNDS[attribute.type]![1]); }
          else if (type === 'ImageAttributeMetadata' && attribute.type === 'Virtual' && attribute.typeName === 'ImageType') { row.CanStoreFullImage = attribute.full === undefined ? true : attribute.full; row.IsPrimaryImage = attribute.primaryImage === undefined ? false : attribute.primaryImage; }
          else if (type === 'ManagedPropertyAttributeMetadata' && attribute.type === 'ManagedProperty') row.ValueAttributeTypeCode = attribute.managedPropertyValueType ?? null;
          else if (type === 'DateTimeAttributeMetadata' && attribute.type === 'DateTime') row.DateTimeBehavior = attribute.behavior === undefined ? null : { Value: attribute.behavior };
          else if (type === 'LookupAttributeMetadata' && ['Lookup', 'Customer', 'Owner', 'PartyList'].includes(attribute.type)) row.Targets = attribute.targets ?? [];
          else if (attribute.options && ((type === 'PicklistAttributeMetadata' && attribute.type === 'Picklist') || (type === 'StateAttributeMetadata' && attribute.type === 'State') || (type === 'StatusAttributeMetadata' && attribute.type === 'Status') || (type === 'MultiSelectPicklistAttributeMetadata' && attribute.typeName === 'MultiSelectPicklistType'))) row.OptionSet = optionSet(attribute.options);
          else return [];
          return [row];
        });
        return respond(request, { '@odata.context': `$metadata#${CRM}`, value: rows });
      }
      const relation = (row: WireRelationship) => ({ SchemaName: row.schemaName, ReferencedEntity: row.referenced, ReferencingEntity: row.referencing, ReferencingAttribute: row.attribute ?? null, ReferencedEntityNavigationPropertyName: row.referencedNav ?? null, ReferencingEntityNavigationPropertyName: row.referencingNav ?? null });
      if (rest === 'ManyToOneRelationships') return respond(request, { value: order(entity.manyToOne ?? []).map(relation) });
      if (rest === 'OneToManyRelationships') return respond(request, { value: order(entity.oneToMany ?? []).map(relation) });
      if (rest === 'ManyToManyRelationships') return respond(request, { value: order(entity.manyToMany ?? []).map((row) => ({ SchemaName: row.schemaName, Entity1LogicalName: row.entity1, Entity2LogicalName: row.entity2, Entity1NavigationPropertyName: row.nav1 ?? null, Entity2NavigationPropertyName: row.nav2 ?? null, IntersectEntityName: row.intersect })) });
      if (rest === 'Keys') return respond(request, { value: order(entity.keys ?? []).map((key) => ({ LogicalName: key.name, SchemaName: key.name, KeyAttributes: order(key.attributes), EntityKeyIndexStatus: key.status ?? 'Active' })) });
      return respond(request, { error: { code: '0x1', message: 'unknown route' } }, 404);
    },
  };
}

export const bearerAuth = { kind: 'bearer' as const, async getToken(): Promise<string | null> { return 'synthetic-token-not-a-secret'; } };

export function opt(value: number, text?: string, labels?: Record<number, string>, userLabel?: string): WireOption {
  return { value, ...(text === undefined ? {} : { label: text }), ...(labels ? { labels } : {}), ...(userLabel === undefined ? {} : { userLabel }) };
}

/** Account/contact tenant covering every supported and unsupported kind. */
export function syntheticTenant(): Tenant {
  const sharedCategory = { name: 'new_sharedcategory', isGlobal: true, items: [opt(1, 'Alpha'), opt(2, 'Beta'), opt(3, 'Beta Plus')] };
  const account: WireEntity = {
    logicalName: 'account', entitySetName: 'accounts', primaryId: 'accountid', primaryName: 'name',
    attributes: [
      { name: 'name', type: 'String', maxLength: 160, required: 'ApplicationRequired' },
      { name: 'accountnumber', type: 'String', maxLength: 20 },
      { name: 'new_externalref', type: 'String', maxLength: 40, required: 'SystemRequired' },
      { name: 'description', type: 'Memo', maxLength: 2000 },
      { name: 'revenue', type: 'Money', precision: 2, precisionSource: 1 },
      { name: 'creditlimit', type: 'Money', precision: 3, precisionSource: 0 },
      { name: 'numberofemployees', type: 'Integer', min: 0, max: 1000000 },
      { name: 'address1_latitude', type: 'Double', min: -90, max: 90 },
      { name: 'exchangerate', type: 'Decimal', precision: 10, create: false, update: false },
      { name: 'versionnumber', type: 'BigInt', create: false, update: false },
      { name: 'new_ticks', type: 'BigInt', min: { raw: '-9007199254740993' }, max: { raw: '9223372036854775806' } },
      { name: 'createdon', type: 'DateTime', behavior: 'UserLocal', create: false, update: false },
      { name: 'new_foundeddate', type: 'DateTime', behavior: 'DateOnly' },
      { name: 'new_alarm', type: 'DateTime', behavior: 'TimeZoneIndependent' },
      { name: 'new_mystery', type: 'DateTime' },
      { name: 'donotemail', type: 'Boolean' },
      { name: 'new_correlation', type: 'Uniqueidentifier' },
      { name: 'statecode', type: 'State', required: 'SystemRequired', options: { isGlobal: false, items: [opt(0, 'Active'), opt(1, 'Inactive')] } },
      { name: 'statuscode', type: 'Status', required: 'SystemRequired', options: { isGlobal: false, items: [{ ...opt(1, 'Active'), state: 0 }, { ...opt(2, 'Inactive'), state: 1 }] } },
      { name: 'industrycode', type: 'Picklist', options: { isGlobal: false, items: [opt(1, 'Accounting'), opt(2, 'Agriculture & Allied Services'), opt(3, '3D Printing'), opt(4, 'class'), opt(5, 'Accounting!')] } },
      { name: 'new_category', type: 'Picklist', options: sharedCategory },
      { name: 'new_tags', type: 'Virtual', typeName: 'MultiSelectPicklistType', options: { isGlobal: false, items: [opt(100, 'Red'), opt(101, 'Blue')] } },
      { name: 'primarycontactid', type: 'Lookup', targets: ['contact'] },
      { name: 'parentcustomerid', type: 'Customer', targets: ['account', 'contact'] },
      { name: 'ownerid', type: 'Owner', required: 'SystemRequired', targets: ['systemuser', 'team'] },
      { name: 'createdby', type: 'Lookup', targets: ['systemuser'], create: false, update: false },
      { name: 'new_orphanlookup', type: 'Lookup', targets: ['team'] },
      { name: 'new_logo', type: 'Virtual', typeName: 'ImageType' },
      { name: 'new_attachment', type: 'Virtual', typeName: 'FileType' },
      { name: 'new_calculated', type: 'Decimal', precision: 2, sourceType: 1, create: false, update: false },
      { name: 'new_rollup', type: 'Integer', sourceType: 2, create: false, update: false },
      { name: 'new_party', type: 'PartyList' },
      { name: 'owneridname', type: 'String', attributeOf: 'ownerid', logical: true, create: false, update: false },
      { name: 'new_internal', type: 'Virtual', read: false, create: false, update: false },
      { name: 'new_opaque', type: 'ManagedProperty' },
    ],
    manyToOne: [
      { schemaName: 'account_primary_contact', referenced: 'contact', referencing: 'account', attribute: 'primarycontactid', referencingNav: 'primarycontactid', referencedNav: 'account_primary_contact' },
      { schemaName: 'account_parent_account', referenced: 'account', referencing: 'account', attribute: 'parentcustomerid', referencingNav: 'parentcustomerid_account', referencedNav: 'account_parent_account' },
      { schemaName: 'account_parent_contact', referenced: 'contact', referencing: 'account', attribute: 'parentcustomerid', referencingNav: 'parentcustomerid_contact', referencedNav: 'contact_customer_accounts' },
      { schemaName: 'user_account', referenced: 'systemuser', referencing: 'account', attribute: 'ownerid', referencingNav: 'ownerid', referencedNav: 'user_account' },
      { schemaName: 'team_account', referenced: 'team', referencing: 'account', attribute: 'ownerid', referencingNav: 'ownerid', referencedNav: 'team_account' },
      { schemaName: 'createdby_account', referenced: 'systemuser', referencing: 'account', attribute: 'createdby', referencingNav: 'createdby', referencedNav: 'lk_account_createdby' },
    ],
    oneToMany: [
      { schemaName: 'contact_customer_accounts', referenced: 'account', referencing: 'contact', attribute: 'parentcustomerid', referencedNav: 'contact_customer_accounts', referencingNav: 'parentcustomerid_account' },
      { schemaName: 'account_parent_account', referenced: 'account', referencing: 'account', attribute: 'parentcustomerid', referencedNav: 'account_parent_account', referencingNav: 'parentcustomerid_account' },
    ],
    manyToMany: [
      { schemaName: 'new_account_contact', entity1: 'account', entity2: 'contact', nav1: 'new_account_contact', nav2: 'new_contact_account', intersect: 'new_account_contact' },
    ],
    keys: [
      { name: 'new_externalref_key', attributes: ['new_externalref'] },
      { name: 'new_old_key', attributes: ['accountnumber'], status: 'Pending' },
      { name: 'new_broken_key', attributes: ['new_party'] },
    ],
  };
  const contact: WireEntity = {
    logicalName: 'contact', entitySetName: 'contacts', primaryId: 'contactid', primaryName: 'fullname',
    attributes: [
      { name: 'fullname', type: 'String', maxLength: 160, create: false, update: false },
      { name: 'firstname', type: 'String', maxLength: 50 },
      { name: 'lastname', type: 'String', maxLength: 50, required: 'SystemRequired' },
      { name: 'emailaddress1', type: 'String', maxLength: 100 },
      { name: 'new_category', type: 'Picklist', options: sharedCategory },
      { name: 'statecode', type: 'State', required: 'SystemRequired', options: { isGlobal: false, items: [opt(0, 'Active'), opt(1, 'Inactive')] } },
      { name: 'parentcustomerid', type: 'Customer', targets: ['account', 'contact'] },
      { name: 'ownerid', type: 'Owner', required: 'SystemRequired', targets: ['systemuser', 'team'] },
    ],
    manyToOne: [
      { schemaName: 'contact_customer_accounts', referenced: 'account', referencing: 'contact', attribute: 'parentcustomerid', referencingNav: 'parentcustomerid_account', referencedNav: 'contact_customer_accounts' },
      { schemaName: 'contact_customer_contacts', referenced: 'contact', referencing: 'contact', attribute: 'parentcustomerid', referencingNav: 'parentcustomerid_contact', referencedNav: 'contact_customer_contacts' },
      { schemaName: 'user_contact', referenced: 'systemuser', referencing: 'contact', attribute: 'ownerid', referencingNav: 'ownerid' },
      { schemaName: 'team_contact', referenced: 'team', referencing: 'contact', attribute: 'ownerid', referencingNav: 'ownerid' },
    ],
    oneToMany: [
      { schemaName: 'account_primary_contact', referenced: 'contact', referencing: 'account', attribute: 'primarycontactid', referencedNav: 'account_primary_contact', referencingNav: 'primarycontactid' },
    ],
    manyToMany: [
      { schemaName: 'new_account_contact', entity1: 'account', entity2: 'contact', nav1: 'new_account_contact', nav2: 'new_contact_account', intersect: 'new_account_contact' },
    ],
  };
  return {
    entities: [
      account, contact,
      { logicalName: 'systemuser', entitySetName: 'systemusers', primaryId: 'systemuserid', attributes: [] },
      { logicalName: 'team', entitySetName: 'teams', primaryId: 'teamid', attributes: [] },
      { logicalName: 'unrelated', entitySetName: 'unrelateds', primaryId: 'unrelatedid', attributes: [{ name: 'must_not_be_read', type: 'String' }] },
    ],
  };
}

const pad = (value: number) => String(value).padStart(4, '0');
export const scaleEntityName = (index: number) => `new_entity${pad(index)}`;

/**
 * Deterministic synthetic tenant of `count` entities with about 40 attributes each: every supported kind,
 * three local choices, one shared global choice, single and polymorphic lookups, relationships and a key.
 */
export function scaleTenant(count: number): Tenant {
  const shared = { name: 'new_scaleshared', isGlobal: true, items: [opt(1, 'One'), opt(2, 'Two'), opt(3, 'Three')] };
  const entities: WireEntity[] = [];
  const stateSet = { isGlobal: false, items: [opt(0, 'Active'), opt(1, 'Inactive')] };
  const statusSet = { isGlobal: false, items: [{ ...opt(1, 'Active'), state: 0 }, { ...opt(2, 'Inactive'), state: 1 }] };
  const local = (base: number) => ({ isGlobal: false, items: [0, 1, 2, 3, 4, 5].map((offset) => opt(base + offset, `Option ${base + offset}`)) });
  const manyToOne = new Map<number, WireRelationship[]>();
  const oneToMany = new Map<number, WireRelationship[]>();
  const lookupTargets = [1, 7, 13];
  for (let index = 0; index < count; index += 1) {
    const name = scaleEntityName(index);
    for (const [lookup, step] of lookupTargets.entries()) {
      const target = (index + step) % count;
      if (target === index) continue;
      const relationship: WireRelationship = { schemaName: `${name}_lk${lookup}`, referenced: scaleEntityName(target), referencing: name, attribute: `new_lk${lookup}`, referencingNav: `new_lk${lookup}`, referencedNav: `${name}_lk${lookup}_rev` };
      manyToOne.set(index, [...(manyToOne.get(index) ?? []), relationship]);
      oneToMany.set(target, [...(oneToMany.get(target) ?? []), relationship]);
    }
  }
  for (let index = 0; index < count; index += 1) {
    const name = scaleEntityName(index);
    const attributes: WireAttribute[] = [
      { name: 'new_name', type: 'String', maxLength: 160, required: 'ApplicationRequired' },
      ...Array.from({ length: 8 }, (_, n): WireAttribute => ({ name: `new_s${n}`, type: 'String', maxLength: 50 + n })),
      { name: 'new_memo', type: 'Memo', maxLength: 4000 },
      ...Array.from({ length: 4 }, (_, n): WireAttribute => ({ name: `new_i${n}`, type: 'Integer', ...(n % 2 === 0 ? { min: 0, max: 1000 + n } : {}) })),
      { name: 'new_d0', type: 'Double' }, { name: 'new_d1', type: 'Double' },
      { name: 'new_dec', type: 'Decimal', precision: 4 },
      { name: 'new_money', type: 'Money', precision: 2, precisionSource: 2 },
      { name: 'new_big', type: 'BigInt', create: false, update: false },
      { name: 'new_when', type: 'DateTime', behavior: 'UserLocal' },
      { name: 'new_day', type: 'DateTime', behavior: 'DateOnly' },
      { name: 'new_wall', type: 'DateTime', behavior: 'TimeZoneIndependent' },
      ...Array.from({ length: 3 }, (_, n): WireAttribute => ({ name: `new_b${n}`, type: 'Boolean' })),
      { name: 'new_ref', type: 'Uniqueidentifier' },
      { name: 'new_c0', type: 'Picklist', options: local(10) },
      { name: 'new_c1', type: 'Picklist', options: local(20) },
      { name: 'new_c2', type: 'Picklist', options: local(30) },
      { name: 'new_shared', type: 'Picklist', options: shared },
      { name: 'new_multi', type: 'Virtual', typeName: 'MultiSelectPicklistType', options: local(100) },
      { name: 'statecode', type: 'State', required: 'SystemRequired', options: stateSet },
      { name: 'statuscode', type: 'Status', required: 'SystemRequired', options: statusSet },
      ...lookupTargets.flatMap((step, lookup): WireAttribute[] => ((index + step) % count === index ? [] : [{ name: `new_lk${lookup}`, type: 'Lookup', targets: [scaleEntityName((index + step) % count)] }])),
      { name: 'ownerid', type: 'Owner', required: 'SystemRequired', targets: ['systemuser', 'team'] },
    ];
    entities.push({
      logicalName: name, entitySetName: `${name}s`, primaryId: `${name}id`, primaryName: 'new_name',
      attributes,
      manyToOne: [
        ...(manyToOne.get(index) ?? []),
        { schemaName: `user_${name}`, referenced: 'systemuser', referencing: name, attribute: 'ownerid', referencingNav: 'ownerid' },
        { schemaName: `team_${name}`, referenced: 'team', referencing: name, attribute: 'ownerid', referencingNav: 'ownerid' },
      ],
      oneToMany: oneToMany.get(index) ?? [], manyToMany: [],
      keys: [{ name: 'new_name_key', attributes: ['new_name'] }],
    });
  }
  entities.push({ logicalName: 'systemuser', entitySetName: 'systemusers', primaryId: 'systemuserid', attributes: [] });
  entities.push({ logicalName: 'team', entitySetName: 'teams', primaryId: 'teamid', attributes: [] });
  return { entities };
}

/** The synthetic tenant plus the email table, its party list columns, the activity party table and the lead/queue tables: what the email facet is generated from (selected tables only; see Learn: ActivityParty). */
export const emailTenant = (options: { regarding?: string[]; navigation?: boolean; partyNav?: boolean; withActivityParty?: boolean; omitParty?: string } = {}): Tenant => {
  const tenant = syntheticTenant();
  const targets = options.regarding ?? ['account', 'contact', 'lead'];
  const party = (name: string, list: string[]): WireAttribute => ({ name, type: 'PartyList', targets: list });
  const email: WireEntity = {
    logicalName: 'email', entitySetName: 'emails', primaryId: 'activityid', primaryName: 'subject',
    attributes: [
      { name: 'subject', type: 'String', maxLength: 200 },
      { name: 'regardingobjectid', type: 'Lookup', targets },
      ...[['from', ['queue', 'systemuser']], ['to', ['account', 'contact', 'queue', 'systemuser', 'unresolvedaddress']], ['cc', ['account', 'contact', 'systemuser']], ['bcc', ['contact']]]
        .filter(([role]) => role !== options.omitParty).map(([role, list]) => party(role as string, list as string[])),
    ],
    manyToOne: options.navigation === false ? [] : [
      { schemaName: 'email_account', referenced: 'account', referencing: 'email', attribute: 'regardingobjectid', referencingNav: 'regardingobjectid_account_email' },
      { schemaName: 'email_contact', referenced: 'contact', referencing: 'email', attribute: 'regardingobjectid', referencingNav: 'regardingobjectid_contact_email' },
    ],
  };
  const partyRelationships = options.partyNav === false ? [] : ['account', 'contact', 'systemuser'].map((target) => ({ schemaName: `activityparty_${target}`, referenced: target, referencing: 'activityparty', attribute: 'partyid', referencingNav: `partyid_${target}` }));
  tenant.entities.push({ logicalName: 'lead', entitySetName: 'leads', primaryId: 'leadid', attributes: [] }, { logicalName: 'queue', entitySetName: 'queues', primaryId: 'queueid', attributes: [] }, email, { logicalName: 'activityparty', entitySetName: 'activityparties', primaryId: 'activitypartyid', attributes: [{ name: 'partyid', type: 'Lookup', targets: ['account', 'contact', 'systemuser'] }], manyToOne: partyRelationships });
  return tenant;
};

/**
 * Owner metadata as Microsoft documents it (Learn: `account` and `principal` EntityType references, `owner` table reference; retrieved 2026-10-09). The Web API gives an owned table
 * THREE separate single-valued navigations, each with exactly one referenced table: `ownerid` (typed `principal`, partner `owner_accounts`; the `owner` table), `owninguser` (`systemuser`, partner
 * `user_accounts`) and `owningteam` (`team`, partner `team_accounts`). `_ownerid_value`, `_owninguser_value` and `_owningteam_value` are the matching lookup properties. The relationship rows
 * below are the metadata shape that follows from those pages; the exact EntityDefinitions rows were NOT observed on a live organization (the offline check this fixture serves is flagged live-only).
 */
export const documentedOwnerTenant = (): Tenant => {
  const tenant = syntheticTenant();
  const account = tenant.entities.find((entity) => entity.logicalName === 'account')!;
  account.attributes = account.attributes.filter((attribute) => attribute.name !== 'ownerid' && attribute.name !== 'owneridname');
  account.attributes.push(
    { name: 'ownerid', type: 'Owner', required: 'SystemRequired', targets: ['systemuser', 'team'] },
    { name: 'owninguser', type: 'Lookup', targets: ['systemuser'], create: false, update: false },
    { name: 'owningteam', type: 'Lookup', targets: ['team'], create: false, update: false },
  );
  account.manyToOne = [
    ...(account.manyToOne ?? []).filter((row) => row.attribute !== 'ownerid'),
    { schemaName: 'owner_accounts', referenced: 'owner', referencing: 'account', attribute: 'ownerid', referencingNav: 'ownerid', referencedNav: 'owner_accounts' },
    { schemaName: 'user_accounts', referenced: 'systemuser', referencing: 'account', attribute: 'owninguser', referencingNav: 'owninguser', referencedNav: 'user_accounts' },
    { schemaName: 'team_accounts', referenced: 'team', referencing: 'account', attribute: 'owningteam', referencingNav: 'owningteam', referencedNav: 'team_accounts' },
  ];
  tenant.entities.push({ logicalName: 'owner', entitySetName: 'owners', primaryId: 'ownerid', primaryName: 'name', attributes: [{ name: 'name', type: 'String', maxLength: 160, create: false, update: false }] });
  return tenant;
};
