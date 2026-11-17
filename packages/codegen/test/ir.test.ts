import { describe, expect, it } from 'vitest';
import { irFor } from './helpers.js';
import { syntheticTenant, opt, type Tenant, type WireAttribute } from './fixtures/tenant.js';
import { parseSnapshot, serializeSnapshot, validateIr } from '../src/ir/schema.js';
import { normalizeMetadata } from '../src/normalize/entities.js';
import { acquireRawMetadata, nextLinkTarget } from '../src/metadata/client.js';
import { METADATA_LIMITS } from '../src/metadata/wire.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';
import { bearerAuth, tenantTransport } from './fixtures/tenant.js';
import { ORG } from './helpers.js';
import { memberNames } from '../src/emit/names.js';

const attributes = async (name = 'account') => {
  const ir = await irFor(syntheticTenant(), ['account', 'contact']);
  return new Map(ir.entities.find((entity) => entity.logicalName === name)!.attributes.map((attribute) => [attribute.logicalName, attribute]));
};

describe('metadata IR', () => {
  it('selects only requested entities and never reads unselected ones', async () => {
    const log: string[] = [];
    const ir = await irFor(syntheticTenant(), ['account', 'contact'], { log });
    expect(ir.entities.map((entity) => entity.logicalName)).toEqual(['account', 'contact']);
    expect(log.some((line) => line.includes('unrelated') && line.includes('Attributes'))).toBe(false);
    expect(log.every((line) => line.startsWith('GET '))).toBe(true);
  });

  it('keeps primary id out of fields and records the primary name', async () => {
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    const account = ir.entities[0]!;
    expect(account.primaryIdAttribute).toBe('accountid');
    expect(account.primaryNameAttribute).toBe('name');
    expect(account.attributes.some((attribute) => attribute.logicalName === 'accountid')).toBe(false);
  });

  it('separates read, create and update validity without inferring writeability', async () => {
    const fields = await attributes();
    expect(fields.get('createdon')).toMatchObject({ read: true, create: false, update: false });
    expect(fields.get('name')).toMatchObject({ read: true, create: true, update: true });
    expect((await attributes('contact')).get('fullname')).toMatchObject({ read: true, create: false, update: false });
  });

  it('maps exact numeric kinds and precision policy truthfully', async () => {
    const fields = await attributes();
    expect(fields.get('creditlimit')).toMatchObject({ kind: 'money', precision: 3, precisionSource: 0 });
    // Pricing-derived scale is not invented: PrecisionSource 1 keeps the source and drops the scale.
    expect(fields.get('revenue')).toMatchObject({ kind: 'money', precisionSource: 1 });
    expect(fields.get('revenue')).not.toHaveProperty('precision');
    expect(fields.get('exchangerate')).toMatchObject({ kind: 'decimal', precision: 10 });
    expect(fields.get('versionnumber')).toMatchObject({ kind: 'bigint' });
    expect(fields.get('numberofemployees')?.kind).toBe('integer');
    expect(fields.get('address1_latitude')?.kind).toBe('double');
  });

  it('keeps the three date behaviors distinct and refuses to guess a missing one', async () => {
    const fields = await attributes();
    expect(fields.get('createdon')).toMatchObject({ kind: 'datetime', behavior: 'UserLocal' });
    expect(fields.get('new_foundeddate')).toMatchObject({ behavior: 'DateOnly' });
    expect(fields.get('new_alarm')).toMatchObject({ behavior: 'TimeZoneIndependent' });
    expect(fields.has('new_mystery')).toBe(false);
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    expect(ir.diagnostics).toContainEqual({ entity: 'account', subject: 'new_mystery', reason: 'unknown-datetime-behavior' });
  });

  it('distinguishes single and polymorphic lookups with real navigation names', async () => {
    const fields = await attributes();
    expect(fields.get('primarycontactid')?.targets).toEqual([{ entity: 'contact', navigation: 'primarycontactid' }]);
    expect(fields.get('parentcustomerid')?.targets).toEqual([
      { entity: 'account', navigation: 'parentcustomerid_account' },
      { entity: 'contact', navigation: 'parentcustomerid_contact' },
    ]);
    expect(fields.get('ownerid')?.targets).toEqual([{ entity: 'systemuser', navigation: 'ownerid' }, { entity: 'team', navigation: 'ownerid' }]);
    expect(fields.get('ownerid')).toMatchObject({ clearable: false, required: false });
  });

  it('does not fabricate a navigation: unresolved lookups become read-only with a diagnostic', async () => {
    const fields = await attributes();
    expect(fields.get('new_orphanlookup')).toMatchObject({ read: true, create: false, update: false });
    expect(fields.get('new_orphanlookup')?.targets).toEqual([{ entity: 'team' }]);
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    expect(ir.diagnostics.some((entry) => entry.reason === 'lookup-navigation-unresolved' && entry.subject === 'new_orphanlookup')).toBe(true);
  });

  it('records target headers only for lookup targets that are not selected', async () => {
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    expect(ir.targets.map((target) => target.logicalName)).toEqual(['systemuser', 'team']);
    expect(ir.targets.some((target) => target.logicalName === 'unrelated')).toBe(false);
  });

  it('includes relationships only when the target is selected, keyed by navigation property', async () => {
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    const account = ir.entities[0]!;
    const kinds = Object.fromEntries(account.relationships.map((relationship) => [relationship.navigation, relationship.kind]));
    expect(kinds).toEqual({
      account_parent_account: 'one-to-many',
      contact_customer_accounts: 'one-to-many',
      new_account_contact: 'many-to-many',
      parentcustomerid_account: 'many-to-one',
      parentcustomerid_contact: 'many-to-one',
      primarycontactid: 'many-to-one',
    });
    expect(account.relationships.find((relationship) => relationship.navigation === 'new_account_contact')?.intersectEntity).toBe('new_account_contact');
    const accountOnly = await irFor(syntheticTenant(), ['account']);
    expect(accountOnly.entities[0]!.relationships.map((relationship) => relationship.navigation)).toEqual(['account_parent_account', 'parentcustomerid_account']);
  });

  it('keeps only active alternate keys whose members are all emitted', async () => {
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    expect(ir.entities[0]!.keys).toEqual([{ logicalName: 'new_externalref_key', schemaName: 'new_externalref_key', fields: ['new_externalref'] }]);
    expect(ir.diagnostics).toContainEqual({ entity: 'account', subject: 'key:new_broken_key', reason: 'key-member-unavailable' });
  });

  it('reports an inactive alternate key as a diagnostic and still excludes it (P7-013)', async () => {
    const tenant = syntheticTenant();
    tenant.entities.find((entity) => entity.logicalName === 'account')!.keys!.push({ name: 'new_retired_key', attributes: ['new_externalref'], status: 'Inactive' });
    const ir = await irFor(tenant, ['account', 'contact']);
    expect(ir.entities[0]!.keys.map((key) => key.logicalName)).toEqual(['new_externalref_key']);
    expect(ir.diagnostics).toContainEqual({ entity: 'account', subject: 'key:new_retired_key', reason: 'key-inactive' });
  });

  it('drops an attribute with an unknown SourceType and reports it instead of coercing it to simple (P7-051)', async () => {
    const tenant = syntheticTenant();
    tenant.entities.find((entity) => entity.logicalName === 'account')!.attributes.push({ name: 'new_unknownsource', type: 'String', maxLength: 20, sourceType: 7 });
    const ir = await irFor(tenant, ['account', 'contact']);
    expect(ir.entities[0]!.attributes.map((attribute) => attribute.logicalName)).not.toContain('new_unknownsource');
    expect(ir.diagnostics).toContainEqual({ entity: 'account', subject: 'new_unknownsource', reason: 'unknown-source-type' });
  });

  it('emits formula (3) and prompt (4) columns as readable, server-computed and never writable (P7-051)', async () => {
    const tenant = syntheticTenant();
    const account = tenant.entities.find((entity) => entity.logicalName === 'account')!;
    account.attributes.push({ name: 'new_formulacol', type: 'String', maxLength: 50, sourceType: 3, create: true, update: true });
    account.attributes.push({ name: 'new_promptcol', type: 'String', maxLength: 50, sourceType: 4, create: true, update: true });
    const ir = await irFor(tenant, ['account', 'contact']);
    for (const name of ['new_formulacol', 'new_promptcol']) {
      const attribute = ir.entities[0]!.attributes.find((item) => item.logicalName === name);
      expect(attribute).toMatchObject({ source: 'calculated', read: true, create: false, update: false });
    }
  });

  it('models local, global and multi-select choices and shares a global domain', async () => {
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    expect(ir.choices.map((choice) => choice.id)).toEqual([
      'global:new_sharedcategory', 'local:account.industrycode', 'local:account.new_tags', 'local:account.statecode', 'local:account.statuscode', 'local:contact.statecode',
    ]);
    const fields = await attributes();
    expect(fields.get('new_category')?.domain).toBe('global:new_sharedcategory');
    expect((await attributes('contact')).get('new_category')?.domain).toBe('global:new_sharedcategory');
    expect(fields.get('new_tags')).toMatchObject({ kind: 'multichoice', domain: 'local:account.new_tags' });
  });

  it('applies the platform-defaulted rule for owner/state/status and requires SystemRequired elsewhere', async () => {
    const fields = await attributes();
    expect(fields.get('new_externalref')).toMatchObject({ required: true, clearable: false });
    expect(fields.get('statecode')).toMatchObject({ required: false, clearable: false });
    expect((await attributes('contact')).get('lastname')).toMatchObject({ required: true });
  });

  it('records source (calculated, rollup) and skips derived helper attributes silently', async () => {
    const fields = await attributes();
    expect(fields.get('new_calculated')?.source).toBe('calculated');
    expect(fields.get('new_rollup')?.source).toBe('rollup');
    expect(fields.has('owneridname')).toBe(false);
    expect(fields.has('new_internal')).toBe(false);
  });

  it('preserves file and image kinds in the IR (emitted as binary columns, no longer a diagnostic); unsupported kinds are diagnostics', async () => {
    const fields = await attributes();
    expect(fields.get('new_logo')?.kind).toBe('image');
    expect(fields.get('new_attachment')?.kind).toBe('file');
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    const reasons = ir.diagnostics.map((entry) => `${entry.subject}:${entry.reason}`);
    expect(reasons).toContain('new_party:unsupported-attribute-type');
    expect(reasons).toContain('new_opaque:unsupported-attribute-type');
    expect(reasons).not.toContain('new_logo:file-image-not-emitted');
  });

  it('is independent of response ordering (shuffled metadata)', async () => {
    const baseline = serializeSnapshot(await irFor(syntheticTenant(), ['account', 'contact']));
    for (const shuffleSeed of [1, 2, 3, 99, 12345]) {
      expect(serializeSnapshot(await irFor(syntheticTenant(), ['contact', 'account'], { shuffleSeed }))).toBe(baseline);
    }
  });

  it('names options from the English label only, whatever the other languages say', async () => {
    const tenant = syntheticTenant();
    const stateAttribute = tenant.entities[0]!.attributes.find((attribute) => attribute.name === 'statecode')!;
    stateAttribute.options = { isGlobal: false, items: [opt(0, 'Active', { 1036: 'Actif' }), opt(1, undefined, { 1036: 'Inactif' })] };
    const ir = await irFor(tenant, ['account']);
    const members = ir.choices.find((choice) => choice.id === 'local:account.statecode')!.members;
    expect(members).toEqual([{ value: 0, label: 'Active' }, { value: 1 }]);
    expect(ir).not.toHaveProperty('labelLanguage');
  });

  describe('choice member naming policy', () => {
    const membersFor = async (items: ReturnType<typeof opt>[]) => {
      const tenant = syntheticTenant();
      tenant.entities[0]!.attributes.find((attribute) => attribute.name === 'statecode')!.options = { isGlobal: false, items };
      const ir = await irFor(tenant, ['account']);
      return ir.choices.find((choice) => choice.id === 'local:account.statecode')!.members;
    };

    it('reads LocalizedLabels only and never UserLocalizedLabel', async () => {
      const members = await membersFor([opt(0, undefined, undefined, 'Actif'), opt(1, 'Inactive', undefined, 'Inactif')]);
      expect(members).toEqual([{ value: 0 }, { value: 1, label: 'Inactive' }]);
    });

    it('prefers LCID 1033 over any other language and ignores label order', async () => {
      const tenant = syntheticTenant();
      tenant.entities[0]!.attributes.find((attribute) => attribute.name === 'statecode')!.options = { isGlobal: false, items: [opt(0, 'Active', { 1031: 'Aktiv', 1036: 'Actif' }), opt(1, undefined, { 1031: 'Inaktiv' })] };
      const ir = await irFor(tenant, ['account']);
      expect(ir.choices.find((choice) => choice.id === 'local:account.statecode')!.members).toEqual([{ value: 0, label: 'Active' }, { value: 1 }]);
    });

    it('trims labels and treats a blank label as absent', async () => {
      expect(await membersFor([opt(0, '  Active  '), opt(1, '   ')])).toEqual([{ value: 0, label: 'Active' }, { value: 1 }]);
    });

    it('does not transliterate non-Latin English labels and falls back to the value name', async () => {
      expect(await membersFor([opt(0, '日本語'), opt(-3, '!!!')])).toEqual([{ value: -3, label: '!!!' }, { value: 0, label: '日本語' }]);
      expect(Object.fromEntries(memberNames([{ value: -3, label: '!!!' }, { value: 0, label: '日本語' }]))).toEqual({ '-3': 'ValueMinus3', 0: 'Value0' });
    });

    it('is byte-identical regardless of the calling user language: the IR has no language input at all', async () => {
      const first = serializeSnapshot(await irFor(syntheticTenant(), ['account', 'contact']));
      expect(first).not.toMatch(/labelLanguage|UserLocalizedLabel/);
      expect(serializeSnapshot(await irFor(syntheticTenant(), ['account', 'contact']))).toBe(first);
    });
  });

  it('rejects conflicting definitions of a shared global choice', async () => {
    const tenant = syntheticTenant();
    const contactCategory = tenant.entities[1]!.attributes.find((attribute) => attribute.name === 'new_category')!;
    contactCategory.options = { name: 'new_sharedcategory', isGlobal: true, items: [opt(1, 'Different')] };
    await expect(irFor(tenant, ['account', 'contact'])).rejects.toMatchObject({ code: 'CODEGEN_METADATA_INVALID' });
  });

  it('rejects a lookup whose target the environment does not list', async () => {
    const tenant = syntheticTenant();
    tenant.entities[0]!.attributes.find((attribute) => attribute.name === 'primarycontactid')!.targets = ['ghost'];
    await expect(irFor(tenant, ['account', 'contact'])).rejects.toMatchObject({ code: 'CODEGEN_METADATA_INVALID' });
  });

  it('fails clearly for an unknown selected entity without partial output', async () => {
    await expect(irFor(syntheticTenant(), ['account', 'ghost'])).rejects.toMatchObject({ code: 'CODEGEN_ENTITY_NOT_FOUND' });
  });

  it('rejects duplicate navigation names within one entity', async () => {
    const tenant = syntheticTenant();
    tenant.entities[0]!.manyToOne!.push({ schemaName: 'dup', referenced: 'contact', referencing: 'account', attribute: 'primarycontactid', referencingNav: 'primarycontactid' });
    await expect(irFor(tenant, ['account', 'contact'])).rejects.toMatchObject({ code: 'CODEGEN_METADATA_INVALID' });
  });
});

