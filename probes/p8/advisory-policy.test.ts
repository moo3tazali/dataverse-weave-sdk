import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAuditPolicy } from '../../scripts/audit-policy.mjs';
import { OWNER_HIGH_AUTHORIZATIONS, RISK_STATUS, acceptFinding, checkShippedArtifacts, classifyNpmAuditRun, crossCheckAccepted, formatSummary, judgeFullAuditReport, judgeNpmAuditReports, recordDigest, scanLockfile, validateRegister } from '../../scripts/lib/advisory-policy.mjs';

// Every npm audit report, lockfile, tarball, OSV-side set and HIGH record below is synthetic and built in this file. The committed register is read from the package root
// and judged as it stands: it holds no HIGH record. Cases that need a HIGH record judge a synthetic one through the `authorizations` parameter only.
const root = path.resolve(__dirname, '../..');
const cli = path.join(root, 'scripts', 'audit-policy.mjs');
const NOW = Date.parse('2026-11-18T00:00:00Z');
const PICO_ID = 'GHSA-fc5q-39xc-vjpf';
const MINI_ID = 'GHSA-g3hv-75wg-m249';
const PICO_DEPENDENTS = ['@changesets/config', '@changesets/git', 'fdir', 'tinyglobby', 'vite', 'vitest'];
const LEVELS = ['info', 'low', 'moderate', 'high', 'critical'];
const realRegister = JSON.parse(readFileSync(path.join(root, 'security', 'accepted-risks.json'), 'utf8'));
const realMini = realRegister.risks.find((risk: { package: string }) => risk.package === 'minimatch');

// Synthetic HIGH record in the shape of the picomatch record retired on 2026-11-18 (see git 013f0bc). It exists only in this file.
const synPico = {
  id: PICO_ID,
  cve: 'CVE-2026-112366',
  package: 'picomatch',
  versions: ['4.0.7'],
  vulnerableRange: '<=4.0.7',
  severity: 'high',
  cvssVector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H',
  scope: 'development',
  status: RISK_STATUS,
  dependents: PICO_DEPENDENTS,
  dependencyPaths: PICO_DEPENDENTS.map((name) => `${name} -> picomatch@4.0.7`),
  nonReachability: 'Synthetic fixture: the lockfile marks the installed copy dev-only and no production audit reports it.',
  residualRisk: 'Synthetic fixture residual risk for a HIGH development acceptance.',
  compensatingControls: ['Synthetic fixture control one.', 'Synthetic fixture control two.', 'Synthetic fixture control three.'],
  remediationPlan: 'Synthetic fixture remediation.',
  ownerApproval: 'Synthetic fixture authorization text',
  reviewed: '2026-11-18',
  reviewBy: '2026-12-18',
  upstream: [`https://github.com/advisories/${PICO_ID}`],
};
// The code authorization for the synthetic record, computed from its exact text.
const testAuthorizations = [{ id: synPico.id, cve: synPico.cve, package: synPico.package, versions: synPico.versions, vulnerableRange: synPico.vulnerableRange, severity: synPico.severity, cvssVector: synPico.cvssVector, scope: synPico.scope, dependents: synPico.dependents, reviewBy: synPico.reviewBy, recordSha256: recordDigest(synPico), approval: synPico.ownerApproval }];
// The committed register with the synthetic HIGH record added in front of the committed (non-HIGH) records.
const testRegister = { ...realRegister, risks: [synPico, ...realRegister.risks] };

type Entry = Record<string, unknown>;
type Body = ReturnType<typeof report>;

/** An npm audit v2 report with consistent counts (unless `total` is forced to disagree). */
function report(vulnerabilities: Record<string, Entry>, total?: number) {
  const counts = Object.fromEntries(LEVELS.map((level) => [level, Object.values(vulnerabilities).filter((entry) => entry.severity === level).length]));
  return { auditReportVersion: 2, vulnerabilities, metadata: { vulnerabilities: { ...counts, total: total ?? Object.keys(vulnerabilities).length }, dependencies: { prod: 1, dev: 6, optional: 0, peer: 0, peerOptional: 0, total: 7 } } };
}

