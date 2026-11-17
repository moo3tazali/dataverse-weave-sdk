// API Extractor over the BUILT declarations of every public entry point (planning/18: reviewed public declaration reports and rollups; no second API catalogue).
//   node scripts/api-extractor.mjs            local mode: writes/refreshes the reviewed reports in sdk/api/
//   node scripts/api-extractor.mjs --check    release/CI mode: fails when a report differs from the committed one, on any extractor error, or when the
//                                             ae-forgotten-export symbols differ from the reviewed allowlist sdk/api/forgotten-exports.json (unlisted or stale)
// Entry points come from packages/runtime/package.json `exports` (the single source of truth); nothing is listed by hand here.
import { Extractor, ExtractorConfig } from '@microsoft/api-extractor';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const packageRoot = path.join(root, 'packages/runtime');
const manifest = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
const reportFolder = path.join(root, 'api');
const work = path.join(root, 'reports/p8/tmp/api-extractor');
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
await mkdir(reportFolder, { recursive: true });

const XRM = new Set(['./xrm', './testing/xrm']);
const records = [];
for (const [subpath, branch] of Object.entries(manifest.exports)) {
  const types = branch.import?.types ?? branch.browser?.types;
  if (types === undefined) continue;
  const name = subpath === '.' ? 'index' : subpath.slice(2).replaceAll('/', '-');
  const entryFile = path.join(packageRoot, types);
  const tsconfig = { files: [entryFile], compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, skipLibCheck: false, noEmit: true, lib: XRM.has(subpath) ? ['ES2022', 'DOM'] : ['ES2022'], types: XRM.has(subpath) ? ['xrm'] : ['node'], typeRoots: [path.join(root, 'node_modules/@types')] } };
  const config = ExtractorConfig.prepare({
    configObject: {
      projectFolder: packageRoot,
      mainEntryPointFilePath: entryFile,
      compiler: { overrideTsconfig: tsconfig },
      apiReport: { enabled: true, reportFileName: `dataverse-weave.${name}.api.md`, reportFolder: reportFolder + path.sep, reportTempFolder: path.join(work, name) + path.sep },
      newlineKind: 'lf',
      docModel: { enabled: false },
      dtsRollup: { enabled: true, untrimmedFilePath: path.join(work, `${name}.rollup.d.ts`) },
      tsdocMetadata: { enabled: false },
      messages: {
        compilerMessageReporting: { default: { logLevel: 'error', addToApiReportFile: false } },
        // Release tags are not used by this package (everything exported from an entry point is public by SemVer, planning/19); the report still lists every symbol.
        extractorMessageReporting: {
          default: { logLevel: 'warning', addToApiReportFile: true },
          'ae-missing-release-tag': { logLevel: 'none', addToApiReportFile: false },
          'ae-forgotten-export': { logLevel: 'warning', addToApiReportFile: true },
          'ae-unresolved-link': { logLevel: 'warning', addToApiReportFile: true },
        },
        tsdocMessageReporting: { default: { logLevel: 'warning', addToApiReportFile: false } },
      },
    },
    configObjectFullPath: path.join(packageRoot, `api-extractor.${name}.json`),
    packageJsonFullPath: path.join(packageRoot, 'package.json'),
  });
  const warnings = [];
  let result;
  try { result = Extractor.invoke(config, { localBuild: !check, showVerboseMessages: false, messageCallback: (message) => { if (message.logLevel === 'warning') warnings.push(`${message.messageId}: ${message.text}`); } }); }
  catch (error) { records.push({ entry: subpath, succeeded: false, crashed: String(error?.message ?? error) }); process.stdout.write(`${subpath}: CRASH ${error?.message}\n`); continue; }
  // The forgotten-export warnings are written into the API report (the messageCallback does not receive them), so read them from the freshly generated temp report.
  const generated = await readFile(path.join(work, name, `dataverse-weave.${name}.api.md`), 'utf8').catch(() => '');
  const forgotten = new Set([...generated.matchAll(/\(ae-forgotten-export\) The symbol "([^"]+)"/g)].map((match) => match[1]));
  records.push({ entry: subpath, report: `api/dataverse-weave.${name}.api.md`, succeeded: result.succeeded, apiReportChanged: result.apiReportChanged, errorCount: result.errorCount, warningCount: result.warningCount, warnings: warnings.slice(0, 40), forgottenExports: [...forgotten].sort() });
  process.stdout.write(`${subpath}: ${result.succeeded ? 'OK' : 'FAIL'}${result.apiReportChanged ? ' (report changed)' : ''} errors ${result.errorCount} warnings ${result.warningCount}\n`);
}
// Forgotten-export drift: every ae-forgotten-export symbol must be listed with a reason in the reviewed allowlist, and every listed symbol must still warn.
const allowlist = JSON.parse(await readFile(path.join(reportFolder, 'forgotten-exports.json'), 'utf8'));
const drift = [];
for (const record of records) {
  if (record.forgottenExports === undefined) continue;
  const allowed = { ...(allowlist.entries?.[record.entry] ?? {}), ...(allowlist.xrmCurrentWarnings?.[record.entry] ?? {}) };
  const actual = new Set(record.forgottenExports);
  record.unlistedForgottenExports = record.forgottenExports.filter((symbol) => !Object.hasOwn(allowed, symbol));
  record.staleForgottenExports = Object.keys(allowed).filter((symbol) => !actual.has(symbol));
  if (record.unlistedForgottenExports.length > 0 || record.staleForgottenExports.length > 0) drift.push(record.entry);
  process.stdout.write(`${record.entry}: forgotten exports ${record.forgottenExports.length}, unlisted ${record.unlistedForgottenExports.length}, stale ${record.staleForgottenExports.length}\n`);
}
const measurementsFolder = path.join(root, 'reports/p8/measurements');
await mkdir(measurementsFolder, { recursive: true });
await writeFile(path.join(measurementsFolder, 'api-extractor.json'), JSON.stringify(records, null, 2) + '\n');
if (records.some((record) => !record.succeeded || (check && record.apiReportChanged))) process.exitCode = 1;
if (check && drift.length > 0) { process.stdout.write(`forgotten-export drift in: ${drift.join(', ')} (see sdk/api/forgotten-exports.json)\n`); process.exitCode = 1; }
