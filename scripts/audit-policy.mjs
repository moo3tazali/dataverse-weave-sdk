// Advisory policy CLI: judges the real `npm audit --json` reports of this repository against the accepted-risk register.
// Usage: node scripts/audit-policy.mjs [--tarball <file.tgz>]... [--consumer-lock <package-lock.json>] [--out <file.json>]
// Exit codes: 0 PASS, 1 FAIL, 2 NOT-CLEARED or any error. Unknown arguments exit 2. The CLI accepts no audit evidence, clock or skip from argv or the environment.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { npmEntry, runVerified } from './lib/verified-run.mjs';
import { checkShippedArtifacts, classifyNpmAuditRun, formatSummary, judgeNpmAuditReports } from './lib/advisory-policy.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BUFFER = 64 * 1024 * 1024;
const EXIT = Object.freeze({ PASS: 0, FAIL: 1, 'NOT-CLEARED': 2 });

class UsageError extends Error {}

/** Parses the three permitted options. Anything else is a usage error. */
export function parseArgs(argv) {
  const options = { tarballs: [], consumerLock: undefined, out: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag !== '--tarball' && flag !== '--consumer-lock' && flag !== '--out') throw new UsageError(`unknown argument ${flag}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value`);
    index += 1;
    if (flag === '--tarball') options.tarballs.push(value);
    else if (flag === '--consumer-lock') options.consumerLock = value;
    else options.out = value;
  }
  return options;
}

/**
 * Runs `npm <args>` in `cwd` without a shell (npm's JS entry on Windows) through the shared fail-closed runner. npm audit exits 0 (no advisory) or 1 (advisories);
 * any other status, a signal or a spawn failure is an execution failure that classifyNpmAuditRun turns into NOT-CLEARED.
 */
export function defaultRunNpm(args, cwd) {
  const npm = npmEntry();
  const outcome = runVerified(npm.command, [...npm.prefix, ...args], { cwd, maxBuffer: MAX_BUFFER, timeout: 300_000, windowsHide: true, expectStatus: [0, 1], requireStdout: true });
  if (!outcome.ok) return outcome.reason === 'unexpected-status' ? { exitCode: outcome.status, stdout: outcome.stdout, stderr: outcome.stderr } : { spawnError: outcome.detail };
  return { exitCode: outcome.status, stdout: outcome.stdout, stderr: outcome.stderr };
}

/**
 * Lists one tarball's entries and reads its package/package.json. Throws when the archive cannot be read.
 * tar runs in the tarball's directory with a relative name: GNU tar reads a drive-letter path such as D:/x.tgz as host:path.
 */
export function defaultListTarball(file) {
  const cwd = path.dirname(path.resolve(file));
  const name = path.basename(file);
  const list = runVerified('tar', ['-tzf', name], { cwd, maxBuffer: MAX_BUFFER, windowsHide: true, requireStdout: true });
  if (!list.ok) throw new Error(`tar cannot list ${name} (${list.reason})`);
  const manifest = runVerified('tar', ['-xzOf', name, 'package/package.json'], { cwd, maxBuffer: MAX_BUFFER, windowsHide: true, requireStdout: true });
  if (!manifest.ok) throw new Error(`tar cannot read package/package.json of ${name} (${manifest.reason})`);
  return { name, entries: list.stdout.split(/\r?\n/).filter((line) => line.length > 0), manifest: JSON.parse(manifest.stdout) };
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return undefined; }
}

/**
 * Runs the whole judgment. Returns { exitCode, text, result }. Errors and usage problems resolve to exit 2 with a message, never to a pass.
 * `runNpm(args, cwd)` and `listTarball(file)` are injected by tests only; the CLI uses the defaults above.
 */