const advisory = (name: string, ghsa: string, severity: string, range: string, vector: string | null = null, nodes: string[] = [`node_modules/${name}`]) => ({
  [name]: { name, severity, isDirect: false, via: [{ source: 1, name, title: 'synthetic advisory', url: `https://github.com/advisories/${ghsa}`, severity, range, cvss: { score: 0, vectorString: vector } }], effects: [], range, nodes, fixAvailable: false },
});

const clean = report({});
/** Report for the synthetic picomatch advisory, or a variant of it. */
const picoAdvisory = (severity = 'high', ghsa = PICO_ID, name = 'picomatch') => report(advisory(name, ghsa, severity, '<=4.0.7', severity === 'high' ? synPico.cvssVector : null, [`node_modules/${name}`]));

/** A synthetic package-lock v3 with the picomatch copy (4.0.7, development only) reached through its six reviewed dependents. */
function lockfile(overrides: Record<string, Entry> = {}) {
  return {
    lockfileVersion: 3,
    packages: {
      '': { name: 'synthetic-root' },
      'node_modules/picomatch': { version: '4.0.7', dev: true },
      ...Object.fromEntries(PICO_DEPENDENTS.map((name) => [`node_modules/${name}`, { version: '1.0.0', dev: true, dependencies: { picomatch: '^4.0.7' } }])),
      ...overrides,
    },
  };
}

const run = (body: Body) => classifyNpmAuditRun({ exitCode: body.metadata.vulnerabilities.total === 0 ? 0 : 1, stdout: JSON.stringify(body) });
const judge = (options: { full?: Body; production?: Body; register?: unknown; lock?: unknown; now?: number; authorizations?: unknown } = {}) => judgeNpmAuditReports({
  production: run(options.production ?? clean),
  full: run(options.full ?? clean),
  register: options.register ?? testRegister,
  lockfile: options.lock ?? lockfile(),
  now: options.now ?? NOW,
  authorizations: options.authorizations ?? testAuthorizations,
});

