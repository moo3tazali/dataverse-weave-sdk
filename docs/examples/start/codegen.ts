import { spawnSync } from 'node:child_process';

// #region codegen-check
export type CodegenResult = 'in-sync' | 'drift' | 'error';
export interface CodegenReport {
  readonly result: CodegenResult;
  readonly errorCode?: string;
  readonly nextStep?: string;
}
const NEXT_STEPS: Readonly<Record<string, string>> = {
  CODEGEN_RECOVERY_REQUIRED: 'restore output, manifest, snapshot and generation.json as one reviewed set from version control, or generate into fresh empty roots',
  CODEGEN_OWNERSHIP_CONFLICT: 'a generated file was edited or an unowned file collides; restore it from version control, never hand-edit generated files',
  CODEGEN_BUSY: 'another run may be active; after verifying none is, remove the leftover .codegen.lock file',
  CODEGEN_SNAPSHOT_MISSING: 'generate once from live metadata and commit schema.snapshot.json before using --offline',
  CODEGEN_SNAPSHOT_INCOMPATIBLE: 'the committed snapshot was made for a different selection; generate from live metadata',
  CODEGEN_CONFIG_CREDENTIALS: 'remove the credential-looking value from the config and name an environment variable instead',
};
/** Exit codes: 0 in sync, 1 drift, 2 any error. Errors print `error CODE (area): message` on stderr. */
export function interpretCodegenRun(exitCode: number | null, stderr: string): CodegenReport {
  if (exitCode === 0) return { result: 'in-sync' };
  if (exitCode === 1) return { result: 'drift' };
  const code = /error (CODEGEN_[A-Z_]+) \(/.exec(stderr)?.[1];
  const nextStep = code === undefined ? undefined : NEXT_STEPS[code];
  return {
    result: 'error',
    ...(code === undefined ? {} : { errorCode: code }),
    ...(nextStep === undefined ? {} : { nextStep }),
  };
}
export function runCodegenCheck(configPath: string, offline: boolean): CodegenReport {
  const args = ['dvwe', 'check', '--config', configPath, ...(offline ? ['--offline'] : [])];
  const run = spawnSync('npx', args, { encoding: 'utf8' });
  return interpretCodegenRun(run.status, run.stderr);
}
// #endregion codegen-check