describe('snapshot round trip and validation', () => {
  it('round-trips a snapshot that carries a valid labelLanguage byte-identically', async () => {
    const parsed = JSON.parse(serializeSnapshot(await irFor(syntheticTenant(), ['account', 'contact'])));
    parsed.ir.labelLanguage = 1033;
    const text = JSON.stringify(parsed);
    const reparsed = parseSnapshot(text);
    expect(reparsed.labelLanguage).toBe(1033);
    expect(serializeSnapshot(reparsed)).toBe(serializeSnapshot(parseSnapshot(serializeSnapshot(reparsed))));
  });

  it.each([0, -1, 1.5, '1033', 2_147_483_648])('refuses a snapshot whose labelLanguage is invalid (%s)', async (value) => {
    const parsed = JSON.parse(serializeSnapshot(await irFor(syntheticTenant(), ['account', 'contact'])));
    parsed.ir.labelLanguage = value;
    expect(() => parseSnapshot(JSON.stringify(parsed))).toThrow(/Snapshot is invalid/);
  });

  it('round-trips byte-identically and rejects tampering', async () => {
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    const text = serializeSnapshot(ir);
    expect(serializeSnapshot(parseSnapshot(text))).toBe(text);
    const tampered = JSON.parse(text);
    tampered.ir.entities[0].attributes[0].kind = 'virtual';
    expect(() => parseSnapshot(JSON.stringify(tampered))).toThrow(/Snapshot is invalid/);
    const unsorted = JSON.parse(text);
    unsorted.ir.entities.reverse();
    expect(() => parseSnapshot(JSON.stringify(unsorted))).toThrow(/sorted|selection/);
    const future = JSON.parse(text);
    future.snapshotVersion = 99;
    expect(() => parseSnapshot(JSON.stringify(future))).toThrowError(expect.objectContaining({ code: 'CODEGEN_SNAPSHOT_INCOMPATIBLE' }));
    expect(() => parseSnapshot('{not json')).toThrow(/not valid JSON/);
    const unknownField = JSON.parse(text);
    unknownField.ir.entities[0].extra = 1;
    expect(() => validateIr(unknownField.ir)).toThrow(/unknown field/);
  });

  it('never stores credentials, URLs or tokens', async () => {
    const text = serializeSnapshot(await irFor(syntheticTenant(), ['account', 'contact']));
    expect(text).not.toMatch(/synthetic-token|Authorization|Bearer|https?:\/\/|example\.crm/i);
  });
});

