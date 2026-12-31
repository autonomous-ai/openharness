/**
 * The agents of one computer as the brain knows them, made of their rows and of the words that are kept: the same for this
 * computer's own (own/states.ts, own/own.ts) and for another's (others.ts). Whoever has the news gives the words first and
 * the row after them, so an agent that is done has its last words by then.
 */
import type { AgentRow } from '../shared/words.js'
import type { ChiefAgent, ChiefChange, ChiefMessage } from '../types.js'
import type { Kept } from './kept.js'

export interface AgentsDeps {
  kept: Pick<Kept, 'find' | 'read'>
  /** [change] is on disk by then. */
  changed(change: ChiefChange): void
  /** What was taken for the person's last word to an agent, at [was], was a program's (presence.ts `tookBack`). */
  tookBack(was: string): void
}

/** [runs]: the commands it still runs though its turn is over. [isMet]: it has had a row since Chief started. */
interface One { agent: ChiefAgent; told: { state?: ChiefAgent['state']; question?: string }; runs: number; isMet: boolean }

const isToIt = ({ from, program }: ChiefMessage): boolean => from === 'person' || (from === 'other' && !program)

export class Agents {
  private readonly all = new Map<string, One>()
  /** Of an agent that has no row yet, the first number of what it said meanwhile. */
  private readonly early = new Map<string, number>()

  constructor(private readonly machine: { readonly id: string; name: string }, private readonly deps: AgentsDeps) {}

  list(): ChiefAgent[] { return [...this.all.values()].map(({ agent }) => agent) }
  get(id: string): ChiefAgent | undefined { return this.all.get(id)?.agent }
  /** How many commands an agent still runs though its turn is over. Null for one that is not known. */
  runs(id: string): number | null { return this.all.get(id)?.runs ?? null }

  rename(name: string): void {
    this.machine.name = name
    for (const { agent } of this.all.values()) agent.machineName = name
  }

  /** One known from before Chief started, with what is kept of it by now. */
  resume(agent: ChiefAgent): void {
    const { question: _, ...rest } = agent, its: ChiefAgent = { ...rest, machine: this.machine.id, machineName: this.machine.name }
    this.recount(its)
    this.all.set(its.id, { agent: its, told: { state: its.state }, runs: 0, isMet: false })
  }

  /** Every agent that runs has had its row: one from before that has none runs no more. */
  met(): void {
    for (const one of this.all.values()) if (!one.isMet && one.agent.state !== 'stopped') { one.agent.state = 'stopped'; this.tell(one, []) }
  }

  /** How it stands now. */
  row(row: AgentRow): void {
    const { id, name, engine, engineId, folder, state, question, startedBy, conversation, background, app, at } = row, known = this.all.get(id)
    const was = known?.agent, isNew = !known
    const agent: ChiefAgent = {
      ...(was ?? { last: 0, answered: 0, person: 0, personAt: '' }),
      id, machine: this.machine.id, machineName: this.machine.name, name, engine, folder, state, at: was && was.at > at ? was.at : at,
      engineId, conversation, startedBy, question, app,
    }
    for (const key of ['engineId', 'conversation', 'startedBy', 'question', 'app'] as const) if (agent[key] === undefined) delete agent[key]
    if (isNew) this.recount(agent)
    const one: One = { agent, told: known?.told ?? {}, runs: background?.count ?? 0, isMet: true }
    this.all.set(id, one)
    const first = this.early.get(id)
    this.early.delete(id)
    if (first === undefined) { this.tell(one, []); return }
    // Its newest turn is news. What it said before that is there to be read.
    const said = this.deps.kept.read(this.machine.id, id, { after: first - 1, limit: Infinity }), asked = said.findLastIndex(isToIt)
    this.tell(one, said.slice(Math.max(0, asked)))
    if (asked > 0) this.deps.changed({ agent: structuredClone(agent), messages: said.slice(0, asked), ended: false, older: true })
  }

  /** It said [messages], oldest first, which are kept already; and the lines [tookBack] are not the person's after all. */
  words(id: string, messages: ChiefMessage[], tookBack: readonly number[] = []): void {
    const one = this.all.get(id)
    if (!one) { if (messages.length && !this.early.has(id)) this.early.set(id, messages[0]!.n); return }
    const { agent } = one, was = agent.personAt
    for (const message of messages) {
      agent.last = Math.max(agent.last, message.n)
      if (isToIt(message)) agent.answered = message.n
      if (message.from === 'person') { agent.person = message.n; agent.personAt = message.at }
      if (message.at > agent.at) agent.at = message.at
    }
    if (tookBack.length) {
      agent.person = agent.answered = 0
      agent.personAt = ''
      this.recount(agent)
      if (was && agent.personAt !== was) this.deps.tookBack(was)
    }
    this.tell(one, messages)
  }

  /** It was deleted, and its words here with it. */
  gone(id: string): void {
    const one = this.all.get(id)
    this.all.delete(id)
    this.early.delete(id)
    if (one) this.deps.changed({ agent: { ...one.agent, state: 'gone' }, messages: [], ended: false })
  }

  /** The newest message of it, to it and from the person, as its file has them. What the file has no more stays as it was. */
  private recount(agent: ChiefAgent): void {
    const { kept } = this.deps, { id } = agent, newest = (test: (line: ChiefMessage) => boolean): ChiefMessage | null => kept.find(this.machine.id, id, test)
    agent.last = newest(() => true)?.n ?? agent.last
    agent.answered = newest(isToIt)?.n ?? 0
    const person = newest(({ from }) => from === 'person')
    agent.person = person?.n ?? 0
    if (person) agent.personAt = person.at
  }

  private tell(one: One, messages: ChiefMessage[]): void {
    const { agent, told } = one, question = agent.question?.id, isNews = agent.state !== told.state || question !== told.question
    if (!isNews && !messages.length) return
    const ended = agent.state !== 'working' && (told.state === 'working' || (isNews && (agent.state === 'asking' || agent.state === 'failed')) || messages.some(({ from }) => from === 'agent' || from === 'harness'))
    one.told = { state: agent.state, ...(question ? { question } : {}) }
    this.deps.changed({ agent: structuredClone(agent), messages, ended })
  }
}
