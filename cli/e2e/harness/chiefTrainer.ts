/**
 * The training server as Chief reaches it, behind the relay at `/own` (devices/harness-pro/training/serve.py): who comes with a key and their calls is
 * somebody, a night of theirs takes its time, and what is asked of their model gets how likely each letter is. What that model would choose a story says.
 *
 *     PUT  /v1/calls              {"zone", "calls"}: 202, and it learns
 *     GET  /v1/state              {"ready", "learning"}, and after a night when it was, what it learned from, and how often it had their call
 *     POST /v1/chat/completions   the letters, and `alone`; 401 no such key, 409 no model in use, 503 not now
 */
import type { IncomingMessage, ServerResponse } from 'node:http'

export interface Call { id: string; question: string; options: string[]; call?: number; [field: string]: unknown }
export interface Asked { question: string; options: string[]; at: number }
interface Person { isLearning: boolean; isReady: boolean; night?: NodeJS.Timeout; last?: Record<string, unknown>; numbers?: Record<string, unknown>; of?: string }
/** So many of the newest judge it, and fewer than so many of them judge nothing (training/nightly.py). */
const HELD = 0.4, ENOUGH = 40

export class ChiefTrainer {
  /** What their model would choose, in the option's own words, and how sure it is. Undefined: it has no idea, and says so by its numbers. */
  picks: (asked: Asked) => { option: string; sure: number } | undefined = () => undefined
  /** How long a night takes, whether the model that came of it is better than recalling, and from how sure on one like it may be decided alone. */
  nightMs = 1_000
  isBetter = true
  /** How long one letter of it takes. */
  answerMs = 0
  alone: number | null = 0.93
  /** Out of reach: every connection is cut. Or it answers so. */
  isDown = false
  status?: number
  /** Each night that began, with what was sent for it. */
  readonly nights: Array<{ at: number; zone: string; calls: Call[] }> = []
  readonly asked: Asked[] = []
  /** With which keys it was asked: whose model it is goes by that alone. */
  readonly keys = new Set<string>()
  private readonly people = new Map<string, Person>()
  /** [hasLearned]: whoever comes has a model already, as if it had learned from them for weeks. [now]: its clock. */
  constructor(private readonly hasLearned = false, private readonly now: () => number = Date.now) {}

  /** Whoever has [key] was here before: when it last learned from their calls, from how many, and how new these were. */
  knows(key: string, last: { at: string; calls: number; newest: string }): void { this.people.set(key, { isLearning: false, isReady: false, last }) }
  /** A model of theirs is in use. */
  isReady(key: string): boolean { return this.people.get(key)?.isReady === true }

  close(): void { for (const { night } of this.people.values()) clearTimeout(night) }

  answer(req: IncomingMessage, res: ServerResponse, path: string, body: string): void {
    if (this.isDown) { req.socket.destroy(); return }
    const say = (status: number, said: object): void => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(said)) }
    if (this.status) return say(this.status, { error: 'not now' })
    const key = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1]
    let person = key ? this.people.get(key) : undefined
    if (key) this.keys.add(key)
    if (!person && key && this.hasLearned) this.people.set(key, person = { isLearning: false, isReady: true })
    if (req.method === 'GET' && path === '/v1/state') return say(200, person ? this.stateOf(person) : { ready: false, learning: false })
    if (req.method === 'PUT' && path === '/v1/calls') {
      if (!key) return say(401, { error: 'no such key' })
      const { zone, calls } = JSON.parse(body) as { zone: string; calls: Call[] }
      // What cannot be learned from is no call: a question, options, and which of them it was.
      if (!Array.isArray(calls) || !zone || !calls.some((one) => one.question && Array.isArray(one.options) && one.options[one.call ?? -1] !== undefined)) return say(400, { error: 'no calls' })
      if (!person) this.people.set(key, person = { isLearning: false, isReady: false })
      this.learn(person, zone, calls)
      return say(202, this.stateOf(person))
    }
    if (req.method === 'POST' && path === '/v1/chat/completions') {
      if (!person) return say(401, { error: 'no such key' })
      if (!person.isReady) return say(409, { error: 'no model is used for them' })
      const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }, text = messages.at(-1)!.content
      const laid = [...text.matchAll(/^([A-Z])\. (.*)$/gm)].map(([, letter, option]) => ({ letter: letter!, option: option! })), asked = { question: /^Question: (.*)$/m.exec(text)?.[1] ?? '', options: laid.map(({ option }) => option), at: Date.now() }
      this.asked.push(asked)
      const its = this.picks(asked), rest = (1 - (its?.sure ?? 0)) / Math.max(1, laid.length - (its ? 1 : 0))
      const top = laid.map(({ letter, option }) => ({ token: letter, logprob: Math.log(Math.max(option === its?.option ? its.sure : rest, 1e-6)) })).sort((a, b) => b.logprob - a.logprob)
      const letters = { object: 'chat.completion', model: 'own', alone: this.alone, choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: top[0]?.token }, logprobs: { content: [{ ...top[0], top_logprobs: top }] } }] }
      return void setTimeout(() => say(200, letters), this.answerMs)
    }
    say(404, { error: 'not here' })
  }

  private stateOf({ isReady, isLearning, last, numbers }: Person): object { return { ready: isReady, learning: isLearning, ...last, ...numbers } }
  /** One night after the other: what comes meanwhile is learned next. */
  private learn(person: Person, zone: string, calls: Call[]): void {
    this.nights.push({ at: Date.now(), zone, calls })
    person.isLearning = true
    clearTimeout(person.night)
    person.night = setTimeout(() => {
      // A decision has a line for each time that more of it was known, the last of them with the answer.
      const its = new Map<string, Call>()
      for (const line of calls) its.set(line.id, { ...its.get(line.id), ...line })
      const answered = [...its.values()].filter(({ call }) => call !== undefined && call >= 0), held = Math.floor(answered.length * HELD), of = JSON.stringify(answered)
      person.isLearning = false
      person.last = { at: new Date(this.now()).toISOString(), calls: answered.length, newest: answered.map(({ called, t }) => String(called ?? t)).sort().at(-1) }
      if (held < ENOUGH || person.of === of) return
      person.of = of
      person.isReady = this.isBetter
      person.numbers = { right: Math.round(held * 0.82), of: held, recalled: Math.round(held * (this.isBetter ? 0.79 : 0.84)), alone: this.isBetter && this.alone !== null ? { sure: this.alone, share: 0.46, right: 0.93 } : null }
    }, this.nightMs)
  }
}
