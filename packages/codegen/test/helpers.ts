import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { run, type CliEnvironment } from '../src/cli/main.js';
import { buildDesiredState, type DesiredState } from '../src/emit/plan.js';
import { acquireRawMetadata } from '../src/metadata/client.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';
import { normalizeMetadata } from '../src/normalize/entities.js';
import type { NamingMode } from '../src/metadata/wire.js';
import { bearerAuth, syntheticTenant, tenantTransport, type Tenant, type TransportOptions } from './fixtures/tenant.js';

export const ORG = 'https://example.crm.dynamics.com';
export const TENANT_ID = '11111111-2222-4333-8444-555555555555';
export const CLIENT_ID = '66666666-7777-4888-9999-aaaaaaaaaaaa';
/** Synthetic secret: a fixed marker the secret-leak scans look for. */
export const CLIENT_SECRET = 'synthetic-secret-do-not-print';
export const CONNECTION_VARIABLE = 'DATAVERSE_CONNECTION';
export const CONNECTION_STRING = `Url=${ORG};AuthType=ClientSecret;TenantId=${TENANT_ID};ClientId=${CLIENT_ID};ClientSecret=${CLIENT_SECRET}`;
export const CONNECTION = { fromEnv: CONNECTION_VARIABLE } as const;

export async function irFor(tenant: Tenant, entities: readonly string[], options: TransportOptions = {}, publisherPrefix: NamingMode = 'strip') {
  const source = runtimeMetadataSource(ORG, bearerAuth, tenantTransport(tenant, options));
  return normalizeMetadata(await acquireRawMetadata(source, entities, publisherPrefix), entities, publisherPrefix);
}

export const desiredFor = async (tenant: Tenant, entities: readonly string[], options: TransportOptions = {}) => buildDesiredState(await irFor(tenant, entities, options));
export const defaultDesired = () => desiredFor(syntheticTenant(), ['account', 'contact']);

/**
 * Builds a value once per test file and returns the same promise to every later caller. Only for inputs that are constant for the file:
 * `DesiredState` is readonly and no generation step writes to it, so sharing it is safe, and rebuilding it per test only repeats CPU work.
 */
export function memoized<T>(build: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | undefined;
  return () => (cached ??= build());
}

export interface Workspace { readonly root: string; readonly configPath: string; readonly output: string; readonly state: string; cleanup(): Promise<void> }

/** A temp workspace with a config at its root. Real paths only; nothing outside the temp directory is touched. */
export async function makeWorkspace(config: Record<string, unknown> = {}): Promise<Workspace> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'dwc-test-')));
  const configPath = path.join(root, 'dataverse.config.json');
  const body = { output: './generated', state: { directory: './.dataverse' }, entities: ['account', 'contact'], connection: CONNECTION, ...config };
  await writeFile(configPath, JSON.stringify(body, null, 2));
  return { root, configPath, output: path.join(root, 'generated'), state: path.join(root, '.dataverse'), cleanup: () => rm(root, { recursive: true, force: true }) };
}

export interface CliResult { readonly code: number; readonly out: string; readonly err: string }

export async function cli(args: readonly string[], cwd: string, overrides: Partial<CliEnvironment> = {}): Promise<CliResult> {
  let out = '';
  let err = '';
  const environment: CliEnvironment = {
    cwd,
    env: { [CONNECTION_VARIABLE]: CONNECTION_STRING },
    stdout: (text) => { out += text; },
    stderr: (text) => { err += text; },
    metadataSource: async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(syntheticTenant())),
    ...overrides,
  };
  const code = await run(args, environment);
  return { code, out, err };
}

export async function listFiles(directory: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string, prefix: string): Promise<void> => {
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.isDirectory()) await walk(path.join(current, entry.name), `${prefix}${entry.name}/`);
      else found.push(`${prefix}${entry.name}`);
    }
  };
  await walk(directory, '');
  return found;
}

export async function snapshotTree(directory: string): Promise<Record<string, string>> {
  const files = await listFiles(directory);
  return Object.fromEntries(await Promise.all(files.map(async (file) => [file, await readFile(path.join(directory, file), 'utf8')] as const)));
}

export { mkdir, readFile, writeFile };

