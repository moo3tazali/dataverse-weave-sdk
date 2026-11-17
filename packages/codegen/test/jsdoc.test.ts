import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { docText, JSDOC_TEXT_LIMIT } from '../src/emit/jsdoc.js';
import { buildDesiredState } from '../src/emit/plan.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';
import { bearerAuth, syntheticTenant, tenantTransport, type Tenant } from './fixtures/tenant.js';
import { cli, irFor, makeWorkspace, ORG, readFile, snapshotTree, writeFile, type Workspace } from './helpers.js';

/** Hostile option label: a comment terminator, a JSDoc tag, a line separator, a control, a nested opener and a quote. */
const HOSTILE = 'Evil */ @admin  line\r\n\u0000 "quoted" \\ `tick` /* open';
const ENTITIES = ['account', 'contact'] as const;
const table = (tenant: Tenant, name: string) => tenant.entities.find((item) => item.logicalName === name)!;
const industry = (tenant: Tenant) => table(tenant, 'account').attributes.find((item) => item.name === 'industrycode')!;
const live = (tenant: Tenant) => ({ metadataSource: async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(tenant)) });

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });
const workspace = async (config: Record<string, unknown> = {}) => { const made = await makeWorkspace(config); workspaces.push(made); return made; };

/** Every JSDoc node in a TypeScript source, through the public compiler API, with its exact source text. */
function jsdocsOf(name: string, text: string): { doc: ts.JSDoc; source: string }[] {
  const sourceFile = ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true);
  const found: { doc: ts.JSDoc; source: string }[] = [];
  const visit = (node: ts.Node): void => {
    for (const item of ts.getJSDocCommentsAndTags(node)) if (ts.isJSDoc(item)) found.push({ doc: item, source: text.slice(item.pos, item.end).trim() });
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** Syntactic diagnostics only: module resolution is out of scope for this check. */
const syntaxErrors = (name: string, text: string) => ts.transpileModule(text, { fileName: name, reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022 } }).diagnostics ?? [];

describe('docText sanitizer', () => {
  it.each<[unknown, string | undefined]>([
    [undefined, undefined],
    [null, undefined],
    [42, undefined],
    ['', undefined],
    [' \t\n ', undefined],
    ['\u0000\u0007', undefined],
    ['Plain label', 'Plain label'],
    ['a */ b', 'a *\\/ b'],
    ['@param x', '＠param x'],
    ['line1\r\nline2', 'line1 line2'],
    ['a b c', 'a b c'],
    ['bom﻿x', 'bom x'],
    ['nul\u0000x', 'nul x'],
    ['del\u007Fx', 'del x'],
    ['c1\u0085x', 'c1 x'],
    ['é', 'é'],
    ['a\uD800b', 'a�b'],
    ['\uDC00', '�'],
    ['\u{1F600}', '\u{1F600}'],
    ['  a   b  ', 'a b'],
  ])('sanitizes %j to %j', (input, expected) => {
    expect(docText(input)).toBe(expected);
  });

  it('keeps text at the limit and cuts longer text on a code-point boundary with an ellipsis', () => {
    expect(docText('y'.repeat(JSDOC_TEXT_LIMIT))).toBe('y'.repeat(JSDOC_TEXT_LIMIT));
    const cut = docText('x'.repeat(JSDOC_TEXT_LIMIT + 50))!;
    expect(Array.from(cut)).toHaveLength(JSDOC_TEXT_LIMIT);
    expect(cut).toBe(`${'x'.repeat(JSDOC_TEXT_LIMIT - 3)}...`);
  });

  it('counts an emoji once when cutting', () => {
    const cut = docText('\u{1F600}'.repeat(JSDOC_TEXT_LIMIT + 5))!;
    expect(Array.from(cut)).toHaveLength(JSDOC_TEXT_LIMIT);
    expect(cut).toBe(`${'\u{1F600}'.repeat(JSDOC_TEXT_LIMIT - 3)}...`);
  });

  it('never produces a comment terminator, a tag or a separator', () => {
    const samples = [HOSTILE, '*/'.repeat(300), '@'.repeat(300), ' x '.repeat(120), `${'a*/'.repeat(90)}@x`];
    for (const sample of samples) {
      const clean = docText(sample)!;
      expect(clean).not.toContain('*/');
      expect(clean).not.toContain('@');
      expect(clean).not.toMatch(new RegExp('[\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029\\uFEFF]'));
    }
  });
});

