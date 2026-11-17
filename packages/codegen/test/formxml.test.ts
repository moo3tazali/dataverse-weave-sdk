import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isCodegenError } from '../src/errors.js';
import { buildDesiredState } from '../src/emit/plan.js';
import { loadConfig } from '../src/cli/config.js';
import { deriveFormFromXml, type FormXmlSource } from '../src/forms/formxml.js';
import { withForms } from '../src/forms/manual.js';
import { readXml, FORMXML_PROFILE } from '../src/csdl/xml.js';
import type { EntityIr } from '../src/ir/schema.js';
import { cli, fileSymlinksAvailable, irFor, listFiles, makeWorkspace, readFile } from './helpers.js';
import { syntheticTenant } from './fixtures/tenant.js';

const TEXTBOX = '{4273EDBD-AC1D-40D3-9FB2-095C621B552D}';
const MONEY = '{533B9E00-756B-4312-95A0-DC888637AC78}';
const PICKLIST = '{3EF39988-22BB-4F0B-BBBE-64B5A3748AEE}';
const LOOKUP = '{270BD3DB-D9AF-4782-9025-509E298DEC0A}';
const GRID = '{E7A81278-8635-4d9e-8D4D-59480B391C5B}';
const QUICKFORM = '{5C5600E0-1D6E-4205-A272-BE80DA87FD42}';
const PARTYLIST = '{CBFB742C-14E7-4A17-96BB-1A13F7F64AA2}';
const CUSTOM = '{F9A8A302-114E-466A-B582-6771B2AE0D92}';

const cell = (control: string) => `<cell id="{00000000-0000-0000-0000-000000000001}"><labels><label description="x" languagecode="1033"/></labels>${control}</cell>`;
const section = (name: string, controls: string[]) => `<section name="${name}" id="{00000000-0000-0000-0000-000000000002}"><rows>${controls.map((control) => `<row>${cell(control)}</row>`).join('')}</rows></section>`;
const tab = (name: string | undefined, sections: string[]) => `<tab ${name === undefined ? '' : `name="${name}" `}id="{00000000-0000-0000-0000-000000000003}"><columns><column width="100%"><sections>${sections.join('')}</sections></column></columns></tab>`;
const control = (id: string, classid: string, extra = '') => `<control id="${id}" classid="${classid}" ${extra}/>`;

const SUMMARY = tab('SUMMARY', [
  section('GENERAL', [control('name', TEXTBOX, 'datafieldname="name"'), control('creditlimit', MONEY, 'datafieldname="creditlimit"'), control('industrycode', PICKLIST, 'datafieldname="industrycode"'), control('primarycontactid', LOOKUP, 'datafieldname="primarycontactid"')]),
  section('EXTRA', [control('pcf_name', CUSTOM, 'datafieldname="new_foundeddate"'), control('mystery', TEXTBOX, 'datafieldname="not_selected"'), control('spacer_unbound', TEXTBOX, 'datafieldname="name" isunbound="true"')]),
]);
const RELATED = tab('RELATED', [section('GRIDS', [
  `<control id="Contacts" classid="${GRID}" indicationOfSubgrid="true"><parameters><TargetEntityType>contact</TargetEntityType><RelationshipName>contact_customer_accounts</RelationshipName></parameters></control>`,
  `<control id="Others" classid="${GRID}"><parameters><TargetEntityType>widget</TargetEntityType></parameters></control>`,
  `<control id="Quick" classid="${QUICKFORM}"><parameters><QuickForms>&lt;QuickForms/&gt;</QuickForms></parameters></control>`,
  control('to_field', PARTYLIST, 'datafieldname="to"'),
])]);
const FORM = (body: string, extra = '') => `<?xml version="1.0" encoding="utf-8"?>\n<form>${body}${extra}</form>`;
const MAIN_XML = FORM(`<tabs>${SUMMARY}${RELATED}${tab(undefined, [section('LOST', [control('lost', TEXTBOX, 'datafieldname="name"')])])}</tabs>`, `<header id="{00000000-0000-0000-0000-000000000004}"><rows><row>${cell(control('header_creditlimit', MONEY, 'datafieldname="creditlimit"'))}</row></rows></header><hiddencontrols><data id="new_tags" datafieldname="new_tags" classid="${TEXTBOX}"/></hiddencontrols><events><event name="onload"/></events>`);

