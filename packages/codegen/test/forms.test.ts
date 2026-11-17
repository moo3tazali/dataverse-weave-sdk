import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isCodegenError } from '../src/errors.js';
import { buildDesiredState } from '../src/emit/plan.js';
import { loadConfig } from '../src/cli/config.js';
import { readFormConfig, withForms } from '../src/forms/manual.js';
import { parseSnapshot, serializeSnapshot } from '../src/ir/schema.js';
import { cli, irFor, listFiles, makeWorkspace, snapshotTree } from './helpers.js';
import { syntheticTenant } from './fixtures/tenant.js';
import { readFile } from 'node:fs/promises';

const ENTITIES = ['account', 'contact'];
const MAIN = {
  name: 'account-main', entity: 'account', id: '22222222-0000-0000-0000-000000000009',
  attributes: ['name', { name: 'statuscode', settable: false }, 'creditlimit', 'primarycontactid', 'ownerid', 'industrycode', 'new_tags', 'new_foundeddate'],
  partyLists: { to: ['contact', 'account'] },
  controls: { name_header: 'name', name: 'name', free: null },
  tabs: { SUMMARY: { GENERAL: ['name', 'name_header'] }, DETAILS: {} },
  quickViews: { PrimaryContact: { entity: 'contact', fields: ['lastname', 'fullname'] } },
  subgrids: { Contacts: 'contact', Anything: null },
};

const baseIr = () => irFor(syntheticTenant(), ENTITIES);
const forms = (...configs: unknown[]) => configs.map((config, index) => readFormConfig(config, `forms[${index}]`));
const failure = (action: () => unknown): { code: string; message: string } => {
  try { action(); } catch (error) { if (isCodegenError(error)) return { code: error.code, message: error.message }; throw error; }
  throw new Error('Expected a CodegenError');
};

