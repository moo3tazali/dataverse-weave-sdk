import { describe, expect, it } from 'vitest';
import {
  choiceValue,
  createDataverseClient,
  createSchema,
  guid,
  type ChoiceDomain,
  type EntityDescriptor,
} from '../../packages/runtime/src/index.js';
import { DataverseQueryFunctions } from '../../packages/runtime/src/query.js';
import { createScriptedTransport } from '../../packages/runtime/src/testing.js';
import type { HttpRequest, HttpTransport } from '../../packages/runtime/src/transport.js';

const ORG = 'https://example.crm.dynamics.com';
const FINGERPRINT = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';
const ITEM_ID_TEXT = '11111111-2222-4333-8444-555555555555';

const TagDomain = {
  id: 'local:catalogitem.tags',
  scope: 'local',
  values: [1, 2],
} as const satisfies ChoiceDomain<'local:catalogitem.tags', 1 | 2>;

const fields = {
  catalogItemId: { kind: 'guid', logicalName: 'catalogitemid', primaryKey: 'catalogitem', read: true, filter: true },
  // Mirrors a readable OData String attribute whose IsValidForAdvancedFind is false.
  code: { kind: 'string', logicalName: 'itemcode', maxLength: 100, read: true, create: true, update: true, clearable: true, filter: true },
  name: { kind: 'string', logicalName: 'itemname', maxLength: 200, read: true, create: true, update: true, clearable: true, filter: true },
  // Mirrors an attribute with IsValidForRead=false or IsValidODataAttribute=false (filter omitted even if AdvancedFind=true).
  nonFilterableNote: { kind: 'string', logicalName: 'nonfilterablenote', maxLength: 200, create: true, update: true, clearable: true },
  active: { kind: 'boolean', logicalName: 'isactive', read: true, filter: true },
  quantity: { kind: 'integer', logicalName: 'quantity', read: true, filter: true },
  tags: { kind: 'multichoice', logicalName: 'tags', domain: TagDomain, read: true, filter: true },
  canBeDeleted: { kind: 'managedboolean', logicalName: 'canbedeleted', read: true, create: true, update: true, filter: true },
} as const;

const CatalogItem = {
  header: { logicalName: 'catalogitem', entitySetName: 'catalogitems', primaryIdField: 'catalogitemid', primaryNameField: 'itemname', profile: { kind: 'standard', concurrency: true } },
  fields,
  relationships: {},
  keys: {},
  Fields: fields,
  Relationships: {},
  Keys: {},
} as const satisfies EntityDescriptor<'catalogitem', object, object, object, object>;

const ITEM_ID = guid(CatalogItem, ITEM_ID_TEXT);
const schema = createSchema({ abi: 1, fingerprint: FINGERPRINT, entities: { catalogitem: CatalogItem } });

function recordingRig(responses: Parameters<typeof createScriptedTransport>[0]) {
  const requests: HttpRequest[] = [];
  const scripted = createScriptedTransport(responses);
  const transport: HttpTransport = {
    capabilities: scripted.capabilities,
    async send(request) {
      requests.push(request);
      return scripted.send(request);
    },
  };
  const client = createDataverseClient({
    url: ORG,
    schema,
    auth: { kind: 'session' },
    transport,
    retry: { maxAttempts: 1 },
  });
  return { client, requests };
}

function codeOf(error: unknown): string | undefined {
  return (error as { details?: { code?: string } })?.details?.code;
}

