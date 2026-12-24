// Lazily imported modules under the CommonJS build (packages/runtime/dist/cjs). Run `node scripts/build.mjs` in sdk/ first.
// Native `import()` of an esbuild CommonJS file yields `{ default: module.exports, 'module.exports': ... }` without named bindings, so a call site
// that reads a named export straight from the namespace throws a TypeError instead of the SDK's DataverseError. This suite drives the error paths of
// one HTTP attempt (internal/request.ts) through the built CJS and ESM runtimes in a child Node process, and guards every dynamic import in the CJS
// output. Synthetic origin and responses only; no network.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const dist = fileURLToPath(new URL('../../packages/runtime/dist/', import.meta.url));

type Outcome = { readonly ok: true; readonly status: number } | { readonly ok: false; readonly isDataverseError: boolean; readonly name: string; readonly kind?: string; readonly code?: string; readonly status?: number; readonly outcome?: string };
interface Results { readonly success: Outcome; readonly precondition: Outcome; readonly badRequest: Outcome; readonly unauthorized: Outcome; readonly invalidations: number; readonly transportFailure: Outcome }

// The same scenario text runs in both formats; `load` returns [core, testing].
const scenarios = `
const ORIGIN = 'https://example.crm.dynamics.com';
const json = (status, body) => ({ status, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify(body) });
const describe = (core, run) => run().then((response) => ({ ok: true, status: response.status }), (error) => ({ ok: false, isDataverseError: core.isDataverseError(error), name: error?.constructor?.name ?? typeof error, kind: error?.details?.kind, code: error?.details?.code, status: error?.details?.status, outcome: error?.details?.outcome }));
async function main([core, testing]) {
  const scripted = (responses) => core.createDataverseClient({ schema: {}, url: ORIGIN, auth: { kind: 'session' }, transport: testing.createScriptedTransport(responses) });
  const error = (code) => ({ error: { code, message: 'synthetic' } });
  const success = await describe(core, () => scripted([json(200, { value: [] })]).raw.request({ method: 'GET', path: 'accounts' }));
  const precondition = await describe(core, () => scripted([json(412, error('0x80060882'))]).raw.request({ method: 'PATCH', path: 'accounts(00000000-0000-0000-0000-000000000001)', body: { name: 'x' }, ifMatch: 'W/"1"' }));
  const badRequest = await describe(core, () => scripted([json(400, error('0x80040203'))]).raw.request({ method: 'GET', path: 'accounts' }));
  let invalidations = 0;
  const bearer = core.createDataverseClient({ schema: {}, url: ORIGIN, auth: { kind: 'bearer', getToken: async () => 'synthetic-token', invalidate: () => { invalidations += 1; } }, transport: testing.createScriptedTransport([json(401, error('0x80072560'))]) });
  const unauthorized = await describe(core, () => bearer.raw.request({ method: 'GET', path: 'accounts' }));
  const failing = { capabilities: { rawText: true, abort: true, headers: true, redirects: 'reject' }, send: async () => { throw new Error('synthetic connection reset'); } };
  const transportFailure = await describe(core, () => core.createDataverseClient({ schema: {}, url: ORIGIN, auth: { kind: 'session' }, transport: failing }).raw.request({ method: 'GET', path: 'accounts' }));
  process.stdout.write(JSON.stringify({ success, precondition, badRequest, unauthorized, invalidations, transportFailure }));
}`;

function run(format: 'cjs' | 'esm'): Results {
  const script = format === 'cjs'
    ? `${scenarios}\nmain([require(${JSON.stringify(path.join(dist, 'cjs/index.js'))}), require(${JSON.stringify(path.join(dist, 'cjs/testing.js'))})]).catch((e) => { console.error(e); process.exit(1); });`
    : `${scenarios}\nPromise.all([import(${JSON.stringify(pathToFileURL(path.join(dist, 'index.js')).href)}), import(${JSON.stringify(pathToFileURL(path.join(dist, 'testing.js')).href)})]).then(main).catch((e) => { console.error(e); process.exit(1); });`;
  const child = spawnSync(process.execPath, [`--input-type=${format === 'cjs' ? 'commonjs' : 'module'}`, '-'], { input: script, encoding: 'utf8', timeout: 30_000 });
  expect(child.error, 'child process could not run').toBeUndefined();
  expect(child.status, child.stderr).toBe(0);
  return JSON.parse(child.stdout) as Results;
}