describe('form declarations', () => {
  it('generate one checked defineForm file per form, the schema-bound xrm.ts factory, and leave the default barrel free of XRM', async () => {
    const ir = withForms(await baseIr(), forms(MAIN));
    const desired = buildDesiredState(ir);
    expect([...desired.files.keys()].filter((file) => file.startsWith('forms/') || file === 'xrm.ts')).toEqual(['forms/account-main.ts', 'xrm.ts']);
    const form = desired.files.get('forms/account-main.ts') as string;
    expect(form).toContain("import { defineForm } from 'dataverse-weave/xrm';");
    expect(form).toContain("import { Account } from '../entities/account.js';");
    expect(form).toContain('export const AccountMainForm = defineForm({');
    expect(form).toContain("id: '22222222-0000-0000-0000-000000000009'");
    expect(form).toContain('statuscode: { settable: false }');
    expect(form).toContain('partyLists: {\n    to: { targets: [Account, Contact] },');
    expect(form).toContain("controls: {\n    free: {},");
    expect(form).toContain("sections: { GENERAL: { controls: ['name', 'name_header'] } }");
    expect(form).toContain('quickViews: {\n    PrimaryContact: { entity: Contact, fields: [\'fullname\', \'lastname\'] },');
    expect(form).toContain('Anything: {}');
    const xrm = desired.files.get('xrm.ts') as string;
    expect(xrm).toContain("from 'dataverse-weave/xrm'");
    expect(xrm).toContain("import type { Capability } from 'dataverse-weave';");
    expect(xrm).toContain('export function createXrmContext<const Caps extends readonly Capability[] = []>(');
    expect(xrm).toContain('return createContext<Schema, Caps>({ ...options, schema });');
    const index = desired.files.get('index.ts') as string;
    expect(index).not.toMatch(/xrm|forms|Form/);
    for (const [file, text] of desired.files) if (file !== 'xrm.ts' && !file.startsWith('forms/')) expect(text, file).not.toContain('dataverse-weave/xrm');
    expect(form).not.toMatch(/https?:|crm\.dynamics|secret|token|password/i);
  });

  it('emits no XRM output unless forms are configured, and the non-form output is unaffected by the feature', async () => {
    const plain = buildDesiredState(await baseIr());
    expect([...plain.files.keys()].some((file) => file === 'xrm.ts' || file.startsWith('forms/'))).toBe(false);
    const withNone = buildDesiredState(withForms(await baseIr(), []));
    expect([...withNone.files.keys()].filter((file) => file === 'xrm.ts' || file.startsWith('forms/'))).toEqual(['xrm.ts']);
    for (const [file, text] of plain.files) if (file !== 'schema.ts') expect(withNone.files.get(file), file).toBe(text);
    expect(plain.stateFiles.get('schema.snapshot.json')).not.toContain('"forms"');
  });

  it('is deterministic whatever the order of the declared members, forms and entities', async () => {
    const shuffled = {
      ...MAIN,
      attributes: [...MAIN.attributes].reverse(),
      partyLists: { to: ['account', 'contact'] },
      controls: Object.fromEntries(Object.entries(MAIN.controls).reverse()),
      tabs: { DETAILS: {}, SUMMARY: { GENERAL: ['name', 'name_header'] } },
      quickViews: { PrimaryContact: { entity: 'contact', fields: ['fullname', 'lastname'] } },
      subgrids: { Anything: null, Contacts: 'contact' },
    };
    const second = { name: 'AccountQuick', entity: 'account', attributes: ['name'] };
    const ir = await baseIr();
    const a = buildDesiredState(withForms(ir, forms(MAIN, second)));
    const b = buildDesiredState(withForms(ir, forms(second, shuffled)));
    expect(Object.fromEntries(b.files)).toEqual(Object.fromEntries(a.files));
    expect(b.generationFingerprint).toBe(a.generationFingerprint);
    expect(b.manifest).toBe(a.manifest);
  });

  it('round-trips through the snapshot and changes the generation fingerprint when a form changes', async () => {
    const ir = withForms(await baseIr(), forms(MAIN));
    const parsed = parseSnapshot(serializeSnapshot(ir));
    expect(parsed.forms).toEqual(ir.forms);
    const changed = withForms(await baseIr(), forms({ ...MAIN, attributes: ['name'], controls: {}, tabs: {}, quickViews: {}, subgrids: {}, partyLists: {} }));
    expect(buildDesiredState(changed).generationFingerprint).not.toBe(buildDesiredState(ir).generationFingerprint);
  });

  it.each([
    ['an attribute that is not a field of the entity', { ...MAIN, attributes: ['nope'] }],
    ['an Int64 column', { ...MAIN, attributes: ['versionnumber'] }],
    ['a Guid column', { ...MAIN, attributes: ['new_correlation'] }],
    ['an Image column', { ...MAIN, attributes: ['new_logo'] }],
    ['the primary id', { ...MAIN, attributes: ['accountid'] }],
    ['a party list repeating an entity field', { ...MAIN, partyLists: { name: ['contact'] } }],
    ['a party list repeating an attribute', { ...MAIN, partyLists: { ownerid: ['contact'] } }],
    ['a party list target that is not selected', { ...MAIN, partyLists: { to: ['unrelated'] } }],
    ['a control bound to an unknown attribute', { ...MAIN, controls: { c: 'zzz' } }],
    ['a section listing an undeclared control', { ...MAIN, tabs: { T: { S: ['missing'] } } }],
    ['a quick view of an unselected entity', { ...MAIN, quickViews: { Q: { entity: 'unrelated', fields: ['x'] } } }],
    ['a quick view field the entity cannot hold', { ...MAIN, quickViews: { Q: { entity: 'contact', fields: ['contactid'] } } }],
    ['a subgrid target that is not selected', { ...MAIN, subgrids: { G: 'unrelated' } }],
    ['an unknown entity', { ...MAIN, entity: 'widget' }],
  ])('rejects %s with a configuration failure', async (_label, form) => {
    const ir = await baseIr();
    expect(failure(() => withForms(ir, forms(form))).code).toBe('CODEGEN_FORM_INVALID');
  });

  it.each([
    ['unknown key', { ...MAIN, extra: 1 }],
    ['unsafe form name', { ...MAIN, name: '../x' }],
    ['empty form name', { ...MAIN, name: '' }],
    ['malformed id', { ...MAIN, id: 'not-a-guid' }],
    ['settable true', { ...MAIN, attributes: [{ name: 'name', settable: true }] }],
    ['attribute object with unknown key', { ...MAIN, attributes: [{ name: 'name', writable: false }] }],
    ['prototype member name', { ...MAIN, controls: JSON.parse('{"__proto__": null}') }],
    ['control with a non-string attribute', { ...MAIN, controls: { c: 5 } }],
    ['party list without targets', { ...MAIN, partyLists: { to: [] } }],
    ['quick view without fields', { ...MAIN, quickViews: { Q: { entity: 'contact', fields: [] } } }],
    ['subgrid with a non-string target', { ...MAIN, subgrids: { G: 5 } }],
    ['invalid member name', { ...MAIN, tabs: { 'bad name': {} } }],
  ])('rejects %s while reading the declaration', (_label, form) => {
    expect(failure(() => forms(form)).code).toBe('CODEGEN_FORM_INVALID');
  });

  it('refuses forms or names that would collide and bounds the number of members', async () => {
    const ir = await baseIr();
    expect(failure(() => buildDesiredState(withForms(ir, forms({ ...MAIN, name: 'a-b' }, { ...MAIN, name: 'a_b' })))).code).toBe('CODEGEN_NAMING_COLLISION');
    expect(failure(() => buildDesiredState(withForms(ir, forms({ ...MAIN, name: 'con' })))).code).toBe('CODEGEN_NAMING_COLLISION');
    expect(failure(() => forms({ ...MAIN, controls: Object.fromEntries(Array.from({ length: 2_001 }, (_, index) => [`c${index}`, null])) })).code).toBe('CODEGEN_FORM_INVALID');
  });

  it('member names are validated, so no name can inject source; names that need quoting are emitted as string keys', async () => {
    for (const name of ["a'b", 'a\\b', 'a b', 'a\nb', '${x}', '</script>']) expect(failure(() => forms({ name: 'Hostile', entity: 'account', attributes: ['name'], controls: { [name]: 'name' } })).code).toBe('CODEGEN_FORM_INVALID');
    const text = buildDesiredState(withForms(await baseIr(), forms({ name: 'Quoted', entity: 'account', attributes: ['name'], controls: { 'a.b-c': 'name' }, subgrids: { 'x-y': null } }))).files.get('forms/quoted.ts') as string;
    expect(text).toContain("'a.b-c': { attribute: 'name' }");
    expect(text).toContain("'x-y': {}");
  });
});

