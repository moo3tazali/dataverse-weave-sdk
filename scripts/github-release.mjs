// Runs after the gated npm publish job and records the release on GitHub. It never publishes to npm and never changes a dist-tag, so a failure here is repaired by
// rerunning this job alone.
//   verify   the registry serves exactly the certified tarballs under the requested dist-tag, and their provenance names this repository, workflow and commit
//   release  creates the tag and the GitHub Release for the certified commit, or confirms that they exist
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { npmEntry, requireOk, runVerified, tarArg } from './lib/verified-run.mjs';

export const PACKAGES = Object.freeze(['dataverse-weave', 'dataverse-weave-codegen']);
const REGISTRY = 'https://registry.npmjs.org';
const DOCUMENTATION = 'https://dataverse-weave-docs.dataverse-weave.workers.dev';
const WORKFLOW = '.github/workflows/release.yml';
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/;
/** The registry caches package documents for 300 seconds, so a reader can see the old one for several minutes after the publish. */
const VISIBLE_WITHIN_MS = 15 * 60_000;
const RETRY_MS = 20_000;

/** The two certified tarballs: name, version, digests. */
export function readTarballs(directory) {
  const files = readdirSync(directory).filter((file) => file.endsWith('.tgz'));
  const tarballs = files.map((file) => {
    const manifest = JSON.parse(requireOk(runVerified('tar', ['-xzOf', tarArg(directory, path.resolve(directory, file)), 'package/package.json'], { cwd: directory, requireStdout: true }), `read ${file}`).stdout);
    const sha512 = createHash('sha512').update(readFileSync(path.join(directory, file))).digest();
    return { file, name: manifest.name, version: manifest.version, dependencies: manifest.dependencies, integrity: `sha512-${sha512.toString('base64')}`, digest: sha512.toString('hex') };
  }).sort((left, right) => (left.name < right.name ? -1 : 1));
  if (JSON.stringify(tarballs.map((item) => item.name)) !== JSON.stringify(PACKAGES)) throw new Error('expected exactly the runtime and the codegen tarball');
  const [runtime, codegen] = tarballs;
  if (!VERSION.test(runtime.version) || codegen.version !== runtime.version || codegen.dependencies?.[runtime.name] !== runtime.version) throw new Error('the tarballs are not one release');
  return tarballs;
}

/** Problems of an npm provenance statement: it must describe this tarball, built by the release workflow of `repository` on main, from `commit`. */
export function provenanceProblems(statement, { name, version, digest }, { repository, commit }) {
  const build = statement?.predicate?.buildDefinition;
  const workflow = build?.externalParameters?.workflow;
  const source = `https://github.com/${repository}`;
  const expected = [
    ['subject', statement?.subject?.length === 1 ? statement.subject[0].name : undefined, `pkg:npm/${name}@${version}`],
    ['subject digest', statement?.subject?.[0]?.digest?.sha512, digest],
    ['repository', workflow?.repository, source],
    ['workflow', workflow?.path, WORKFLOW],
    ['ref', workflow?.ref, 'refs/heads/main'],
    ['commit', build?.resolvedDependencies?.find((item) => item.uri === `git+${source}@refs/heads/main`)?.digest?.gitCommit, commit],
  ];
  return expected.filter(([, actual, wanted]) => actual !== wanted).map(([label, actual, wanted]) => `${name}: provenance ${label} is ${actual ?? 'missing'}, expected ${wanted}`);
}