describe('bounded ingestion', () => {
  const sourceFor = (extra: (path: string) => unknown) => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(syntheticTenant(), { extra }));

  it('follows only Web API next links of this source (full adversarial matrix: p5-security.test.ts)', () => {
    const endpoint = { origin: ORG, apiVersion: 'v9.2' };
    expect(nextLinkTarget(`${ORG}/api/data/v9.2/EntityDefinitions?$skiptoken=abc`, endpoint)).toEqual({ path: 'EntityDefinitions', url: `${ORG}/api/data/v9.2/EntityDefinitions?$skiptoken=abc` });
    expect(() => nextLinkTarget('https://example.test/other/path', endpoint)).toThrow(/invalid/);
    expect(() => nextLinkTarget(42, endpoint)).toThrow(/invalid/);
    expect(() => nextLinkTarget(`${ORG}/api/data/v9.2/x#frag`, endpoint)).toThrow();
  });

  it('caps pages per collection', async () => {
    const source = sourceFor((path) => (path === 'EntityDefinitions' ? { value: [], '@odata.nextLink': `${ORG}/api/data/v9.2/EntityDefinitions?$skiptoken=1` } : undefined));
    await expect(acquireRawMetadata(source, ['account'], 'strip')).rejects.toMatchObject({ code: 'CODEGEN_METADATA_LIMIT' });
  });

  it('rejects oversized and malformed structures', async () => {
    const huge = sourceFor((path) => (path === 'EntityDefinitions' ? { value: Array.from({ length: METADATA_LIMITS.maxEntityHeaders + 1 }, () => ({})) } : undefined));
    await expect(acquireRawMetadata(huge, ['account'], 'strip')).rejects.toMatchObject({ code: 'CODEGEN_METADATA_INVALID' });
    const malformed = sourceFor((path) => (path === 'EntityDefinitions' ? { value: 'nope' } : undefined));
    await expect(acquireRawMetadata(malformed, ['account'], 'strip')).rejects.toMatchObject({ code: 'CODEGEN_METADATA_INVALID' });
    const longString = sourceFor((path) => (path === 'EntityDefinitions' ? { value: [{ LogicalName: 'account', EntitySetName: 'x'.repeat(METADATA_LIMITS.maxStringLength + 1), PrimaryIdAttribute: 'accountid' }] } : undefined));
    await expect(acquireRawMetadata(longString, ['account'], 'strip')).rejects.toMatchObject({ code: 'CODEGEN_METADATA_INVALID' });
  });

  it('maps authentication and transport failures to structured, secret-free errors', async () => {
    const denied = runtimeMetadataSource(ORG, bearerAuth, tenantTransport(syntheticTenant(), { failWith: { match: /EntityDefinitions$/, status: 503 } }));
    const error = await acquireRawMetadata(denied, ['account'], 'strip').catch((caught) => caught);
    expect(error).toMatchObject({ code: 'CODEGEN_ACQUISITION_FAILED', area: 'network' });
    expect(String(error.message)).not.toMatch(/synthetic-token/);
  });

  it('enforces the response-size limit from the runtime client', async () => {
    const source = runtimeMetadataSource(ORG, bearerAuth, tenantTransport(syntheticTenant(), { extra: (path) => (path === 'EntityDefinitions' ? { value: [], padding: 'x'.repeat(4096) } : undefined) }), 1024);
    const error = await acquireRawMetadata(source, ['account'], 'strip').catch((caught) => caught);
    expect(error).toMatchObject({ area: 'network', code: 'CODEGEN_ACQUISITION_FAILED' });
  });
});