const source = (overrides: Partial<FormXmlSource> = {}): FormXmlSource => ({ name: 'account-main', entity: 'account', file: 'forms/account-main.xml', xml: MAIN_XML, partyLists: [], quickViews: [], ...overrides });
const entitiesOf = async (): Promise<ReadonlyMap<string, EntityIr>> => new Map((await irFor(syntheticTenant(), ['account', 'contact'])).entities.map((entity) => [entity.logicalName, entity]));
const failure = (action: () => unknown): { code: string; message: string } => {
  try { action(); } catch (error) { if (isCodegenError(error)) return { code: error.code, message: error.message }; throw error; }
  throw new Error('Expected a CodegenError');
};

describe('FormXML derivation', () => {
  it('maps the documented layout and keeps everything else explicit and opaque', async () => {
    const { form, notes } = deriveFormFromXml(source(), await entitiesOf());
    expect(form.attributes.map((attribute) => attribute.name)).toEqual(['creditlimit', 'industrycode', 'name', 'new_foundeddate', 'new_tags', 'primarycontactid']);
    const control = (name: string) => form.controls.find((entry) => entry.name === name);
    expect(control('name')).toEqual({ name: 'name', attribute: 'name' });
    expect(control('header_creditlimit')).toEqual({ name: 'header_creditlimit', attribute: 'creditlimit' });
    expect(control('primarycontactid')).toEqual({ name: 'primarycontactid', attribute: 'primarycontactid' });
    // A custom control keeps its (selected) attribute on the form but is an opaque control; an unselected field is neither guessed nor typed.
    expect(control('pcf_name')).toEqual({ name: 'pcf_name' });
    expect(control('mystery')).toEqual({ name: 'mystery' });
    expect(control('spacer_unbound')).toEqual({ name: 'spacer_unbound' });
    expect(control('Quick')).toEqual({ name: 'Quick' });
    expect(control('to_field')).toEqual({ name: 'to_field' });
    expect(form.tabs.map((entry) => entry.name)).toEqual(['RELATED', 'SUMMARY']);
    expect(form.tabs.find((entry) => entry.name === 'SUMMARY')?.sections).toEqual([
      { name: 'EXTRA', controls: ['pcf_name', 'mystery', 'spacer_unbound'] },
      { name: 'GENERAL', controls: ['name', 'creditlimit', 'industrycode', 'primarycontactid'] },
    ]);
    expect(form.subgrids).toEqual([{ name: 'Contacts', target: 'contact' }, { name: 'Others' }]);
    expect(form.quickViews).toEqual([]);
    expect(form.partyLists).toEqual([]);
    expect(notes.join('\n')).toMatch(/not_selected/);
    expect(notes.join('\n')).toMatch(/widget/);
    expect(notes.join('\n')).toMatch(/party list control to_field/);
    expect(notes.join('\n')).toMatch(/no usable name/);
    expect(notes.join('\n')).toMatch(/pcf_name .*not a documented field control/);
  });

  it('is deterministic whatever the order of tabs and sections in the document, and the notes are sorted', async () => {
    const entities = await entitiesOf();
    const reordered = FORM(`<tabs>${RELATED}${tab(undefined, [section('LOST', [control('lost', TEXTBOX, 'datafieldname="name"')])])}${SUMMARY}</tabs>`, `<hiddencontrols><data id="new_tags" datafieldname="new_tags"/></hiddencontrols><header id="{00000000-0000-0000-0000-000000000004}"><rows><row>${cell(control('header_creditlimit', MONEY, 'datafieldname="creditlimit"'))}</row></rows></header>`);
    const a = deriveFormFromXml(source(), entities);
    const b = deriveFormFromXml(source({ xml: reordered }), entities);
    expect(b.form).toEqual(a.form);
    expect([...a.notes]).toEqual([...a.notes].sort());
    expect(deriveFormFromXml(source(), entities)).toEqual(a);
  });

  it('accepts a systemform wrapper (formid) and rejects a conflicting configured id', async () => {
    const entities = await entitiesOf();
    const wrapped = `<systemform><formid>{22222222-0000-0000-0000-000000000009}</formid><form><tabs>${SUMMARY}</tabs></form></systemform>`;
    expect(deriveFormFromXml(source({ xml: wrapped }), entities).form.id).toBe('22222222-0000-0000-0000-000000000009');
    expect(deriveFormFromXml(source({ xml: wrapped, id: '22222222-0000-0000-0000-000000000009' }), entities).form.id).toBe('22222222-0000-0000-0000-000000000009');
    expect(failure(() => deriveFormFromXml(source({ xml: wrapped, id: '22222222-0000-0000-0000-00000000000a' }), entities)).code).toBe('CODEGEN_FORMXML_INVALID');
    expect(failure(() => deriveFormFromXml(source({ xml: '<systemform><formid>nope</formid><form/></systemform>' }), entities)).code).toBe('CODEGEN_FORMXML_INVALID');
    expect(failure(() => deriveFormFromXml(source({ xml: '<systemform/>' }), entities)).code).toBe('CODEGEN_FORMXML_INVALID');
    expect(failure(() => deriveFormFromXml(source({ xml: '<forms/>' }), entities)).code).toBe('CODEGEN_FORMXML_INVALID');
  });

  it('types a party list or quick view only when the config declares what FormXML cannot', async () => {
    const entities = await entitiesOf();
    const partyLists = [{ name: 'to', targets: ['contact'] }];
    const typed = deriveFormFromXml(source({ partyLists }), entities);
    expect(typed.form.controls.find((entry) => entry.name === 'to_field')).toEqual({ name: 'to_field', attribute: 'to' });
    expect(typed.notes.join('\n')).not.toMatch(/party list control/);
    const ir = withForms(await irFor(syntheticTenant(), ['account', 'contact']), [], [source({ partyLists, quickViews: [{ name: 'Quick', entity: 'contact', fields: ['fullname', 'lastname'] }] })]);
    expect(ir.forms?.[0]?.quickViews).toHaveLength(1);
  });

  it.each([
    ['a repeated control id', FORM(`<tabs>${tab('T', [section('S', [control('a', TEXTBOX, 'datafieldname="name"'), control('a', TEXTBOX)])])}</tabs>`)],
    ['a repeated tab name', FORM(`<tabs>${tab('T', [])}${tab('T', [])}</tabs>`)],
    ['a repeated section name', FORM(`<tabs>${tab('T', [section('S', []), section('S', [])])}</tabs>`)],
  ])('refuses %s', async (_label, xml) => {
    expect(failure(() => deriveFormFromXml(source({ xml }), new Map())).code).toMatch(/CODEGEN_FORMXML_INVALID/);
  });

  it('refuses an unselected entity and a hostile form name', async () => {
    const entities = await entitiesOf();
    expect(failure(() => deriveFormFromXml(source({ entity: 'widget' }), entities)).code).toBe('CODEGEN_FORMXML_INVALID');
    expect(failure(() => deriveFormFromXml(source({ name: '../x' }), entities)).code).toBe('CODEGEN_FORMXML_INVALID');
  });
});