describe('advisory policy', () => {
  it('case #1 an approved picomatch development advisory is accepted, not reported clean', () => {
    const result = judge({ full: picoAdvisory('high') });
    expect(result).toMatchObject({ label: 'KNOWN_RISK_ACCEPTED', status: 'PASS' });
    expect(result.accepted).toEqual([expect.objectContaining({ id: PICO_ID, package: 'picomatch', severity: 'high' })]);
  });

  it('case #2 the same advisory in the production report fails, whatever the register says', () => {
    const result = judge({ full: picoAdvisory('high'), production: picoAdvisory('high') });
    expect(result.status).toBe('FAIL');
    expect(result.production.status).toBe('FAIL');
  });

  it('case #3 a different HIGH advisory id on the same package fails', () => {
    const result = judge({ full: picoAdvisory('high', 'GHSA-wwww-xxxx-yyyy') });
    expect(result.status).toBe('FAIL');
    expect(result.findings.map((finding: { reason: string }) => finding.reason).join()).toMatch(/no reviewed record covers this advisory/);
  });

  it('case #4 a different package at the same severity and identifier fails', () => {
    const lock = lockfile({ 'node_modules/micromatch': { version: '4.0.7', dev: true } });
    const result = judge({ full: picoAdvisory('high', PICO_ID, 'micromatch'), lock });
    expect(result.status).toBe('FAIL');
    expect(result.findings.map((finding: { reason: string }) => finding.reason).join()).toMatch(/covers another package, not micromatch/);
  });

  it('case #5 a CRITICAL development advisory fails even for the accepted package', () => {
    const result = judge({ full: picoAdvisory('critical') });
    expect(result.status).toBe('FAIL');
    expect(result.findings.map((finding: { reason: string }) => finding.reason).join()).toMatch(/critical severity cannot be accepted/);
  });

  it('case #6 an unknown or missing severity is NOT-CLEARED and never a PASS', () => {
    const unknown = report({ picomatch: { name: 'picomatch', severity: 'unknown', via: [{ source: 1, name: 'picomatch', url: `https://github.com/advisories/${PICO_ID}`, severity: 'unknown', range: '<=4.0.7' }], nodes: ['node_modules/picomatch'] } });
    const missing = report({ picomatch: { name: 'picomatch', via: [{ source: 1, name: 'picomatch', url: `https://github.com/advisories/${PICO_ID}`, range: '<=4.0.7' }], nodes: ['node_modules/picomatch'] } });
    for (const body of [unknown, missing]) {
      const result = judge({ full: body });
      expect(result.status).toBe('NOT-CLEARED');
      expect(result.status).not.toBe('PASS');
    }
  });

  it('case #7 an advisory at or after the review date fails as expired', () => {
    const result = judge({ full: picoAdvisory('high'), now: Date.parse(synPico.reviewBy) });
    expect(result.status).toBe('FAIL');
    expect(result.findings.map((finding: { reason: string }) => finding.reason).join()).toMatch(/expired on 2026-12-18/);
  });

  it('case #8 a HIGH record without a code authorization fails the whole result', () => {
    const result = judge({ full: picoAdvisory('high'), authorizations: [] });
    expect(result.status).toBe('FAIL');
    expect(result.registerProblems.join()).toMatch(/HIGH acceptance requires an owner authorization in code/);
  });

  it('case #9 a malformed record, wildcard version or missing field, fails the whole result', () => {
    const wildcard = { ...testRegister, risks: [{ ...synPico, versions: ['*'] }, realMini] };
    const partial = { ...synPico };
    delete (partial as Record<string, unknown>).nonReachability;
    const missingField = { ...testRegister, risks: [partial, realMini] };
    for (const register of [wildcard, missingField]) {
      const result = judge({ full: picoAdvisory('high'), register });
      expect(result.status).toBe('FAIL');
      expect(result.registerProblems.length).toBeGreaterThan(0);
    }
    expect(judge({ full: clean, register: wildcard }).registerProblems.join()).toMatch(/versions must be exact/);
    expect(judge({ full: clean, register: missingField }).registerProblems.join()).toMatch(/nonReachability is required/);
  });

  it('case #10 an affected installed version other than the reviewed one fails', () => {
    const result = judge({ full: picoAdvisory('high'), lock: lockfile({ 'node_modules/picomatch': { version: '4.0.6', dev: true } }) });
    expect(result.status).toBe('FAIL');
    expect(result.findings.map((finding: { reason: string }) => finding.reason).join()).toMatch(/picomatch 4\.0\.7 is not installed/);
  });

  it('case #11 a picomatch copy without a development flag, or only a development-optional one, fails as production-reachable', () => {
    const plain = judge({ full: picoAdvisory('high'), lock: lockfile({ 'node_modules/picomatch': { version: '4.0.7' } }) });
    const optional = judge({ full: picoAdvisory('high'), lock: lockfile({ 'node_modules/picomatch': { version: '4.0.7', devOptional: true } }) });
    for (const result of [plain, optional]) {
      expect(result.status).toBe('FAIL');
      expect(result.findings.map((finding: { reason: string }) => finding.reason).join()).toMatch(/node_modules\/picomatch is reachable from the production graph/);
    }
  });

  it('case #12 a failed, errored or non-JSON npm audit run is NOT-CLEARED', () => {
    const spawnFailure = classifyNpmAuditRun({ spawnError: 'spawn npm ENOENT' });
    expect(spawnFailure.state).toBe('not-cleared');
    expect(spawnFailure.reason).toMatch(/^execution:/);
    expect(classifyNpmAuditRun({ exitCode: 2, stdout: '{}' }).state).toBe('not-cleared');
    expect(classifyNpmAuditRun({ exitCode: 0, stdout: 'not json' }).state).toBe('not-cleared');
    expect(classifyNpmAuditRun({ exitCode: 1, stdout: JSON.stringify({ error: { code: 'ENOTFOUND' } }) }).state).toBe('not-cleared');
    const result = judgeNpmAuditReports({ production: classifyNpmAuditRun({ exitCode: 2, stdout: '' }), full: run(clean), register: testRegister, lockfile: lockfile(), now: NOW, authorizations: testAuthorizations });
    expect(result.status).toBe('NOT-CLEARED');
  });

  it('case #13 incomplete OSV evidence yields no OSV accepted set, so the cross-check is NOT-CLEARED', () => {
    // The OSV evidence path itself is covered by the admission and bulk-export probes; here the consequence of incomplete OSV evidence is asserted.
    const result = crossCheckAccepted([{ id: PICO_ID, package: 'picomatch' }], []);
    expect(result.status).toBe('NOT-CLEARED');
    expect(result.onlyNpm).toEqual([`${PICO_ID.toUpperCase()}|picomatch`]);
  });

  it('case #14 an OSV advisory identifier that is not in the register fails', () => {
    const decision = acceptFinding({ primaryId: 'GHSA-zzzz-zzzz-zzzz', ids: ['GHSA-zzzz-zzzz-zzzz'], package: 'picomatch', severity: 'high', now: NOW, register: testRegister, lock: scanLockfile(lockfile()), authorizations: testAuthorizations });
    expect(decision.blocking).toBe(true);
    expect(decision.reason).toMatch(/no reviewed record covers this advisory/);
  });

  it('case #15 npm and OSV accepted sets that differ are a scanner disagreement, never a PASS', () => {
    const disagree = crossCheckAccepted([{ id: PICO_ID, package: 'picomatch' }], [{ id: MINI_ID, package: 'minimatch' }]);
    expect(disagree.status).toBe('NOT-CLEARED');
    expect(disagree.reason).toMatch(/scanner disagreement/);
    expect(crossCheckAccepted([{ id: PICO_ID, package: 'picomatch' }], [{ id: PICO_ID.toLowerCase(), package: 'picomatch' }]).status).toBe('PASS');
  });

  it('case #16 the minimatch exception covers only 10.2.6 through typedoc, and fails through any other dependent', () => {
    const typedocOnly = scanLockfile({ lockfileVersion: 3, packages: { '': { name: 'synthetic-root' }, 'node_modules/minimatch': { version: '10.2.6', dev: true }, 'node_modules/typedoc': { version: '0.28.20', dev: true, dependencies: { minimatch: '^10.2.5' } } } });
    const withOther = scanLockfile({ lockfileVersion: 3, packages: { '': { name: 'synthetic-root' }, 'node_modules/minimatch': { version: '10.2.6', dev: true }, 'node_modules/typedoc': { version: '0.28.20', dev: true, dependencies: { minimatch: '^10.2.5' } }, 'node_modules/other-tool': { version: '1.0.0', dev: true, dependencies: { minimatch: '^10.2.6' } } } });
    const decide = (lock: unknown, version = '10.2.6') => acceptFinding({ primaryId: MINI_ID, ids: [MINI_ID], package: 'minimatch', version, severity: 'moderate', range: '>=7.0.0 <11.0.1', now: NOW, register: testRegister, lock: lock as never });
    expect(decide(typedocOnly)).toMatchObject({ blocking: false, exception: MINI_ID });
    expect(decide(typedocOnly, '10.2.7').reason).toMatch(/minimatch@10\.2\.7 is not a reviewed version/);
    expect(decide(withOther).reason).toMatch(/unexpected dependency path via other-tool/);
  });

  it('case #17 the minimatch exception stops applying on its review date', () => {
    const typedocOnly = scanLockfile({ lockfileVersion: 3, packages: { '': { name: 'synthetic-root' }, 'node_modules/minimatch': { version: '10.2.6', dev: true }, 'node_modules/typedoc': { version: '0.28.20', dev: true, dependencies: { minimatch: '^10.2.5' } } } });
    const decision = acceptFinding({ primaryId: MINI_ID, ids: [MINI_ID], package: 'minimatch', version: '10.2.6', severity: 'moderate', range: '>=7.0.0 <11.0.1', now: Date.parse(realMini.reviewBy), register: testRegister, lock: typedocOnly });
    expect(decision.blocking).toBe(true);
    expect(decision.reason).toMatch(/expired on 2026-12-18/);
  });

  it('case #18 an edited picomatch record no longer matches the code authorization digest and fails', () => {
    const tampered = { ...testRegister, risks: [{ ...synPico, residualRisk: 'Edited after review.' }, realMini] };
    const result = judge({ full: picoAdvisory('high'), register: tampered });
    expect(result.status).toBe('FAIL');
    expect(result.registerProblems.join()).toMatch(/digest mismatch/);
    expect(recordDigest(tampered.risks[0])).not.toBe(testAuthorizations[0].recordSha256);
  });

  it('case #19 a picomatch dependent outside the reviewed list invalidates the scope and fails', () => {
    const result = judge({ full: picoAdvisory('high'), lock: lockfile({ 'node_modules/rogue-tool': { version: '1.0.0', dev: true, dependencies: { picomatch: '^4.0.7' } } }) });
    expect(result.status).toBe('FAIL');
    expect(result.findings.map((finding: { reason: string }) => finding.reason).join()).toMatch(/unexpected dependency path via rogue-tool: scope invalidated/);
  });

  it('case #20 shipped artifacts that carry an accepted package fail, and a clean package passes', () => {
    const shipped = (entries: string[], manifest: Record<string, unknown> = {}) => ({ name: 'synthetic.tgz', entries, manifest: { name: 'synthetic', version: '1.0.0', ...manifest } });
    const bundled = checkShippedArtifacts({ tarballs: [shipped(['package/index.js', 'package/node_modules/picomatch/index.js'])], register: testRegister });
    const declaredBundle = checkShippedArtifacts({ tarballs: [shipped(['package/index.js'], { bundleDependencies: ['picomatch'] })], register: testRegister });
    const declaredDependency = checkShippedArtifacts({ tarballs: [shipped(['package/index.js'], { dependencies: { picomatch: '^4.0.7' } })], register: testRegister });
    const consumer = checkShippedArtifacts({ tarballs: [shipped(['package/index.js'])], consumerLock: { lockfileVersion: 3, packages: { '': { name: 'x' }, 'node_modules/picomatch': { version: '4.0.7' } } }, register: testRegister });
    expect(bundled.status).toBe('FAIL');
    expect(declaredBundle.status).toBe('FAIL');
    expect(declaredDependency.status).toBe('FAIL');
    expect(consumer.status).toBe('FAIL');
    expect(consumer.problems.join()).toMatch(/consumer lockfile contains picomatch/);
    const clean2 = checkShippedArtifacts({ tarballs: [shipped(['package/package.json', 'package/index.js'], { dependencies: { 'left-pad': '1.0.0' } })], consumerLock: { lockfileVersion: 3, packages: { '': { name: 'x' }, 'node_modules/left-pad': { version: '1.0.0' } } }, register: testRegister });
    expect(clean2.status).toBe('PASS');
    expect(checkShippedArtifacts({ tarballs: [], register: testRegister }).status).toBe('NOT-CLEARED');
  });

  it('case #21 the audit run exits non-zero for every failing or uncleared outcome, and the CLI rejects unknown flags with exit 2', async () => {
    const outcome = (body: Body) => ({ exitCode: body.metadata.vulnerabilities.total === 0 ? 0 : 1, stdout: JSON.stringify(body), stderr: '' });
    const passing = await runAuditPolicy({ root, now: NOW, runNpm: () => outcome(clean) });
    expect(passing.exitCode).toBe(0);
    expect(passing.text).toMatch(/audit-policy: PASS \(CLEAN\)/);
    const failing = await runAuditPolicy({ root, now: NOW, runNpm: (args: string[]) => (args.includes('--omit=dev') ? outcome(picoAdvisory('high')) : outcome(clean)) });
    expect(failing.exitCode).toBe(1);
    expect(failing.text).toMatch(/audit-policy: FAIL/);
    const uncleared = await runAuditPolicy({ root, now: NOW, runNpm: () => ({ spawnError: 'spawn npm ENOENT' }) });
    expect(uncleared.exitCode).toBe(2);
    expect(uncleared.text).toMatch(/NOT-CLEARED/);
    let runs = 0;
    const usage = await runAuditPolicy({ root, now: NOW, args: ['--now', '2026-01-01'], runNpm: () => { runs += 1; return { exitCode: 0, stdout: '{}' }; } });
    expect(usage.exitCode).toBe(2);
    expect(usage.text).toMatch(/unknown argument --now/);
    expect(runs).toBe(0);
    for (const flag of ['--now', '--skip', '--audit-json']) {
      const child = spawnSync(process.execPath, [cli, flag, 'x'], { encoding: 'utf8', windowsHide: true });
      expect(child.status, flag).toBe(2);
      expect(child.stdout, flag).toMatch(/unknown argument/);
    }
  });

  it('the committed register holds no HIGH record and validates with zero problems', () => {
    expect(realRegister.risks.filter((risk: { severity: string }) => risk.severity === 'high')).toEqual([]);
    expect(validateRegister(realRegister)).toEqual([]);
  });

  it('OWNER_HIGH_AUTHORIZATIONS is an empty, deep-frozen array', () => {
    expect(OWNER_HIGH_AUTHORIZATIONS).toEqual([]);
    expect(Object.isFrozen(OWNER_HIGH_AUTHORIZATIONS)).toBe(true);
  });

  it('a HIGH record for the retired advisory written into the register without a code authorization fails validateRegister', () => {
    const readded = { ...realRegister, risks: [...realRegister.risks, synPico] };
    expect(validateRegister(readded, { authorizations: OWNER_HIGH_AUTHORIZATIONS }).join()).toMatch(/requires an owner authorization in code/);
  });

  it('a synthetic npm report for the retired advisory against the real register fails, so a reinstated advisory blocks', () => {
    const result = judge({ full: picoAdvisory('high'), register: realRegister, authorizations: OWNER_HIGH_AUTHORIZATIONS });
    expect(result.status).toBe('FAIL');
    expect(result.findings.map((finding: { reason: string }) => finding.reason).join()).toMatch(/no reviewed record covers this advisory/);
  });

  it('the summary names every accepted risk with its status and never reports zero, fixed or patched while one remains', () => {
    const text = formatSummary(judge({ full: picoAdvisory('high') }), 'npm audit (full)');
    expect(text).toContain(RISK_STATUS);
    expect(text).toContain(PICO_ID);
    expect(text).not.toMatch(/\b(zero|no|0) vulnerabilities\b|\bpatched\b|\bfixed\b|\bclean\b/i);
  });
});