/**
 * Link helpers. Directory links use a junction on Windows (no privilege needed) and a symbolic link elsewhere; both are
 * reparse/symlink entries that lstat reports as links. File symlinks need a privilege on Windows, so tests that require one
 * check `fileSymlinksAvailable` and skip with an explicit reason only where the operating system cannot create the condition.
 */
export const linkDirectory = (target: string, link: string) => symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');

async function probe(action: (directory: string) => Promise<boolean>): Promise<boolean> {
  const directory = await mkdtemp(path.join(tmpdir(), 'dwc-probe-'));
  try { return await action(directory); } catch { return false; } finally { await rm(directory, { recursive: true, force: true }); }
}

export const fileSymlinksAvailable = await probe(async (directory) => {
  await writeFile(path.join(directory, 'target'), 'x');
  await symlink(path.join(directory, 'target'), path.join(directory, 'link'));
  return true;
});

/** The Windows principal named in ACL edits: the current user, domain-qualified when the environment names a domain. */
const windowsPrincipal = () => (process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${userInfo().username}` : userInfo().username);

/**
 * The permissions that `denyDirectoryWrites` replaces, keyed by directory: the saved security descriptor on Windows, the mode bits
 * elsewhere. `allowDirectoryWrites` checks the restored state against this value and throws when they differ.
 */
const priorPermissions = new Map<string, string | number>();

/**
 * Runs a Windows tool without a shell and returns its stdout. Its stderr is captured, so a failure reports the real message
 * instead of an exit code alone. Values that must stay out of the command line are passed through `env`.
 */
const runWindows = (file: string, args: readonly string[], env?: NodeJS.ProcessEnv): string => {
  try {
    return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env });
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message: string };
    const detail = `${failure.stderr ?? ''}${failure.stdout ?? ''}`.trim() || failure.message;
    throw new Error(`${path.basename(file)} failed: ${detail}`);
  }
};

/**
 * The environment for a Windows PowerShell 5.1 child. A parent pwsh 7 exports its own PSModulePath, which makes 5.1 load pwsh 7's
 * modules; Get-Acl then fails to autoload (seen on windows-latest). The variable is removed so 5.1 uses its own module path. Names are
 * matched case-insensitively, as Windows does.
 */
export const powershellEnvironment = (base: NodeJS.ProcessEnv, values: Record<string, string>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...base, ...values };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PSMODULEPATH') delete env[name];
  return env;
};

const runPowerShell = (script: string, values: Record<string, string>): string =>
  runWindows('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`], powershellEnvironment(process.env, values));


/** The PowerShell expression for the Access, Owner and Group sections (14): the whole descriptor except SACL. */
const FULL_DESCRIPTOR = '[System.Security.AccessControl.AccessControlSections]14';

/**
 * The deny rule for add-file and add-subfolder (mask 0x6) for the current user, built from the user's SID rather than a name. It is
 * the same object for adding and for removing, so the removal matches exactly this rule and no other.
 */
const DENY_RULE_PS = [
  '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
  '$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, [System.Security.AccessControl.FileSystemRights]6, [System.Security.AccessControl.InheritanceFlags]::None, [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Deny)',
].join('; ');

/** The PowerShell lines that read the full descriptor of the target, as a string. */
const READ_DESCRIPTOR_PS = `(New-Object System.IO.DirectoryInfo($target)).GetAccessControl(${FULL_DESCRIPTOR}).GetSecurityDescriptorSddlForm(${FULL_DESCRIPTOR})`;

/**
 * The explicit read-and-execute allow for the current user, added through the same .NET API as the deny (no icacls). Its ACE is written
 * in .NET order, which is why the descriptor is read back after it (diag run 42231187087). Only used when a test needs an explicit ACE.
 */
const EXPLICIT_ALLOW_PS = [
  '$allowSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
  '$allowRule = New-Object System.Security.AccessControl.FileSystemAccessRule($allowSid, [System.Security.AccessControl.FileSystemRights]::ReadAndExecute, [System.Security.AccessControl.InheritanceFlags]::None, [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Allow)',
  "$allowAcl = (New-Object System.IO.DirectoryInfo($target)).GetAccessControl('Access')",
  '$allowAcl.AddAccessRule($allowRule)',
  "(New-Object System.IO.DirectoryInfo($target)).SetAccessControl($allowAcl)",
].join('; ');

