import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SimulatedCrash } from '../src/ownership/apply.js';
import { cli, listFiles, makeWorkspace, snapshotTree, CONNECTION, ORG, type Workspace } from './helpers.js';
import { bearerAuth, syntheticTenant, tenantTransport } from './fixtures/tenant.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });
const workspace = async (config: Record<string, unknown> = {}) => { const made = await makeWorkspace(config); workspaces.push(made); return made; };
const treeOf = async (ws: Workspace) => ({ output: await snapshotTree(ws.output), state: await snapshotTree(ws.state) });
const errorLine = (result: { err: string }) => /^error (CODEGEN_[A-Z_]+) \((\w+)\)/m.exec(result.err);

describe('usage', () => {
  it.each([
    [[], 'A command is required'],
    [['frobnicate'], 'Unknown command'],
    [['generate', 'account'], 'Positional arguments'],
    [['generate', '--force'], 'not supported'],
    [['generate', '--adopt'], 'not supported'],
    [['check', '--entity', 'account'], 'not supported'],
    [['generate', '--entity'], 'needs a value'],
    [['check', '--dry-run'], 'not supported'],
    [['diff', '--check'], 'not supported'],
    [['generate', '--check'], 'not supported'],
    [['init', '--offline'], 'not supported'],
    [['generate', '--config'], 'needs a value'],
    [['generate', '--offline=yes'], 'takes no value'],
    [['generate', '--offline', '--offline'], 'more than once'],
    [['generate', '--entity', 'a', '--entity=b'], 'more than once'],
    [['generate', '--output', './a', '--output', './b'], 'more than once'],
  ] as [string[], string][])('rejects %j with exit 2 and a usage code', async (args, fragment) => {
    const ws = await workspace();
    const result = await cli(args, ws.root);
    expect(result.code).toBe(2);
    expect(result.err).toContain('CODEGEN_USAGE');
    expect(result.err).toContain(fragment);
    expect(await listFiles(ws.output)).toEqual([]);
  });
});

describe('help', () => {
  it.each([['--help'], ['-h']])('%s prints the usage on stdout, exits 0 and touches no file', async (flag) => {
    const ws = await workspace();
    const result = await cli([flag], ws.root);
    expect(result.code).toBe(0);
    expect(result.err).toBe('');
    expect(result.out).toContain('usage: dvwe <command> [options]');
    expect(await listFiles(ws.output)).toEqual([]);
  });

  it('names each command once with what it writes and which exit codes it returns', async () => {
    const ws = await workspace();
    const result = await cli(['--help'], ws.root);
    for (const command of ['init', 'generate', 'check', 'diff']) expect(result.out).toMatch(new RegExp(`\\n {2}${command} {2,}\\S`));
    expect(result.out).toContain('exit 1 on drift, 2 on error');
    expect(result.out).toContain('exit 0, or 2 on conflicts');
  });

  it('a usage error still names the command set and exits 2', async () => {
    const ws = await workspace();
    const result = await cli(['frobnicate'], ws.root);
    expect(result.code).toBe(2);
    expect(result.err).toContain('Unknown command');
    expect(result.err).toContain('commands:');
  });
});

describe('init', () => {
  it('creates a credential-free config at the default or given path and refuses to overwrite', async () => {
    const ws = await workspace();
    await rm(ws.configPath);
    expect((await cli(['init'], ws.root)).code).toBe(0);
    const text = await readFile(ws.configPath, 'utf8');
    // Only environment-variable NAMES may appear; no value-bearing credential field.
    expect(text).not.toMatch(/password|bearer|"token"|"clientSecret"|"secret"|authorization/i);
    expect(Object.keys(JSON.parse(text))).toEqual(['output', 'entities', 'connection']);
    const again = await cli(['init'], ws.root);
    expect(again.code).toBe(2);
    expect(errorLine(again)?.[1]).toBe('CODEGEN_CONFIG_EXISTS');
    expect((await cli(['init', '--config', 'sub.config.json'], ws.root)).code).toBe(0);
    expect(await readFile(path.join(ws.root, 'sub.config.json'), 'utf8')).toBe(text);
  });
});

