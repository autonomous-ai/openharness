/** Where the seconds between the person's last word and Chief's first went, from what each step says of itself. */
import type { Brief, Took } from './protocol.js'

const sum = (parts: ReadonlyArray<{ ms: number }>): number => parts.reduce((all, one) => all + one.ms, 0)

/** The words of the person that [said] answers, and each time the model was asked on the way. */
export function answerOf(said: Brief, brief: (id: string) => Brief | undefined): { heard?: Brief; talks: Brief[] } {
  const talks: Brief[] = []
  let at: Brief | undefined = said
  for (let hops = 0; at && at.kind !== 'heard' && hops < 10; hops += 1) {
    const from: Brief[] = (at.from ?? []).flatMap((id) => brief(id) ?? [])
    at = from.find((one) => one.kind === 'talk') ?? from.find((one) => one.kind === 'heard')
    if (at?.kind === 'talk') talks.unshift(at)
  }
  return { ...(at?.words !== undefined ? { heard: at } : {}), talks }
}

export function tookFrom(said: Brief, brief: (id: string) => Brief | undefined): Took | null {
  const { heard, talks } = answerOf(said, brief)
  return heard ? tookOf(heard, talks, said) : null
}

type Part = 'heard' | 'thought' | 'voice'
const PARTS = new Map<string, Part>([['Your words made out', 'heard'], ['Its voice made', 'voice'], ['Sent to the Pro', 'voice']])
/** The same in three parts, which are all of the person's wait. Undefined for a step from before its voice was timed. */
export function partsOf(took: Took | null): Record<Part, number> | undefined {
  if (!took || took.without) return undefined
  const all = { heard: 0, thought: 0, voice: 0 }
  for (const { what, ms } of took.parts) all[PARTS.get(what) ?? 'thought'] += ms
  return all
}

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
