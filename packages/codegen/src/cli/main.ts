import { isCodegenError, fail } from '../errors.js';
import { compare, observe, type Comparison } from '../diff/compare.js';
import { buildDesiredState, GENERATION_NAME, parseReservations, SNAPSHOT_NAME, type DesiredState, type ReservedName } from '../emit/plan.js';
import { MAX_STATE_BYTES, readOwnedFile, resolveRoots, underRoot, type Roots } from '../fs/safety.js';
import { LOGICAL_NAME, parseSnapshot, type SchemaIr } from '../ir/schema.js';
import { acquireRawMetadata, type MetadataSource } from '../metadata/client.js';
import { resolveConnection, runtimeMetadataSource } from '../metadata/source.js';
import type { HttpTransport } from 'dataverse-weave';
import { normalizeMetadata } from '../normalize/entities.js';
import { withForms } from '../forms/manual.js';
import { operationsFromCsdl, requireCsdlSource } from '../operations/apply.js';
import { applyGeneration, throwForComparison, type FaultHook } from '../ownership/apply.js';
import { configPathFor, loadConfig, writeConfigTemplate, type CodegenConfig } from './config.js';
import { CONNECTION_STRING_EXAMPLE, DEFAULT_CONNECTION_VARIABLE } from './connection-string.js';
import { formatComparison } from './report.js';
import { mergeTargeted, staleDependents } from './targeted.js';

export const EXIT_OK = 0;
export const EXIT_DRIFT = 1;
export const EXIT_ERROR = 2;

export interface CliEnvironment {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /**
   * Test seams: inject a metadata source in place of the network, supply the transports behind the real
   * auth-and-metadata chain, or crash apply at a named point.
   */
  readonly metadataSource?: (config: CodegenConfig, organizationUrl: string) => Promise<MetadataSource>;
  readonly metadataTransport?: HttpTransport;
  readonly authFetch?: typeof fetch;
  readonly fault?: FaultHook;
}

const USAGE = `usage: dvwe <command> [options]     (dvwe --help or dvwe -h prints this text)

commands:
  init      write a credential-free config template; never overwrites an existing file
  generate  write the generated files; --dry-run only reports them, --entity regenerates one table
  check     compare the committed output with what the metadata produces; writes nothing; exit 1 on drift, 2 on error
  diff      list the schema and file changes that generate would make; writes nothing; exit 0, or 2 on conflicts

options:
  dvwe init [--config <file>]
  dvwe generate [--config <file>] [--output <path>] [--state-directory <path>] [--offline] [--dry-run] [--entity <logicalName>]
  dvwe check [--config <file>] [--output <path>] [--state-directory <path>] [--offline]
  dvwe diff [--config <file>] [--output <path>] [--state-directory <path>] [--offline]

--offline reads the committed snapshot instead of the environment. It proves the output reproduces from the snapshot, not that any environment still matches it.
--entity regenerates one configured table from live metadata; the other tables come from the saved snapshot. It cannot be used with --offline. A change to a choice set or email facets that other tables use is refused (CODEGEN_TARGET_SHARED): run generate without --entity. Other tables that reference the target are named in a warning (CODEGEN_TARGET_STALE_DEPENDENTS) because they may be stale until a full generate.
Names of removed or renamed generated exports stay reserved in generation.json and are never reused by another table.
--config is optional. Without it, ./dataverse.config.json in the current directory is used; parent directories are never searched.
`;

type Command = 'init' | 'generate' | 'check' | 'diff';
interface Flags { config?: string; output?: string; 'state-directory'?: string; entity?: string; offline: boolean; 'dry-run': boolean }

const VALUE_FLAGS = ['config', 'output', 'state-directory', 'entity'] as const;
const BOOLEAN_FLAGS = ['offline', 'dry-run'] as const;
const ALLOWED: Readonly<Record<Command, readonly string[]>> = {
  init: ['config'],
  generate: ['config', 'output', 'state-directory', 'offline', 'dry-run', 'entity'],
  check: ['config', 'output', 'state-directory', 'offline'],
  diff: ['config', 'output', 'state-directory', 'offline'],
};

