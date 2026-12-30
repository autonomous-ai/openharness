/** Every agent has a voice of its own, and keeps it: a line of `settings.jsonl`, the same on every computer of theirs. The voices are in chief/voices.ts. */
import type { Book, Line } from '../../shared/book.js'

export interface Voices {
  /** The voice of [agent], given to it now where it has none: the one that the fewest of [agents] have. */
  of(agent: string, agents: readonly string[]): string | undefined
  /** Another computer's lines are in the file. */
  shared(): void
}
export function openVoices(book: Book, all: readonly string[]): Voices {
  const has = new Map<string, { voice: string; w: string; on: string }>()
  const is = (agent: string, one: { voice: string; w: string; on: string }): void => { const was = has.get(agent); if (!was || one.w > was.w || (one.w === was.w && one.on > was.on)) has.set(agent, one) }
  const read = (): void => book.news('settings', (line: Line) => { if (typeof line.voice === 'string' && typeof line.agent === 'string') is(line.agent, { voice: line.voice, w: line.w, on: line.on }) })
  read()
  return {
    of(agent, agents) {
      const own = has.get(agent)?.voice
      // One that is no more on the list goes to another.
      if (own !== undefined && all.includes(own)) return own
      if (!all.length) return undefined
      const count = (voice: string): number => agents.filter((id) => id !== agent && has.get(id)?.voice === voice).length
      const voice = all.reduce((best, one) => (count(one) < count(best) ? one : best)), { w, on } = book.write('settings', { agent, voice }, has.get(agent)?.w)
      is(agent, { voice, w, on })
      return voice
    },
    shared: read,
  }
}
