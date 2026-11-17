/** Canonical JSON: sorted object keys, two-space indent, trailing newline. Identical input → identical bytes. */
export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

/** Compact canonical form for fingerprint inputs. */
export function canonicalCompact(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareCodeUnits)) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) result[key] = sortKeys(entry);
    }
    return result;
  }
  return value;
}

/** Locale-independent ordinal comparison. */
export function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
