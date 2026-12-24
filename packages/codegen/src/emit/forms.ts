import type { FormIr } from '../ir/schema.js';
import { RUNTIME_PACKAGE } from '../version.js';
import { fail } from '../errors.js';
import { BANNER, inline, propertyKey, SourceRef } from './literals.js';
import { fold, kebabCase, pascalCase, type EntityNames } from './names.js';

export interface FormNames { readonly descriptor: string; readonly file: string }
const RESERVED_FILE_STEM = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Export `<Pascal(name)>Form` in `forms/<kebab>.ts`; both are unique case-insensitively or generation fails (forms are never re-exported from the barrel, so only they collide with each other). */
export function planFormNames(forms: readonly FormIr[]): ReadonlyMap<string, FormNames> {
  const plan = new Map<string, FormNames>();
  const exports = new Set<string>();
  const files = new Set<string>();
  for (const form of forms) {
    const base = pascalCase(form.name);
    const descriptor = base.endsWith('Form') ? base : `${base}Form`;
    const file = kebabCase(base);
    if (base === '' || file === '' || RESERVED_FILE_STEM.test(file) || exports.has(fold(descriptor)) || files.has(file)) throw fail('generation', 'CODEGEN_NAMING_COLLISION', `Form name ${form.name} does not map to a unique, portable export and file name.`);
    exports.add(fold(descriptor));
    files.add(file);
    plan.set(form.name, { descriptor, file });
  }
  return plan;
}

/** forms/<name>.ts: one checked `defineForm` call. Static membership only; no metadata, URL or identifier beyond the consumer's own optional form id. */
export function emitForm(form: FormIr, names: FormNames, entities: ReadonlyMap<string, EntityNames>, fieldKeys: ReadonlyMap<string, ReadonlyMap<string, string>>): string {
  const descriptorOf = (logical: string): SourceRef => new SourceRef((entities.get(logical) as EntityNames).descriptor, logical);
  const used = new Set<string>([form.entity, ...form.partyLists.flatMap((list) => list.targets), ...form.quickViews.map((view) => view.entity), ...form.subgrids.flatMap((grid) => (grid.target === undefined ? [] : [grid.target]))]);
  const imports = [...used].map((logical) => entities.get(logical) as EntityNames).sort((left, right) => (left.file < right.file ? -1 : left.file > right.file ? 1 : 0));
  const section = (name: string, entries: readonly [string, unknown][]): string => (entries.length === 0 ? '' : `  ${name}: {\n${entries.map(([key, value]) => `    ${propertyKey(key)}: ${inline(value)},\n`).join('')}  },\n`);
  let text = BANNER;
  text += `import { defineForm } from '${RUNTIME_PACKAGE}/xrm';\n`;
  for (const item of imports) text += `import { ${item.descriptor} } from '../entities/${item.file}.js';\n`;
  text += `\nexport const ${names.descriptor} = defineForm({\n  entity: ${(descriptorOf(form.entity)).name},\n`;
  if (form.id !== undefined) text += `  id: ${inline(form.id)},\n`;
  const keyOf = (logical: string): string => (fieldKeys.get(form.entity) as ReadonlyMap<string, string>).get(logical) as string;
  text += section('attributes', form.attributes.map((attribute) => [keyOf(attribute.name), attribute.settable === false ? { settable: false } : true]));
  text += section('partyLists', form.partyLists.map((list) => [list.name, { targets: list.targets.map(descriptorOf) }]));
  text += section('controls', form.controls.map((control) => [control.name, control.attribute === undefined ? {} : { attribute: keyOf(control.attribute) }]));
  text += section('tabs', form.tabs.map((tab) => [tab.name, { sections: Object.fromEntries(tab.sections.map((entry) => [entry.name, { controls: entry.controls }])) }]));
  text += section('quickViews', form.quickViews.map((view) => [view.name, { entity: descriptorOf(view.entity), fields: view.fields.map((field) => (fieldKeys.get(view.entity) as ReadonlyMap<string, string>).get(field)) }]));
  text += section('subgrids', form.subgrids.map((grid) => [grid.name, grid.target === undefined ? {} : { target: descriptorOf(grid.target) }]));
  return `${text}});\n`;
}

/** xrm.ts: the thin schema-bound host factory. The schema is applied last so a caller cannot override it; the host, Fetch and origin stay explicit. */
export function emitXrmFactory(engines?: readonly string[]): string {
  if (engines === undefined) return `${BANNER}import type { Capability } from '${RUNTIME_PACKAGE}';
import { createXrmContext as createContext, type XrmContext, type XrmContextOptions } from '${RUNTIME_PACKAGE}/xrm';
import { schema, type Schema } from './schema.js';

export function createXrmContext<const Caps extends readonly Capability[] = []>(options: Omit<XrmContextOptions<Schema, Caps>, 'schema'>): XrmContext<Schema, Caps> {
  return createContext<Schema, Caps>({ ...options, schema });
}
`;
  const constants = engines.map((engine) => `${engine}Engine`);
  return `${BANNER}import { ${[...constants, 'type Capability'].join(', ')} } from '${RUNTIME_PACKAGE}';
import { createCoreXrmContext, type CoreXrmContext, type XrmContextOptions } from '${RUNTIME_PACKAGE}/xrm';
import { schema, type Schema } from './schema.js';

const engines = [${constants.join(', ')}] as const;

export function createXrmContext<const Caps extends readonly Capability[] = []>(options: Omit<XrmContextOptions<Schema, Caps>, 'schema'>): CoreXrmContext<Schema, typeof engines, Caps> {
  return createCoreXrmContext<Schema, typeof engines, Caps>({ ...options, schema, engines });
}
`;
}