describe('advisory policy, fail-closed regressions', () => {
  const entry = (name: string, severity: string, via: unknown[], nodes?: string[], range = '<=4.0.7') => ({ name, severity, isDirect: false, via, effects: [], range, ...(nodes === undefined ? {} : { nodes }), fixAvailable: false });
  const pico = (extra: Record<string, unknown> = {}) => ({ source: 1, name: 'picomatch', title: 'synthetic advisory', url: `https://github.com/advisories/${PICO_ID}`, severity: 'high', range: '<=4.0.7', cvss: { score: 0, vectorString: synPico.cvssVector }, ...extra });
  const picoRoot = () => entry('picomatch', 'high', [pico()], ['node_modules/picomatch']);
  const minimatchRoot = () => entry('minimatch', 'moderate', [{ source: 1, name: 'minimatch', title: 'synthetic advisory', url: `https://github.com/advisories/${MINI_ID}`, severity: 'moderate', range: '>=7.0.0 <11.0.1', cvss: { score: 0, vectorString: null } }], ['node_modules/minimatch'], '>=7.0.0 <11.0.1');
  const minimatchLock = () => ({ lockfileVersion: 3, packages: { '': { name: 'synthetic-root' }, 'node_modules/minimatch': { version: '10.2.6', dev: true }, 'node_modules/typedoc': { version: '0.28.20', dev: true, dependencies: { minimatch: '^10.2.5' } } } });
  const reasons = (result: { findings: { reason: string }[] }) => result.findings.map((finding) => finding.reason).join(' | ');
  const judgeFull = (vulnerabilities: Record<string, Entry>, lock: unknown = lockfile()) => judge({ full: report(vulnerabilities), lock });

  it('review #S0 the honest picomatch report with its six reviewed dependents passes and counts six effects', () => {
    const vulnerabilities: Record<string, Entry> = { picomatch: picoRoot(), ...Object.fromEntries(PICO_DEPENDENTS.map((name) => [name, entry(name, 'high', ['picomatch'], [`node_modules/${name}`])])) };
    const result = judgeFull(vulnerabilities);
    expect(result).toMatchObject({ status: 'PASS', effects: PICO_DEPENDENTS.length });
    expect(result.accepted).toHaveLength(1);
  });

  it('review #S1 a critical effects-only entry fails even though its only via is the accepted package', () => {
    const result = judgeFull({ picomatch: picoRoot(), evil: entry('evil', 'critical', ['picomatch'], ['node_modules/evil']) });
    expect(result.status).toBe('FAIL');
    expect(reasons(result)).toMatch(/critical severity cannot be accepted through a dependency chain/);
  });

  it('review #S1b the same critical entry with its lock edge recorded still fails, because the edge is a dependent outside the reviewed scope', () => {
    const lock = lockfile({ 'node_modules/evil': { version: '1.0.0', dev: true, dependencies: { picomatch: '^4.0.7' } } });
    const result = judgeFull({ picomatch: picoRoot(), evil: entry('evil', 'critical', ['picomatch'], ['node_modules/evil']) }, lock);
    expect(result.status).toBe('FAIL');
    expect(reasons(result)).toMatch(/unexpected dependency path via evil: scope invalidated/);
  });

  it('review #S1c a high effects entry whose node has no lock edge to the accepted package fails', () => {
    const lock = lockfile({ 'node_modules/evil': { version: '1.0.0', dev: true } });
    const result = judgeFull({ picomatch: picoRoot(), evil: entry('evil', 'high', ['picomatch'], ['node_modules/evil']) }, lock);
    expect(result.status).toBe('FAIL');
    expect(reasons(result)).toMatch(/node_modules\/evil has no lock edge to picomatch/);
  });

  it('review #S1d a high effects entry above the moderate advisory it depends on fails', () => {
    const result = judgeFull({ minimatch: minimatchRoot(), typedoc: entry('typedoc', 'high', ['minimatch'], ['node_modules/typedoc']) }, minimatchLock());
    expect(result.status).toBe('FAIL');
    expect(reasons(result)).toMatch(/severity high is above the accepted advisory it depends on/);
  });

  it('review #S1e a moderate effects entry on the same moderate advisory passes and counts one effect', () => {
    const result = judgeFull({ minimatch: minimatchRoot(), typedoc: entry('typedoc', 'moderate', ['minimatch'], ['node_modules/typedoc']) }, minimatchLock());
    expect(result).toMatchObject({ status: 'PASS', effects: 1 });
  });

  it('review #S2 a critical cycle with no advisory root fails beside the accepted picomatch advisory', () => {
    const result = judgeFull({ picomatch: picoRoot(), 'cyc-a': entry('cyc-a', 'critical', ['cyc-b'], ['node_modules/cyc-a']), 'cyc-b': entry('cyc-b', 'critical', ['cyc-a'], ['node_modules/cyc-b']) });
    expect(result.status).toBe('FAIL');
    expect(reasons(result)).toMatch(/does not end in an accepted advisory/);
  });

  it('review #S3a an advisory without a range fails rather than skipping the range check', () => {
    const noRange = { name: 'picomatch', severity: 'high', isDirect: false, via: [{ ...pico(), range: undefined }], effects: [], fixAvailable: false, nodes: ['node_modules/picomatch'] };
    const result = judgeFull({ picomatch: noRange }, lockfile({ 'node_modules/vite/node_modules/picomatch': { version: '2.3.1', dev: true } }));
    expect(result.status).toBe('FAIL');
    expect(reasons(result)).toMatch(/advisory range missing/);
  });

  it('review #S3b an advisory without installed nodes fails rather than skipping the node check', () => {
    const result = judgeFull({ picomatch: entry('picomatch', 'high', [pico()]) });
    expect(result.status).toBe('FAIL');
    expect(reasons(result)).toMatch(/no installed node reported for this advisory/);
  });

  it('reconciles package-level npm nodes with each advisory range and retains the blocking finding', () => {
    const otherNode = 'node_modules/@microsoft/api-extractor/node_modules/minimatch';
    const lock = minimatchLock();
    const aggregatedLock = {
      ...lock,
      packages: {
        ...lock.packages,
        [otherNode]: { version: '11.0.4', dev: true },
        'node_modules/@microsoft/api-extractor': { version: '7.59.3', dev: true, dependencies: { minimatch: '11.0.4' } },
      },
    };
    const typedocAdvisory = minimatchRoot().via[0];
    const extractorAdvisory = {
      ...typedocAdvisory,
      source: 2,
      url: 'https://github.com/advisories/GHSA-wwww-xxxx-yyyy',
      range: '>=11.0.0 <=11.0.6',
      severity: 'high',
    };
    const result = judgeFull({
      minimatch: entry('minimatch', 'high', [typedocAdvisory, extractorAdvisory], ['node_modules/minimatch', otherNode]),
    }, aggregatedLock);

    expect(result.status).toBe('FAIL');
    expect(result.findings).toEqual([
      expect.objectContaining({ id: MINI_ID, accepted: true, versions: ['10.2.6'] }),
      expect.objectContaining({ id: 'GHSA-WWWW-XXXX-YYYY', accepted: false, reason: 'no reviewed record covers this advisory' }),
    ]);
  });

  it('blocks when npm omits an installed node in range or reports an unexplained node', () => {
    const otherNode = 'node_modules/other/node_modules/minimatch';
    const lock = minimatchLock();
    const withOtherVersion = (version: string) => ({
      ...lock,
      packages: { ...lock.packages, [otherNode]: { version, dev: true } },
    });
    const missing = judgeFull({ minimatch: minimatchRoot() }, withOtherVersion('10.2.5'));
    expect(missing.status).toBe('FAIL');
    expect(reasons(missing)).toContain(`affected node ${otherNode} is missing from npm audit`);

    const unexplained = judgeFull({
      minimatch: { ...minimatchRoot(), nodes: ['node_modules/minimatch', otherNode] },
    }, withOtherVersion('11.0.10'));
    expect(unexplained.status).toBe('FAIL');
    expect(reasons(unexplained)).toContain(`reported node ${otherNode} has no matching advisory`);
  });

  it('an alias never selects the reviewed record: only the advisory primary identifier does', () => {
    const base = { package: 'picomatch', version: '4.0.7', severity: 'high', cvssVector: synPico.cvssVector, range: '<=4.0.7', now: NOW, register: testRegister, lock: scanLockfile(lockfile()), authorizations: testAuthorizations } as never;
    expect(acceptFinding({ ...base, primaryId: PICO_ID, ids: [PICO_ID] })).toMatchObject({ blocking: false });
    const aliasOnly = acceptFinding({ ...base, primaryId: 'GHSA-zzzz-zzzz-zzzz', ids: [PICO_ID] });
    expect(aliasOnly.blocking).toBe(true);
    expect(aliasOnly.reason).toMatch(/no reviewed record covers this advisory/);
    expect(acceptFinding({ ...base, primaryId: undefined, ids: [PICO_ID] }).blocking).toBe(true);
    expect(acceptFinding({ ...base, primaryId: '  ', ids: [PICO_ID] }).reason).toMatch(/identifier is missing/);
  });

  it('a HIGH acceptance without the advisory CVSS vector fails, whether the vector is absent or null', () => {
    const base = { primaryId: PICO_ID, ids: [PICO_ID], package: 'picomatch', version: '4.0.7', severity: 'high', range: '<=4.0.7', now: NOW, register: testRegister, lock: scanLockfile(lockfile()), authorizations: testAuthorizations } as never;
    for (const cvssVector of [undefined, null]) {
      const decision = acceptFinding({ ...base, cvssVector });
      expect(decision.blocking).toBe(true);
      expect(decision.reason).toMatch(/CVSS vector is missing/);
    }
  });

  it('an advisory with no installed-version evidence, neither a version nor nodes, fails', () => {
    const decision = acceptFinding({ primaryId: MINI_ID, ids: [MINI_ID], package: 'minimatch', severity: 'moderate', range: '>=7.0.0 <11.0.1', now: NOW, register: testRegister, lock: scanLockfile(minimatchLock()) } as never);
    expect(decision.blocking).toBe(true);
    expect(decision.reason).toMatch(/no installed-version evidence/);
  });

  it('judgeFullAuditReport judges a parsed report with the same rules, and is NOT-CLEARED without a lockfile index', () => {
    const honest = judgeFullAuditReport({ report: picoAdvisory('high'), register: testRegister, lock: scanLockfile(lockfile()), now: NOW, authorizations: testAuthorizations });
    expect(honest).toMatchObject({ status: 'PASS', effects: 0 });
    expect(honest.accepted).toHaveLength(1);
    expect(judgeFullAuditReport({ report: picoAdvisory('high'), register: testRegister, lock: null, now: NOW, authorizations: testAuthorizations }).status).toBe('NOT-CLEARED');
    expect(judgeFullAuditReport({ report: picoAdvisory('high'), register: { ...testRegister, schema: 9 }, lock: scanLockfile(lockfile()), now: NOW, authorizations: testAuthorizations }).status).toBe('FAIL');
  });
});