describe('jsdoc output', () => {
  it('emits no JSDoc when the option is unset or false, and the fingerprint is unchanged', async () => {
    const tenant = syntheticTenant();
    const implicit = buildDesiredState(await irFor(tenant, ENTITIES));
    const explicit = buildDesiredState(await irFor(tenant, ENTITIES), [], undefined, { jsdoc: false });
    expect([...explicit.files]).toEqual([...implicit.files]);
    expect(explicit.generationFingerprint).toBe(implicit.generationFingerprint);
    expect(explicit.selectionFingerprint).toBe(implicit.selectionFingerprint);
  });

  it('changes the selection fingerprint only when the option is on', async () => {
    const tenant = syntheticTenant();
    const off = buildDesiredState(await irFor(tenant, ENTITIES));
    const on = buildDesiredState(await irFor(tenant, ENTITIES), [], undefined, { jsdoc: true });
    expect(on.selectionFingerprint).not.toBe(off.selectionFingerprint);
    expect(on.generationFingerprint).not.toBe(off.generationFingerprint);
  });

  it('is deterministic with the option on and off', async () => {
    const tenant = syntheticTenant();
    for (const options of [{ jsdoc: true }, { jsdoc: false }]) {
      const first = buildDesiredState(await irFor(tenant, ENTITIES), [], undefined, options);
      const second = buildDesiredState(await irFor(tenant, ENTITIES), [], undefined, options);
      expect([...second.files]).toEqual([...first.files]);
      expect(second.manifest).toBe(first.manifest);
      expect(second.generationFingerprint).toBe(first.generationFingerprint);
    }
  });

  it('places comments on entity descriptors, columns, primary keys and option members', async () => {
    const desired = buildDesiredState(await irFor(syntheticTenant(), ENTITIES), [], undefined, { jsdoc: true });
    const account = desired.files.get('entities/account.ts')!;
    expect(account).toContain('Primary key column accountid of table account.');
    expect(account).toContain('Column accountnumber (string).');
    const choice = desired.files.get('choices/account-industry.ts')!;
    expect(choice).toContain('Option Accounting (1).');
  });

  it('keeps hostile option labels inside one safe comment, with every file a valid module and no tags', async () => {
    const tenant = syntheticTenant();
    industry(tenant).options!.items.push({ value: 6, label: HOSTILE });
    const desired = buildDesiredState(await irFor(tenant, ENTITIES), [], undefined, { jsdoc: true });
    const choice = desired.files.get('choices/account-industry.ts')!;
    expect(choice).toContain('＠admin');
    expect(choice).not.toContain(' ');
    expect(choice).not.toContain('\u0000');
    for (const [name, text] of desired.files) {
      if (!name.endsWith('.ts')) continue;
      expect(syntaxErrors(name, text), name).toEqual([]);
      for (const { doc, source } of jsdocsOf(name, text)) {
        expect(doc.tags, name).toBeUndefined();
        const body = source.slice(3, -2);
        expect(body, name).not.toContain('*/');
        expect(body, name).not.toContain('@');
      }
    }
  });

  it('emits comments in every generated module on the synthetic tenant, each one parseable', async () => {
    const desired = buildDesiredState(await irFor(syntheticTenant(), ENTITIES), [], undefined, { jsdoc: true });
    let comments = 0;
    for (const [name, text] of desired.files) {
      if (!name.endsWith('.ts')) continue;
      expect(syntaxErrors(name, text), name).toEqual([]);
      comments += jsdocsOf(name, text).length;
    }
    expect(comments).toBeGreaterThan(0);
  });

  it('the default output carries no metadata comment', async () => {
    const desired = buildDesiredState(await irFor(syntheticTenant(), ENTITIES));
    const metadata = [...desired.files].filter(([name]) => /^(entities|choices|operations|forms)\//.test(name));
    expect(metadata.length).toBeGreaterThan(0);
    for (const [name, text] of metadata) expect(jsdocsOf(name, text), name).toHaveLength(0);
  });

  it('the option changes only metadata-driven modules, never the static client or server templates', async () => {
    const tenant = syntheticTenant();
    const off = buildDesiredState(await irFor(tenant, ENTITIES));
    const on = buildDesiredState(await irFor(tenant, ENTITIES), [], undefined, { jsdoc: true });
    expect([...on.files.keys()].sort()).toEqual([...off.files.keys()].sort());
    const changed = [...on.files].filter(([name, text]) => off.files.get(name) !== text).map(([name]) => name);
    expect(changed.length).toBeGreaterThan(0);
    // schema.ts differs only through the generation fingerprint it embeds; every other changed file is metadata-driven.
    for (const name of changed) expect(name, name).toMatch(/^((entities|choices|operations|forms)\/|schema\.ts$)/);
    const withoutFingerprint = (text: string | undefined) => text?.replace(/sha256:[0-9a-f]{64}/g, 'sha256:X');
    expect(withoutFingerprint(on.files.get('schema.ts'))).toBe(withoutFingerprint(off.files.get('schema.ts')));
    expect(on.files.get('server.ts')).toBe(off.files.get('server.ts'));
    expect(on.files.get('client.ts')).toBe(off.files.get('client.ts'));
  });

  it('a targeted --entity run with jsdoc on equals a full generation of the same metadata', async () => {
    const ws = await workspace({ jsdoc: true });
    const base = syntheticTenant();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    industry(base).options!.items.push({ value: 6, label: HOSTILE });
    const targeted = await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(base));
    expect(targeted.code).toBe(0);
    expect(await readFile(path.join(ws.output, 'choices', 'account-industry.ts'), 'utf8')).toContain('＠admin');
    const full = await workspace({ jsdoc: true });
    expect((await cli(['generate', '--config', full.configPath], full.root, live(base))).code).toBe(0);
    expect(await snapshotTree(ws.output)).toEqual(await snapshotTree(full.output));
    expect(await snapshotTree(ws.state)).toEqual(await snapshotTree(full.state));
    expect((await cli(['check', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
  }, 20_000);

  it.each([['"yes"'], ['1'], ['null']])('refuses an invalid jsdoc option (%s)', async (literal) => {
    const ws = await workspace();
    const body = JSON.parse(await readFile(ws.configPath, 'utf8')) as Record<string, unknown>;
    await writeFile(ws.configPath, JSON.stringify({ ...body, jsdoc: JSON.parse(literal) }));
    const result = await cli(['generate', '--config', ws.configPath], ws.root);
    expect(result.code).not.toBe(0);
    expect(result.err).toMatch(/jsdoc/);
  }, 20_000);
});

/** Replaces only the `jsdoc` field of the workspace config, keeping every other field. */
async function setJsdoc(ws: Workspace, value: unknown): Promise<void> {
  const body = JSON.parse(await readFile(ws.configPath, 'utf8')) as Record<string, unknown>;
  await writeFile(ws.configPath, JSON.stringify({ ...body, jsdoc: value }));
}

describe('jsdoc labels', () => {
  it('takes labels from the requested language and never from UserLocalizedLabel', async () => {
    const ws = await workspace({ jsdoc: { languageCode: 1036 } });
    const tenant = syntheticTenant();
    table(tenant, 'account').displayName = { text: 'Account', languages: { 1036: 'Compte' }, userLabel: 'CallerOnlyLabel' };
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(tenant))).code).toBe(0);
    const text = await readFile(path.join(ws.output, 'entities', 'account.ts'), 'utf8');
    expect(text).toContain('Display name: Compte');
    expect(text).not.toContain('Display name: Account');
    expect(text).not.toContain('CallerOnlyLabel');
  }, 20_000);

  it('uses English for true and omits a description the requested language does not have', async () => {
    const ws = await workspace({ jsdoc: true });
    const tenant = syntheticTenant();
    table(tenant, 'account').displayName = { text: 'Account' };
    table(tenant, 'account').description = { languages: { 1036: 'Seulement en francais' } };
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(tenant))).code).toBe(0);
    const text = await readFile(path.join(ws.output, 'entities', 'account.ts'), 'utf8');
    expect(text).toContain('Display name: Account');
    expect(text).not.toContain('Description:');
    expect(text).not.toContain('Seulement');
  }, 20_000);

  it('keeps hostile labels inside one safe comment on tables, columns and options, with every file a valid module', async () => {
    const ws = await workspace({ jsdoc: true });
    const tenant = syntheticTenant();
    table(tenant, 'account').displayName = { text: HOSTILE };
    table(tenant, 'account').description = { text: `${HOSTILE} tail` };
    table(tenant, 'account').attributes.find((item) => item.name === 'name')!.displayName = { text: HOSTILE };
    industry(tenant).options!.items.push({ value: 6, label: HOSTILE });
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(tenant))).code).toBe(0);
    const account = await readFile(path.join(ws.output, 'entities', 'account.ts'), 'utf8');
    expect(account).toContain('＠admin');
    for (const [name, text] of Object.entries(await snapshotTree(ws.output))) {
      if (!name.endsWith('.ts')) continue;
      expect(syntaxErrors(name, text), name).toEqual([]);
      for (const { doc, source } of jsdocsOf(name, text)) {
        expect(doc.tags, name).toBeUndefined();
        const body = source.slice(3, -2);
        expect(body, name).not.toContain('*/');
        expect(body, name).not.toContain('@');
      }
    }
  }, 20_000);

  it.each([['0'], ['-1'], ['1.5'], ['"1033"'], ['{}'], ['{"languageCode":0}'], ['{"languageCode":"1033"}'], ['{"languageCode":1,"extra":true}'], ['[]'], ['2147483648']])('refuses the invalid jsdoc value %s', async (literal) => {
    const ws = await workspace();
    await setJsdoc(ws, JSON.parse(literal));
    const result = await cli(['generate', '--config', ws.configPath], ws.root);
    expect(result.code).not.toBe(0);
    expect(result.err).toMatch(/jsdoc/);
    expect(result.err).not.toMatch(/\n\s+at /);
  }, 20_000);

  it('accepts false, true and an object with a language code', async () => {
    const ws = await workspace();
    for (const value of [false, true, { languageCode: 1036 }]) {
      await setJsdoc(ws, value);
      expect((await cli(['generate', '--config', ws.configPath], ws.root, live(syntheticTenant()))).code, JSON.stringify(value)).toBe(0);
    }
  }, 40_000);

  it('refuses an offline run whose snapshot was generated with another jsdoc setting, in both directions', async () => {
    const labelled = await workspace({ jsdoc: true });
    expect((await cli(['generate', '--config', labelled.configPath], labelled.root, live(syntheticTenant()))).code).toBe(0);
    await setJsdoc(labelled, false);
    const off = await cli(['generate', '--offline', '--config', labelled.configPath], labelled.root);
    expect(off.code).not.toBe(0);
    expect(off.err).toMatch(/CODEGEN_SNAPSHOT_INCOMPATIBLE/);

    const plain = await workspace();
    expect((await cli(['generate', '--config', plain.configPath], plain.root, live(syntheticTenant()))).code).toBe(0);
    await setJsdoc(plain, true);
    const on = await cli(['generate', '--offline', '--config', plain.configPath], plain.root);
    expect(on.code).not.toBe(0);
    expect(on.err).toMatch(/CODEGEN_SNAPSHOT_INCOMPATIBLE/);
  }, 40_000);

  it('offline check rebuilds the labelled output from the snapshot alone, with no drift', async () => {
    const ws = await workspace({ jsdoc: true });
    const tenant = syntheticTenant();
    table(tenant, 'account').displayName = { text: 'Account' };
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(tenant))).code).toBe(0);
    // Labels reach offline output only through the snapshot, so any label the snapshot dropped would show as drift here.
    const check = await cli(['check', '--offline', '--config', ws.configPath], ws.root);
    expect(check.code, check.err).toBe(0);
    expect(check.out).toContain('no drift');
  }, 20_000);

  it('a targeted run picks up a changed label and equals a full run', async () => {
    const ws = await workspace({ jsdoc: true });
    const base = syntheticTenant();
    table(base, 'account').displayName = { text: 'Account' };
    expect((await cli(['generate', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    table(base, 'account').displayName = { text: 'Customer account' };
    expect((await cli(['generate', '--entity', 'account', '--config', ws.configPath], ws.root, live(base))).code).toBe(0);
    const full = await workspace({ jsdoc: true });
    expect((await cli(['generate', '--config', full.configPath], full.root, live(base))).code).toBe(0);
    expect(await snapshotTree(ws.output)).toEqual(await snapshotTree(full.output));
    expect(await snapshotTree(ws.state)).toEqual(await snapshotTree(full.state));
    expect(await readFile(path.join(ws.output, 'entities', 'account.ts'), 'utf8')).toContain('Display name: Customer account');
  }, 30_000);
});