describe('OData filterability runtime enforcement and regressions', () => {
  it('allows eq, ne, startsWith, contains, endsWith, in, and null checks on filterable String fields with IsValidForAdvancedFind=false', async () => {
    const emptyPage = { status: 200, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify({ value: [] }) };
    const { client, requests } = recordingRig([emptyPage, emptyPage, emptyPage, emptyPage]);

    await client.entity(CatalogItem).query((q) =>
      q
        .select('code', 'name', 'canBeDeleted')
        .where((f) => f.or(f.eq('code', 'A-100'), f.startsWith('code', 'A-'), f.contains('code', '100'), f.endsWith('code', '00'))),
    );
    expect(new URL(requests[0]!.url).searchParams.get('$filter')).toBe(
      "itemcode eq 'A-100' or startswith(itemcode,'A-') or contains(itemcode,'100') or endswith(itemcode,'00')",
    );

    await client.entity(CatalogItem).query((q) =>
      q.where((f) => f.and(f.ne('code', 'OBSOLETE'), f.in('code', ['A-100', 'B-200']), f.isNotNull('code'))),
    );
    expect(new URL(requests[1]!.url).searchParams.get('$filter')).toBe(
      'itemcode ne \'OBSOLETE\' and Microsoft.Dynamics.CRM.In(PropertyName=\'itemcode\',PropertyValues=["A-100","B-200"]) and itemcode ne null',
    );

    await client.entity(CatalogItem).query((q) =>
      q.where((f) => f.and(f.isNull('code'), f.eq('canBeDeleted', true), f.ne('canBeDeleted', false))),
    );
    expect(new URL(requests[2]!.url).searchParams.get('$filter')).toBe(
      'itemcode eq null and canbedeleted/Value eq true and canbedeleted/Value ne false',
    );

    await client.entity(CatalogItem).query((q) =>
      q.where((f) => f.dataverse(DataverseQueryFunctions.ContainValues, {
        field: 'tags',
        value: [
          choiceValue('local:catalogitem.tags', 1, TagDomain.values),
          choiceValue('local:catalogitem.tags', 2, TagDomain.values),
        ],
      })),
    );
    expect(new URL(requests[3]!.url).searchParams.get('$filter')).toBe(
      'Microsoft.Dynamics.CRM.ContainValues(PropertyName=\'tags\',PropertyValues=["1","2"])',
    );
  });

  it('preserves FIELD_NOT_FILTERABLE when a descriptor field omits filter: true and preserves per-kind operator restrictions', async () => {
    const { client } = recordingRig([]);
    const rejectCases: Array<[string, () => Promise<unknown>, string]> = [
      [
        'non-filterable field eq',
        () => client.entity(CatalogItem).query((q) => q.where((f) => f.eq('nonFilterableNote' as never, 'x'))),
        'FIELD_NOT_FILTERABLE',
      ],
      [
        'non-filterable field contains',
        () => client.entity(CatalogItem).query((q) => q.where((f) => f.contains('nonFilterableNote' as never, 'x'))),
        'FIELD_NOT_FILTERABLE',
      ],
      [
        'boolean with gt',
        () => client.entity(CatalogItem).query((q) => q.where((f) => f.gt('active' as never, true as never))),
        'FILTER_OPERATOR_UNSUPPORTED',
      ],
      [
        'boolean with contains',
        () => client.entity(CatalogItem).query((q) => q.where((f) => f.contains('active' as never, 'true' as never))),
        'FILTER_OPERATOR_UNSUPPORTED',
      ],
      [
        'boolean with in',
        () => client.entity(CatalogItem).query((q) => q.where((f) => f.in('active' as never, [true] as never))),
        'FILTER_OPERATOR_UNSUPPORTED',
      ],
      [
        'integer with contains',
        () => client.entity(CatalogItem).query((q) => q.where((f) => f.contains('quantity' as never, '5' as never))),
        'FILTER_OPERATOR_UNSUPPORTED',
      ],
      [
        'multichoice with eq',
        () => client.entity(CatalogItem).query((q) => q.where((f) => f.eq('tags' as never, 1 as never))),
        'FILTER_OPERATOR_UNSUPPORTED',
      ],
      [
        'managedboolean with gt',
        () => client.entity(CatalogItem).query((q) => q.where((f) => f.gt('canBeDeleted' as never, true as never))),
        'FILTER_OPERATOR_UNSUPPORTED',
      ],
      [
        'managedboolean with contains',
        () => client.entity(CatalogItem).query((q) => q.where((f) => f.contains('canBeDeleted' as never, 'true' as never))),
        'FILTER_OPERATOR_UNSUPPORTED',
      ],
      [
        'managedboolean with in',
        () => client.entity(CatalogItem).query((q) => q.where((f) => f.in('canBeDeleted' as never, [true] as never))),
        'FILTER_OPERATOR_UNSUPPORTED',
      ],
    ];

    for (const [, run, expectedCode] of rejectCases) {
      let caught: unknown;
      try {
        await run();
      } catch (error) {
        caught = error;
      }
      expect(codeOf(caught)).toBe(expectedCode);
    }
  });

  it('keeps read decoding compatible for regular strings and managedboolean fields', async () => {
    const { client } = recordingRig([
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
        bodyText: JSON.stringify({
          catalogitemid: ITEM_ID_TEXT,
          itemcode: 'A-100',
          itemname: 'Pump Seal',
          canbedeleted: {
            Value: true,
            CanBeChanged: false,
            ManagedPropertyLogicalName: 'canbedeleted',
          },
        }),
      },
    ]);

    const item = await client.entity(CatalogItem).get(ITEM_ID, (q) => q.select('code', 'name', 'canBeDeleted'));
    expect(item).toMatchObject({
      code: 'A-100',
      name: 'Pump Seal',
      canBeDeleted: {
        value: true,
        canBeChanged: false,
        managedPropertyLogicalName: 'canbedeleted',
      },
    });
  });
});
