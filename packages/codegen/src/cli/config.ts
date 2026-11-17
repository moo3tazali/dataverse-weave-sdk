import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fail } from '../errors.js';
import { IR_FORM_LIMITS, LOGICAL_NAME, type FormIr } from '../ir/schema.js';
import { readFormConfig } from '../forms/manual.js';
import type { FormXmlSource } from '../forms/formxml.js';
import { isInside } from '../fs/safety.js';
import { assertOrganizationUrl } from '../metadata/origin.js';
import { compareCodeUnits } from '../util/json.js';
import { OPERATION_LIMITS } from '../operations/ir.js';
import { OPERATION_ENTRY_PATTERN } from '../operations/normalize.js';
import type { NamingMode } from '../metadata/wire.js';

export const DEFAULT_CONFIG_NAME = 'dataverse.config.json';
const MAX_CONFIG_BYTES = 256 * 1024;
const MAX_ENTITIES = 1_000;
const TOP_LEVEL = ['workspaceRoot', 'output', 'state', 'entities', 'naming', 'connection', 'forms', 'operations', 'jsdoc'];
const CREDENTIAL_KEY = /(secret|password|passwd|credential|authorization|bearer|apikey|api_key|accesstoken|access_token|refreshtoken|privatekey|certificate)|^token$/i;
/** Portable environment-variable names: letters, digits and underscore, not starting with a digit. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Advanced path: a trusted local module exporting a bearer auth provider. */
export interface ConnectionAuth { readonly kind: 'provider'; readonly module: string; readonly export: string }

/**
 * `fromEnv` names the environment variable holding a connection string (the default path). The advanced path gives
 * the organization origin literally (`url`) or by variable name (`urlEnv`), with a provider module as `auth`. Never written to state or generated source.
 */
export type ConnectionConfig =
  | { readonly fromEnv: string }
  | { readonly url?: string; readonly urlEnv?: string; readonly auth: ConnectionAuth };

export interface CodegenConfig {
  readonly configPath: string;
  readonly configDir: string;
  /** Absolute lexical paths, resolved against the config directory. Canonicalized later by resolveRoots. */
  readonly workspaceRoot: string;
  readonly output: string;
  readonly state: string;
  readonly entities: readonly string[];
  /** Manual form declarations (P6); normalized and sorted, correlated with the entities later. */
  readonly forms?: readonly FormIr[];
  /** Forms whose membership comes from a FormXML file (P8). Present only when at least one form names a `formXml` file. */
  readonly formXmlSources?: readonly FormXmlSource[];
  /** Operation entries (P7): `Name`, `Namespace.Name` (unbound) or `Name@entity` (bound). Sorted, unique. Absent when none are selected. */
  readonly operations?: readonly string[];
  /** Name policy; `strip` when the config names none. */
  readonly naming: { readonly publisherPrefix: NamingMode };
  readonly connection?: ConnectionConfig;
  /**
   * Opt-in JSDoc on generated members. Present only when the config enables it: `true` selects English (1033), and
   * `{ languageCode }` selects that language. Absent means off, and the output is then identical to a build without labels.
   */
  readonly jsdoc?: { readonly languageCode: number };
}

export interface ConfigOverrides { readonly output?: string; readonly stateDirectory?: string }

const invalid = (path_: string, reason: string) => fail('configuration', 'CODEGEN_CONFIG_INVALID', `Config is invalid at ${path_}: ${reason}.`);
type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

function checkKeys(value: Rec, allowed: readonly string[], at: string): void {
  for (const key of Object.keys(value)) {
    if (CREDENTIAL_KEY.test(key)) throw fail('configuration', 'CODEGEN_CONFIG_CREDENTIALS', `Config field ${at}${key} looks like a credential. Codegen config never holds credentials; use connection.fromEnv or an auth provider module instead.`);
    if (!allowed.includes(key)) throw invalid(`${at}${key}`, 'unknown field');
  }
}

function pathValue(value: unknown, at: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1_024 || value.includes('\0')) throw invalid(at, 'expected a non-empty path string');
  return value;
}