const usageError = (message: string) => fail('configuration', 'CODEGEN_USAGE', `${message}\n${USAGE}`);

function parseArguments(argv: readonly string[]): { command: Command; flags: Flags } {
  const [command, ...rest] = argv;
  if (command !== 'init' && command !== 'generate' && command !== 'check' && command !== 'diff') throw usageError(command === undefined ? 'A command is required.' : 'Unknown command.');
  const flags: Flags = { offline: false, 'dry-run': false };
  const mutable = flags as unknown as Record<string, string | boolean>;
  const seen = new Set<string>();
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index] as string;
    if (!argument.startsWith('--')) throw usageError('Positional arguments are not supported; selection lives in the config file.');
    const equals = argument.indexOf('=');
    const name = argument.slice(2, equals === -1 ? undefined : equals);
    if (!ALLOWED[command].includes(name)) throw usageError(`Option --${name} is not supported by ${command}.`);
    if (seen.has(name)) throw usageError(`Option --${name} was given more than once.`);
    seen.add(name);
    if ((BOOLEAN_FLAGS as readonly string[]).includes(name)) {
      if (equals !== -1) throw usageError(`Option --${name} takes no value.`);
      mutable[name] = true;
    } else if ((VALUE_FLAGS as readonly string[]).includes(name)) {
      const value = equals === -1 ? rest[index + 1] : argument.slice(equals + 1);
      if (value === undefined || value === '' || (equals === -1 && value.startsWith('--'))) throw usageError(`Option --${name} needs a value.`);
      if (equals === -1) index += 1;
      mutable[name] = value;
    }
  }
  return { command, flags };
}

/** The saved snapshot, checked against the current config. `label` names the mode in messages. */
async function readSnapshot(roots: Roots, config: CodegenConfig, label: string): Promise<SchemaIr> {
  const content = await readOwnedFile(roots.workspace, roots.state, underRoot(roots.state, SNAPSHOT_NAME), MAX_STATE_BYTES);
  if (content === null) throw fail('state', 'CODEGEN_SNAPSHOT_MISSING', `${label[0]!.toUpperCase()}${label.slice(1)} needs the committed schema.snapshot.json in the state directory; generate from live metadata first.`);
  const ir = parseSnapshot(content.toString('utf8'));
  if (ir.naming.publisherPrefix !== config.naming.publisherPrefix) {
    throw fail('state', 'CODEGEN_SNAPSHOT_INCOMPATIBLE', `The committed snapshot was generated with a different naming.publisherPrefix; ${label} cannot change the name policy. Generate from live metadata.`);
  }
  if (ir.selection.entities.join('\n') !== config.entities.join('\n')) {
    throw fail('state', 'CODEGEN_SNAPSHOT_INCOMPATIBLE', `The committed snapshot was generated for a different entity selection; ${label} cannot extend it. Generate from live metadata.`);
  }
  const wanted = config.operations?.join('\n');
  const have = ir.selection.operations?.join('\n');
  if (wanted !== have) throw fail('state', 'CODEGEN_SNAPSHOT_INCOMPATIBLE', `The committed snapshot was generated for a different operation selection; ${label} cannot extend it. Generate from live metadata.`);
  // Labels are part of the snapshot: a snapshot without them cannot supply JSDoc, and one with another language would mislabel members.
  if (ir.labelLanguage !== config.jsdoc?.languageCode) throw fail('state', 'CODEGEN_SNAPSHOT_INCOMPATIBLE', `The committed snapshot was generated with a different jsdoc setting; ${label} cannot change it. Generate from live metadata.`);
  return ir;
}

async function loadSnapshotIr(roots: Roots, config: CodegenConfig, notes: string[]): Promise<SchemaIr> {
  return withForms(await readSnapshot(roots, config, 'offline mode'), config.forms, config.formXmlSources, notes);
}

