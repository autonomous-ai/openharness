/** What a run rang and answered, read back from its trace: a past run's trace is what the climb has of it. */
import { asked, commandsIn } from './codexRules.js'
import type { Turn } from './parse.js'
import { type Ring, ringOf } from './stage.js'

/** The calls that run a command: Claude's Bash, and Codex's, typed or from a source. */
const RUNS = new Set(['Bash', 'exec_command', 'write_stdin', 'exec'])
/** The runner puts this turn between a two-turn run's turns. */
const isMark = (turn: Turn): boolean => turn.role === 'system' && turn.content === 'turn 2'

/** Whether the call holds a command that ran, as Claude's Bash and a Codex item do (lib/codexRollout.ts); a Codex call
 *  that left no item, or a script's source, only asked for one. */
function ran(call: Turn): boolean {
  try {
    return typeof JSON.parse(call.content)?.command === 'string'
  } catch {
    return false
  }
}

/** The rings with a line, in trace order. A command the trace shows is taken as run with exit 0: the trace has no exit. */
export function ringsIn(trace: Turn[]): Ring[] {
  const mark = trace.findIndex(isMark)
  const turns = mark === -1 ? [trace] : [trace.slice(0, mark), trace.slice(mark + 1)]
  return turns.flatMap((one, i) => {
    const calls = one.filter((call) => call.role === 'tool_call' && RUNS.has(call.name ?? ''))
    const of = (some: Turn[]) => some.flatMap((call) => ringsOf(call, i === 0 ? 1 : 2))
    // A Codex script's command shows in its source and again in the item it left, so each ring is read once: from what
    // ran when that rang, else from what was only asked for, as lib/grade.ts's firstOf reads a step.
    const sure = of(calls.filter(ran))
    return sure.length ? sure : of(calls.filter((call) => !ran(call)))
  })
}

function ringsOf(call: Turn, turn: 1 | 2): Ring[] {
  return asked(call).commands.flatMap((line) => commandsIn(line, '')).flatMap(({ words }) => {
    // A word quoted whole, as in `echo "harness device notify x"`, is one word, so it rings nothing.
    const at = words.findIndex((word, i) => word === 'harness' && words[i + 1] === 'device' && words[i + 2] === 'notify')
    if (at === -1) return []
    const ring = ringOf(words.slice(at + 1), { turn, code: 0 })
    return ring.line === null ? [] : [ring]
  })
}

/** The last thing the agent said before the follow-up, or before the end of a one-turn run. */
export function answerIn(trace: Turn[]): string | null {
  const mark = trace.findIndex(isMark)
  const first = mark === -1 ? trace : trace.slice(0, mark)
  return first.findLast((turn) => turn.role === 'assistant' && turn.content.trim() !== '')?.content ?? null
}
