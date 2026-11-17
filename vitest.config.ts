import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

// Worker pool cap, derived from the CPU count: max(1, min(4, cpus - 1)). The codegen suites are filesystem-bound: many
// tests run several full generations, each with ancestry checks, fsync and reads of generated files. On Windows, the
// default pool (cpus - 1) lets those filesystem waits stack up across workers, so tests near the 5 s default budget
// time out intermittently. Measured on the codegen folder: the default pool gave 9 to 12 timeouts per run in 100 s;
// four workers gave 0 failures in 83 s on a many-core machine. Measured on the windows-latest CI runner (2 logical
// CPUs, full production suite of 5437 tests): a fixed maxWorkers of 4 oversubscribed it and gave 5 timeouts in 177 s;
// with cpus - 1 capped at 4 that runner gets one worker and all tests pass (272 s). The cap is a scheduling choice,
// not a timeout change; assertions and budgets are untouched.
//
// testTimeout is Windows only: 15 s there, the 5 s default elsewhere. The codegen filesystem tests (real generations
// with fsync, ACL and ancestry checks) cost about 5x more on the 2-CPU windows-latest runner: up to 5.3 s with one
// worker, against at most about 1.4 s on Linux and macOS in the same CI run (run 42276109611). Eight different codegen
// tests timed out across four Windows runs, so per-test timeouts do not converge. This timeout is a hang guard, not a
// performance assertion; performance budgets are separate gates. Linux and macOS keep the 5 s default.
export default defineConfig({
  test: {
    maxWorkers: Math.max(1, Math.min(4, availableParallelism() - 1)),
    testTimeout: process.platform === 'win32' ? 15_000 : 5_000,
  },
});