describe.each(['cjs', 'esm'] as const)('lazily loaded failure interpretation under the %s build', (format) => {
  const results = run(format);

  it('passes a successful request through unchanged', () => {
    expect(results.success).toEqual({ ok: true, status: 200 });
  });

  it('classifies HTTP 412 as a structured concurrency DataverseError, not a TypeError', () => {
    expect(results.precondition).toEqual({ ok: false, isDataverseError: true, name: 'DataverseError', kind: 'concurrency', code: 'PRECONDITION_FAILED', status: 412, outcome: 'failed' });
  });

  it('classifies HTTP 400 as a structured http DataverseError', () => {
    expect(results.badRequest).toEqual({ ok: false, isDataverseError: true, name: 'DataverseError', kind: 'http', code: 'HTTP_REJECTED', status: 400, outcome: 'failed' });
  });

  it('invalidates the rejected token once on HTTP 401 and reports a DataverseError', () => {
    expect(results.unauthorized).toMatchObject({ ok: false, isDataverseError: true, status: 401, outcome: 'failed' });
    expect(results.invalidations).toBe(1);
  });

  it('normalizes a transport failure into the transport DataverseError contract', () => {
    expect(results.transportFailure).toMatchObject({ ok: false, isDataverseError: true, kind: 'transport', code: 'TRANSPORT_FAILURE' });
  });
});

describe('every dynamic import in the CommonJS build reads exports through the interop helper', () => {
  // A raw `(await import(x)).name` or `const { name } = await import(x)` reads a binding the CJS namespace does not have. Each call site must go
  // through `engineExports` / `loadEngine` (internal/lazy.ts), which resolve `{ default: module.exports }` to the module's exports.
  const files = readdirSync(path.join(dist, 'cjs'), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.js')).map((entry) => path.join(entry.parentPath, entry.name));
  const unsafe = files.flatMap((file) => readFileSync(file, 'utf8').split('\n').flatMap((line, index) => {
    const sites = [...line.matchAll(/import\(\s*["'][^"']+["']\s*\)/g)];
    return sites.filter((site) => {
      const before = line.slice(0, site.index);
      const after = line.slice((site.index ?? 0) + site[0].length);
      // esbuild spells helper calls `(0, import_lazy.engineExports)(...)` in CommonJS.
      const unwrappedByCall = /engineExports\)?\(\s*await\s+$/.test(before);
      const unwrappedByThen = /^\s*\.then\(\s*(?:\(0,\s*)?(?:import_lazy\.)?engineExports\b/.test(after);
      const loaderOfHelper = /\(\)\s*=>\s*$/.test(before) && /(?:loadEngine|engineModule|lazyModule|defineEngine)\)?\([^]*\(\)\s*=>\s*$/.test(before);
      return !unwrappedByCall && !unwrappedByThen && !loaderOfHelper;
    }).map(() => `${path.relative(dist, file)}:${index + 1}`);
  }));

  it('has no unwrapped dynamic import', () => {
    expect(files.length).toBeGreaterThan(0);
    expect(unsafe).toEqual([]);
  });
});

it('retrieves explicit server evidence across the ESM and CommonJS builds', async () => {
  const { createRequire } = await import('node:module');
  const cjs = createRequire(import.meta.url)('../../packages/runtime/dist/cjs/index.js');
  const esm = await import('../../packages/runtime/dist/index.js');
  for (const [maker, reader] of [[cjs, esm], [esm, cjs]]) {
    const client = maker.createDataverseClient({ schema: {}, url: 'https://example.test', auth: { kind: 'session' }, transport: {
      capabilities: { rawText: true, abort: true, headers: true, redirects: 'reject' },
      async send(request: { url: string }) { return { status: 400, headers: {}, finalUrl: request.url, bodyText: JSON.stringify({ error: { code: '0x80040265', message: 'Business refusal' } }) }; },
    } });
    const error = await client.raw.request({ method: 'GET', path: 'accounts' }).then(() => undefined, (caught: unknown) => caught);
    expect(reader.getServerErrorDetails(error)).toEqual({ code: '0x80040265', message: 'Business refusal' });
    expect(JSON.stringify(error)).not.toContain('Business refusal');
  }
});

it('retrieves explicit transport error causes across the ESM and CommonJS builds', async () => {
  const { createRequire } = await import('node:module');
  const cjs = createRequire(import.meta.url)('../../packages/runtime/dist/cjs/index.js');
  const esm = await import('../../packages/runtime/dist/index.js');
  for (const [maker, reader] of [[cjs, esm], [esm, cjs]]) {
    const original = new TypeError('Cross-format transport failure');
    const client = maker.createDataverseClient({ schema: {}, url: 'https://example.test', auth: { kind: 'session' }, transport: {
      capabilities: { rawText: true, abort: true, headers: true, redirects: 'reject' },
      async send() { throw original; },
    } });
    const error = await client.raw.request({ method: 'GET', path: 'accounts' }).then(() => undefined, (caught: unknown) => caught);
    expect(reader.isDataverseError(error, 'transport')).toBe(true);
    expect(Object.is(reader.getTransportErrorCause(error), original)).toBe(true);
    expect(JSON.stringify(error)).not.toContain('Cross-format transport failure');
  }
});