/**
 * One PowerShell start for the denial. It refuses a directory that already has a deny ACE before changing anything. When asked, it first
 * adds the explicit allow (so that a denial must leave it alone). It then reads the full descriptor (owner, group and every DACL ACE with
 * its inheritance flags) as the snapshot, adds the deny rule, and reads the deny masks back. The snapshot is returned to the caller, so no
 * separate read is needed for the "before" value. The masks are reported, not thrown, so a failed read cannot leave the denial unreported.
 */
const DENY_SCRIPT = (explicitAllow: boolean): string => [
  // Only .NET calls: Get-Acl and the other cmdlets autoload modules, which a parent's PSModulePath can break on 5.1.
  '$target = $env:DW_ACL_TARGET',
  `$pre = ${READ_DESCRIPTOR_PS}`,
  // A refusal reports the snapshot it read and exits before any change, so the caller needs no second read to know the state.
  "if ($pre -match '\\(D;') { Write-Output ('SDDL ' + $pre); Write-Output 'REFUSED'; exit 0 }",
  ...(explicitAllow ? [EXPLICIT_ALLOW_PS] : []),
  `$before = ${READ_DESCRIPTOR_PS}`,
  DENY_RULE_PS,
  "$acl = (New-Object System.IO.DirectoryInfo($target)).GetAccessControl('Access')",
  '$acl.AddAccessRule($rule)',
  "(New-Object System.IO.DirectoryInfo($target)).SetAccessControl($acl)",
  "$masks = @(); try { $after = (New-Object System.IO.DirectoryInfo($target)).GetAccessControl('Access'); foreach ($r in $after.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])) { if ($r.AccessControlType -eq 'Deny') { $masks += [int]$r.FileSystemRights } } } catch { $masks = @() }",
  "Write-Output ('SDDL ' + $before)",
  "Write-Output ('MASKS ' + ($masks -join ','))",
].join('; ');

/**
 * One PowerShell start for the restore. It removes exactly the deny rule added by `DENY_SCRIPT`, writes the access section back, and
 * reads the complete descriptor so it can be compared with the snapshot, owner and group included.
 */
const RESTORE_SCRIPT = [
  '$target = $env:DW_ACL_TARGET',
  DENY_RULE_PS,
  "$acl = (New-Object System.IO.DirectoryInfo($target)).GetAccessControl('Access')",
  // RemoveAccessRuleSpecific returns nothing in .NET Framework, so the removal is verified by reading the explicit deny rules back.
  '$acl.RemoveAccessRuleSpecific($rule)',
  "$left = 0; foreach ($r in $acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])) { if ($r.AccessControlType -eq 'Deny' -and [int]$r.FileSystemRights -eq 6) { $left++ } }",
  "if ($left -ne 0) { throw 'allowDirectoryWrites: the deny rule is still present after removal' }",
  "(New-Object System.IO.DirectoryInfo($target)).SetAccessControl($acl)",
  `$restored = (New-Object System.IO.DirectoryInfo($target)).GetAccessControl(${FULL_DESCRIPTOR}).GetSecurityDescriptorSddlForm(${FULL_DESCRIPTOR})`,
  "Write-Output ('SDDL ' + $restored)",
].join('; ');

/** The value after `tag ` on the line that starts with it. The scripts print one tagged line per value. */
const taggedLine = (output: string, tag: string): string => {
  const line = output.split(/\r?\n/).find((text) => text.startsWith(`${tag} `));
  if (line === undefined) throw new Error(`PowerShell did not report ${tag}`);
  return line.slice(tag.length + 1);
};

/** The current user's SID as `S-1-…`, read natively. Used only by the last-resort fallback that removes the deny ACE with icacls. */
const currentSid = (): string => {
  // The absolute path matters: a shell's own whoami (Git Bash) on PATH does not accept the Windows switches.
  const whoami = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe');
  const match = /S-1-[\d-]+/.exec(runWindows(whoami, ['/user', '/fo', 'csv', '/nh']));
  if (match === null) throw new Error('could not read the current user SID');
  return match[0];
};

