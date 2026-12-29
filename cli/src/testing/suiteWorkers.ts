/**
 * How many workers the unit suite runs its files in (cli/vitest.config.ts).
 *
 * These suites spawn real shells, hooks and tmux helpers with bounded deadlines. One worker per CPU starves those children on
 * busy hosts, so a run takes half the machine's cores: the other half is theirs.
 *
 * A machine several agents share keeps every run to one bound, `HARNESS_TEST_WORKERS` (docs/joining.md, Limits), which
 * `scripts/local-checks.py --run` hands its checks as it hands them PATH. It only lowers the count; anything but a whole
 * number of workers is no bound. Not Vitest's own `VITEST_MAX_WORKERS`, which replaces every count, a `--maxWorkers=1`
 * on the command line included.
 */
import { availableParallelism } from 'node:os'

export function suiteWorkers(machine: number = availableParallelism(), bound = process.env.HARNESS_TEST_WORKERS): number {
  const own = Math.max(1, Math.floor(machine / 2))
  return bound !== undefined && /^[1-9][0-9]{0,3}$/.test(bound) ? Math.min(own, Number(bound)) : own
}
