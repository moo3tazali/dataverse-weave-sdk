/**
 * Ribbon command context: the primary control (a form or a grid control) and the selected item ids. A grid primary control also yields the grid handle.
 */
import { has } from './host.js';
import { xrmError, invalidArgument } from './errors.js';
import { guidOf } from './values.js';
import { createGrid } from './grid.js';

type Rec = Readonly<Record<string, unknown>>;

export function commandContext(primaryControl: unknown, selectedItemIds?: unknown): Rec {
  let grid: Rec | undefined;
  if (has(primaryControl, 'getGrid')) grid = createGrid(primaryControl);
  else if (!has(primaryControl, 'getAttribute')) throw xrmError('HOST_CONTEXT_INVALID', 'commandContext');
  if (selectedItemIds !== undefined && !Array.isArray(selectedItemIds)) throw invalidArgument('commandContext');
  const ids = (selectedItemIds ?? []) as readonly unknown[];
  const normalized = ids.map((id) => {
    const guid = typeof id === 'string' ? guidOf(id) : undefined;
    if (guid === undefined) throw invalidArgument('commandContext');
    return guid;
  });
  return Object.freeze({ grid, selectedItemIds: Object.freeze(normalized) });
}
