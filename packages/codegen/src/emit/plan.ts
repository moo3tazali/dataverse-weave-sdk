import { createSchema } from 'dataverse-weave';
import { fail } from '../errors.js';
import { serializeSnapshot, validateIr, type EntityHeaderIr, type SchemaIr } from '../ir/schema.js';
import { EMITTER_VERSION, GENERATION_VERSION, GENERATOR_VERSION, MANIFEST_VERSION, MINIMUM_RUNTIME_VERSION, SCHEMA_ABI_VERSION } from '../version.js';
import { fingerprintOf, sha256Hex } from '../util/hash.js';
import { canonicalCompact, canonicalJson, compareCodeUnits } from '../util/json.js';
import { domainValue, emitChoice } from './choices.js';
import { emitEntity, emitsField, projectEntity, type EntityModel, type ProjectionContext } from './entity.js';
import { SourceRef, toPlain } from './literals.js';
import { fold, planNames, type NamePlan, type ReservedNames } from './names.js';
import { FINGERPRINT_PLACEHOLDER, emitClient, emitIndex, emitOperationsIndex, emitSchema, emitServer, facetsValue } from './registry.js';
import { DEFAULT_CONNECTION_VARIABLE } from '../cli/connection-string.js';

/** Portable environment-variable name, the same rule the config reader applies. */
const ENV_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
import { emitForm, emitXrmFactory, planFormNames } from './forms.js';
import { emitOperation, projectOperation } from './operations.js';
import { operationKey } from '../operations/ir.js';
import type { EmitOptions } from './jsdoc.js';
import { projectRoot, projectScope, type ScopeEngine } from './scopes.js';

export const MANIFEST_NAME = '.manifest.json';
export const SNAPSHOT_NAME = 'schema.snapshot.json';
export const GENERATION_NAME = 'generation.json';
export const STATE_FILE_NAMES = [GENERATION_NAME, SNAPSHOT_NAME] as const;

export interface DesiredState {
  readonly ir: SchemaIr;
  /** Output-relative POSIX path → content, excluding the manifest. */
  readonly files: ReadonlyMap<string, string>;
  /** State-relative path → content. */
  readonly stateFiles: ReadonlyMap<string, string>;
  readonly manifest: string;
  readonly generationFingerprint: string;
  readonly selectionFingerprint: string;
  readonly names: NamePlan;
}

/** A generated export name and the component (`entity:<logicalName>`, `choice:<id>`, `operation:<key>`) that owns it. Never released once recorded. */
export interface ReservedName { readonly name: string; readonly owner: string }

const RESERVATION_LIMIT = 20_000;
const EXPORT_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const OWNER_KEY = /^(?:entity|choice|operation):.+$/;

/** Reservations recorded by the last generation in generation.json. A missing member means none; malformed state is refused, never ignored. */
export function parseReservations(text: string): ReservedName[] {
  const refuse = () => fail('state', 'CODEGEN_STATE_INVALID', 'generation.json holds malformed name reservations. Restore it from version control as one reviewed set with the snapshot and manifest.');
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw refuse(); }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw refuse();
  const list = (parsed as { reservations?: unknown }).reservations ?? [];
  if (!Array.isArray(list) || list.length > RESERVATION_LIMIT) throw refuse();
  return list.map((item: unknown) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item) || Object.keys(item).length !== 2) throw refuse();
    const { name, owner } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !EXPORT_NAME.test(name) || typeof owner !== 'string' || !OWNER_KEY.test(owner)) throw refuse();
    return { name, owner };
  });
}

/** The export names this generation resolved, each with its owner. */
function currentExports(names: NamePlan): ReservedName[] {
  return [
    ...[...names.entities].flatMap(([logicalName, entity]) => [entity.descriptor, entity.row, entity.create, entity.update].map((name) => ({ name, owner: `entity:${logicalName}` }))),
    ...[...names.choices].flatMap(([id, choice]) => [choice.constant, choice.domain].map((name) => ({ name, owner: `choice:${id}` }))),
    ...[...names.operations].map(([key, operation]) => ({ name: operation.descriptor, owner: `operation:${key}` })),
  ];
}

/** Prior reservations plus this generation's names, one entry per case-folded name, in a stable order. */
function mergeReservations(prior: readonly ReservedName[], current: readonly ReservedName[]): ReservedName[] {
  const byName = new Map<string, ReservedName>();
  for (const entry of [...prior, ...current]) if (!byName.has(fold(entry.name))) byName.set(fold(entry.name), entry);
  return [...byName.values()].sort((left, right) => compareCodeUnits(fold(left.name), fold(right.name)) || compareCodeUnits(left.owner, right.owner));
}

