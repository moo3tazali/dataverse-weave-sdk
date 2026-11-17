import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { configPathFor, loadConfig, writeConfigTemplate } from '../src/cli/config.js';
import { isCodegenError } from '../src/errors.js';
import { makeWorkspace, type Workspace } from './helpers.js';

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });
const workspace = async (config: Record<string, unknown> = {}) => { const made = await makeWorkspace(config); workspaces.push(made); return made; };

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try { await promise; } catch (error) { if (isCodegenError(error)) return error.code; throw error; }
  return 'NO_ERROR';
}
const rewrite = (file: string, body: unknown) => writeFile(file, typeof body === 'string' ? body : JSON.stringify(body));
const PROVIDER = { kind: 'provider', module: './provider.mjs' };

describe('config loading', () => {
  it('loads a minimal config with the fromEnv connection and resolves every path against the config directory', async () => {
    const ws = await workspace();
    const config = await loadConfig(ws.configPath);
    expect(config.entities).toEqual(['account', 'contact']);
    expect(config.output).toBe(ws.output);
    expect(config.state).toBe(ws.state);
    expect(config.workspaceRoot).toBe(ws.root);
    expect(config).not.toHaveProperty('labelLanguage');
    expect(config.connection).toEqual({ fromEnv: 'DATAVERSE_CONNECTION' });
  });

  it('does not depend on the process working directory', async () => {
    const ws = await workspace();
    const before = process.cwd();
    process.chdir(tmpdir());
    try { expect((await loadConfig(ws.configPath)).output).toBe(ws.output); } finally { process.chdir(before); }
  });

  it('resolves CLI overrides relative to the config directory, not the shell', async () => {
    const ws = await workspace();
    const config = await loadConfig(ws.configPath, { output: './other-out', stateDirectory: './other-state' });
    expect(config.output).toBe(path.join(ws.root, 'other-out'));
    expect(config.state).toBe(path.join(ws.root, 'other-state'));
  });

  it('sorts the entity selection and rejects duplicates', async () => {
    const ws = await workspace({ entities: ['contact', 'account'] });
    expect((await loadConfig(ws.configPath)).entities).toEqual(['account', 'contact']);
    await rewrite(ws.configPath, { output: './g', entities: ['account', 'account'] });
    expect(await codeOf(loadConfig(ws.configPath))).toBe('CODEGEN_CONFIG_INVALID');
  });

  it.each([
    ['unknown top-level field', { output: './g', entities: ['account'], surprise: 1 }],
    ['non-array entities', { output: './g', entities: 'account' }],
    ['empty entities', { output: './g', entities: [] }],
    ['non-string entity', { output: './g', entities: [1] }],
    ['entity with bad characters', { output: './g', entities: ['Account/../x'] }],
    ['missing output', { entities: ['account'] }],
    ['empty output', { output: '', entities: ['account'] }],
    ['NUL in output', { output: './g\0', entities: ['account'] }],
    ['unknown state field', { output: './g', entities: ['account'], state: { dir: 'x' } }],
    ['state not an object', { output: './g', entities: ['account'], state: 'x' }],
    ['removed labelLanguage', { output: './g', entities: ['account'], labelLanguage: 1033 }],
    ['connection not an object', { output: './g', entities: ['account'], connection: 'x' }],
    ['empty connection', { output: './g', entities: ['account'], connection: {} }],
    ['fromEnv with a bad name', { output: './g', entities: ['account'], connection: { fromEnv: 'not valid' } }],
    ['fromEnv empty', { output: './g', entities: ['account'], connection: { fromEnv: '' } }],
    ['fromEnv NUL', { output: './g', entities: ['account'], connection: { fromEnv: 'A\0B' } }],
    ['fromEnv with urlEnv', { output: './g', entities: ['account'], connection: { fromEnv: 'DATAVERSE_CONNECTION', urlEnv: 'DATAVERSE_URL' } }],
    ['fromEnv with url', { output: './g', entities: ['account'], connection: { fromEnv: 'DATAVERSE_CONNECTION', url: 'https://example.crm.dynamics.com' } }],
    ['fromEnv with auth', { output: './g', entities: ['account'], connection: { fromEnv: 'DATAVERSE_CONNECTION', auth: PROVIDER } }],
    ['bad urlEnv', { output: './g', entities: ['account'], connection: { urlEnv: 'not valid', auth: PROVIDER } }],
    ['empty urlEnv', { output: './g', entities: ['account'], connection: { urlEnv: '', auth: PROVIDER } }],
    ['NUL in urlEnv', { output: './g', entities: ['account'], connection: { urlEnv: 'A\0B', auth: PROVIDER } }],
    ['both url and urlEnv', { output: './g', entities: ['account'], connection: { url: 'https://example.crm.dynamics.com', urlEnv: 'DATAVERSE_URL', auth: PROVIDER } }],
    ['neither url nor urlEnv', { output: './g', entities: ['account'], connection: { auth: PROVIDER } }],
    ['http url', { output: './g', entities: ['account'], connection: { url: 'http://example.crm.dynamics.com', auth: PROVIDER } }],
    ['url with a path', { output: './g', entities: ['account'], connection: { url: 'https://example.crm.dynamics.com/api', auth: PROVIDER } }],
    ['url with userinfo', { output: './g', entities: ['account'], connection: { url: 'https://user@example.crm.dynamics.com', auth: PROVIDER } }],
    ['url with a query', { output: './g', entities: ['account'], connection: { url: 'https://example.crm.dynamics.com?x=1', auth: PROVIDER } }],
    ['missing auth on the advanced path', { output: './g', entities: ['account'], connection: { urlEnv: 'DATAVERSE_URL' } }],
    ['removed tokenProvider', { output: './g', entities: ['account'], connection: { urlEnv: 'DATAVERSE_URL', auth: { ...PROVIDER, tokenProvider: { module: './p.mjs' } } } }],
    ['unknown auth kind', { output: './g', entities: ['account'], connection: { urlEnv: 'DATAVERSE_URL', auth: { kind: 'basic' } } }],
    ['provider without module', { output: './g', entities: ['account'], connection: { urlEnv: 'DATAVERSE_URL', auth: { kind: 'provider' } } }],
    ['provider with bad export', { output: './g', entities: ['account'], connection: { urlEnv: 'DATAVERSE_URL', auth: { kind: 'provider', module: './p.mjs', export: 'a-b' } } }],
    ['forms that is not an array', { output: './g', entities: ['account'], forms: {} }],
    ['removed views key', { output: './g', entities: ['account'], views: [] }],
    ['removed operations key', { output: './g', entities: ['account'], operations: [] }],
  ])('rejects %s', async (_name, body) => {
    const ws = await workspace();
    await rewrite(ws.configPath, body);
    expect(await codeOf(loadConfig(ws.configPath))).toBe('CODEGEN_CONFIG_INVALID');
  });

  it('rejects malformed JSON, a directory and a missing file without echoing contents', async () => {
    const ws = await workspace();
    await rewrite(ws.configPath, '{ nope');
    expect(await codeOf(loadConfig(ws.configPath))).toBe('CODEGEN_CONFIG_INVALID');
    expect(await codeOf(loadConfig(ws.root))).toBe('CODEGEN_CONFIG_UNREADABLE');
    expect(await codeOf(loadConfig(path.join(ws.root, 'missing.json')))).toBe('CODEGEN_CONFIG_UNREADABLE');
  });

  it('refuses oversized config files', async () => {
    const ws = await workspace();
    await rewrite(ws.configPath, `{"output":"./g","entities":["account"],"pad":"${'x'.repeat(300_000)}"}`);
    expect(await codeOf(loadConfig(ws.configPath))).toBe('CODEGEN_CONFIG_UNREADABLE');
  });

  it('rejects the views key as unknown rather than ignoring it (forms are owned by P6)', async () => {
    const ws = await workspace();
    for (const value of [[], ['x'], {}]) {
      await rewrite(ws.configPath, { output: './g', entities: ['account'], views: value });
      let message = '';
      try { await loadConfig(ws.configPath); } catch (error) { message = (error as Error).message; }
      expect(message).toContain('views: unknown field');
    }
  });

  it('accepts a sorted, unique list of operation entries and rejects malformed ones', async () => {
    const ws = await workspace();
    await rewrite(ws.configPath, { output: './g', entities: ['account'], operations: ['WhoAmI', 'new_Api', 'Ns.Other', 'Bound@account'] });
    expect((await loadConfig(ws.configPath)).operations).toEqual(['Bound@account', 'Ns.Other', 'WhoAmI', 'new_Api']);
    for (const value of [[], {}, 'WhoAmI', ['a', 'a'], ['bad name'], ['Name@Upper'], [1], ['']]) {
      await rewrite(ws.configPath, { output: './g', entities: ['account'], operations: value });
      let message = '';
      try { await loadConfig(ws.configPath); } catch (error) { message = (error as Error).message; }
      expect(message, JSON.stringify(value)).toContain('operations');
    }
  });

  it.each(['clientSecret', 'password', 'authorization', 'accessToken', 'token', 'apiKey', 'privateKey', 'certificate'])('rejects credential-shaped key %s anywhere in the config', async (key) => {
    const ws = await workspace();
    await rewrite(ws.configPath, { output: './g', entities: ['account'], connection: { urlEnv: 'DATAVERSE_URL', [key]: 'value-that-must-not-be-stored' } });
    let message = '';
    try { await loadConfig(ws.configPath); } catch (error) { message = (error as Error).message; }
    expect(message).toContain('credential');
    expect(message).not.toContain('value-that-must-not-be-stored');
    await rewrite(ws.configPath, { output: './g', entities: ['account'], [key]: 'x' });
    expect(await codeOf(loadConfig(ws.configPath))).toBe('CODEGEN_CONFIG_CREDENTIALS');
  });

  it.each(['clientSecret', 'secret', 'password', 'token', 'accessToken', 'authorization', 'Authorization', 'bearer', 'refreshToken'])('rejects raw credential key %s inside connection.auth', async (key) => {
    const ws = await workspace();
    await rewrite(ws.configPath, { output: './g', entities: ['account'], connection: { urlEnv: 'DATAVERSE_URL', auth: { ...PROVIDER, [key]: 'value-that-must-not-be-stored' } } });
    let message = '';
    try { await loadConfig(ws.configPath); } catch (error) { message = (error as Error).message; }
    expect(message).toContain('credential');
    expect(message).not.toContain('value-that-must-not-be-stored');
  });

  it('rejects a credential key inside the fromEnv connection without echoing it', async () => {
    const ws = await workspace();
    await rewrite(ws.configPath, { output: './g', entities: ['account'], connection: { fromEnv: 'DATAVERSE_CONNECTION', clientSecret: 'value-that-must-not-be-stored' } });
    let message = '';
    try { await loadConfig(ws.configPath); } catch (error) { message = (error as Error).message; }
    expect(message).toContain('credential');
    expect(message).not.toContain('value-that-must-not-be-stored');
  });

  it('accepts a literal https origin and keeps it only in the loaded config', async () => {
    const ws = await workspace({ connection: { url: 'https://example.crm.dynamics.com', auth: PROVIDER } });
    expect((await loadConfig(ws.configPath)).connection).toEqual({ url: 'https://example.crm.dynamics.com', auth: { kind: 'provider', module: path.join(ws.root, 'provider.mjs'), export: 'default' } });
  });

  it('resolves an advanced auth provider module against the config directory and defaults the export', async () => {
    const ws = await workspace({ connection: { urlEnv: 'DATAVERSE_URL', auth: { kind: 'provider', module: './auth/provider.mjs' } } });
    expect((await loadConfig(ws.configPath)).connection).toEqual({ urlEnv: 'DATAVERSE_URL', auth: { kind: 'provider', module: path.join(ws.root, 'auth', 'provider.mjs'), export: 'default' } });
    await rewrite(ws.configPath, { output: './g', entities: ['account'], connection: { urlEnv: 'DATAVERSE_URL', auth: { kind: 'provider', module: './auth/provider.mjs', export: 'named' } } });
    expect((await loadConfig(ws.configPath)).connection).toMatchObject({ auth: { export: 'named' } });
  });

  it('names the attempted path when the config file is missing', async () => {
    const missing = path.join(tmpdir(), 'dwc-no-such-dir', 'dataverse.config.json');
    let message = '';
    try { await loadConfig(missing); } catch (error) { message = (error as Error).message; }
    expect(message).toContain(missing);
  });

  it('configPathFor uses the invocation directory only for the default and relative --config', () => {
    expect(configPathFor('/work/app', undefined)).toBe(path.resolve('/work/app', 'dataverse.config.json'));
    expect(configPathFor('/work/app', 'sub/c.json')).toBe(path.resolve('/work/app/sub/c.json'));
  });
});

describe('init', () => {
  it('creates a credential-free fromEnv template and never overwrites', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dwc-init-'));
    try {
      const target = path.join(root, 'dataverse.config.json');
      await writeConfigTemplate(target);
      const text = await readFile(target, 'utf8');
      expect(JSON.parse(text).entities).toEqual(['account', 'contact']);
      expect(text).not.toMatch(/password|bearer|"token"|"clientSecret"|Secret/i);
      await writeFile(target, 'edited');
      expect(await codeOf(writeConfigTemplate(target))).toBe('CODEGEN_CONFIG_EXISTS');
      expect(await readFile(target, 'utf8')).toBe('edited');
      // The template itself must load as a valid config once placed in a workspace.
      await writeFile(target, text);
      expect((await loadConfig(target)).connection).toEqual({ fromEnv: 'DATAVERSE_CONNECTION' });
      expect(JSON.parse(text)).toEqual({ output: './src/dataverse.generated', entities: ['account', 'contact'], connection: { fromEnv: 'DATAVERSE_CONNECTION' } });
      for (const removed of ['workspaceRoot', 'state', 'forms', 'views', 'operations', 'labelLanguage', 'tokenProvider', 'urlEnv', 'clientCredentials']) expect(text).not.toContain(removed);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