/** Reads the user-named config file as a bounded regular file. The config path is the operator's own input, so a symlink there is followed. */
async function readBounded(file: string): Promise<string> {
  let handle;
  try { handle = await open(file, 'r'); } catch { throw fail('configuration', 'CODEGEN_CONFIG_UNREADABLE', `The config file could not be opened: ${file}`); }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) throw fail('configuration', 'CODEGEN_CONFIG_UNREADABLE', `The config file is not a regular file within the size limit: ${file}`);
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}

export function configPathFor(invocationDirectory: string, configOption: string | undefined): string {
  return path.resolve(invocationDirectory, configOption ?? DEFAULT_CONFIG_NAME);
}

export async function loadConfig(configPath: string, overrides: ConfigOverrides = {}): Promise<CodegenConfig> {
  const text = await readBounded(configPath);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw invalid('config', 'not valid JSON'); }
  if (!isRec(parsed)) throw invalid('config', 'expected an object');
  checkKeys(parsed, TOP_LEVEL, '');
  const configDir = path.dirname(configPath);
  const workspaceRoot = path.resolve(configDir, parsed.workspaceRoot === undefined ? '.' : pathValue(parsed.workspaceRoot, 'workspaceRoot'));
  let outputValue = parsed.output === undefined ? undefined : pathValue(parsed.output, 'output');
  if (overrides.output !== undefined) outputValue = pathValue(overrides.output, '--output');
  if (outputValue === undefined) throw invalid('output', 'is required');
  let stateValue = './.dataverse';
  if (parsed.state !== undefined) {
    if (!isRec(parsed.state)) throw invalid('state', 'expected an object');
    checkKeys(parsed.state, ['directory'], 'state.');
    if (parsed.state.directory !== undefined) stateValue = pathValue(parsed.state.directory, 'state.directory');
  }
  if (overrides.stateDirectory !== undefined) stateValue = pathValue(overrides.stateDirectory, '--state-directory');
  if (!Array.isArray(parsed.entities) || parsed.entities.length === 0 || parsed.entities.length > MAX_ENTITIES) throw invalid('entities', 'expected a non-empty array of entity logical names');
  const entities: string[] = [];
  for (const [index, entry] of parsed.entities.entries()) {
    if (typeof entry !== 'string' || !LOGICAL_NAME.test(entry) || entry.length > 128) throw invalid(`entities[${index}]`, 'expected an entity logical name');
    entities.push(entry);
  }
  entities.sort(compareCodeUnits);
  for (let index = 1; index < entities.length; index += 1) if (entities[index] === entities[index - 1]) throw invalid('entities', 'duplicate entity selection');
  const naming = readNaming(parsed.naming);
  const connection = parsed.connection === undefined ? undefined : readConnection(parsed.connection, configDir);
  const forms = await readForms(parsed.forms, configDir, workspaceRoot);
  const operations = readOperationEntries(parsed.operations);
  const jsdoc = readJsdoc(parsed.jsdoc);
  return {
    configPath,
    configDir,
    workspaceRoot,
    output: path.resolve(configDir, outputValue),
    state: path.resolve(configDir, stateValue),
    entities,
    naming,
    ...(forms === undefined ? {} : { forms: forms.manual }),
    ...(forms === undefined || forms.sources.length === 0 ? {} : { formXmlSources: forms.sources }),
    ...(operations === undefined ? {} : { operations }),
    ...(connection ? { connection } : {}),
    ...(jsdoc ? { jsdoc } : {}),
  };
}

/** English (en-US); the language `jsdoc: true` selects. Matches the naming language in normalize/choices.ts. */
const DEFAULT_JSDOC_LANGUAGE = 1033;
const MAX_LCID = 2_147_483_647;

/**
 * `jsdoc`: default off. `false` is off; `true` selects English (1033); `{ "languageCode": n }` selects a positive integer
 * language code. Any other value is refused, never coerced.
 */
function readJsdoc(value: unknown): { readonly languageCode: number } | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === true) return { languageCode: DEFAULT_JSDOC_LANGUAGE };
  if (!isRec(value)) throw invalid('jsdoc', 'expected false, true or { languageCode: number }');
  checkKeys(value, ['languageCode'], 'jsdoc.');
  const code = value.languageCode;
  if (typeof code !== 'number' || !Number.isInteger(code) || code < 1 || code > MAX_LCID) throw invalid('jsdoc.languageCode', 'expected a positive integer language code');
  return { languageCode: code };
}

