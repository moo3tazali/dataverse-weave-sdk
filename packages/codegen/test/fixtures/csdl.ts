import type { SchemaIr } from '../../src/ir/schema.js';

/** Synthetic CSDL (OData 4.0 edmx) for the account/contact tenant. No real organization, user or data. */
const EDMX = 'http://docs.oasis-open.org/odata/ns/edmx';
const EDM = 'http://docs.oasis-open.org/odata/ns/edm';

const EDM_TYPE: Readonly<Record<string, string>> = {
  string: 'Edm.String', memo: 'Edm.String', boolean: 'Edm.Boolean', integer: 'Edm.Int32', double: 'Edm.Double', bigint: 'Edm.Int64', decimal: 'Edm.Decimal',
  money: 'Edm.Decimal', datetime: 'Edm.DateTimeOffset', guid: 'Edm.Guid', choice: 'Edm.Int32', multichoice: 'Edm.String',
};

export interface CsdlOptions {
  /** Operation XML placed inside the `Microsoft.Dynamics.CRM` schema, after the entity types. */
  readonly operations?: string;
  /** Extra complex/enum type XML for the same schema. */
  readonly types?: string;
  /** Properties to omit, as `entity.property`, to simulate disagreement with the metadata. */
  readonly omitProperties?: readonly string[];
  /** Property type overrides, as `entity.property` -> Edm type, to simulate a document that contradicts the metadata. */
  readonly propertyTypes?: Readonly<Record<string, string>>;
  /** Navigation type overrides, as `entity.navigation` -> declared type (`mscrm.contact`, `Collection(mscrm.contact)`). */
  readonly navigationTypes?: Readonly<Record<string, string>>;
  /** Entity set name overrides, by entity logical name. */
  readonly entitySets?: Readonly<Record<string, string>>;
  /** Reverses declaration order inside the schema (the parsed model must not depend on it). */
  readonly reverse?: boolean;
}

/** An exposed entity type per selected entity, derived from the IR so the cross-validation facts always agree unless the test omits one on purpose. */
export function syntheticCsdl(ir: SchemaIr, options: CsdlOptions = {}): string {
  const omit = new Set(options.omitProperties ?? []);
  const blocks: string[] = [];
  const sets: string[] = [];
  for (const entity of ir.entities) {
    const properties = new Map<string, string>();
    properties.set(entity.primaryIdAttribute, 'Edm.Guid');
    for (const attribute of entity.attributes) {
      if (attribute.kind === 'file' || attribute.kind === 'image') continue;
      if (attribute.kind === 'lookup') properties.set(`_${attribute.logicalName}_value`, 'Edm.Guid');
      else properties.set(attribute.logicalName, EDM_TYPE[attribute.kind] ?? 'Edm.String');
    }
    // Navigation types as the document declares them: a collection for to-many relationships, the target type for single-valued ones, and the common base type when one navigation name
    // serves several targets (an owner lookup is a `principal` in Dataverse; here `crmbaseentity`).
    const navigations = new Map<string, string>();
    for (const relationship of entity.relationships) navigations.set(relationship.navigation, relationship.kind === 'many-to-one' ? `mscrm.${relationship.target}` : `Collection(mscrm.${relationship.target})`);
    const lookupTargets = new Map<string, Set<string>>();
    for (const attribute of entity.attributes) for (const target of attribute.targets ?? []) if (target.navigation !== undefined) lookupTargets.set(target.navigation, new Set([...(lookupTargets.get(target.navigation) ?? []), target.entity]));
    for (const [name, targets] of lookupTargets) if (!navigations.has(name)) navigations.set(name, targets.size === 1 ? `mscrm.${[...targets][0]}` : 'mscrm.crmbaseentity');
    const rows = [...properties].filter(([name]) => !omit.has(`${entity.logicalName}.${name}`)).map(([name, type]) => `      <Property Name="${name}" Type="${options.propertyTypes?.[`${entity.logicalName}.${name}`] ?? type}" Nullable="true"/>`);
    const links = [...navigations].map(([name, type]) => `      <NavigationProperty Name="${name}" Type="${options.navigationTypes?.[`${entity.logicalName}.${name}`] ?? type}"/>`);
    blocks.push(`    <EntityType Name="${entity.logicalName}" BaseType="mscrm.crmbaseentity">\n${[...rows, ...links].join('\n')}\n    </EntityType>`);
    sets.push(`      <EntitySet Name="${options.entitySets?.[entity.logicalName] ?? entity.entitySetName}" EntityType="mscrm.${entity.logicalName}"/>`);
  }
  const base = '    <EntityType Name="crmbaseentity" Abstract="true">\n      <Property Name="versionnumber" Type="Edm.Int64" Nullable="true"/>\n    </EntityType>';
  const body = [base, ...blocks, ...(options.types === undefined ? [] : [options.types]), ...(options.operations === undefined ? [] : [options.operations])];
  if (options.reverse) body.reverse();
  return `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="${EDMX}">
  <edmx:DataServices>
    <Schema Namespace="Microsoft.Dynamics.CRM" Alias="mscrm" xmlns="${EDM}">
${body.join('\n')}
    </Schema>
    <Schema Namespace="Default" xmlns="${EDM}">
      <EntityContainer Name="System">
${sets.join('\n')}
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>
`;
}