export async function runAuditPolicy({ root = DEFAULT_ROOT, now = Date.now(), runNpm = defaultRunNpm, listTarball = defaultListTarball, args = [] } = {}) {
  try {
    const options = parseArgs(args);
    const register = await readJson(path.join(root, 'security', 'accepted-risks.json'));
    const lockfile = await readJson(path.join(root, 'package-lock.json'));
    const fullRun = runNpm(['audit', '--json'], root);
    const productionRun = runNpm(['audit', '--json', '--omit=dev'], root);
    const full = classifyNpmAuditRun(fullRun);
    const production = classifyNpmAuditRun(productionRun);
    const npm = judgeNpmAuditReports({ production, full, register: register ?? null, lockfile, now });

    let shipped;
    if (options.tarballs.length > 0 || options.consumerLock !== undefined) {
      const tarballs = [];
      const unreadable = [];
      for (const file of options.tarballs) {
        try { tarballs.push(listTarball(path.resolve(file))); } catch (error) { unreadable.push(error.message); }
      }
      const consumerLock = options.consumerLock === undefined ? undefined : await readJson(path.resolve(options.consumerLock));
      if (unreadable.length > 0) shipped = { status: 'NOT-CLEARED', reason: `tarball evidence unavailable: ${unreadable.join('; ')}`, problems: [] };
      else if (options.consumerLock !== undefined && consumerLock === undefined) shipped = { status: 'NOT-CLEARED', reason: 'the consumer lockfile is unavailable or malformed', problems: [] };
      else shipped = checkShippedArtifacts({ tarballs, consumerLock, register: register ?? null });
    }

    const statuses = [npm.status, shipped?.status].filter((status) => status !== undefined);
    const overall = statuses.includes('FAIL') ? 'FAIL' : statuses.includes('NOT-CLEARED') ? 'NOT-CLEARED' : 'PASS';
    const acceptedIds = (npm.accepted ?? []).map((item) => `${item.id} ${item.package}`);
    const reasons = [npm.status === 'PASS' ? undefined : npm.reason, shipped && shipped.status !== 'PASS' ? shipped.reason : undefined].filter((reason) => reason !== undefined);
    const overallLine = overall === 'PASS'
      ? (acceptedIds.length > 0 ? `audit-policy: PASS (KNOWN_RISK_ACCEPTED: ${acceptedIds.length} — ${acceptedIds.join(', ')})` : 'audit-policy: PASS (CLEAN)')
      : `audit-policy: ${overall} — ${reasons.join('; ')}`;
    const lines = [
      formatSummary(npm, 'npm audit (all dependencies)'),
      `npm audit (production graph, --omit=dev): ${npm.production.status} - ${npm.production.reason}`,
      `shipped artifacts: ${shipped === undefined ? 'not supplied (pass --tarball or --consumer-lock to check them)' : `${shipped.status} - ${shipped.reason}`}`,
      overallLine,
    ];
    const exitCode = EXIT[overall];
    const result = { schema: 1, generatedAt: new Date(now).toISOString(), overall, exitCode, npm: { label: npm.label, status: npm.status, reason: npm.reason, accepted: npm.accepted, findings: npm.findings, registerProblems: npm.registerProblems, production: npm.production }, shipped: shipped ?? null, runs: { full: { exitCode: fullRun.exitCode, spawnError: fullRun.spawnError, stdout: fullRun.stdout ?? '' }, production: { exitCode: productionRun.exitCode, spawnError: productionRun.spawnError, stdout: productionRun.stdout ?? '' } } };
    if (options.out !== undefined) await writeFile(path.resolve(options.out), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    return { exitCode, text: lines.join('\n'), result };
  } catch (error) {
    const message = error instanceof UsageError ? error.message : `${error?.message ?? String(error)}`;
    return { exitCode: 2, text: `audit-policy: NOT-CLEARED — ${message}`, result: undefined };
  }
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const outcome = await runAuditPolicy({ args: process.argv.slice(2) });
  process.stdout.write(`${outcome.text}\n`);
  process.exitCode = outcome.exitCode;
}