/** Live metadata for the selected entities, before forms are attached (forms need every selected table). */
async function acquireEntities(config: CodegenConfig, io: CliEnvironment, selected: readonly string[], context: readonly string[] = selected): Promise<SchemaIr> {
  if (!config.connection) throw fail('configuration', 'CODEGEN_CONNECTION_MISSING', `Live metadata needs a connection in the config (connection.fromEnv names ${DEFAULT_CONNECTION_VARIABLE}), or use --offline with a committed snapshot.`);
  const { url, auth } = resolveConnection(config.connection, config.workspaceRoot, io.env, io.authFetch);
  const source = io.metadataSource
    ? await io.metadataSource(config, url)
    : runtimeMetadataSource(url, await auth(), io.metadataTransport);
  const labelLanguage = config.jsdoc?.languageCode;
  const raw = await acquireRawMetadata(source, selected, config.naming.publisherPrefix, labelLanguage);
  // Relationships are kept only toward selected tables, so the context is the full configured selection even when only some tables were fetched.
  const entityIr = normalizeMetadata(raw, context, config.naming.publisherPrefix, labelLanguage);
  return config.operations === undefined ? entityIr : operationsFromCsdl(entityIr, config.operations, await requireCsdlSource(source.getCsdlText?.bind(source))());
}

async function acquireLive(config: CodegenConfig, io: CliEnvironment, notes: string[]): Promise<SchemaIr> {
  return withForms(await acquireEntities(config, io, config.entities), config.forms, config.formXmlSources, notes);
}

/** CG-26/CG-19: fresh metadata for one configured table, merged with the saved snapshot for the rest. */
async function targetedIr(config: CodegenConfig, roots: Roots, target: string, io: CliEnvironment, notes: string[]): Promise<SchemaIr> {
  if (!LOGICAL_NAME.test(target) || target.length > 128) throw fail('configuration', 'CODEGEN_ENTITY_INVALID', `--entity expects an entity logical name, not ${JSON.stringify(target)}.`);
  if (!config.entities.includes(target)) throw fail('configuration', 'CODEGEN_ENTITY_NOT_CONFIGURED', `${target} is not in the configured entities list. Add it to dataverse.config.json (generate never changes that file), then run dvwe generate in full.`);
  if (config.operations !== undefined) throw fail('configuration', 'CODEGEN_TARGET_UNSUPPORTED', 'Operations are configured, and targeted regeneration cannot refresh them. Run dvwe generate in full.');
  const snapshot = await readSnapshot(roots, config, 'targeted generation');
  const dependents = staleDependents(snapshot, target);
  if (dependents.length > 0) notes.push(`warning CODEGEN_TARGET_STALE_DEPENDENTS: these kept tables reference ${target} and may be stale: ${dependents.join(', ')}. They were not re-read; run dvwe generate (without --entity) to refresh every table.`);
  const fresh = await acquireEntities(config, io, [target], config.entities);
  return withForms(mergeTargeted(snapshot, fresh, target), config.forms, config.formXmlSources, notes);
}

interface Prepared { readonly config: CodegenConfig; readonly roots: Roots; readonly desired: DesiredState; readonly mode: 'live' | 'offline snapshot' }

async function prepare(flags: Flags, io: CliEnvironment): Promise<Prepared> {
  const config = await loadConfig(configPathFor(io.cwd, flags.config), {
    ...(flags.output === undefined ? {} : { output: flags.output }),
    ...(flags['state-directory'] === undefined ? {} : { stateDirectory: flags['state-directory'] }),
  });
  const roots = await resolveRoots(config.workspaceRoot, config.output, config.state);
  io.stdout(`output: ${roots.output}\nstate:  ${roots.state}\n`);
  const notes: string[] = [];
  if (flags.entity !== undefined && flags.offline) throw fail('configuration', 'CODEGEN_TARGET_OFFLINE', '--entity fetches fresh live metadata, so it cannot be combined with --offline.');
  const ir = flags.entity !== undefined ? await targetedIr(config, roots, flags.entity, io, notes) : flags.offline ? await loadSnapshotIr(roots, config, notes) : await acquireLive(config, io, notes);
  if (flags.entity !== undefined) io.stdout(`entity: ${flags.entity} (targeted; the other tables come from the saved snapshot)\n`);
  for (const note of notes) io.stdout(`note: ${note}\n`);
  const serverVariable = config.connection !== undefined && 'fromEnv' in config.connection ? config.connection.fromEnv : DEFAULT_CONNECTION_VARIABLE;
  return { config, roots, desired: buildDesiredState(ir, await priorReservations(roots), serverVariable, { jsdoc: config.jsdoc !== undefined, selections: config.selections, reverseLinks: config.reverseLinks, scopes: config.scopes }), mode: flags.offline ? 'offline snapshot' : 'live' };
}