/** The deny masks that `denyDirectoryWrites` read back from each directory it denied, keyed by directory. */
const deniedMasksByDirectory = new Map<string, number[]>();

/**
 * Windows only: the access mask of each explicit deny ACE that `denyDirectoryWrites` added, as read back from the directory in the same
 * PowerShell start that added it. Empty on other platforms. Throws when the directory is not currently denied.
 */
export function deniedMasks(directory: string): number[] {
  if (process.platform !== 'win32') return [];
  const masks = deniedMasksByDirectory.get(directory);
  if (masks === undefined) throw new Error('deniedMasks: this directory is not denied by denyDirectoryWrites');
  return masks;
}

/** The index of the first character where two texts differ (the shorter length when one is a prefix of the other). */
const firstDifference = (a: string, b: string): number => {
  let index = 0;
  while (index < a.length && a[index] === b[index]) index++;
  return index;
};

/**
 * Removes only the auto-inherited flag from an SDDL descriptor's DACL flags: a leading "AI" directly after "D:" is dropped, nothing else
 * changes. Evidence (diag run 42228738334 on windows-latest): the restored descriptor differed from the snapshot only by "AI" on the D:
 * section. Any DACL write through SetAccessControl or icacls sets that flag; it grants no access and carries no ACE. The protected flag
 * "P" is not touched, so a difference in protection still fails the comparison.
 */