describe('forms through the configuration and the CLI', () => {
  it('config forms are normalized, bounded and duplicate names are rejected', async () => {
    const ws = await makeWorkspace({ entities: ENTITIES, forms: [MAIN] });
    try {
      const config = await loadConfig(ws.configPath);
      expect(config.forms?.[0]?.name).toBe('account-main');
      expect(config.forms?.[0]?.attributes.map((attribute) => attribute.name)).toEqual(['creditlimit', 'industrycode', 'name', 'new_foundeddate', 'new_tags', 'ownerid', 'primarycontactid', 'statuscode']);
      await writeFile(ws.configPath, JSON.stringify({ output: './generated', entities: ENTITIES, forms: [MAIN, { ...MAIN, name: 'ACCOUNT-MAIN' }] }));
      await expect(loadConfig(ws.configPath)).rejects.toMatchObject({ code: 'CODEGEN_CONFIG_INVALID' });
      await writeFile(ws.configPath, JSON.stringify({ output: './generated', entities: ENTITIES, forms: [{ ...MAIN, secret: 'x' }] }));
      await expect(loadConfig(ws.configPath)).rejects.toMatchObject({ code: expect.stringMatching(/CODEGEN_(FORM_INVALID|CONFIG_CREDENTIALS)/) });
    } finally { await ws.cleanup(); }
  });

  // Split into two independent scenarios (each with its own workspace) so that neither runs the full sequence of generations.
  // Under a parallel run the single combined scenario exceeded the 5 s default budget on Windows; every assertion is kept.
  it('generate writes owned form files, check is clean, and offline reproduces them', async () => {
    const ws = await makeWorkspace({ entities: ENTITIES, forms: [MAIN, { name: 'account-quick', entity: 'account', attributes: ['name'] }] });
    try {
      const first = await cli(['generate'], ws.root);
      expect(first.err).toBe('');
      expect(first.code).toBe(0);
      const files = await listFiles(ws.output);
      expect(files).toEqual(expect.arrayContaining(['forms/account-main.ts', 'forms/account-quick.ts', 'xrm.ts']));
      const manifest = JSON.parse(await readFile(path.join(ws.output, '.manifest.json'), 'utf8')) as { files: { path: string }[] };
      expect(manifest.files.map((file) => file.path)).toEqual(expect.arrayContaining(['forms/account-main.ts', 'xrm.ts']));
      expect((await cli(['check'], ws.root)).code).toBe(0);
      const before = await snapshotTree(ws.output);
      expect((await cli(['generate', '--offline'], ws.root)).code).toBe(0);
      expect(await snapshotTree(ws.output)).toEqual(before);
    } finally { await ws.cleanup(); }
  });

  it('dropping a form from the configuration removes its owned file, and dropping all forms removes every form file and xrm.ts', async () => {
    const ws = await makeWorkspace({ entities: ENTITIES, forms: [MAIN, { name: 'account-quick', entity: 'account', attributes: ['name'] }] });
    try {
      expect((await cli(['generate'], ws.root)).code).toBe(0);
      await writeFile(ws.configPath, JSON.stringify({ output: './generated', state: { directory: './.dataverse' }, entities: ENTITIES, connection: { fromEnv: 'DATAVERSE_CONNECTION' }, forms: [{ name: 'account-quick', entity: 'account', attributes: ['name'] }] }));
      expect((await cli(['generate'], ws.root)).code).toBe(0);
      const after = await listFiles(ws.output);
      expect(after).toContain('forms/account-quick.ts');
      expect(after).not.toContain('forms/account-main.ts');
      await writeFile(ws.configPath, JSON.stringify({ output: './generated', state: { directory: './.dataverse' }, entities: ENTITIES, connection: { fromEnv: 'DATAVERSE_CONNECTION' } }));
      expect((await cli(['generate'], ws.root)).code).toBe(0);
      const none = await listFiles(ws.output);
      expect(none.filter((file) => file === 'xrm.ts' || file.startsWith('forms/'))).toEqual([]);
    } finally { await ws.cleanup(); }
  });

  it('a form that does not validate against the metadata fails generation with the configuration code and writes nothing', async () => {
    const ws = await makeWorkspace({ entities: ENTITIES, forms: [{ ...MAIN, attributes: ['versionnumber'] }] });
    try {
      const result = await cli(['generate'], ws.root);
      expect(result.code).toBe(2);
      expect(result.err).toContain('CODEGEN_FORM_INVALID');
      expect(await listFiles(ws.output)).toEqual([]);
    } finally { await ws.cleanup(); }
  });
});