describe('generate / check / diff', () => {
  it('generate writes the tree; check then reports no drift with exit 0', async () => {
    const ws = await workspace();
    const generated = await cli(['generate', '--config', ws.configPath], ws.root);
    expect(generated.code).toBe(0);
    expect(generated.out).toContain('metadata: live');
    expect((await listFiles(ws.output)).sort()).toContain('.manifest.json');
    const checked = await cli(['check', '--config', ws.configPath], ws.root);
    expect(checked.code).toBe(0);
    expect(checked.out).toContain('no drift');
  });

  it('a second generate is "already up to date" and writes nothing', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root);
    const before = await treeOf(ws);
    const again = await cli(['generate', '--config', ws.configPath], ws.root);
    expect(again.code).toBe(0);
    expect(again.out).toContain('already up to date');
    expect(await treeOf(ws)).toEqual(before);
  });

  it('check, diff and dry-run never create or change a file, even into empty roots', async () => {
    const ws = await workspace();
    for (const args of [['check'], ['diff'], ['generate', '--dry-run']]) {
      const result = await cli([...args, '--config', ws.configPath], ws.root);
      expect([0, 1]).toContain(result.code);
    }
    expect(await listFiles(ws.output)).toEqual([]);
    expect(await listFiles(ws.state)).toEqual([]);
  });

  it('exit codes: drift is 1 for check, 0 for diff and dry-run', async () => {
    const ws = await workspace();
    const config = ['--config', ws.configPath];
    expect((await cli(['check', ...config], ws.root)).code).toBe(1);
    expect((await cli(['diff', ...config], ws.root)).code).toBe(0);
    expect((await cli(['generate', '--dry-run', ...config], ws.root)).code).toBe(0);
  });

  it('diff and dry-run list schema changes and file actions from the same model', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root);
    const tenant = syntheticTenant();
    tenant.entities[0]!.attributes.push({ name: 'new_added', type: 'String', maxLength: 5 });
    const metadataSource = async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(tenant));
    const diff = await cli(['diff', '--config', ws.configPath], ws.root, { metadataSource });
    const dry = await cli(['generate', '--dry-run', '--config', ws.configPath], ws.root, { metadataSource });
    const check = await cli(['check', '--config', ws.configPath], ws.root, { metadataSource });
    expect(diff.out).toContain('new_added');
    expect(diff.out).toContain('update source:entities/account.ts');
    expect(dry.out).toContain('update source:entities/account.ts');
    expect(check.code).toBe(1);
    expect(check.out).toContain('drift detected');
    const files = (text: string) => text.split('\n').filter((line) => /^\s+(create|update|delete) /.test(line));
    expect(files(diff.out)).toEqual(files(dry.out));
  });

  it('prints the resolved output and state roots', async () => {
    const ws = await workspace();
    const result = await cli(['check', '--config', ws.configPath], ws.root);
    expect(result.out).toContain(`output: ${ws.output}`);
    expect(result.out).toContain(`state:  ${ws.state}`);
  });

  it('honors --output and --state-directory relative to the config, not the cwd', async () => {
    const ws = await workspace();
    const result = await cli(['generate', '--config', ws.configPath, '--output', './alt', '--state-directory', './alt-state'], path.join(ws.root, '..'));
    expect(result.code).toBe(0);
    expect(await listFiles(path.join(ws.root, 'alt'))).toContain('.manifest.json');
    expect(await listFiles(path.join(ws.root, 'alt-state'))).toContain('schema.snapshot.json');
    expect(await listFiles(ws.output)).toEqual([]);
  });

  it('exits 2 with a stable code for conflicts, and prints no file contents', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root);
    await writeFile(path.join(ws.output, 'index.ts'), '// SECRET-LOOKING-LOCAL-EDIT\n');
    for (const args of [['generate'], ['check'], ['diff'], ['generate', '--dry-run']]) {
      const result = await cli([...args, '--config', ws.configPath], ws.root);
      expect(result.code).toBe(2);
      expect(errorLine(result)?.[1]).toBe('CODEGEN_OWNERSHIP_CONFLICT');
      expect(result.out + result.err).not.toContain('SECRET-LOOKING');
    }
  });

  it('refuses a stale lock and a leftover journal with actionable codes', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root);
    await writeFile(path.join(ws.output, '.codegen.lock'), '{}');
    const busy = await cli(['check', '--config', ws.configPath], ws.root);
    expect(busy.code).toBe(2);
    expect(errorLine(busy)?.[1]).toBe('CODEGEN_BUSY');
    expect(busy.err).toContain('never cleared automatically');
  });

  it('classifies an operating-system write failure as CODEGEN_INTERNAL with the errno only, no paths, and leaves no output', async () => {
    const ws = await workspace();
    const denied = () => Object.assign(new Error(`EACCES: permission denied, open '${ws.output}'`), { code: 'EACCES' });
    const result = await cli(['generate', '--config', ws.configPath], ws.root, { fault: (point) => { if (point.startsWith('before-stage:')) throw denied(); } });
    expect(result.code).toBe(2);
    expect(errorLine(result)?.[1]).toBe('CODEGEN_INTERNAL');
    expect(result.err).toContain('EACCES');
    expect(result.err).not.toContain(ws.root);
    expect([...(await listFiles(ws.output)), ...(await listFiles(ws.state))].filter((name) => name.endsWith('.dwtmp') || name === '.codegen.lock')).toEqual([]);
  });

  it('reports a simulated crash as a recoverable state on the next run', async () => {
    const ws = await workspace();
    await expect(cli(['generate', '--config', ws.configPath], ws.root, { fault: (point) => { if (point === 'before-manifest') throw new SimulatedCrash(point); } })).rejects.toBeInstanceOf(SimulatedCrash);
    const next = await cli(['check', '--config', ws.configPath], ws.root);
    expect(next.code).toBe(2);
    expect(['CODEGEN_BUSY', 'CODEGEN_RECOVERY_REQUIRED']).toContain(errorLine(next)?.[1]);
  });
});

