// Fail-closed subprocess verification (review finding N17). A verifier may report PASS only when the child genuinely ran to a clean, expected end:
//   * the spawn itself succeeded (`result.error` is absent, even when `status` is 0: a sandbox or spawn failure can report both),
//   * the child was not killed by a signal,
//   * the exit status is an integer that equals the expected status (default 0),
//   * any declared output expectation holds (present, non-empty, and valid).
// Empty output is not proof of success: pass `requireStdout` or `expectStdout` whenever the command is supposed to say something.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

// GNU tar (Git for Windows) parses `D:\...` as host:path, so pass archives relative to the `cwd` that tar runs in. A file on another drive or root
// has no relative path and must not reach tar as `D:\...`: callers stream such archives to `tar -xzf -` on stdin instead.
// `paths` is the host path module by default; tests pass `path.win32` or `path.posix` so each platform's rule runs on every OS.
export const tarArg = (cwd, file, paths = path) => {
  const relative = paths.relative(cwd, file);
  if (paths.isAbsolute(relative)) throw new Error(`tar cannot address ${file} from ${cwd} (different drive or root); stream the archive on stdin`);
  return relative.split(paths.sep).join('/');
};

/**
 * How to start npm without a shell. On Windows `npm` is an npm.cmd shim that `spawn` can start only through `shell: true`, and a shell re-parses every argument
 * (`&`, `|`, `%VAR%`, quotes and spaces in repo-derived paths would be interpreted). Run npm's JS entry under this Node instead, the pattern the packed-runtime
 * and consumer scripts already use. POSIX keeps the plain `npm` command.
 * @returns {{ command: string, prefix: string[] }} the command, and the arguments that precede npm's own arguments
 */
export function npmEntry(platform = process.platform, execPath = process.execPath) {
  return platform === 'win32' ? { command: execPath, prefix: [path.join(path.dirname(execPath), 'node_modules/npm/bin/npm-cli.js')] } : { command: 'npm', prefix: [] };
}

/** Reasons an outcome is not ok, in the order they are decided. */
export const REASONS = Object.freeze({
  spawn: 'spawn-error',
  signal: 'signal',
  noStatus: 'no-exit-status',
  status: 'unexpected-status',
  outputMissing: 'output-missing',
  outputInvalid: 'output-invalid',
});

const text = (value) => (typeof value === 'string' ? value : Buffer.isBuffer(value) ? value.toString('utf8') : '');
const expectedList = (expectStatus) => (Array.isArray(expectStatus) ? expectStatus : [expectStatus]);

function checkOutput(label, value, expectation, required) {
  if ((required || expectation !== undefined) && value.trim().length === 0) return { reason: REASONS.outputMissing, detail: `${label} is empty` };
  if (expectation === undefined) return undefined;
  const accepted = expectation instanceof RegExp ? expectation.test(value) : expectation(value) === true;
  return accepted ? undefined : { reason: REASONS.outputInvalid, detail: `${label} does not satisfy the expectation` };
}

/**
 * Runs `command` and judges the real outcome. Never throws for a child failure: inspect `ok`/`reason`, or use {@link requireOk}.
 * @param {string} command
 * @param {readonly string[]} args
 * @param {{ cwd?: string; input?: string | Buffer; maxBuffer?: number; timeout?: number; env?: NodeJS.ProcessEnv; encoding?: 'utf8' | 'buffer'; stdio?: 'inherit' | 'pipe';
 *   expectStatus?: number | readonly number[]; requireStdout?: boolean; expectStdout?: RegExp | ((stdout: string) => boolean); expectStderr?: RegExp | ((stderr: string) => boolean); spawn?: typeof spawnSync }} [options]
 * `spawn` exists so a test can inject the sandbox failure "error with status 0"; production callers never pass it.
 */