/** `naming.publisherPrefix`: `strip` (the default) or `preserve`. Any other value or key is refused, never coerced. */
function readNaming(value: unknown): { publisherPrefix: NamingMode } {
  if (value === undefined) return { publisherPrefix: 'strip' };
  if (!isRec(value)) throw invalid('naming', 'expected an object');
  checkKeys(value, ['publisherPrefix'], 'naming.');
  if (value.publisherPrefix === undefined) return { publisherPrefix: 'strip' };
  if (value.publisherPrefix !== 'strip' && value.publisherPrefix !== 'preserve') throw invalid('naming.publisherPrefix', "expected 'strip' or 'preserve'");
  return { publisherPrefix: value.publisherPrefix };
}

function readOperationEntries(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > OPERATION_LIMITS.maxOperations) throw invalid('operations', 'expected a non-empty array of operation entries');
  const entries: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== 'string' || entry.length > 512 || !OPERATION_ENTRY_PATTERN.test(entry)) throw invalid(`operations[${index}]`, 'expected Name, Namespace.Name or Name@entity');
    entries.push(entry);
  }
  entries.sort(compareCodeUnits);
  for (let index = 1; index < entries.length; index += 1) if (entries[index] === entries[index - 1]) throw invalid('operations', `duplicate operation entry ${entries[index]}`);
  return entries;
}

const MAX_FORMXML_BYTES = 4 * 1024 * 1024;
const FORMXML_KEYS = ['name', 'entity', 'formXml', 'id', 'partyLists', 'quickViews'];
const FORMXML_OWNED = ['attributes', 'controls', 'tabs', 'subgrids'];

/** Reads one FormXML file the config names: a bounded, regular, non-symlinked UTF-8 file that lies inside the workspace. */
async function readFormXmlFile(configDir: string, workspaceRoot: string, value: unknown, at: string): Promise<{ readonly file: string; readonly xml: string }> {
  const relative = pathValue(value, at);
  const file = path.resolve(configDir, relative);
  const unsafe = (reason: string) => fail('configuration', 'CODEGEN_FORMXML_PATH_UNSAFE', `Config ${at} ${reason}.`);
  let root: string;
  let real: string;
  try {
    root = await realpath(workspaceRoot);
    if ((await lstat(file)).isSymbolicLink()) throw unsafe('must not be a symbolic link');
    real = await realpath(file);
  } catch (error) {
    if (error instanceof Error && error.name === 'CodegenError') throw error;
    throw fail('configuration', 'CODEGEN_FORMXML_UNREADABLE', `The FormXML file named by ${at} could not be opened.`);
  }
  if (!isInside(root, real)) throw unsafe('is outside the workspace');
  let handle;
  try { handle = await open(real, 'r'); } catch { throw fail('configuration', 'CODEGEN_FORMXML_UNREADABLE', `The FormXML file named by ${at} could not be opened.`); }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_FORMXML_BYTES) throw fail('configuration', 'CODEGEN_FORMXML_UNREADABLE', `The FormXML file named by ${at} is not a regular file within the ${MAX_FORMXML_BYTES}-byte limit.`);
    const bytes = await handle.readFile();
    try { return { file: relative.split(path.sep).join('/'), xml: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; }
    catch { throw fail('configuration', 'CODEGEN_FORMXML_UNREADABLE', `The FormXML file named by ${at} is not valid UTF-8.`); }
  } finally { await handle.close(); }
}