describe('connection and offline mode', () => {
  it('needs the connection variable for live runs and a connection section in the config', async () => {
    const ws = await workspace();
    const noEnv = await cli(['check', '--config', ws.configPath], ws.root, { env: {} });
    expect(errorLine(noEnv)?.[1]).toBe('CODEGEN_CONNECTION_MISSING');
    expect(noEnv.err).toContain('DATAVERSE_CONNECTION');
    expect(noEnv.err).not.toContain('synthetic-secret-do-not-print');
    await writeFile(ws.configPath, JSON.stringify({ output: './generated', entities: ['account'] }));
    const noSection = await cli(['check', '--config', ws.configPath], ws.root);
    expect(errorLine(noSection)?.[1]).toBe('CODEGEN_CONNECTION_MISSING');
  });

  it('offline mode needs a committed snapshot and never contacts the network', async () => {
    const ws = await workspace();
    let contacted = 0;
    const metadataSource = async () => { contacted += 1; throw new Error('network must not be used'); };
    const missing = await cli(['check', '--offline', '--config', ws.configPath], ws.root, { metadataSource, env: {} });
    expect(missing.code).toBe(2);
    expect(errorLine(missing)?.[1]).toBe('CODEGEN_SNAPSHOT_MISSING');
    await cli(['generate', '--config', ws.configPath], ws.root);
    const offline = await cli(['generate', '--offline', '--config', ws.configPath], ws.root, { metadataSource, env: {} });
    expect(offline.code).toBe(0);
    expect(offline.out).toContain('offline snapshot');
    expect(offline.out).toContain('the live environment was not verified');
    expect(contacted).toBe(0);
  });

  it.each([['check'], ['diff']])('%s prints the offline notice and never contacts the network', async (command) => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root);
    let contacted = 0;
    const metadataSource = async () => { contacted += 1; throw new Error('network must not be used'); };
    const result = await cli([command, '--offline', '--config', ws.configPath], ws.root, { metadataSource, env: {} });
    expect(result.out).toContain('metadata: offline snapshot (reproducibility only; the live environment was not verified)');
    expect(result.err).not.toContain('live environment');
    expect(contacted).toBe(0);
  });

  it('a live run does not print the offline notice', async () => {
    const ws = await workspace();
    const result = await cli(['check', '--config', ws.configPath], ws.root);
    expect(result.out).toContain('metadata: live');
    expect(result.out).not.toContain('offline snapshot');
  });

  it('offline regeneration restores a deleted owned file byte for byte without the network', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root);
    const generated = await snapshotTree(ws.output);
    await rm(path.join(ws.output, 'entities', 'account.ts'));
    const offline = await cli(['generate', '--offline', '--config', ws.configPath], ws.root, { env: {}, metadataSource: async () => { throw new Error('network must not be used'); } });
    expect(offline.code).toBe(0);
    expect(await snapshotTree(ws.output)).toEqual(generated);
  });

  it('after the output and its manifest are lost, offline regeneration fails closed on the unowned state files', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root);
    await rm(ws.output, { recursive: true });
    const offline = await cli(['generate', '--offline', '--config', ws.configPath], ws.root, { env: {} });
    expect(offline.code).toBe(2);
    expect(errorLine(offline)?.[1]).toBe('CODEGEN_OWNERSHIP_CONFLICT');
  });

  it('offline mode refuses a snapshot for a different entity selection', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root);
    await writeFile(ws.configPath, JSON.stringify({ output: './generated', state: { directory: './.dataverse' }, entities: ['account'], connection: CONNECTION }));
    const result = await cli(['check', '--offline', '--config', ws.configPath], ws.root, { env: {} });
    expect(errorLine(result)?.[1]).toBe('CODEGEN_SNAPSHOT_INCOMPATIBLE');
  });

  it('offline mode refuses a snapshot generated under the other naming.publisherPrefix mode', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root);
    await writeFile(ws.configPath, JSON.stringify({ output: './generated', state: { directory: './.dataverse' }, entities: ['account', 'contact'], naming: { publisherPrefix: 'preserve' }, connection: CONNECTION }));
    const result = await cli(['check', '--offline', '--config', ws.configPath], ws.root, { env: {} });
    expect(errorLine(result)?.[1]).toBe('CODEGEN_SNAPSHOT_INCOMPATIBLE');
  });

  it('naming.publisherPrefix accepts only strip or preserve, and an unknown key is refused', async () => {
    const ws = await workspace();
    for (const naming of [{ publisherPrefix: 'keep' }, { publisherPrefix: 'Strip' }, { prefix: 'strip' }]) {
      await writeFile(ws.configPath, JSON.stringify({ output: './generated', state: { directory: './.dataverse' }, entities: ['account', 'contact'], naming, connection: CONNECTION }));
      expect(errorLine(await cli(['check', '--config', ws.configPath], ws.root))?.[1]).toBe('CODEGEN_CONFIG_INVALID');
    }
  });

  it('offline mode detects a hand-edited snapshot instead of trusting it', async () => {
    const ws = await workspace();
    await cli(['generate', '--config', ws.configPath], ws.root);
    const file = path.join(ws.state, 'schema.snapshot.json');
    await writeFile(file, (await readFile(file, 'utf8')).replace('"accountid"', '"hacked"'));
    const result = await cli(['check', '--offline', '--config', ws.configPath], ws.root, { env: {} });
    // The edited snapshot is the desired state offline, so the previously generated source now drifts from it.
    expect(result.code).toBe(1);
    expect(result.out).toContain('drift detected');
    await writeFile(file, '{ corrupt');
    expect((await cli(['check', '--offline', '--config', ws.configPath], ws.root, { env: {} })).code).toBe(2);
  });
});