export function runVerified(command, args, options = {}) {
  const { spawn = spawnSync, expectStatus = 0, requireStdout = false, expectStdout, expectStderr, encoding = 'utf8', stdio, ...rest } = options;
  let result;
  try { result = spawn(command, [...args], { ...rest, ...(stdio === undefined ? {} : { stdio }), ...(encoding === 'utf8' ? { encoding: 'utf8' } : {}) }) ?? {}; }
  catch (error) { result = { error }; } // Injected runners can throw instead of returning a spawn error; neither proves execution.
  const stdout = text(result.stdout);
  const stderr = text(result.stderr);
  const base = { command, args: [...args], status: Number.isInteger(result.status) ? result.status : null, signal: result.signal ?? null, stdout: encoding === 'buffer' ? result.stdout ?? Buffer.alloc(0) : stdout, stderr, error: result.error ? String(result.error.code ?? result.error.message ?? result.error) : undefined };
  const fail = (reason, detail) => ({ ...base, ok: false, reason, detail });
  if (result.error) return fail(REASONS.spawn, `${command}: ${base.error}`);
  if (result.signal) return fail(REASONS.signal, `${command} was terminated by ${result.signal}`);
  if (!Number.isInteger(result.status)) return fail(REASONS.noStatus, `${command} reported no exit status`);
  const wanted = expectedList(expectStatus);
  if (!wanted.includes(result.status)) return fail(REASONS.status, `${command} exited with ${result.status} (expected ${wanted.join(' or ')})`);
  if (stdio !== 'inherit') {
    const out = checkOutput('stdout', stdout, expectStdout, requireStdout);
    if (out) return fail(out.reason, `${command}: ${out.detail}`);
    const err = checkOutput('stderr', stderr, expectStderr, false);
    if (err) return fail(err.reason, `${command}: ${err.detail}`);
  }
  return { ...base, ok: true };
}

export class VerificationError extends Error {
  constructor(message, outcome) {
    super(message);
    this.name = 'VerificationError';
    this.outcome = outcome;
  }
}

/** Returns the outcome when it is ok; otherwise throws a {@link VerificationError} that names the label and the reason. */
export function requireOk(outcome, label) {
  if (outcome.ok) return outcome;
  throw new VerificationError(`${label} failed (${outcome.reason}): ${outcome.detail}`, outcome);
}

/** Parses the stdout of a verified outcome as JSON; throws when it is not valid JSON or `validate` rejects it. */
export function parseJsonOutput(outcome, label, validate = () => true) {
  requireOk(outcome, label);
  let value;
  try { value = JSON.parse(outcome.stdout); } catch { throw new VerificationError(`${label} produced malformed JSON output`, outcome); }
  if (!validate(value)) throw new VerificationError(`${label} produced JSON that does not have the expected shape`, outcome);
  return value;
}

/** Rechecks execution facts at an evidence consumer, including outcomes supplied by an injected runner. */
export function executionProblem(outcome, statuses = [0]) {
  if (outcome?.ok !== true) return outcome?.reason ?? 'unverified-execution';
  if (outcome.error) return REASONS.spawn;
  if (outcome.signal) return REASONS.signal;
  if (!Number.isInteger(outcome.status)) return REASONS.noStatus;
  if (!statuses.includes(outcome.status)) return REASONS.status;
  return undefined;
}

/**
 * A recorder for step-by-step verifiers. `run` executes a command through {@link runVerified}; a failed step is recorded as FAIL with its reason and then throws,
 * so a later step can never be reported without the earlier one having passed. `record` captures a non-subprocess assertion.
 */
export function makeCheckRecorder({ write = (line) => process.stdout.write(line), spawn } = {}) {
  const checks = [];
  const tail = (value) => (typeof value === 'string' ? value.slice(-3000) : '');
  function run(command, args, cwd, label, expected = 0, extra = {}) {
    const outcome = runVerified(command, args, { cwd, expectStatus: expected, ...(spawn ? { spawn } : {}), ...extra });
    checks.push({ label, status: outcome.ok ? 'PASS' : 'FAIL', code: outcome.status, ...(outcome.ok ? {} : { reason: outcome.reason, detail: outcome.detail }), stdout: tail(outcome.stdout), stderr: tail(outcome.stderr) });
    write(`${label}: ${outcome.ok ? 'PASS' : 'FAIL'}\n`);
    if (!outcome.ok) { write(`${outcome.detail}\n${tail(outcome.stdout)}${tail(outcome.stderr)}`); throw new VerificationError(`${label} failed (${outcome.reason}): ${outcome.detail}`, outcome); }
    return outcome;
  }
  function record(label, pass, extra = {}) {
    checks.push({ label, status: pass ? 'PASS' : 'FAIL', ...extra });
    write(`${label}: ${pass ? 'PASS' : 'FAIL'}\n`);
    if (!pass) throw new VerificationError(`${label} failed ${JSON.stringify(extra)}`);
  }
  return { checks, run, record };
}