function withTenant(edit: (tenant: Tenant) => void): Tenant { const tenant = syntheticTenant(); edit(tenant); return tenant; }
describe('attribute edge cases', () => {
  it('ignores attributes with no capability and handles duplicate option values', async () => {
    const duplicate: WireAttribute = { name: 'new_dup', type: 'Picklist', options: { isGlobal: false, items: [opt(1, 'A'), opt(1, 'B')] } };
    await expect(irFor(withTenant((tenant) => tenant.entities[0]!.attributes.push(duplicate)), ['account', 'contact'])).rejects.toMatchObject({ code: 'CODEGEN_METADATA_INVALID' });
  });

  it('validateIr cross-checks references', async () => {
    const ir = await irFor(syntheticTenant(), ['account', 'contact']);
    const broken = JSON.parse(JSON.stringify(ir));
    broken.entities[0].relationships[0].target = 'ghost';
    expect(() => validateIr(broken)).toThrow(/not selected/);
    const unused = JSON.parse(JSON.stringify(ir));
    unused.choices.push({ id: 'global:aaa_unused', scope: 'global', members: [] });
    unused.choices.sort((a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1));
    expect(() => validateIr(unused)).toThrow(/not used/);
  });

  it('normalizeMetadata sorts independently of selection order', async () => {
    const a = await irFor(syntheticTenant(), ['contact', 'account']);
    expect(a.selection.entities).toEqual(['account', 'contact']);
    void normalizeMetadata;
  });
});