async function getJson(fetch, url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

/**
 * Compares the registry with the tarballs. What can still become visible (version, dist-tag, provenance) is awaited; a different integrity or provenance is final.
 * @returns The publication date of each package.
 */
export async function verifyRegistry(tarballs, { distTag, repository, commit, fetch = globalThis.fetch, wait = delay, now = Date.now }) {
  const deadline = now() + VISIBLE_WITHIN_MS;
  const dates = {};
  for (const tarball of tarballs) {
    const { name, version, integrity } = tarball;
    for (;;) {
      let pending;
      try {
        const document = await getJson(fetch, `${REGISTRY}/${name}`);
        const published = document?.versions?.[version];
        if (published !== undefined && published.dist?.integrity !== integrity) throw Object.assign(new Error(`${name}@${version} on the registry is not the certified tarball`), { final: true });
        const bundles = published === undefined ? undefined : await getJson(fetch, `${REGISTRY}/-/npm/v1/attestations/${name}@${version}`);
        const provenance = bundles?.attestations?.find((item) => item.predicateType === 'https://slsa.dev/provenance/v1');
        if (published === undefined) pending = `${name}@${version} is not visible yet`;
        else if (document['dist-tags']?.[distTag] !== version) pending = `${name}: ${distTag} points to ${document['dist-tags']?.[distTag] ?? 'nothing'}`;
        else if (provenance === undefined) pending = `${name}@${version} has no provenance yet`;
        else {
          const problems = provenanceProblems(JSON.parse(Buffer.from(provenance.bundle.dsseEnvelope.payload, 'base64').toString('utf8')), tarball, { repository, commit });
          if (problems.length > 0) throw Object.assign(new Error(problems.join('\n')), { final: true });
          dates[name] = document.time[version].slice(0, 10);
          break;
        }
      } catch (error) {
        if (error.final) throw error;
        pending = `${name}: ${error.message}`;
      }
      if (now() >= deadline) throw new Error(`the registry did not show the release in time: ${pending}`);
      process.stdout.write(`[github-release] ${pending}\n`);
      await wait(RETRY_MS);
    }
  }
  return dates;
}

/** Installs the published pair into an empty project without running package code, and lets npm verify the registry signatures and the attestation signatures. */
export function verifySignatures(version, run = runVerified) {
  const { command, prefix } = npmEntry();
  const consumer = mkdtempSync(path.join(tmpdir(), 'registry-consumer-'));
  try {
    writeFileSync(path.join(consumer, 'package.json'), '{"name":"registry-consumer","private":true}\n');
    requireOk(run(command, [...prefix, 'install', '--ignore-scripts', '--no-audit', '--no-fund', ...PACKAGES.map((name) => `${name}@${version}`)], { cwd: consumer }), 'install from the registry');
    requireOk(run(command, [...prefix, 'audit', 'signatures'], { cwd: consumer, expectStdout: /verified attestation/ }), 'npm audit signatures');
  } finally { rmSync(consumer, { recursive: true, force: true }); }
}

/** The release text: the reviewed notes of the version, then how to install it and where it came from. */
export function releaseBody(notes, version, dates, { repository, commit }) {
  if (!VERSION.test(version) || !notes.trim()) throw new Error('a release needs a version and notes');
  if (PACKAGES.some((name) => !/^\d{4}-\d\d-\d\d$/.test(dates[name] ?? ''))) throw new Error('a release needs both publication dates');
  const [runtime, codegen] = PACKAGES;
  const link = (name) => `https://www.npmjs.com/package/${name}/v/${version}`;
  return `${notes.trim()}

## Installation and upgrade

\`\`\`sh
npm install ${runtime}@${version}
npm install --save-dev ${codegen}@${version}
\`\`\`

## Packages and documentation

[Runtime](${link(runtime)}) · [Codegen](${link(codegen)}) · [Documentation](${DOCUMENTATION})

## Publication and verification

npm publication dates (UTC): runtime ${dates[runtime]}, codegen ${dates[codegen]}. [Distribution commit](https://github.com/${repository}/commit/${commit}). The release workflow compared both packages on the registry with the certified tarballs, checked that their provenance names this commit and this workflow, and verified the signatures with \`npm audit signatures\`.
`;
}

/** Creates the release and its tag, or confirms the existing ones. An existing tag on another commit is an error and is never moved; an existing release is never edited. */
export async function publishRelease({ version, body, repository, commit, token, fetch = globalThis.fetch }) {
  const tag = `v${version}`;
  const prerelease = version.includes('-');
  const api = async (route, init = {}) => {
    const response = await fetch(`https://api.github.com/repos/${repository}/${route}`, { ...init, headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' }, signal: AbortSignal.timeout(30_000) });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  };
  /** The commit of the tag and the release, `undefined` for what does not exist. */
  const read = async () => {
    const [target, release] = await Promise.all([api(`commits/tags/${tag}`), api(`releases/tags/${tag}`)]);
    if (![200, 404, 422].includes(target.status) || ![200, 404].includes(release.status)) throw new Error(`GitHub answered ${target.status} for the tag and ${release.status} for the release`);
    return { target: target.status === 200 ? target.body.sha : undefined, release: release.status === 200 ? release.body : undefined };
  };
  const confirm = ({ target, release }) => {
    if (target !== undefined && target !== commit) throw new Error(`tag ${tag} exists on ${target}, not on the certified commit ${commit}`);
    if (release !== undefined && (target === undefined || release.draft || release.prerelease !== prerelease)) throw new Error(`the existing release ${tag} does not match; review it by hand`);
    return release;
  };
  if (confirm(await read())) return 'exists';
  const created = await api('releases', { method: 'POST', body: JSON.stringify({ tag_name: tag, target_commitish: commit, name: tag, body, prerelease, draft: false }) });
  // Another run may have created it in between; what counts is the state that is there now.
  if (!confirm(await read())) throw new Error(`GitHub did not create the release (${created.status}${created.body?.message ? `: ${created.body.message}` : ''})`);
  return created.status === 201 ? 'created' : 'exists';
}

async function main(mode) {
  const { DIST_TAG: distTag, GITHUB_REPOSITORY: repository, GITHUB_SHA: commit, GH_TOKEN: token } = process.env;
  if (!['next', 'latest'].includes(distTag) || !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !/^[a-f0-9]{40}$/.test(commit ?? '')) throw new Error('DIST_TAG, GITHUB_REPOSITORY and GITHUB_SHA must describe the release');
  const tarballs = readTarballs('tarballs');
  const { version } = tarballs[0];
  const dates = await verifyRegistry(tarballs, { distTag, repository, commit });
  if (mode === 'verify') {
    verifySignatures(version);
    process.stdout.write(`${version} on the registry is the certified release\n`);
    return;
  }
  if (!token) throw new Error('GH_TOKEN is required');
  const notes = path.join('releases', `${version}.md`);
  if (!existsSync(notes)) throw new Error(`${notes} is missing`);
  const outcome = await publishRelease({ version, repository, commit, token, body: releaseBody(readFileSync(notes, 'utf8'), version, dates, { repository, commit }) });
  process.stdout.write(`GitHub Release v${version}: ${outcome}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!['verify', 'release'].includes(process.argv[2])) throw new Error('usage: github-release.mjs verify|release');
  await main(process.argv[2]);
}