export function normalizeAutoInherited(sddl: string): string {
  return sddl.replace(/D:AI(?=\()/g, 'D:');
}

/**
 * True when two full security descriptors (owner, group and every ACE, in order) are equal after `normalizeAutoInherited`. Only the
 * DACL auto-inherited flag may differ; owner, group, ACE order, ACE content and the protected flag must all match.
 */
export function descriptorsMatch(saved: string, restored: string): boolean {
  return normalizeAutoInherited(saved) === normalizeAutoInherited(restored);
}

/**
 * One PowerShell start that reads the full descriptor (owner, group, every DACL ACE in order) with .NET, the same reader the deny and
 * restore scripts use. The icacls /save text was not used: it drops inherited ACE flags and so differs from the .NET text.
 */
const DESCRIPTOR_SCRIPT = [
  '$target = $env:DW_ACL_TARGET',
  `Write-Output ('SDDL ' + (New-Object System.IO.DirectoryInfo($target)).GetAccessControl(${FULL_DESCRIPTOR}).GetSecurityDescriptorSddlForm(${FULL_DESCRIPTOR}))`,
].join('; ');

/**
 * The directory's permissions as text: the full security descriptor on Windows, read with .NET (one PowerShell start), the octal mode
 * elsewhere. Compare two Windows values with `descriptorsMatch`, not with equality.
 */
export async function directoryPermissions(directory: string): Promise<string> {
  if (process.platform === 'win32') return taggedLine(runPowerShell(DESCRIPTOR_SCRIPT, { DW_ACL_TARGET: directory }), 'SDDL');
  return `0o${((await stat(directory)).mode & 0o7777).toString(8)}`;
}

/**
 * Thrown by `denyDirectoryWrites` when the directory already has a deny ACE. Nothing was changed. `snapshot` is the descriptor read in the
 * same PowerShell start as the refusal, so a test can compare the state after the refusal with it without a second "before" read.
 */
export class DenyRefusedError extends Error {
  constructor(readonly snapshot: string) {
    super('denyDirectoryWrites: this directory already has a deny ACE; nothing was changed');
    this.name = 'DenyRefusedError';
  }
}

/**
 * Makes `directory` refuse new files and subfolders for the current user. POSIX: mode 0o500. Windows ignores POSIX modes, so this adds
 * one explicit ACL deny on the directory itself for exactly add-file (WD) and add-subfolder (AD), mask 0x6. It must not deny
 * READ_CONTROL, SYNCHRONIZE, DELETE or any read or list right: a denied SYNCHRONIZE makes the directory itself unopenable, and a denied
 * READ_CONTROL breaks reading the ACL. The prior permissions are recorded first, so `allowDirectoryWrites` can restore them exactly.
 * Always pair the two in a try/finally.
 *
 * Returns the permissions text as they were before the denial (the same value `directoryPermissions` would give, read in the same
 * PowerShell start). `explicitAllow` first gives the directory an explicit permission that the denial must leave alone: a read-and-execute
 * allow for the current user (Windows) or mode 0o750 (POSIX). The "before" text then includes that explicit permission.
 */
export async function denyDirectoryWrites(directory: string, options: { explicitAllow?: boolean } = {}): Promise<string> {
  if (priorPermissions.has(directory)) throw new Error('denyDirectoryWrites: this directory is already denied');
  if (process.platform === 'win32') {
    // One PowerShell start: the refusal for an existing deny ACE, the explicit allow when asked, the snapshot and the deny, in that order.
    const output = runPowerShell(DENY_SCRIPT(options.explicitAllow === true), { DW_ACL_TARGET: directory });
    const before = taggedLine(output, 'SDDL');
    if (output.split(/\r?\n/).includes('REFUSED')) throw new DenyRefusedError(before);
    priorPermissions.set(directory, before);
    deniedMasksByDirectory.set(directory, taggedLine(output, 'MASKS').split(',').filter((mask) => mask !== '').map(Number));
    return before;
  }
  if (options.explicitAllow === true) await chmod(directory, 0o750);
  const prior = (await stat(directory)).mode & 0o7777;
  await chmod(directory, 0o500);
  priorPermissions.set(directory, prior);
  return `0o${prior.toString(8)}`;
}

/**
 * Restores the permissions that `denyDirectoryWrites` replaced, exactly. Windows restores the whole security descriptor rather
 * than removing deny entries for the principal, so an explicit deny that the test did not add survives (`icacls /remove:d` would
 * remove it). POSIX restores the exact previous mode. Throws for a directory that was not denied, so no permission is guessed.
 */
export async function allowDirectoryWrites(directory: string): Promise<string> {
  const prior = priorPermissions.get(directory);
  if (prior === undefined) throw new Error('allowDirectoryWrites: this directory was not denied by denyDirectoryWrites');
  priorPermissions.delete(directory);
  deniedMasksByDirectory.delete(directory);
  if (typeof prior !== 'string') { await chmod(directory, prior); return directoryPermissions(directory); }
  let restored = '';
  try {
    // One PowerShell start removes exactly the deny rule and reads the full descriptor back. The comparison covers owner, group and every
    // ACE with its inheritance flags, the same text the snapshot holds.
    restored = taggedLine(runPowerShell(RESTORE_SCRIPT, { DW_ACL_TARGET: directory }), 'SDDL');
    if (!descriptorsMatch(prior, restored)) {
      const a = normalizeAutoInherited(prior);
      const b = normalizeAutoInherited(restored);
      const at = firstDifference(a, b);
      // Both normalized descriptors around the first difference: the text holds SIDs and ACE flags only, no secrets.
      const window = (text: string): string => `"${text.slice(Math.max(0, at - 40), at + 40)}"`;
      throw new Error(`allowDirectoryWrites: the security descriptor after restore differs from the one saved before denial (${a.length} characters saved, ${b.length} restored; first difference at character ${at}; saved around it ${window(a)}; restored around it ${window(b)})`);
    }
  } catch (error) {
    // Fallback: never leave the directory unusable. denyDirectoryWrites refuses a directory with any deny ACE, so every explicit deny for
    // the current user's SID is the one this test added and removing them cannot remove anything else. The original error still fails the test.
    try {
      runWindows('icacls', [directory, '/remove:d', `*${currentSid()}`]);
    } catch (cleanupError) {
      throw new Error(`${(error as Error).message}; removing the deny ACE also failed: ${(cleanupError as Error).message}`);
    }
    throw error;
  }
  return restored;
}

/** Windows only: adds an explicit deny for the current user, the state that `denyDirectoryWrites` must refuse. Throws elsewhere. */
export function addExplicitDeny(directory: string): void {
  if (process.platform !== 'win32') throw new Error('addExplicitDeny: explicit deny ACEs exist only on Windows');
  runWindows('icacls', [directory, '/deny', `${windowsPrincipal()}:(DE)`]);
}

