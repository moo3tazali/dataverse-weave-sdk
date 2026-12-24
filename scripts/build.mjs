import { build } from 'esbuild';
import { mkdir, readdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import { runVerified } from './lib/verified-run.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { relativeSpecifiers, toCjsDeclaration } from './lib/dts-cjs.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'packages/runtime/src');
const output = path.join(root, 'packages/runtime/dist');
const entries = ['index', 'base', 'client-core', 'engines', 'server-error', 'node', 'testing', 'transport', 'client', 'protocol/url', 'protocol/headers', 'protocol/caller', 'retry/policy', 'retry/delay', 'internal/auth-diagnostics', 'internal/connection-string', 'internal/diagnostics', 'internal/exact-json', 'internal/server-evidence', 'internal/transport-cause', 'internal/batch-sensitive', 'internal/plain-record', 'internal/bounded-response', 'schema/types', 'schema/validate', 'schema/facts', 'schema/register', 'query', 'internal/temporal', 'internal/read-context', 'read/aggregate', 'read/compile', 'read/descriptor', 'read/entity', 'read/run', 'read/errors', 'read/execution', 'read/filter', 'read/iterate', 'read/literal', 'read/mapping', 'read/paging', 'read/plan', 'read/query-text', 'read/types', 'search/index', 'search/filter', 'search/types', 'search/wire', 'sql/builder', 'sql/index', 'sql/parser', 'sql/types', 'views/index', 'views/types', 'internal/json-body', 'internal/lazy', 'internal/context-key', 'internal/long-query', 'internal/send-outer', 'internal/raw', 'internal/request', 'internal/failures', 'internal/long-read', 'files/types', 'batch', 'batch/types', 'batch/errors', 'batch/content-id', 'batch/plan', 'batch/mime-writer', 'batch/mime-reader', 'batch/outcomes', 'batch/report', 'batch/execute', 'batch/read-executor', 'files/engine', 'files/source', 'relationships/types', 'relationships/engine', 'relationships/wire', 'files/dispatch', 'files/fetch-binary', 'write/alternate-key', 'write/conditions', 'write/execute', 'write/engine', 'bulk/types', 'bulk/engine', 'write/admission', 'write/payload', 'write/receipts', 'write/record', 'write/types', 'xrm', 'xrm/modules', 'xrm/context', 'xrm/descriptor', 'xrm/descriptor-types', 'xrm/errors', 'xrm/field', 'xrm/form', 'xrm/grid', 'xrm/process', 'xrm/host', 'xrm/current-user', 'xrm/open-url', 'xrm/info', 'xrm/execution', 'xrm/loading', 'xrm/navigation', 'xrm/app', 'xrm/utility', 'xrm/device', 'xrm/types', 'xrm/values', 'testing-xrm', 'operations', 'operations/types', 'operations/query-types', 'internal/operation-result-facts', 'operations/query', 'operations/engine', 'operations/rollup', 'fetchxml', 'fetchxml/types', 'fetchxml/result-descriptor', 'fetchxml/root-editor', 'fetchxml/paging-cookie', 'fetchxml/engine', 'activities/types', 'activities/engine', 'xrm/command', 'xrm/editable', 'xrm/encoding', 'xrm/copilot', 'xrm/offline', 'xrm/types-app-services', 'xrm/control-ext', 'xrm/types-controls', 'xrm/types-form-ui', 'xrm/types-process'];
await rm(output, { recursive: true, force: true });
await mkdir(path.join(output, 'protocol'), { recursive: true });
await mkdir(path.join(output, 'retry'), { recursive: true });
await mkdir(path.join(output, 'internal'), { recursive: true });
await mkdir(path.join(output, 'schema'), { recursive: true });
await mkdir(path.join(output, 'cjs/schema'), { recursive: true });
await mkdir(path.join(output, 'cjs/protocol'), { recursive: true });
await mkdir(path.join(output, 'cjs/retry'), { recursive: true });
await mkdir(path.join(output, 'cjs/internal'), { recursive: true });
for (const dir of ['read', 'search', 'sql', 'views', 'write', 'files', 'relationships', 'batch', 'xrm', 'operations', 'fetchxml', 'activities']) {
  await mkdir(path.join(output, dir), { recursive: true });
  await mkdir(path.join(output, 'cjs', dir), { recursive: true });
}
for (const entry of entries) {
  await build({ entryPoints: [path.join(source, `${entry}.ts`)], outfile: path.join(output, `${entry}.js`), bundle: false, format: 'esm', platform: 'neutral', target: 'es2022', sourcemap: false, treeShaking: true, legalComments: 'none' });
  await build({ entryPoints: [path.join(source, `${entry}.ts`)], outfile: path.join(output, `cjs/${entry}.js`), bundle: false, format: 'cjs', platform: 'neutral', target: 'es2022', sourcemap: false, treeShaking: true, legalComments: 'none' });
}
// The root declarations are emitted by a DOM-free, Xrm-free project; the isolated XRM entries by their own project (DOM + the optional @types/xrm peer).
for (const project of ['tsconfig.json', 'tsconfig.xrm.json']) {
  const typecheck = runVerified(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '--project', path.join(root, project)], { cwd: root, stdio: 'inherit' });
  if (!typecheck.ok) { process.stderr.write(`tsc ${project} failed (${typecheck.reason}): ${typecheck.detail}\n`); process.exit(typecheck.status || 1); }
}
// The CommonJS declaration graph is derived, not copied: every `.d.ts` gets a `.d.cts` whose relative imports name only `.d.cts` files (see scripts/lib/dts-cjs.mjs).
for await (const file of walk(output)) {
  if (!/\.d\.ts$/.test(file)) continue;
  const text = await readFile(file, 'utf8');
  await writeFile(file.replace(/\.d\.ts$/, '.d.cts'), toCjsDeclaration(text, path.relative(output, file)));
}
await writeFile(path.join(output, 'cjs/package.json'), '{"type":"commonjs"}\n');