describe('FormXML reader safety (shared hardened scanner, FormXML profile)', () => {
  const bad = (xml: string) => failure(() => readXml(xml, FORMXML_PROFILE));
  it('rejects DTDs, entity declarations, external entities, processing instructions and unknown entity references with FORMXML codes', () => {
    expect(bad('<!DOCTYPE form [<!ENTITY x SYSTEM "file:///etc/passwd">]><form>&x;</form>').code).toBe('CODEGEN_FORMXML_DOCTYPE_REJECTED');
    expect(bad('<?xml version="1.0"?><!DOCTYPE form><form/>').code).toBe('CODEGEN_FORMXML_DOCTYPE_REJECTED');
    expect(bad('<form>&lol9;</form>').code).toBe('CODEGEN_FORMXML_ENTITY_REJECTED');
    expect(bad('<form a="&xxe;"/>').code).toBe('CODEGEN_FORMXML_ENTITY_REJECTED');
    expect(bad('<form><?pi x?></form>').code).toBe('CODEGEN_FORMXML_MALFORMED');
    expect(bad('<form><!ELEMENT x ANY></form>').code).toBe('CODEGEN_FORMXML_DOCTYPE_REJECTED');
    expect(bad('<?xml version="1.0" encoding="utf-16"?><form/>').code).toBe('CODEGEN_FORMXML_MALFORMED');
    expect(bad('<form><a></form>').code).toBe('CODEGEN_FORMXML_MALFORMED');
    expect(bad('<form/><form/>').code).toBe('CODEGEN_FORMXML_MALFORMED');
    expect(bad('<x:form/>').code).toBe('CODEGEN_FORMXML_MALFORMED');
  });
  it('is bounded: size, depth, element count, attribute count', () => {
    expect(bad(`<form>${'a'.repeat(FORMXML_PROFILE.maxChars)}</form>`).code).toBe('CODEGEN_FORMXML_TOO_LARGE');
    expect(bad(`${'<a>'.repeat(65)}${'</a>'.repeat(65)}`).code).toBe('CODEGEN_FORMXML_TOO_LARGE');
    expect(bad(`<form>${'<a/>'.repeat(FORMXML_PROFILE.maxElements)}</form>`).code).toBe('CODEGEN_FORMXML_TOO_LARGE');
    expect(bad(`<form ${Array.from({ length: 65 }, (_, index) => `a${index}="1"`).join(' ')}/>`).code).toBe('CODEGEN_FORMXML_TOO_LARGE');
  });
  it('captures decoded text and CDATA only for the FormXML profile and leaves the CSDL profile unchanged', () => {
    const root = readXml('<form><t>a &amp; <![CDATA[<b>]]> </t></form>', FORMXML_PROFILE);
    expect(root.children[0]?.text).toBe('a & <b>');
    expect(readXml('<form><t>a</t></form>').children[0]?.text).toBe('');
    expect(failure(() => readXml('<!DOCTYPE x><x/>')).code).toBe('CODEGEN_CSDL_DOCTYPE_REJECTED');
  });
});