/** Retired and current export names recorded by the last generation. Every mode reads them, so names resolve the same way everywhere. */
async function priorReservations(roots: Roots): Promise<ReservedName[]> {
  const content = await readOwnedFile(roots.workspace, roots.state, underRoot(roots.state, GENERATION_NAME), MAX_STATE_BYTES);
  return content === null ? [] : parseReservations(content.toString('utf8'));
}

async function inspect(prepared: Prepared): Promise<Comparison> {
  return compare(prepared.desired, await observe(prepared.roots, prepared.desired));
}

function summary(comparison: Comparison): string {
  const count = (action: string) => comparison.changes.filter((change) => change.action === action).length;
  return `create ${count('create')}, update ${count('update')}, delete ${count('delete')}, unchanged ${comparison.unchanged}`;
}

export async function run(argv: readonly string[], io: CliEnvironment): Promise<number> {
  try {
    if (argv[0] === '--help' || argv[0] === '-h') {
      io.stdout(USAGE);
      return EXIT_OK;
    }
    const { command, flags } = parseArguments(argv);
    if (command === 'init') {
      const target = configPathFor(io.cwd, flags.config);
      await writeConfigTemplate(target);
      io.stdout(`created ${target}\nSet ${DEFAULT_CONNECTION_VARIABLE} to a connection string such as ${CONNECTION_STRING_EXAMPLE}\nEdit the entity list, then run generate. The file holds no credentials.\n`);
      return EXIT_OK;
    }
    const prepared = await prepare(flags, io);
    io.stdout(`metadata: ${prepared.mode}${prepared.mode === 'offline snapshot' ? ' (reproducibility only; the live environment was not verified)' : ''}\n`);
    const comparison = await inspect(prepared);
    if (comparison.blockers.length > 0 || comparison.conflicts.length > 0) {
      io.stdout(formatComparison(comparison, prepared.desired, command === 'diff'));
      throwForComparison(comparison);
    }
    const nonmutating = command !== 'generate' || flags['dry-run'];
    if (nonmutating) {
      io.stdout(formatComparison(comparison, prepared.desired, command === 'diff' || flags['dry-run']));
      const drift = comparison.changes.length > 0;
      if (command === 'check') {
        io.stdout(drift ? `drift detected: ${summary(comparison)}\n` : 'no drift\n');
        return drift ? EXIT_DRIFT : EXIT_OK;
      }
      io.stdout(`${flags['dry-run'] ? 'dry run: ' : ''}${summary(comparison)}\n`);
      return EXIT_OK;
    }
    if (comparison.changes.length === 0) {
      io.stdout(`already up to date: ${summary(comparison)}\n`);
      return EXIT_OK;
    }
    await applyGeneration(prepared.roots, prepared.desired, io.fault ? { fault: io.fault } : {});
    io.stdout(`${summary(comparison)}\ngenerated ${prepared.desired.files.size} source files; ${prepared.desired.generationFingerprint}\n`);
    return EXIT_OK;
  } catch (error) {
    if (isCodegenError(error)) io.stderr(`error ${error.code} (${error.area}): ${error.message}\n`);
    else if (error instanceof Error && error.name === 'SimulatedCrash') throw error;
    else io.stderr(`error CODEGEN_INTERNAL (generation): unexpected ${error instanceof Error ? error.name : 'failure'}${(error as NodeJS.ErrnoException).code ? ` ${(error as NodeJS.ErrnoException).code}` : ''}.\n`);
    return EXIT_ERROR;
  }
}

