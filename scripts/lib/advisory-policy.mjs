// Scoped advisory policy. Pure functions over parsed `npm audit --json` reports, a parsed package-lock.json and a parsed accepted-risks register.
//
// Verdicts, worst first: FAIL, then NOT-CLEARED, then PASS. Unknown, malformed or incomplete input is NOT-CLEARED or FAIL, never PASS.
// An accepted risk is development-scoped, names exact installed versions and exact dependents, expires at its reviewBy date, and never reaches the production graph,
// which admits no known vulnerability at any severity. A HIGH acceptance also needs an owner authorization in code (OWNER_HIGH_AUTHORIZATIONS): an edit to the
// register alone can never grant it, and the record text must match the digest the owner authorized.
import { createHash } from 'node:crypto';
import { Range, valid } from 'semver';

export const LABEL = Object.freeze({ CLEAN: 'CLEAN', KNOWN_RISK_ACCEPTED: 'KNOWN_RISK_ACCEPTED', FAIL: 'FAIL', NOT_CLEARED: 'NOT-CLEARED' });
export const RISK_STATUS = 'KNOWN VULNERABILITY — RISK ACCEPTED';
export const REGISTER_SCHEMA = 1;

const ACCEPTABLE_SEVERITIES = new Set(['low', 'moderate', 'high']);
const REPORTED_SEVERITIES = new Set(['info', 'low', 'moderate', 'high', 'critical']);
const RECORD_FIELDS = ['id', 'cve', 'package', 'versions', 'vulnerableRange', 'severity', 'cvssVector', 'scope', 'status', 'dependents', 'dependencyPaths', 'nonReachability', 'residualRisk', 'compensatingControls', 'remediationPlan', 'ownerApproval', 'reviewed', 'reviewBy', 'upstream'];
const AUTHORIZED_FIELDS = ['id', 'cve', 'package', 'vulnerableRange', 'severity', 'cvssVector', 'scope', 'reviewBy'];
const NODE_MODULES = 'node_modules/';
const GHSA = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i;
const GHSA_FROM_URL = /\/(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/i;
const CVE = /^CVE-\d{4}-\d{4,}$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CVSS_VECTOR = /^CVSS:3\.[01]\/AV:[NALP]\/.+$/;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const isTextList = (value) => Array.isArray(value) && value.length > 0 && value.every(isText);

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** JSON text with object keys sorted at every depth: the byte string a record digest is computed over. */
export function canonicalJson(value) {
  const sort = (node) => {
    if (Array.isArray(node)) return node.map(sort);
    if (node !== null && typeof node === 'object') return Object.fromEntries(Object.keys(node).sort().map((key) => [key, sort(node[key])]));
    return node;
  };
  return JSON.stringify(sort(value));
}

export function recordDigest(record) {
  return createHash('sha256').update(canonicalJson(record)).digest('hex');
}

/**
 * The owner authorizations for HIGH acceptances, held in code. Changing an entry here is an owner-authorized security amendment.
 * The mechanism stays; the single authorization granted on 2026-11-18 for GHSA-fc5q-39xc-vjpf was retired the same day because GitHub withdrew the advisory.
 * Any future HIGH acceptance needs a new owner authorization entry here, bound to the record SHA-256 (`recordSha256`: the digest of the register record
 * exactly as written in security/accepted-risks.json).
 */
export const OWNER_HIGH_AUTHORIZATIONS = deepFreeze([]);

function sameSet(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

function recordProblems(record, label, authorizations) {
  if (!isObject(record)) return [`${label}: not an object`];
  const problems = [];
  for (const field of RECORD_FIELDS) if (!Object.hasOwn(record, field) || record[field] === undefined) problems.push(`${label}: ${field} is required`);
  if (!isText(record.id) || !GHSA.test(record.id)) problems.push(`${label}: id must be a GHSA identifier`);
  // cve and cvssVector may be null only below HIGH: the record then states that the source did not publish the value.
  if (record.cve !== null && (typeof record.cve !== 'string' || !CVE.test(record.cve))) problems.push(`${label}: cve must be a CVE identifier or null`);
  if (record.cve === null && record.severity === 'high') problems.push(`${label}: a HIGH record needs a CVE identifier`);
  if (!isText(record.package) || !PACKAGE_NAME.test(record.package)) problems.push(`${label}: package must be an exact npm package name`);
  if (!Array.isArray(record.versions) || record.versions.length === 0 || !record.versions.every((version) => typeof version === 'string' && EXACT_VERSION.test(version))) problems.push(`${label}: versions must be exact installed versions (no ranges or wildcards)`);
  if (!isText(record.vulnerableRange) || record.vulnerableRange.trim() === '*' || !/\d/.test(record.vulnerableRange)) problems.push(`${label}: vulnerableRange must be the advisory range, not a wildcard`);
  if (!ACCEPTABLE_SEVERITIES.has(record.severity)) problems.push(`${label}: severity ${String(record.severity)} cannot be accepted (only low, moderate or high)`);
  if (record.cvssVector !== null && (typeof record.cvssVector !== 'string' || !CVSS_VECTOR.test(record.cvssVector))) problems.push(`${label}: cvssVector must be a CVSS 3.x vector or null`);
  if (record.cvssVector === null && record.severity === 'high') problems.push(`${label}: a HIGH record needs a CVSS vector`);
  if (record.scope !== 'development') problems.push(`${label}: scope must be "development"; a shipped graph admits no acceptance`);
  if (record.status !== RISK_STATUS) problems.push(`${label}: status must be exactly "${RISK_STATUS}"`);
  if (!Array.isArray(record.dependents) || record.dependents.length === 0 || !record.dependents.every((name) => isText(name) && PACKAGE_NAME.test(name))) problems.push(`${label}: dependents must be exact package names`);
  for (const field of ['dependencyPaths', 'compensatingControls']) if (!isTextList(record[field])) problems.push(`${label}: ${field} must be a non-empty list of text`);
  for (const field of ['nonReachability', 'residualRisk', 'remediationPlan', 'ownerApproval']) if (!isText(record[field])) problems.push(`${label}: ${field} is required`);
  if (!isTextList(record.upstream) || !record.upstream.every((url) => url.startsWith('https://'))) problems.push(`${label}: upstream must be a non-empty list of https links`);
  for (const field of ['reviewed', 'reviewBy']) if (typeof record[field] !== 'string' || !DATE.test(record[field]) || Number.isNaN(Date.parse(record[field]))) problems.push(`${label}: ${field} must be a YYYY-MM-DD date`);
  if (DATE.test(String(record.reviewed)) && DATE.test(String(record.reviewBy)) && Date.parse(record.reviewBy) <= Date.parse(record.reviewed)) problems.push(`${label}: reviewBy must be after reviewed`);
  if (record.severity === 'high') {
    const authorized = authorizations.find((entry) => entry.id === record.id && entry.package === record.package);
    if (authorized === undefined) problems.push(`${label}: HIGH acceptance requires an owner authorization in code; the register alone cannot grant it`);
    else {
      for (const field of AUTHORIZED_FIELDS) if (record[field] !== authorized[field]) problems.push(`${label}: ${field} differs from the owner authorization`);
      if (!sameSet(record.versions, authorized.versions)) problems.push(`${label}: versions differ from the owner authorization`);
      if (!sameSet(record.dependents, authorized.dependents)) problems.push(`${label}: dependents differ from the owner authorization`);
      if (recordDigest(record) !== authorized.recordSha256) problems.push(`${label}: record text differs from the owner-authorized text (digest mismatch)`);
    }
  }
  return problems;
}

/** Structural and authorization problems of the register. An empty list is the only well-formed result. */
export function validateRegister(register, { authorizations = OWNER_HIGH_AUTHORIZATIONS } = {}) {
  if (!isObject(register)) return ['accepted-risks register must be an object'];
  const problems = [];
  if (register.schema !== REGISTER_SCHEMA) problems.push(`schema must be ${REGISTER_SCHEMA}`);
  if (!isText(register.policy)) problems.push('policy statement is required');
  if (!Array.isArray(register.risks)) return [...problems, 'risks must be an array'];
  const seen = new Set();
  register.risks.forEach((record, index) => {
    const label = isObject(record) && isText(record.id) ? record.id : `risk #${index}`;
    problems.push(...recordProblems(record, label, authorizations));
    if (isObject(record)) {
      const key = `${String(record.id).toUpperCase()}|${record.package}`;
      if (seen.has(key)) problems.push(`${label}: duplicate record for ${record.package}`);
      seen.add(key);
    }
  });
  return problems;
}

/** Name of the package a lockfile key installs ("node_modules/a/node_modules/@s/b" is "@s/b"). */
export function packageNameOf(key) {
  const at = key.lastIndexOf(NODE_MODULES);
  return at === -1 ? key : key.slice(at + NODE_MODULES.length);
}

/** Node resolution from a lockfile key: the nearest nested copy of `depName`, then the hoisted one. */
function resolveFrom(packages, fromKey, depName) {
  let base = fromKey;
  for (;;) {
    const candidate = base === '' ? `${NODE_MODULES}${depName}` : `${base}/${NODE_MODULES}${depName}`;
    if (Object.hasOwn(packages, candidate)) return candidate;
    if (base === '') return undefined;
    const cut = base.lastIndexOf(`/${NODE_MODULES}`);
    base = cut === -1 ? '' : base.slice(0, cut);
  }
}

/** Index of a package-lock.json v2/v3: installed nodes by name, and resolved dependency edges by target key. Null when the lockfile is malformed. */
export function scanLockfile(lockfile) {
  if (!isObject(lockfile) || !isObject(lockfile.packages)) return null;
  const packages = lockfile.packages;
  const byName = new Map();
  for (const [key, entry] of Object.entries(packages)) {
    if (key === '' || !isObject(entry)) continue;
    const name = key.includes(NODE_MODULES) ? packageNameOf(key) : (typeof entry.name === 'string' ? entry.name : key);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push({ key, name, version: entry.version, dev: entry.dev === true, devOptional: entry.devOptional === true, optional: entry.optional === true, peer: entry.peer === true, link: entry.link === true });
  }
  const edges = new Map();
  for (const [fromKey, entry] of Object.entries(packages)) {
    if (!isObject(entry)) continue;
    const from = fromKey === '' ? (typeof entry.name === 'string' ? entry.name : '<root>') : (fromKey.includes(NODE_MODULES) ? packageNameOf(fromKey) : (typeof entry.name === 'string' ? entry.name : fromKey));
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const depName of Object.keys(isObject(entry[field]) ? entry[field] : {})) {
        const target = resolveFrom(packages, fromKey, depName);
        if (target === undefined) continue;
        if (!edges.has(target)) edges.set(target, []);
        edges.get(target).push({ from, fromKey });
      }
    }
  }
  return { packages, byName, edges };
}

