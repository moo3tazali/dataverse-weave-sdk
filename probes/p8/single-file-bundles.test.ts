// A page or web resource is often one script file. Each entry below is bundled from the BUILT package (run `node scripts/build.mjs` first) by Vite/Rolldown and by esbuild as one IIFE, and then EXECUTED:
// a bundle can be produced and still fail to start when a bundler drops the initialization of a module. The engine checks fail when an unused engine returns to the graph.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { build as esbuild } from 'esbuild';
import { build as vite } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const runtime = path.resolve(__dirname, '../../packages/runtime');
const lossless = path.resolve(__dirname, '../../node_modules/lossless-json');
let root = '';
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'dw-single-'));
  mkdirSync(path.join(root, 'node_modules'));
  symlinkSync(runtime, path.join(root, 'node_modules/dataverse-weave'), 'junction');
  symlinkSync(lossless, path.join(root, 'node_modules/lossless-json'), 'junction');
});
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

const SCHEMA = `createSchema({ abi: 1, fingerprint: 'sha256:' + '6'.repeat(64), entities: {} })`;
const CONNECTION = `url: 'https://example.crm.dynamics.com', auth: { kind: 'session' }`;
const ENGINES = ['search/', 'sql/', 'views/', 'fetchxml/', 'activities/', 'operations/engine'] as const;
const all = ['activities', 'entity', 'fetchXml', 'operations', 'raw', 'search', 'sql', 'views', 'withCaller'];
/** name, source (assigns `probe`), the value it must produce, the engines that may be in the bundle. */
const cases: readonly (readonly [string, string, unknown, readonly (typeof ENGINES)[number][]])[] = [
  ['the complete client', `import { createDataverseClient, createSchema } from 'dataverse-weave'; probe = Object.keys(createDataverseClient({ ${CONNECTION}, schema: ${SCHEMA} })).sort();`, all, ENGINES],
  ['a client without engines', `import { createCoreClient, createSchema } from 'dataverse-weave'; probe = Object.keys(createCoreClient({ ${CONNECTION}, schema: ${SCHEMA} })).sort();`, ['entity', 'raw', 'withCaller'], []],
  ['a client with one engine', `import { createCoreClient, createSchema, searchEngine } from 'dataverse-weave'; probe = Object.keys(createCoreClient({ ${CONNECTION}, schema: ${SCHEMA}, engines: [searchEngine] })).sort();`, ['entity', 'raw', 'search', 'withCaller'], ['search/']],
  ['a schema alone', `import { createSchema } from 'dataverse-weave'; probe = Object.keys(${SCHEMA}.entities);`, [], []],
  ['value helpers', `import { DataverseError, dateOnly, decimal, guid, isDataverseError } from 'dataverse-weave'; const error = new DataverseError('x', { kind: 'query', code: 'X', outcome: 'failed' }); probe = [decimal('1.50'), dateOnly('2026-01-02'), guid('00000000-0000-0000-0000-000000000003').length, isDataverseError(error)];`, ['1.50', '2026-01-02', 36, true], []],
  ['a batch on a client without engines', `import { createCoreClient, createSchema } from 'dataverse-weave'; import { createBatch } from 'dataverse-weave/batch'; probe = typeof createBatch(createCoreClient({ ${CONNECTION}, schema: ${SCHEMA} }));`, 'object', []],
  ['one XRM function', `import { currentUserId } from 'dataverse-weave/xrm'; probe = currentUserId({ Utility: { getGlobalContext: () => ({ userSettings: { userId: '{00000000-0000-0000-0000-000000000003}' } }) } });`, '00000000-0000-0000-0000-000000000003', []],
  ['a form definition', `import { defineForm } from 'dataverse-weave/xrm'; let code; try { defineForm({}); } catch (error) { code = error.details.code; } probe = code;`, 'FORM_DESCRIPTOR_INVALID', []],
];

function run(code: string): unknown {
  const sandbox = vm.createContext({ URL, AbortController, TextEncoder, TextDecoder, performance, probe: undefined });
  vm.runInContext(code, sandbox);
  return JSON.parse(JSON.stringify((sandbox as { probe?: unknown }).probe));
}
const inside = (file: string): string | undefined => file.replaceAll('\\', '/').split('packages/runtime/dist/')[1];
const enginesOf = (files: readonly string[]): string[] => ENGINES.filter((engine) => files.some((file) => inside(file)?.startsWith(engine)));

describe.each(cases)('one IIFE file with %s', (name, source, expected, allowed) => {
  const entry = () => { const file = path.join(root, `${name.replaceAll(' ', '-')}.js`); writeFileSync(file, source); return file; };

  it('builds with Vite, starts, and holds no unused engine', async () => {
    const result = await vite({ root, configFile: false, envFile: false, publicDir: false, logLevel: 'silent', build: { write: false, target: 'es2022', modulePreload: false, rolldownOptions: { input: entry(), output: { format: 'iife' } } } });
    const { output } = result as unknown as { readonly output: readonly { readonly code: string; readonly modules: Readonly<Record<string, { readonly renderedLength: number }>> }[] };
    expect(output).toHaveLength(1);
    expect(run(output[0]!.code)).toEqual(expected);
    expect(enginesOf(Object.entries(output[0]!.modules).filter(([, module]) => module.renderedLength > 0).map(([file]) => file))).toEqual([...allowed]);
  });

  it('builds with esbuild, starts, and holds no unused engine', async () => {
    const result = await esbuild({ entryPoints: [entry()], bundle: true, minify: true, format: 'iife', target: 'es2022', write: false, metafile: true, logLevel: 'silent' });
    expect(run(result.outputFiles[0]!.text)).toEqual(expected);
    const inputs = Object.values(result.metafile.outputs)[0]!.inputs;
    // Minified, an unused module can leave an empty initializer of a few bytes; its code cannot fit in 64.
    expect(enginesOf(Object.keys(inputs).filter((file) => inputs[file]!.bytesInOutput > 64))).toEqual([...allowed]);
  });
});

it('no lazily loaded module of the package statically imports the module that loads it', () => {
  // Such a cycle keeps the lazy module alive in Rolldown even when nothing uses it, which splits the output and makes an IIFE build impossible (every helper-only import before 0.1.0-beta.6).
  const dist = path.join(runtime, 'dist');
  const files = readdirSync(dist, { recursive: true, encoding: 'utf8' }).map((file) => file.replaceAll('\\', '/')).filter((file) => file.endsWith('.js') && !file.startsWith('cjs/'));
  const edges = (pattern: RegExp) => new Map(files.map((file) => [file, [...readFileSync(path.join(dist, file), 'utf8').matchAll(pattern)].map((match) => path.posix.join(path.posix.dirname(file), match[1]!))]));
  const statics = edges(/(?:from|^import)\s*["'](\.[^"']+)["']/gm);
  const lazy = edges(/import\(\s*["'](\.[^"']+)["']/g);
  const cycles = files.flatMap((file) => (lazy.get(file) ?? []).filter((target) => {
    const seen = new Set([target]);
    for (const current of seen) for (const next of statics.get(current) ?? []) seen.add(next);
    return seen.has(file);
  }).map((target) => `${file} -> ${target}`));
  // The failure interpreter shares `abortedError` with the request primitives. It is reachable only from a client, which uses it, so it is never dead code in a bundle.
  expect(cycles).toEqual(['internal/request.js -> internal/failures.js']);
});