/** Everything that decides the emitted bytes besides the IR itself. `jsdoc` joins the input only when it is on, so default fingerprints do not change. */
function selectionFingerprint(ir: SchemaIr, jsdoc: boolean): string {
  return fingerprintOf(canonicalCompact({ abi: SCHEMA_ABI_VERSION, emitter: EMITTER_VERSION, entities: ir.selection.entities, ...(ir.selection.operations === undefined ? {} : { operations: ir.selection.operations }), ...(ir.forms === undefined ? {} : { forms: ir.forms }), ...(jsdoc ? { jsdoc: true } : {}), ...(ir.labelLanguage === undefined ? {} : { labelLanguage: ir.labelLanguage }) }));
}

const manifestEntries = (files: ReadonlyMap<string, string>) => [...files.entries()]
  .sort(([left], [right]) => compareCodeUnits(left, right))
  .map(([path, content]) => ({ path, sha256: sha256Hex(content) }));

/**
 * The single desired-state calculation behind generate, dry-run, check and diff.
 * Pure: no filesystem access, no clock, no randomness.
 */
export function buildDesiredState(input: SchemaIr, prior: readonly ReservedName[] = [], serverVariable: string = DEFAULT_CONNECTION_VARIABLE, options: EmitOptions = {}): DesiredState {
  if (!ENV_VARIABLE.test(serverVariable)) throw fail('configuration', 'CODEGEN_CONFIG_INVALID', 'The connection variable of the generated server entry must be a portable environment variable name.');
  const jsdoc = options.jsdoc === true;
  const ir = validateIr(input);
  const names = planNames(ir.entities, ir.choices, ir.naming, ir.operations, new Map(prior.map((entry) => [fold(entry.name), entry.owner] as const)));
  const headers = new Map<string, EntityHeaderIr>();
  for (const entity of ir.entities) headers.set(entity.logicalName, { logicalName: entity.logicalName, entitySetName: entity.entitySetName, primaryIdAttribute: entity.primaryIdAttribute });
  for (const target of ir.targets) headers.set(target.logicalName, target);
  const domainRefs = new Map<string, SourceRef>(ir.choices.map((choice) => [choice.id, new SourceRef((names.choices.get(choice.id) as { domain: string }).domain, domainValue(choice))]));
  /** Every generated source file of one output (the root or a scope), in place of a fingerprint in `schema.ts`. */
  const emit = (ir: SchemaIr, references: ReadonlySet<string> = new Set(), engines?: readonly ScopeEngine[]): Map<string, string> => {
    const context: ProjectionContext = { ir, names, headers, domainRefs };
    const operationModels = new Map((ir.operations ?? []).map((operation) => [operationKey(operation), projectOperation(operation, headers)] as const));
    const models = new Map<string, EntityModel>(ir.entities.map((entity) => [entity.logicalName, projectEntity(entity, context)]));

    for (const name of references) models.get(name)!.header.referenceOnly = true;

    // Validate the exact descriptor projection with the production runtime validator before any byte is emitted.
    try {
      createSchema({
        abi: 1,
        fingerprint: `sha256:${'0'.repeat(64)}`,
        entities: Object.fromEntries(ir.entities.map((entity) => [entity.logicalName, toPlain(models.get(entity.logicalName))])),
        ...(ir.facets?.email === undefined ? {} : { facets: facetsValue(ir.facets) }),
        ...(ir.operations === undefined ? {} : { operations: Object.fromEntries((ir.operations).map((operation) => [(names.operations.get(operationKey(operation)) as { method: string }).method, operationModels.get(operationKey(operation))])) }),
      } as never);
    } catch (error) {
      throw fail('generation', 'CODEGEN_SCHEMA_INVALID', `The projected schema failed runtime validation: ${(error as Error).message}`);
    }

    const files = new Map<string, string>();
    for (const entity of ir.entities) {
      const entityNames = names.entities.get(entity.logicalName)!;
      files.set(`entities/${entityNames.file}.ts`, emitEntity(entity, models.get(entity.logicalName)!, entityNames, names.choices, { jsdoc }));
    }
    const used = new Set(ir.entities.flatMap((entity) => entity.attributes.filter(emitsField).flatMap((attribute) => (attribute.domain === undefined ? [] : [attribute.domain]))));
    const emittedChoices = ir.choices.filter((choice) => used.has(choice.id));
    for (const choice of emittedChoices) files.set(`choices/${names.choices.get(choice.id)!.file}.ts`, emitChoice(choice, names.choices.get(choice.id)!, { jsdoc }));
    for (const operation of ir.operations ?? []) {
      const key = operationKey(operation);
      const operationNames = names.operations.get(key)!;
      files.set(`operations/${operationNames.file}.ts`, emitOperation(operationModels.get(key)!, operationNames, operation.result?.type.kind === 'collection' && operation.result.type.of.kind === 'entity' && operation.result.type.of.entity !== undefined ? names.entities.get(operation.result.type.of.entity) : undefined));
    }
    const client = engines === undefined ? undefined : [...engines, ...(ir.operations === undefined ? [] : ['operations']), ...(ir.facets === undefined ? [] : ['activities'])].sort();
    files.set('client.ts', emitClient(client));
    files.set('server.ts', emitServer(serverVariable, client));
    // Optional XRM output exists only when the consumer selects it (`forms` configured); the default index never imports it.
    if (ir.forms !== undefined) {
      const formNames = planFormNames(ir.forms);
      for (const form of ir.forms) files.set(`forms/${(formNames.get(form.name) as { file: string }).file}.ts`, emitForm(form, formNames.get(form.name) as { descriptor: string; file: string }, names.entities, names.fieldKeys));
      files.set('xrm.ts', emitXrmFactory(client));
    }
    if (ir.operations !== undefined) files.set('operations/index.ts', emitOperationsIndex(ir.operations, names));
    files.set('index.ts', emitIndex(ir.entities.filter(entity => !references.has(entity.logicalName)), emittedChoices, names));
    const schemaTemplate = emitSchema(ir.entities, names, ir.operations, ir.facets);
    files.set('schema.ts', schemaTemplate);
    return files;
  };
  const projected = options.selections !== undefined || options.reverseLinks !== undefined;
  const files = emit(projected ? projectRoot(ir, options.selections ?? {}, options.reverseLinks) : ir);
  const schemaTemplate = files.get('schema.ts')!;
  for (const [name, scope] of Object.entries(options.scopes ?? {})) {
    const projection = projectScope(ir, name, scope);
    const scoped = emit(projection.ir, projection.references, scope.engines);
    const hash = fingerprintOf(canonicalCompact({ abi: SCHEMA_ABI_VERSION, name, files: manifestEntries(scoped) }));
    scoped.set('schema.ts', scoped.get('schema.ts')!.replace(FINGERPRINT_PLACEHOLDER, hash));
    for (const [path, source] of scoped) files.set(`scopes/${name}/${path}`, source);
    if (files.size > 20_000) throw fail('configuration', 'CODEGEN_CONFIG_INVALID', 'Scopes exceed the manifest file limit.');
  }
  const snapshot = serializeSnapshot(ir);
  const baseSelection = selectionFingerprint(ir, jsdoc);
  const selection = projected || options.scopes !== undefined
    ? fingerprintOf(canonicalCompact({ baseSelection, ...(options.selections === undefined ? {} : { selections: options.selections }), ...(options.reverseLinks === undefined ? {} : { reverseLinks: options.reverseLinks }), ...(options.scopes === undefined ? {} : { scopes: options.scopes }) }))
    : baseSelection;
  const generationFingerprint = fingerprintOf(canonicalCompact({
    generator: GENERATOR_VERSION,
    emitter: EMITTER_VERSION,
    selection,
    snapshot: sha256Hex(snapshot),
    files: manifestEntries(files),
  }));
  files.set('schema.ts', schemaTemplate.replace(FINGERPRINT_PLACEHOLDER, generationFingerprint));

  const stateFiles = new Map<string, string>([
    [SNAPSHOT_NAME, snapshot],
    [GENERATION_NAME, canonicalJson({ generationFingerprint, generationVersion: GENERATION_VERSION, reservations: mergeReservations(prior, currentExports(names)) })],
  ]);
  const manifest = canonicalJson({
    manifestVersion: MANIFEST_VERSION,
    generatorVersion: GENERATOR_VERSION,
    schemaAbiVersion: SCHEMA_ABI_VERSION,
    minimumRuntimeVersion: MINIMUM_RUNTIME_VERSION,
    generationFingerprint,
    selectionFingerprint: selection,
    files: manifestEntries(files),
    stateFiles: manifestEntries(stateFiles),
  });
  return { ir, files, stateFiles, manifest, generationFingerprint, selectionFingerprint: selection, names };
}
