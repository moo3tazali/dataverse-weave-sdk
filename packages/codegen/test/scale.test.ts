import { describe, expect, it } from 'vitest';
import { buildDesiredState } from '../src/emit/plan.js';
import { irFor } from './helpers.js';
import { scaleEntityName, scaleTenant } from './fixtures/tenant.js';

describe('scale tenant fixture', () => {
  it('normalizes and emits a 25-entity schema deterministically with every entity selected', async () => {
    const names = Array.from({ length: 25 }, (_, index) => scaleEntityName(index));
    const ir = await irFor(scaleTenant(25), names);
    expect(ir.entities).toHaveLength(25);
    expect(ir.diagnostics).toEqual([]);
    const first = buildDesiredState(ir);
    const second = buildDesiredState(await irFor(scaleTenant(25), names));
    expect(second.generationFingerprint).toBe(first.generationFingerprint);
    expect(first.files.size).toBeGreaterThan(25);
    const account = first.files.get(`entities/${scaleEntityName(0)}.ts`)!;
    expect(account).toContain("kind: 'lookup'");
  });

  // Four 100-entity generations (one baseline, three shuffled) exceed the 5 s default under parallel load. The cost is linear in entity count (no quadratic hot spot: about 0.5 s of metadata
  // normalization and emission per generation locally), and V8 coverage roughly doubles it: 6.9-11.7 s locally, 20.4 s on the Linux coverage run of CI run 42190730524, which exceeded the former 20 s budget.
  // 30 s is the coverage budget the gate already declares (sdk/test-selection.json gate.testTimeoutMs).
  it('produces identical bytes for 100 entities regardless of metadata response order', { timeout: 30_000 }, async () => {
    const names = Array.from({ length: 100 }, (_, index) => scaleEntityName(index));
    const baseline = buildDesiredState(await irFor(scaleTenant(100), names));
    for (const seed of [1, 7, 99]) {
      const shuffledRun = buildDesiredState(await irFor(scaleTenant(100), [...names].reverse(), { shuffleSeed: seed }));
      expect(shuffledRun.manifest).toBe(baseline.manifest);
      expect([...shuffledRun.files]).toEqual([...baseline.files]);
    }
  });
});