describe('generated form source runs through the real defineForm', () => {
  it('every generated form loads, validates against the generated descriptors and exposes the declared membership', async () => {
    const ws = await makeWorkspace({ entities: ENTITIES, forms: [MAIN] });
    const scratch = await mkdtemp(path.join(tmpdir(), 'dwc-forms-'));
    try {
      expect((await cli(['generate'], ws.root)).code).toBe(0);
      const sdk = path.resolve(__dirname, '../../runtime/src');
      const copy = async (relative: string) => {
        const target = path.join(scratch, relative);
        await mkdir(path.dirname(target), { recursive: true });
        const text = await readFile(path.join(ws.output, relative), 'utf8');
        await writeFile(target, text.replace(/'dataverse-weave\/xrm'/g, `'${pathToFileURL(path.join(sdk, 'xrm.ts')).href}'`).replace(/'dataverse-weave'/g, `'${pathToFileURL(path.join(sdk, 'index.ts')).href}'`));
      };
      for (const file of await listFiles(ws.output)) if (file.endsWith('.ts')) await copy(file);
      const module = await import(pathToFileURL(path.join(scratch, 'forms/account-main.ts')).href) as { AccountMainForm: { kind: string; id: string; attributes: Record<string, unknown>; partyLists: Record<string, { targets: unknown[] }>; controls: object; tabs: Record<string, { sections: object }>; quickViews: object; subgrids: object } };
      const form = module.AccountMainForm;
      expect(form.kind).toBe('form');
      expect(form.id).toBe('22222222-0000-0000-0000-000000000009');
      expect(Object.keys(form.attributes).sort()).toEqual(['creditlimit', 'industrycode', 'name', 'newFoundeddate', 'newTags', 'ownerid', 'primarycontactid', 'statuscode']);
      expect(form.attributes.statuscode).toEqual({ settable: false });
      expect(form.partyLists.to?.targets).toHaveLength(2);
      expect(Object.keys(form.tabs)).toEqual(['DETAILS', 'SUMMARY']);
      expect(Object.isFrozen(form)).toBe(true);
    } finally { await ws.cleanup(); await rm(scratch, { recursive: true, force: true }); }
  });
});
