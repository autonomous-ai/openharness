/** What a run rang and answered, read back from its trace: a past run's trace is what the climb has of it. */
import { asked, commandsIn } from './codexRules.js'
import type { Turn } from './parse.js'
import { type Ring, ringOf } from './stage.js'

/** The calls that run a command: Claude's Bash, and Codex's, typed or from a source. */
const RUNS = new Set(['Bash', 'exec_command', 'write_stdin', 'exec'])
/** The runner puts this turn between a two-turn run's turns. */
const isMark = (turn: Turn): boolean => turn.role === 'system' && turn.content === 'turn 2'

/** The rings with a line, in trace order. A command the trace shows is taken as run with exit 0: the trace has no exit. */
export function ringsIn(trace: Turn[]): Ring[] {
  const rings: Ring[] = []
  let turn: 1 | 2 = 1
  for (const one of trace) {
    if (isMark(one)) turn = 2
    if (one.role !== 'tool_call' || !RUNS.has(one.name ?? '')) continue
    for (const { words } of asked(one).commands.flatMap((line) => commandsIn(line, ''))) {
      // A word quoted whole, as in `echo "harness device notify x"`, is one word, so it rings nothing.
      const at = words.findIndex((word, i) => word === 'harness' && words[i + 1] === 'device' && words[i + 2] === 'notify')
      if (at === -1) continue
      const ring = ringOf(words.slice(at + 1), { turn, code: 0 })
      if (ring.line !== null) rings.push(ring)
    }
  }
  return rings
}

/** The last thing the agent said before the follow-up, or before the end of a one-turn run. */
export function answerIn(trace: Turn[]): string | null {
  const mark = trace.findIndex(isMark)
  const first = mark === -1 ? trace : trace.slice(0, mark)
  return first.findLast((turn) => turn.role === 'assistant' && turn.content.trim() !== '')?.content ?? null
}