/** Representative operations: unbound function with a complex result, Custom API action with every parameter shape, bound action and function. */
export const OPERATION_TYPES = `    <EnumType Name="example_mode">
      <Member Name="Fast" Value="1"/>
      <Member Name="Safe" Value="2"/>
    </EnumType>
    <ComplexType Name="WhoAmIResponse">
      <Property Name="BusinessUnitId" Type="Edm.Guid" Nullable="false"/>
      <Property Name="UserId" Type="Edm.Guid" Nullable="false"/>
      <Property Name="OrganizationId" Type="Edm.Guid" Nullable="false"/>
    </ComplexType>
    <ComplexType Name="new_ExampleCustomApiResponse">
      <Property Name="Message" Type="Edm.String" Nullable="false"/>
      <Property Name="Total" Type="Edm.Int64"/>
    </ComplexType>
    <ComplexType Name="example_address">
      <Property Name="City" Type="Edm.String"/>
      <Property Name="Zip" Type="Edm.String"/>
    </ComplexType>`;

export const OPERATIONS = `    <Function Name="WhoAmI">
      <ReturnType Type="mscrm.WhoAmIResponse" Nullable="false"/>
    </Function>
    <Action Name="new_ExampleCustomApi">
      <Parameter Name="Target" Type="Edm.String" Nullable="false"/>
      <Parameter Name="Count" Type="Edm.Int32"/>
      <Parameter Name="Mode" Type="mscrm.example_mode"/>
      <Parameter Name="Customer" Type="mscrm.account"/>
      <Parameter Name="Tags" Type="Collection(Edm.String)"/>
      <Parameter Name="Address" Type="mscrm.example_address"/>
      <ReturnType Type="mscrm.new_ExampleCustomApiResponse" Nullable="false"/>
    </Action>
    <Action Name="ExampleBoundAction" IsBound="true">
      <Parameter Name="entity" Type="mscrm.account" Nullable="false"/>
      <Parameter Name="Reason" Type="Edm.String"/>
    </Action>
    <Function Name="ExampleBoundFunction" IsBound="true">
      <Parameter Name="entity" Type="mscrm.account" Nullable="false"/>
      <ReturnType Type="Edm.Decimal" Nullable="true"/>
    </Function>
    <Function Name="ExampleDynamicResult">
      <ReturnType Type="mscrm.crmbaseentity" Nullable="true"/>
    </Function>`;

/** Generated collection composition fixtures: each result retains its actual CSDL category. */
export const COMPOSABLE_OPERATIONS = `
    <Function Name="ExampleEntityCollection" IsComposable="true">
      <ReturnType Type="Collection(mscrm.account)" Nullable="false"/>
    </Function>
    <Function Name="ExampleComplexCollection" IsComposable="true">
      <ReturnType Type="Collection(mscrm.example_address)" Nullable="false"/>
    </Function>
    <Function Name="ExampleScalarCollection" IsComposable="true">
      <ReturnType Type="Collection(Edm.Decimal)" Nullable="false"/>
    </Function>`;
