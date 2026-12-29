/** Where the seconds between the person's last word and Chief's first went, from what each step says of itself. */
import type { Brief, Took } from './protocol.js'

const sum = (parts: ReadonlyArray<{ ms: number }>): number => parts.reduce((all, one) => all + one.ms, 0)

/** [talks]: each time the model was asked on the way. Null while Chief has not begun to say it. */
export function tookOf(heard: Brief, talks: Brief[], said: Brief): Took | null {
  const [first, ...rest] = heard.spent ?? []
  // The first is the person speaking, which nobody waits for. Steps from before this was written began with their words.
  const spoke = first && rest.length ? first.ms : 0
  const made = heard.spent ? (heard.ms ?? 0) - spoke : 0
  const known = Date.parse(heard.at) + spoke + made
  const between = Date.parse(said.at) - known
  if (between < 0) return null
  const parts: Took['parts'] = []
  const add = (what: string, ms: number): void => {
    const had = parts.find((one) => one.what === what)
    if (had) had.ms += ms; else if (ms > 0) parts.push({ what, ms })
  }
  add('Your words made out', made)
  // Begun on a pause: what it did before they were done, nobody waited for.
  const early = Math.max(0, known - Date.parse(talks[0]?.at ?? heard.at))
  let ahead = talks[0]?.early ? early : 0
  // What is said may be said before the model is done: no more is counted than there was.
  let left = between
  const part = (what: string, ms: number): void => {
    const before = Math.min(Math.max(0, ms), ahead), is = Math.min(Math.max(0, ms) - before, left)
    ahead -= before
    left -= is
    add(what, is)
  }
  let asked = 0
  for (const run of talks.flatMap((talk) => talk.runs ?? [])) {
    if (asked++) { part('The model asked again', (run.waited ?? 0) + run.ms); continue }
    part('Waited for the model', run.waited ?? 0)
    if (run.tools) { part('The model', run.ms - run.tools); part('Its tools', run.tools) } else {
      part('To the model\'s first word', run.first ?? 0)
      part(run.first === undefined ? 'The model' : 'The rest of its words', run.ms - (run.first ?? 0))
    }
  }
  add('Chief\'s own code', left)
  for (const { what, ms } of said.spent ?? []) add(what, ms)
  return { ms: made + between + sum(said.spent ?? []), parts, ...(talks[0]?.early && early > 0 ? { early } : {}), ...(said.spent ? {} : { without: 'voice' as const }) }
}
