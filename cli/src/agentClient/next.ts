/**
 * What every agent verb ends with (docs/design/2026-10-15-agent-experience.md, part 2): the step to take next, and
 * when to take it, so an agent is never left to guess. `--json` carries the same steps as `next`.
 */
import { shownOneLine } from '../lib/cleanText.js'

/** A command to run and when to pick it, or something only words can say ("tell the person …"). */
export type NextStep = { run: string; when: string } | { tell: string }

/** `Next: <command>  (<when>)`, then `  or: …` for the other choices; null when there is nothing next. A step carries
 *  outside words (a held sentence, a machine's or harness's name), each said on its one line (`shownOneLine`): a line
 *  break in them would read as a step of its own. `--json` keeps the steps as they are. */
export function formatNext(steps: readonly NextStep[]): string | null {
  if (!steps.length) return null
  return steps.map((step, i) => `${i ? '  or:' : 'Next:'} ${'run' in step ? `${shownOneLine(step.run)}  (${shownOneLine(step.when)})` : shownOneLine(step.tell)}`).join('\n')
}
