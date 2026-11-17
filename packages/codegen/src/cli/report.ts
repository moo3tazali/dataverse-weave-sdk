import type { Comparison } from '../diff/compare.js';
import type { DesiredState } from '../emit/plan.js';

const MAX_LISTED = 200;

/** Deterministic, secret-free report of a comparison. `verbose` adds semantic and per-file detail. */
export function formatComparison(comparison: Comparison, desired: DesiredState, verbose: boolean): string {
  const lines: string[] = [];
  if (verbose) {
    if (comparison.baseline === 'invalid') lines.push('baseline: the committed snapshot is unreadable; showing the full schema as new');
    else if (comparison.baseline === 'none') lines.push('baseline: no committed snapshot');
    const breaking = comparison.semantic.filter((entry) => entry.breaking).length;
    lines.push(`schema changes: ${comparison.semantic.length}${breaking > 0 ? ` (${breaking} breaking)` : ''}`);
    for (const entry of comparison.semantic.slice(0, MAX_LISTED)) lines.push(`  ${entry.breaking ? '!' : ' '} ${entry.category} ${entry.subject}${entry.detail ? `: ${entry.detail}` : ''}`);
    if (comparison.semantic.length > MAX_LISTED) lines.push(`  … ${comparison.semantic.length - MAX_LISTED} more`);
    lines.push(`files: ${comparison.changes.length} change(s)`);
    for (const change of comparison.changes.slice(0, MAX_LISTED)) lines.push(`  ${change.action} ${change.area}:${change.path}`);
    if (comparison.changes.length > MAX_LISTED) lines.push(`  … ${comparison.changes.length - MAX_LISTED} more`);
  }
  for (const conflict of comparison.conflicts.slice(0, MAX_LISTED)) lines.push(`conflict ${conflict.kind} ${conflict.area}:${conflict.path}`);
  for (const blocker of comparison.blockers) lines.push(`blocked ${blocker.code}: ${blocker.message}`);
  // `file-image-not-emitted` is a legacy reason kept readable in old snapshots: File/Image columns are now described by the `binary` section.
  const unemitted = desired.ir.diagnostics.filter((entry) => entry.reason !== 'file-image-not-emitted');
  if (unemitted.length > 0) {
    const byReason = new Map<string, number>();
    for (const entry of unemitted) byReason.set(entry.reason, (byReason.get(entry.reason) ?? 0) + 1);
    lines.push(`not emitted: ${[...byReason].sort(([left], [right]) => (left < right ? -1 : 1)).map(([reason, count]) => `${count} ${reason}`).join(', ')} (see the snapshot diagnostics)`);
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}
