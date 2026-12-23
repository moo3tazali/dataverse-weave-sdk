import { fail } from '../errors.js';
import type { SchemaIr } from '../ir/schema.js';
import { crossValidate } from '../csdl/cross.js';
import { reconcileSharedNavigations } from '../csdl/reconcile.js';
import { parseCsdl } from '../csdl/parse.js';
import { compareCodeUnits } from '../util/json.js';
import { normalizeOperations, parseSelection } from './normalize.js';

/** Attaches the operation selection and its normalized operations to an entity IR. Pure; validated again by `buildDesiredState`. */
export function withOperations(ir: SchemaIr, entries: readonly string[] | undefined, operations: SchemaIr['operations']): SchemaIr {
  if (entries === undefined) return ir;
  return { ...ir, selection: { ...ir.selection, operations: [...entries].sort(compareCodeUnits) }, operations: operations ?? [] };
}

/**
 * Live path: parse the CSDL, reconcile the shared lookup navigations the document cannot support, check the reconciled IR against the
 * document, then normalize the selected operations. The reconciled IR is the authoritative one from here on.
 */
export function operationsFromCsdl(ir: SchemaIr, entries: readonly string[], csdlText: string): SchemaIr {
  const model = parseCsdl(csdlText);
  const reconciled = reconcileSharedNavigations(model, ir);
  crossValidate(model, reconciled);
  const selections = entries.map(parseSelection);
  return withOperations(reconciled, entries, normalizeOperations(model, selections, new Set(reconciled.entities.map((entity) => entity.logicalName))));
}

export function requireCsdlSource(getCsdlText: (() => Promise<string>) | undefined): () => Promise<string> {
  if (getCsdlText === undefined) throw fail('configuration', 'CODEGEN_CONNECTION_MISSING', 'Selecting operations needs a metadata source that can retrieve the CSDL document.');
  return getCsdlText;
}