// Browser denial (planning/47, owner-approved amendment of planning/20 Revision5 and planning/36 section 12): the `browser` condition of /node is
// `{ types: ./dist/node-browser.d.ts, default: ./dist/node-browser.js }`. The declaration is an empty module (so TypeScript cannot fall through to the Node auth methods) and the runtime
// file is an ES module that only throws, listed in package.json `sideEffects` so no bundler drops it. A literal `default: null` is honoured by esbuild but NOT by Rolldown/Vite 8, which fall
// through to the Node adapter (measured in p8-browser-denial). A named import fails the bundle everywhere; any other import form keeps the throwing module. The CommonJS twin keeps the graphs separate.
await writeFile(path.join(output, 'node-browser.d.ts'), 'export {};\n');
await writeFile(path.join(output, 'node-browser.d.cts'), 'export {};\n');
await writeFile(path.join(output, 'node-browser.js'), 'export {};\nthrow new Error("dataverse-weave/node is unavailable in browser builds. Use it only from server code.");\n');

// Every relative import in the emitted runtime (ESM, CJS and declarations) must resolve to a file inside dist: files are emitted one by one,
// so a module missing from `entries` would otherwise pass every workspace test and break only in the packed tarball.
async function* walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}
const unresolved = [];
for await (const file of walk(output)) {
  const isDeclaration = /\.d\.c?ts$/.test(file);
  if (!isDeclaration && !file.endsWith('.js')) continue;
  const text = await readFile(file, 'utf8');
  const specifiers = [...text.matchAll(/(?:from\s*|import\s*\(\s*|import\s+|require\(\s*)["'](\.{1,2}\/[^"']+)["']/g)].map((match) => match[1]);
  for (const specifier of specifiers) {
    const target = path.resolve(path.dirname(file), specifier);
    // A `.d.cts` names `./x.cjs` and must find `x.d.cts`: the CommonJS declaration graph never falls back to an ESM declaration.
    const candidates = !isDeclaration ? [target] : file.endsWith('.d.cts') ? [target.replace(/\.cjs$/, '.d.cts')] : [target.replace(/\.js$/, '.d.ts')];
    const found = await Promise.any(candidates.map((candidate) => access(candidate))).then(() => true, () => false);
    if (!found) unresolved.push(`${path.relative(output, file)} -> ${specifier}`);
  }
}
if (unresolved.length > 0) {
  process.stderr.write(`Unresolved relative imports in dist:\n${unresolved.join('\n')}\n`);
  process.exit(1);
}