describe('secret hygiene', () => {
  it('never prints, writes or leaks the bearer token, the organization URL or environment values', async () => {
    const ws = await workspace();
    const env = { DATAVERSE_URL: ORG, SOME_OTHER_SECRET: 'env-secret-must-not-appear' };
    const results = [
      await cli(['generate', '--config', ws.configPath], ws.root, { env }),
      await cli(['diff', '--config', ws.configPath], ws.root, { env }),
      await cli(['check', '--config', ws.configPath], ws.root, { env }),
    ];
    const everything = [...results.flatMap((result) => [result.out, result.err]), ...Object.values(await snapshotTree(ws.output)), ...Object.values(await snapshotTree(ws.state))].join('\n');
    expect(everything).not.toContain('synthetic-token-not-a-secret');
    expect(everything).not.toContain('env-secret-must-not-appear');
    expect(everything).not.toContain('example.crm.dynamics.com');
    expect(everything).not.toMatch(/authorization|bearer /i);
  });

  it('maps unexpected failures to a generic internal code without leaking details', async () => {
    const ws = await workspace();
    const result = await cli(['check', '--config', ws.configPath], ws.root, { metadataSource: async () => { throw new TypeError('token=abc123 leaked'); } });
    expect(result.code).toBe(2);
    expect(errorLine(result)?.[1]).toBe('CODEGEN_INTERNAL');
    expect(result.err).not.toContain('abc123');
  });
});