/**
 * Whether the installed copies of the record's package are development-only and reached only through the reviewed dependents.
 * Copies at other versions are not part of this acceptance; an advisory on them is judged where the audit reports it.
 */
export function judgeScope(record, lock) {
  if (lock === null || lock === undefined) return { ok: false, reasons: ['package-lock.json is unavailable or malformed'] };
  const installed = (lock.byName.get(record.package) ?? []).filter((node) => record.versions.includes(node.version));
  if (installed.length === 0) return { ok: false, reasons: [`${record.package} ${record.versions.join(', ')} is not installed`] };
  const reasons = [];
  for (const node of installed) {
    if (node.dev !== true || node.devOptional) reasons.push(`${node.key} is reachable from the production graph`);
    const dependents = [...new Set((lock.edges.get(node.key) ?? []).map((edge) => edge.from))];
    for (const from of dependents) if (!record.dependents.includes(from)) reasons.push(`unexpected dependency path via ${from}: scope invalidated`);
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * Decision for one advisory finding. `primaryId`: the advisory's own identifier (npm: the GHSA in the advisory link; OSV: the record id). It alone selects the
 * reviewed record; `ids` (the aliases) serve only the CVE consistency check. `severity`: the advisory severity as reported. Installed-version evidence is required:
 * `version` or `nodes`. A HIGH record also needs the CVSS vector. `range` is compared when given.
 * Returns { blocking, exception?, record?, reason }. Blocking is the default for anything not explicitly accepted.
 */
export function acceptFinding({ primaryId, ids = [], package: packageName, version, severity, cvssVector, range, nodes, now, register, lock, authorizations = OWNER_HIGH_AUTHORIZATIONS }) {
  if (!Number.isFinite(now)) throw new TypeError('acceptFinding needs the evaluation time in milliseconds');
  const block = (reason) => ({ blocking: true, reason });
  if (!isText(primaryId)) return block('the advisory identifier is missing, so no reviewed record can be matched');
  const level = typeof severity === 'string' ? severity.toLowerCase() : 'unknown';
  if (!ACCEPTABLE_SEVERITIES.has(level)) return block(`${level} severity cannot be accepted and blocks`);
  const primary = primaryId.trim().toUpperCase();
  const risks = Array.isArray(register?.risks) ? register.risks.filter((entry) => isObject(entry) && typeof entry.id === 'string' && entry.id.toUpperCase() === primary) : [];
  const record = risks.find((entry) => entry.package === packageName);
  if (record === undefined) return block(risks.length > 0 ? `the reviewed record covers another package, not ${packageName}` : 'no reviewed record covers this advisory');
  if (record.severity !== level) return block(`severity changed from ${record.severity} to ${level}`);
  if (level === 'high') {
    const authorized = authorizations.find((entry) => entry.id === record.id && entry.package === record.package);
    if (authorized === undefined || recordDigest(record) !== authorized.recordSha256) return block('HIGH acceptance needs an owner authorization in code that matches the record text');
    if (typeof cvssVector !== 'string' || cvssVector !== record.cvssVector) return block('the CVSS vector is missing or differs from the reviewed one');
  }
  if (version === undefined && nodes === undefined) return block('no installed-version evidence: neither a version nor installed nodes are reported');
  if (version !== undefined && !record.versions.includes(version)) return block(`${packageName}@${version} is not a reviewed version`);
  if (range !== undefined && range !== record.vulnerableRange) return block(`advisory range ${range} differs from the reviewed range ${record.vulnerableRange}`);
  const cveAliases = [...new Set(ids.map((id) => String(id).toUpperCase()))].filter((id) => id.startsWith('CVE-'));
  if (record.cve !== null && cveAliases.length > 0 && !cveAliases.includes(record.cve)) return block(`the advisory aliases do not include ${record.cve}`);
  if (now >= Date.parse(record.reviewBy)) return block(`reviewed acceptance expired on ${record.reviewBy}`);
  const scope = judgeScope(record, lock);
  if (!scope.ok) return block(scope.reasons.join('; '));
  if (nodes !== undefined) {
    if (!Array.isArray(nodes) || nodes.length === 0) return block('no installed node is reported for this advisory');
    for (const key of nodes) {
      const node = typeof key === 'string' && Object.hasOwn(lock.packages, key) ? lock.packages[key] : undefined;
      if (!isObject(node) || packageNameOf(key) !== record.package || !record.versions.includes(node.version) || node.dev !== true || node.devOptional === true) return block(`reported node ${String(key)} is outside the reviewed acceptance`);
    }
  }
  return { blocking: false, exception: record.id, record, reason: `${RISK_STATUS} until ${record.reviewBy}` };
}

/** Validates a parsed npm audit v2 report, without the exit status. Only a complete, self-consistent report is clean or vulnerable; everything else is not-cleared. */
function validateNpmReport(report) {
  const notCleared = (reason) => ({ state: 'not-cleared', reason });
  if (!isObject(report)) return notCleared('npm audit output is not an object');
  if (isObject(report.error)) return notCleared(`npm audit reported an error${typeof report.error.code === 'string' ? ` (${report.error.code})` : ''}`);
  const counts = report.metadata?.vulnerabilities;
  const levels = ['info', 'low', 'moderate', 'high', 'critical'];
  if (!isObject(counts) || ![...levels, 'total'].every((level) => Number.isInteger(counts[level]) && counts[level] >= 0)) return notCleared('the report has no vulnerability counts');
  const total = levels.reduce((sum, level) => sum + counts[level], 0);
  if (counts.total !== total) return notCleared('the vulnerability total disagrees with its severity counts');
  const entries = isObject(report.vulnerabilities) ? report.vulnerabilities : {};
  if (Object.keys(entries).length !== counts.total) return notCleared('the vulnerability counts disagree with the listed entries');
  for (const [name, entry] of Object.entries(entries)) if (!isObject(entry) || !REPORTED_SEVERITIES.has(entry.severity)) return notCleared(`${name}: severity is missing or not recognised`);
  return { state: counts.total === 0 ? 'clean' : 'vulnerable', report, total: counts.total };
}

/** Classifies one `npm audit --json` run. Only a complete, self-consistent report is clean or vulnerable; everything else is not-cleared. */
export function classifyNpmAuditRun({ exitCode, stdout, spawnError }) {
  const notCleared = (reason) => ({ state: 'not-cleared', reason });
  if (spawnError !== undefined && spawnError !== null) return notCleared(`execution: ${spawnError}`);
  if (exitCode !== 0 && exitCode !== 1) return notCleared(`execution: npm audit exited with ${String(exitCode)}`);
  let report;
  try { report = JSON.parse(stdout); } catch { return notCleared('execution: npm audit output is not JSON'); }
  const checked = validateNpmReport(report);
  if (checked.state === 'not-cleared') return checked;
  if (exitCode === 0 && checked.total > 0) return notCleared('exit status 0 disagrees with the reported vulnerabilities');
  if (exitCode === 1 && checked.total === 0) return notCleared('exit status 1 without reported vulnerabilities');
  return { state: checked.state, report: checked.report };
}

const objectVias = (entry) => (Array.isArray(entry.via) ? entry.via.filter(isObject) : []);
const stringVias = (entry) => (Array.isArray(entry.via) ? entry.via.filter((via) => typeof via === 'string') : []);

function judgeProductionRun(run) {
  if (run.state === 'not-cleared') return { label: LABEL.NOT_CLEARED, status: 'NOT-CLEARED', reason: `production audit: ${run.reason}`, findings: [] };
  if (run.state === 'clean') return { label: LABEL.CLEAN, status: 'PASS', reason: 'no advisory in the production graph', findings: [] };
  const findings = Object.entries(run.report.vulnerabilities).map(([name, entry]) => ({ package: name, severity: entry.severity, scope: 'production', accepted: false, status: 'blocking', reason: 'a shipped runtime graph admits no known vulnerability at any severity' }));
  return { label: LABEL.FAIL, status: 'FAIL', reason: `the production graph reports ${findings.length} vulnerable package(s); no acceptance applies there`, findings };
}

const SEVERITY_RANK = new Map([['info', 0], ['low', 1], ['moderate', 2], ['high', 3], ['critical', 4]]);
const rankOf = (severity) => SEVERITY_RANK.get(severity) ?? -1;

/**
 * Walks one entry's via chain through its string vias (dependency names). Returns { ok, rooted, maxSeverity }:
 * a node with advisory objects is a root only when all of them are accepted; a cycle back onto the path adds no root;
 * `ok` needs every string child ok; `rooted` is set when an accepted root is reached; `maxSeverity` is the highest accepted root reached.
 */
function walkChain(entries, ownAccepted, start) {
  const onPath = new Set();
  const fail = { ok: false, rooted: false, maxSeverity: -1 };
  const visit = (node) => {
    if (onPath.has(node)) return { ok: true, rooted: false, maxSeverity: -1 };
    const entry = Object.hasOwn(entries, node) ? entries[node] : undefined;
    if (!isObject(entry)) return fail;
    const objects = objectVias(entry);
    const strings = stringVias(entry);
    if (objects.length === 0 && strings.length === 0) return fail;
    if (objects.length > 0 && ownAccepted.get(node) !== true) return fail;
    onPath.add(node);
    let rooted = objects.length > 0;
    let maxSeverity = objects.reduce((highest, via) => Math.max(highest, rankOf(via.severity)), -1);
    let ok = true;
    for (const child of strings) {
      const sub = visit(child);
      if (!sub.ok) { ok = false; break; }
      rooted = rooted || sub.rooted;
      maxSeverity = Math.max(maxSeverity, sub.maxSeverity);
    }
    onPath.delete(node);
    return { ok, rooted: ok && rooted, maxSeverity };
  };
  return visit(start);
}

/**
 * Why a dependency-chain entry (effects-only or mixed) is not accepted, or null when it is. Requires a complete, positive chain: the walk is ok and rooted in an
 * accepted advisory; the entry's severity is acceptable and not above the advisory it depends on; each reported node is an installed development copy of the
 * entry's package; and each string via resolves, from each reported node, to the installed copy of that dependency with a lock edge recorded from that node.
 */
function chainProblem(name, entry, walk, lock, entries) {
  const isMixed = objectVias(entry).length > 0;
  if (!walk.ok) return isMixed ? 'depends on an advisory that is not accepted' : 'reports a dependency chain that does not end in an accepted advisory';
  if (!walk.rooted) return 'reports a dependency chain that does not end in an accepted advisory';
  if (!ACCEPTABLE_SEVERITIES.has(entry.severity)) return `${String(entry.severity)} severity cannot be accepted through a dependency chain`;
  if (rankOf(entry.severity) > walk.maxSeverity) return `severity ${entry.severity} is above the accepted advisory it depends on`;
  if (!isTextList(entry.nodes)) return 'no installed node is reported for this dependency chain';
  for (const key of entry.nodes) {
    const node = Object.hasOwn(lock.packages, key) ? lock.packages[key] : undefined;
    if (!isObject(node) || packageNameOf(key) !== name || node.dev !== true || node.devOptional === true) return `reported node ${key} is outside the reviewed development graph`;
  }
  for (const child of stringVias(entry)) {
    for (const key of entry.nodes) {
      const target = resolveFrom(lock.packages, key, child);
      if (target === undefined || packageNameOf(target) !== child) return `${key} does not resolve ${child} to an installed copy`;
      if (!(lock.edges.get(target) ?? []).some((edge) => edge.fromKey === key)) return `${key} has no lock edge to ${child}`;
      if (!Array.isArray(entries[child]?.nodes) || !entries[child].nodes.includes(target)) return `${key} resolves ${child} to a node absent from its audit entry`;
    }
  }
  return null;
}

// npm lists the union of vulnerable nodes on each package entry. The range on
// each advisory identifies which of those nodes the acceptance must cover.
function advisoryNodes(name, reported, range, lock) {
  if (typeof range !== 'string' || range.trim() === '') return { problem: 'advisory range missing' };
  if (!isTextList(reported)) return { problem: 'no installed node reported for this advisory' };
  let affectedRange;
  try { affectedRange = new Range(range); } catch { return { problem: 'advisory range is invalid' }; }
  const installed = lock.byName.get(name) ?? [];
  const installedKeys = new Set(installed.map((node) => node.key));
  const unexpected = reported.find((key) => !installedKeys.has(key));
  if (unexpected !== undefined) return { problem: `reported node ${unexpected} is outside the installed package` };
  if (installed.some((node) => !valid(node.version))) return { problem: 'an installed node has an invalid version' };
  const affected = installed.filter((node) => affectedRange.test(node.version)).map((node) => node.key);
  if (affected.length === 0) return { problem: 'no installed node matches the advisory range' };
  const missing = affected.find((key) => !reported.includes(key));
  if (missing !== undefined) return { problem: `affected node ${missing} is missing from npm audit` };
  return { affected };
}

function judgeFullRun({ run, register, lock, now, authorizations }) {
  const none = { findings: [], accepted: [], effects: 0 };
  if (run.state === 'not-cleared') return { ...none, label: LABEL.NOT_CLEARED, status: 'NOT-CLEARED', reason: `full audit: ${run.reason}` };
  if (run.state === 'clean') return { ...none, label: LABEL.CLEAN, status: 'PASS', reason: 'no advisory in the full graph' };
  if (lock === null) return { ...none, label: LABEL.NOT_CLEARED, status: 'NOT-CLEARED', reason: 'package-lock.json is unavailable or malformed' };
  const entries = run.report.vulnerabilities;
  const findings = [];
  const accepted = [];
  const ownAccepted = new Map();
  for (const [name, entry] of Object.entries(entries)) {
    if (!isObject(entry)) { findings.push({ package: name, scope: 'development', accepted: false, status: 'blocking', reason: 'the report entry is malformed' }); continue; }
    const objects = objectVias(entry);
    if (objects.length === 0) continue;
    let allAccepted = true;
    const matchedNodes = new Set();
    for (const via of objects) {
      const match = typeof via.url === 'string' ? GHSA_FROM_URL.exec(via.url) : null;
      const packageName = typeof via.name === 'string' ? via.name : name;
      if (match === null) {
        allAccepted = false;
        findings.push({ id: undefined, package: packageName, severity: via.severity, scope: 'development', accepted: false, status: 'not-cleared', reason: 'the advisory identifier cannot be read from its link' });
        continue;
      }
      const id = match[1].toUpperCase();
      const cvssVector = isObject(via.cvss) && typeof via.cvss.vectorString === 'string' ? via.cvss.vectorString : null;
      const { affected, problem } = packageName === name ? advisoryNodes(packageName, entry.nodes, via.range, lock) : { problem: `advisory package ${packageName} differs from npm entry ${name}` };
      const decision = problem === undefined
        ? acceptFinding({ primaryId: id, ids: [id], package: packageName, severity: via.severity, cvssVector, range: via.range, nodes: affected, now, register, lock, authorizations })
        : { blocking: true, reason: problem };
      for (const key of affected ?? []) matchedNodes.add(key);
      if (decision.blocking) {
        allAccepted = false;
        findings.push({ id, package: packageName, severity: via.severity, scope: 'development', accepted: false, status: 'blocking', reason: decision.reason });
      } else {
        const item = { id: decision.record.id, cve: decision.record.cve, package: packageName, versions: decision.record.versions, severity: decision.record.severity, scope: 'development', accepted: true, status: 'accepted', reason: decision.reason, reviewBy: decision.record.reviewBy };
        findings.push(item);
        accepted.push({ id: item.id, cve: item.cve, package: item.package, versions: item.versions, severity: item.severity, reviewBy: item.reviewBy });
      }
    }
    if (allAccepted && stringVias(entry).length === 0) {
      const unexplained = entry.nodes.find((key) => !matchedNodes.has(key));
      if (unexplained !== undefined) {
        allAccepted = false;
        findings.push({ package: name, severity: entry.severity, scope: 'development', accepted: false, status: 'blocking', reason: `reported node ${unexplained} has no matching advisory` });
      }
    }
    ownAccepted.set(name, allAccepted);
  }
  // A dependency-chain entry (effects-only, or mixed with its own advisories) is accepted only on a complete positive chain; see chainProblem.
  // Entries with advisory objects alone were judged above. Effects counts the effects-only entries accepted this way.
  let effects = 0;
  for (const [name, entry] of Object.entries(entries)) {
    const objects = objectVias(entry);
    const strings = stringVias(entry);
    if (objects.length > 0 && strings.length === 0) continue;
    const problem = chainProblem(name, entry, walkChain(entries, ownAccepted, name), lock, entries);
    if (problem !== null) {
      findings.push({ package: name, severity: entry.severity, scope: 'development', accepted: false, status: 'blocking', reason: problem });
      continue;
    }
    if (objects.length === 0) effects += 1;
  }
  const base = { findings, accepted, effects };
  if (findings.some((finding) => finding.status === 'blocking')) return { ...base, label: LABEL.FAIL, status: 'FAIL', reason: `${findings.filter((finding) => finding.status === 'blocking').length} blocking finding(s)` };
  if (findings.some((finding) => finding.status === 'not-cleared')) return { ...base, label: LABEL.NOT_CLEARED, status: 'NOT-CLEARED', reason: 'an advisory cannot be identified from the report' };
  if (accepted.length === 0) return { ...base, label: LABEL.NOT_CLEARED, status: 'NOT-CLEARED', reason: 'the report lists vulnerable packages without advisory detail' };
  return { ...base, label: LABEL.KNOWN_RISK_ACCEPTED, status: 'PASS', reason: `${accepted.length} accepted risk(s) remain in the development graph; no other advisory is reported` };
}

/**
 * Judges the production (`--omit=dev`) and full `npm audit` runs together. Inputs are classifyNpmAuditRun results.
 * FAIL outranks NOT-CLEARED, which outranks PASS. An invalid register or an unavailable lockfile is never a PASS.
 */
export function judgeNpmAuditReports({ production, full, register, lockfile, now, authorizations = OWNER_HIGH_AUTHORIZATIONS }) {
  const registerProblems = validateRegister(register, { authorizations });
  const lock = scanLockfile(lockfile);
  const productionJudgment = judgeProductionRun(production);
  const fullJudgment = judgeFullRun({ run: full, register, lock, now, authorizations });
  const failed = registerProblems.length > 0 || productionJudgment.status === 'FAIL' || fullJudgment.status === 'FAIL';
  const unresolved = productionJudgment.status === 'NOT-CLEARED' || fullJudgment.status === 'NOT-CLEARED' || (full.state === 'vulnerable' && lock === null);
  let status = 'PASS';
  let label = fullJudgment.accepted.length > 0 ? LABEL.KNOWN_RISK_ACCEPTED : LABEL.CLEAN;
  let reason = fullJudgment.reason;
  if (unresolved) { status = 'NOT-CLEARED'; label = LABEL.NOT_CLEARED; reason = lock === null && full.state === 'vulnerable' ? 'package-lock.json is unavailable or malformed' : (productionJudgment.status === 'NOT-CLEARED' ? productionJudgment.reason : fullJudgment.reason); }
  if (failed) { status = 'FAIL'; label = LABEL.FAIL; reason = registerProblems.length > 0 ? `the accepted-risks register is invalid: ${registerProblems.slice(0, 3).join('; ')}` : (productionJudgment.status === 'FAIL' ? productionJudgment.reason : fullJudgment.reason); }
  return { label, status, reason, findings: fullJudgment.findings, accepted: fullJudgment.accepted, effects: fullJudgment.effects, production: productionJudgment, registerProblems };
}

/**
 * Judges one parsed `npm audit --json` report (no exit status) over the full graph, with the same rules as judgeNpmAuditReports' full run.
 * `lock` is a scanLockfile index; null or unavailable is NOT-CLEARED whenever the report lists vulnerabilities. An invalid register is FAIL.
 */
export function judgeFullAuditReport({ report, register, lock, now, authorizations = OWNER_HIGH_AUTHORIZATIONS }) {
  const registerProblems = validateRegister(register, { authorizations });
  const judgment = judgeFullRun({ run: validateNpmReport(report), register, lock: lock ?? null, now, authorizations });
  const { status, label, reason, findings, accepted, effects } = judgment;
  if (registerProblems.length > 0) return { status: 'FAIL', label: LABEL.FAIL, reason: `the accepted-risks register is invalid: ${registerProblems.slice(0, 3).join('; ')}`, findings, accepted, effects };
  return { status, label, reason, findings, accepted, effects };
}

/** Human summary of one judgment. Accepted risks are always named with their status; nothing says a risk is absent while one remains. */
export function formatSummary(judgment, name = 'npm audit') {
  const lines = [`${name}: ${judgment.label} (${judgment.status}) - ${judgment.reason}`];
  for (const item of judgment.accepted ?? []) lines.push(`  accepted: ${item.id} ${item.package}@${item.versions.join(', ')} (${item.severity}, review by ${item.reviewBy}) - ${RISK_STATUS}`);
  for (const item of judgment.findings ?? []) if (!item.accepted) lines.push(`  blocking: ${item.id ?? 'no identifier'} ${item.package} (${item.severity ?? 'unknown'}) - ${item.reason}`);
  return lines.join('\n');
}

/** npm and OSV must agree on the accepted set. Any difference is a scanner disagreement and is never a PASS. */
export function crossCheckAccepted(npmAccepted, osvAccepted) {
  const key = (item) => `${String(item.id).toUpperCase()}|${item.package}`;
  const npm = new Set(npmAccepted.map(key));
  const osv = new Set(osvAccepted.map(key));
  const onlyNpm = [...npm].filter((item) => !osv.has(item));
  const onlyOsv = [...osv].filter((item) => !npm.has(item));
  if (onlyNpm.length === 0 && onlyOsv.length === 0) return { status: 'PASS', reason: `${npm.size} accepted risk(s) agree between npm and OSV`, onlyNpm, onlyOsv };
  return { status: 'NOT-CLEARED', reason: `scanner disagreement on accepted risks: npm only ${onlyNpm.join(', ') || 'none'}; OSV only ${onlyOsv.join(', ') || 'none'}`, onlyNpm, onlyOsv };
}

/** Accepted-risk packages must not ship: no bundled copy, no declared dependency, no consumer lock entry. Empty input is NOT-CLEARED, never a PASS. */
export function checkShippedArtifacts({ tarballs = [], consumerLock, register }) {
  if (tarballs.length === 0 && consumerLock === undefined) return { status: 'NOT-CLEARED', reason: 'no shipped artifact was supplied', problems: [] };
  if (consumerLock !== undefined && !isObject(consumerLock?.packages)) return { status: 'NOT-CLEARED', reason: 'the consumer lockfile is unavailable or malformed', problems: [] };
  const names = new Set((Array.isArray(register?.risks) ? register.risks : []).map((record) => record?.package));
  const problems = [];
  for (const tarball of tarballs) {
    const shipped = tarball.entries.find((entry) => entry.includes('node_modules'));
    if (shipped !== undefined) problems.push(`${tarball.name}: ships ${shipped}`);
    const manifest = isObject(tarball.manifest) ? tarball.manifest : {};
    if (manifest.bundleDependencies !== undefined || manifest.bundledDependencies !== undefined) problems.push(`${tarball.name}: declares bundled dependencies`);
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) for (const name of Object.keys(isObject(manifest[field]) ? manifest[field] : {})) if (names.has(name)) problems.push(`${tarball.name}: ${field} names ${name}`);
  }
  if (consumerLock !== undefined) for (const key of Object.keys(consumerLock.packages)) if (names.has(packageNameOf(key))) problems.push(`consumer lockfile contains ${packageNameOf(key)} (${key})`);
  return problems.length > 0 ? { status: 'FAIL', reason: problems.join('; '), problems } : { status: 'PASS', reason: 'no accepted-risk package in the shipped artifacts', problems: [] };
}