async function readForms(value: unknown, configDir: string, workspaceRoot: string): Promise<{ readonly manual: FormIr[]; readonly sources: FormXmlSource[] } | undefined> {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > IR_FORM_LIMITS.maxForms) throw invalid('forms', 'expected an array of form declarations');
  const manual: FormIr[] = [];
  const sources: FormXmlSource[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const at = `forms[${index}]`;
    let name: string;
    if (isRec(entry) && entry.formXml !== undefined) {
      for (const key of Object.keys(entry)) if (!FORMXML_KEYS.includes(key)) throw invalid(`${at}.${key}`, FORMXML_OWNED.includes(key) ? 'is derived from the FormXML file and cannot also be declared' : 'unknown field');
      // Reuse the manual reader for the parts FormXML cannot express (party lists, quick views) and for name/entity/id validation.
      const supplement = readFormConfig({ name: entry.name, entity: entry.entity, ...(entry.id === undefined ? {} : { id: entry.id }), attributes: [], partyLists: entry.partyLists, quickViews: entry.quickViews }, at);
      const read = await readFormXmlFile(configDir, workspaceRoot, entry.formXml, `${at}.formXml`);
      sources.push({ name: supplement.name, entity: supplement.entity, xml: read.xml, file: read.file, ...(supplement.id === undefined ? {} : { id: supplement.id }), partyLists: supplement.partyLists, quickViews: supplement.quickViews });
      name = supplement.name;
    } else {
      const form = readFormConfig(entry, at);
      manual.push(form);
      name = form.name;
    }
    const key = name.toLowerCase();
    if (seen.has(key)) throw invalid('forms', `duplicate form name ${name}`);
    seen.add(key);
  }
  return { manual, sources };
}

function envName(value: unknown, at: string): string {
  if (typeof value !== 'string' || !ENV_NAME.test(value)) throw invalid(at, 'expected an environment variable name');
  return value;
}

function readAuth(value: unknown, configDir: string): ConnectionAuth {
  if (!isRec(value)) throw invalid('connection.auth', 'expected an object');
  if (value.kind !== 'provider') {
    checkKeys(value, Object.keys(value), 'connection.auth.');
    throw invalid('connection.auth.kind', "expected 'provider'");
  }
  checkKeys(value, ['kind', 'module', 'export'], 'connection.auth.');
  const module = path.resolve(configDir, pathValue(value.module, 'connection.auth.module'));
  const exportName = value.export === undefined ? 'default' : value.export;
  if (typeof exportName !== 'string' || !/^[A-Za-z_$][\w$]{0,127}$/.test(exportName)) throw invalid('connection.auth.export', 'expected an export name');
  return { kind: 'provider', module, export: exportName };
}

function readConnection(value: unknown, configDir: string): ConnectionConfig {
  if (!isRec(value)) throw invalid('connection', 'expected an object');
  if (value.fromEnv !== undefined) {
    checkKeys(value, ['fromEnv', 'url', 'urlEnv', 'auth'], 'connection.');
    if (value.url !== undefined || value.urlEnv !== undefined || value.auth !== undefined) throw invalid('connection', 'fromEnv cannot be combined with url, urlEnv or auth');
    return { fromEnv: envName(value.fromEnv, 'connection.fromEnv') };
  }
  checkKeys(value, ['url', 'urlEnv', 'auth'], 'connection.');
  if ((value.url === undefined) === (value.urlEnv === undefined)) throw invalid('connection', 'exactly one of url and urlEnv is required, or use fromEnv alone');
  const auth = readAuth(value.auth, configDir);
  if (value.url !== undefined) {
    if (typeof value.url !== 'string' || value.url.length === 0 || value.url.length > 2_048 || value.url.includes('\0')) throw invalid('connection.url', 'expected an https organization origin');
    assertOrganizationUrl(value.url, 'connection.url');
    return { url: value.url, auth };
  }
  return { urlEnv: envName(value.urlEnv, 'connection.urlEnv'), auth };
}

export const CONFIG_TEMPLATE = `{
  "output": "./src/dataverse.generated",
  "entities": ["account", "contact"],
  "connection": {
    "fromEnv": "DATAVERSE_CONNECTION"
  }
}
`;

/** Creates a config template at an explicit path. Never overwrites, never writes credentials. */
export async function writeConfigTemplate(configPath: string): Promise<void> {
  let handle;
  try { handle = await open(configPath, 'wx'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw fail('configuration', 'CODEGEN_CONFIG_EXISTS', 'A config file already exists at that path; init never overwrites.');
    throw fail('configuration', 'CODEGEN_CONFIG_UNREADABLE', 'The config file could not be created.');
  }
  try { await handle.writeFile(CONFIG_TEMPLATE, 'utf8'); } finally { await handle.close(); }
}
