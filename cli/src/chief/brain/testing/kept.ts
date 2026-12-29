/**
 * Events Listen kept, read again by a clock of their own: what Think's replay, its made-up cases and its tests run on.
 * No product code loads this.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ChiefAgent, ChiefChange, ChiefMessage, ChiefState, Reader } from '../../types.js'

export interface Kept {
  machines: ReturnType<Reader['machines']>
  /** As they stand at the end. What they were before is made out from their messages. */
  agents: ChiefAgent[]
  /** By agent, oldest first. */
  messages: Map<string, ChiefMessage[]>
}

/** With nothing written for this long after an agent's own words, its turn had ended. */
const QUIET_MS = 10 * 60_000

/** Chief's own folder, or its `events/`: `<machine>/<agent>.jsonl`, with `state.json` beside `events/` for who they are. */
export function readKept(folder: string): Kept {
  const events = existsSync(join(folder, 'events')) ? join(folder, 'events') : folder
  const state = [join(dirname(events), 'state.json'), join(events, 'state.json')].find((f) => existsSync(f))
  const known = state ? JSON.parse(readFileSync(state, 'utf8')) as { machines?: Kept['machines']; agents?: ChiefAgent[] } : {}
  const agents: ChiefAgent[] = []
  const messages = new Map<string, ChiefMessage[]>()
  for (const machine of readdirSync(events).filter((f) => statSync(join(events, f)).isDirectory())) {
    for (const file of readdirSync(join(events, machine)).filter((f) => f.endsWith('.jsonl'))) {
      const id = file.slice(0, -'.jsonl'.length)
      const said = readFileSync(join(events, machine, file), 'utf8').split('\n').flatMap((line) => {
        try { return line ? [JSON.parse(line) as ChiefMessage] : [] } catch { return [] /* a line cut short by a crash */ }
      })
      if (!said.length) continue
      messages.set(id, said)
      agents.push(known.agents?.find((a) => a.id === id) ?? {
        id, machine, machineName: known.machines?.find((m) => m.id === machine)?.name ?? machine, name: '', engine: 'an agent', folder: '',
        state: 'idle', last: 0, answered: 0, person: 0, personAt: '', at: said.at(-1)!.at,
      })
    }
  }
  return { machines: known.machines ?? [], agents, messages }
}

const time = (m: ChiefMessage) => Date.parse(m.at)
const toAgent = (m: ChiefMessage) => m.from === 'person' || m.from === 'other'
/** A question on its screen, as Listen writes one: the question, then its options. */
const onScreen = (text: string) => /\?\s*(\n- .+){2,}$/.test(text.trim())

/** Whether its turn ended with message [i]: its own words, and then nothing until someone spoke to it or a long quiet. */
export function endsTurn(messages: ChiefMessage[], i: number): boolean {
  const m = messages[i]!
  const next = messages[i + 1]
  return (m.from === 'agent' || m.from === 'harness') && (!next || toAgent(next) || time(next) - time(m) > QUIET_MS)
}

export interface Clock {
  reader: Reader
  now(): number
  /** Moves on to [at], and tells those who follow what was written on the way. */
  go(at: number): void
  /** When the first and the last message were written. */
  from: number
  to: number
}

/** A Reader that knows only what was written by its clock, which starts at [at]: what is older was read before. */
export function clock({ machines, agents, messages }: Kept, at = -Infinity): Clock {
  const all = [...messages.values()].flat().map(time)
  let now = at
  const upTo = new Map<string, number>()
  const count = (id: string) => { const said = messages.get(id) ?? []; let n = upTo.get(id) ?? 0; while (n < said.length && time(said[n]!) <= now) n++; return n }
  const move = () => { for (const a of agents) upTo.set(a.id, count(a.id)) }
  move()
  const known = (id: string) => (messages.get(id) ?? []).slice(0, upTo.get(id) ?? 0)
  const newest = (said: ChiefMessage[], is: (m: ChiefMessage) => boolean) => said.findLast(is)?.n ?? 0

  const stand = (a: ChiefAgent): ChiefAgent => {
    const said = messages.get(a.id) ?? []
    const read = known(a.id)
    const last = read.at(-1)
    const over = read.length === said.length
    let state: ChiefState = 'working'
    if (over) state = a.state
    else if (last && endsTurn(said, read.length - 1)) state = last.from === 'agent' && onScreen(last.text) ? 'asking' : last.from === 'harness' ? 'failed' : 'idle'
    const [question, ...options] = state === 'asking' && last ? last.text.trim().split('\n- ') : []
    return {
      ...a, state, last: last?.n ?? 0, answered: newest(read, toAgent), person: newest(read, (m) => m.from === 'person'),
      personAt: read.findLast((m) => m.from === 'person')?.at ?? '', at: last?.at ?? a.at,
      question: over ? a.question : question ? { id: `q${last!.n}`, text: question, options } : undefined,
    }
  }
  // An agent is there from its first message on.
  const standing = () => agents.filter((a) => upTo.get(a.id)).map(stand)

  const followers = new Set<(change: ChiefChange) => void>()
  const reader: Reader = {
    agents: standing,
    presence: () => ({ there: true, since: new Date(0).toISOString() }) as ReturnType<Reader['presence']>, followPresence: () => () => {}, line: () => {},
    agent: (id) => standing().find((a) => a.id === id),
    runs: async () => 0,
    // As Listen's own: with `after` the first ones past that number, else the newest.
    read: async (id, { before = Infinity, after, limit = 50 } = {}) => {
      const near = known(id).filter((m) => m.n < before && m.n > (after ?? 0))
      return after === undefined ? near.slice(-limit) : near.slice(0, limit)
    },
    search: async (words, { agent, since, limit = 20, said } = {}) => {
      const want = words.toLowerCase().split(/\s+/).filter(Boolean)
      return standing().filter((a) => !agent || a.id === agent)
        .flatMap((a) => known(a.id).filter((m) => (!since || m.at >= since) && !(said && ['tool', 'harness'].includes(m.from)) && want.every((w) => m.text.toLowerCase().includes(w))).map((message) => ({ agent: a, message })))
        .sort((a, b) => time(b.message) - time(a.message)).slice(0, limit)
    },
    follow: (changed) => { followers.add(changed); return () => followers.delete(changed) },
    machines: () => machines,
    accounts: () => [],
    close: async () => {},
  }
  return {
    reader,
    now: () => now,
    // One by one: a real log has 130,000 of them, and no call takes so many arguments.
    from: all.reduce((a, b) => Math.min(a, b), Infinity),
    to: all.reduce((a, b) => Math.max(a, b), -Infinity),
    go: (to) => {
      const before = new Map(upTo)
      now = to
      move()
      for (const a of agents) {
        const had = before.get(a.id) ?? 0
        const has = upTo.get(a.id)!
        if (has === had) continue
        const said = messages.get(a.id)!
        const change: ChiefChange = { agent: stand(a), messages: said.slice(had, has), ended: endsTurn(said, has - 1) }
        for (const tell of followers) tell(change)
      }
    },
  }
}