describe('FormXML through the configuration and the CLI', () => {
  const MIXED = { name: 'account-main', entity: 'account', formXml: 'forms/account-main.xml' };
  const withFile = async (xml: string, form: Record<string, unknown> = MIXED) => {
    const ws = await makeWorkspace({ entities: ['account', 'contact'], forms: [form] });
    await mkdir(path.join(ws.root, 'forms'), { recursive: true });
    await writeFile(path.join(ws.root, 'forms/account-main.xml'), xml);
    return ws;
  };

  it('generate derives the form, prints the notes, writes a defineForm file with no FormXML residue, and offline reproduces it', async () => {
    const ws = await withFile(MAIN_XML);
    try {
      const first = await cli(['generate'], ws.root);
      expect(first.err).toBe('');
      expect(first.code).toBe(0);
      expect(first.out).toContain('note: form account-main:');
      const form = await readFile(path.join(ws.output, 'forms/account-main.ts'), 'utf8');
      expect(form).toContain('export const AccountMainForm = defineForm({');
      expect(form).toContain("name: { attribute: 'name' }");
      expect(form).toContain('Contacts: { target: Contact }');
      expect(form).not.toMatch(/formxml|<form|classid|datafieldname|\{[0-9A-F]{8}-/i);
      expect((await cli(['check'], ws.root)).code).toBe(0);
      expect((await cli(['generate', '--offline'], ws.root)).code).toBe(0);
      const second = buildDesiredState(withForms(await irFor(syntheticTenant(), ['account', 'contact']), [], (await loadConfig(ws.configPath)).formXmlSources));
      expect(Object.fromEntries(second.files)['forms/account-main.ts']).toBe(form);
    } finally { await ws.cleanup(); }
  });

  it('a formXml entry cannot also declare the parts it derives, and unknown keys are refused', async () => {
    for (const extra of [{ attributes: ['name'] }, { controls: {} }, { tabs: {} }, { subgrids: {} }, { bogus: 1 }]) {
      const ws = await withFile(MAIN_XML, { ...MIXED, ...extra });
      try { await expect(loadConfig(ws.configPath)).rejects.toMatchObject({ code: 'CODEGEN_CONFIG_INVALID' }); } finally { await ws.cleanup(); }
    }
  });

  it('refuses a path outside the workspace, a missing file, a directory, oversize and non-UTF-8 input', async () => {
    const ws = await withFile(MAIN_XML);
    const outside = await mkdtemp(path.join(tmpdir(), 'dwc-outside-'));
    try {
      await writeFile(path.join(outside, 'x.xml'), MAIN_XML);
      await writeFile(ws.configPath, JSON.stringify({ output: './generated', entities: ['account'], forms: [{ ...MIXED, formXml: path.join(outside, 'x.xml') }] }));
      await expect(loadConfig(ws.configPath)).rejects.toMatchObject({ code: 'CODEGEN_FORMXML_PATH_UNSAFE' });
      await writeFile(ws.configPath, JSON.stringify({ output: './generated', entities: ['account'], forms: [{ ...MIXED, formXml: '../escape.xml' }] }));
      await expect(loadConfig(ws.configPath)).rejects.toMatchObject({ code: expect.stringMatching(/CODEGEN_FORMXML_(PATH_UNSAFE|UNREADABLE)/) });
      for (const target of ['forms/missing.xml', 'forms']) {
        await writeFile(ws.configPath, JSON.stringify({ output: './generated', entities: ['account'], forms: [{ ...MIXED, formXml: target }] }));
        await expect(loadConfig(ws.configPath)).rejects.toMatchObject({ code: 'CODEGEN_FORMXML_UNREADABLE' });
      }
      await writeFile(path.join(ws.root, 'forms/big.xml'), Buffer.alloc(4 * 1024 * 1024 + 1, 0x61));
      await writeFile(path.join(ws.root, 'forms/latin.xml'), Buffer.from([0x3c, 0x66, 0x6f, 0x72, 0x6d, 0x3e, 0xff, 0x3c, 0x2f, 0x66, 0x6f, 0x72, 0x6d, 0x3e]));
      for (const target of ['forms/big.xml', 'forms/latin.xml']) {
        await writeFile(ws.configPath, JSON.stringify({ output: './generated', entities: ['account'], forms: [{ ...MIXED, formXml: target }] }));
        await expect(loadConfig(ws.configPath)).rejects.toMatchObject({ code: 'CODEGEN_FORMXML_UNREADABLE' });
      }
    } finally { await ws.cleanup(); await rm(outside, { recursive: true, force: true }); }
  });

  // A file symlink needs a privilege on Windows; this case is a counted skip only where the platform cannot create one (see helpers).
  it.skipIf(!fileSymlinksAvailable)('refuses a formXml path that is a symbolic link to a file outside the workspace', async () => {
    const ws = await withFile(MAIN_XML);
    const outside = await mkdtemp(path.join(tmpdir(), 'dwc-outside-'));
    try {
      await writeFile(path.join(outside, 'x.xml'), MAIN_XML);
      await symlink(path.join(outside, 'x.xml'), path.join(ws.root, 'forms/link.xml'));
      await writeFile(ws.configPath, JSON.stringify({ output: './generated', entities: ['account'], forms: [{ ...MIXED, formXml: 'forms/link.xml' }] }));
      await expect(loadConfig(ws.configPath)).rejects.toMatchObject({ code: 'CODEGEN_FORMXML_PATH_UNSAFE' });
    } finally { await ws.cleanup(); await rm(outside, { recursive: true, force: true }); }
  });

  it('a hostile document fails generation with a FORMXML code and writes nothing', async () => {
    const ws = await withFile('<!DOCTYPE form [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><form>&b;</form>');
    try {
      const result = await cli(['generate'], ws.root);
      expect(result.code).toBe(2);
      expect(result.err).toContain('CODEGEN_FORMXML_DOCTYPE_REJECTED');
      expect(await listFiles(ws.output)).toEqual([]);
    } finally { await ws.cleanup(); }
  });

  it('manual forms and FormXML forms share one namespace', async () => {
    const ws = await withFile(MAIN_XML);
    try {
      await writeFile(ws.configPath, JSON.stringify({ output: './generated', entities: ['account', 'contact'], forms: [MIXED, { name: 'ACCOUNT-MAIN', entity: 'account', attributes: ['name'] }] }));
      await expect(loadConfig(ws.configPath)).rejects.toMatchObject({ code: 'CODEGEN_CONFIG_INVALID' });
    } finally { await ws.cleanup(); }
  });
});
