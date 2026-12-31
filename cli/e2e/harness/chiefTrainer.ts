/**
 * Where a person's decision model learns and is asked, as the Harness server has it for whoever is signed in (backend/src/routes/chiefDecide.ts, with
 * devices/harness-pro/training/serve.py behind it): a night of theirs takes its time, and what is asked gets how likely each letter is. What that model
 * would choose a story says. `FakeBackend.decides`: the account of that backend is the one person here.
 *
 *     GET  state   {"ready", "learning"}, and after a night when it was, what it learned from, and how often it had their call
 *     PUT  calls   {"zone", "knew", "calls"}: 202, and it learns. How many Chief knew it says back
 *     POST pick    {"asked"}, the question once for each order of its options: {"letters"}; 409 where no model is used
 *     DELETE forget   all that was learned of them is gone, and what it learns from now
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { gunzipSync } from 'node:zlib'
import { OWN_WAY } from '../../src/chief/decide/recall.js'

export interface Call { id: string; question: string; options: string[]; /** Null: in a way of their own. */ call?: number | null; [field: string]: unknown }
/** [texts]: all that it was asked, an order of the options each. */
export interface Asked { question: string; options: string[]; texts: string[]; at: number }
/** So many of the newest judge it, and fewer than so many of them judge nothing (training/nightly.py). */
const HELD = 0.4, ENOUGH = 40
const optionsIn = (text: string): string[] => [...text.matchAll(/^[A-Z]\. (.*)$/gm)].map(([, option]) => option!)

export class ChiefTrainer {
  /** What their model would choose, in the option's own words, how sure it is, and how likely it finds a way of their own. Undefined: it has no idea, and says so by its numbers. */
  picks: (asked: Pick<Asked, 'question' | 'options'>) => { option: string; sure: number; own?: number } | undefined = () => undefined
  /** How long a night takes, and whether the model that came of it is better than recalling. */
  nightMs = 1_000
  isBetter = true
  /** How long an answer of it takes. */
  answerMs = 0
  /** Out of reach: every connection is cut. Or it answers so. Or a pick is no answer. */
  isDown = false
  status?: number
  says?: 'no letters' | 'a page' | 'half of it'
  /** Each night that began, with what was sent for it. */
  readonly nights: Array<{ at: number; zone: string; knew: number; calls: Call[] }> = []
  readonly asked: Asked[] = []
  /** How often it was asked where it stands. */
  states = 0
  /** How often it was told to forget them. */
  forgotten = 0
  private isLearning = false
  private night?: NodeJS.Timeout
  private last?: Record<string, unknown>
  private numbers?: Record<string, unknown>
  private of?: string
  /** [isReady]: a model of theirs is in use, from the start as if it had learned from them for weeks. [now]: its clock. */
  constructor(public isReady = false, private readonly now: () => number = Date.now) {}

  /** They were here before: when it last learned from their calls, from how many, and how new these were. */
  knows(last: { at: string; calls: number; newest: string }): void { this.last = last }
  close(): void { clearTimeout(this.night) }

  async answer(req: IncomingMessage, res: ServerResponse, what: string): Promise<void> {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part as Buffer)
    if (this.isDown) { req.socket.destroy(); return }
    const say = (status: number, said: object): void => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(said)) }
    if (this.status) return say(this.status, { error: 'not now' })
    const as = `${req.method} ${what}`, body: unknown = parts.length ? JSON.parse(gunzipSync(Buffer.concat(parts)).toString('utf8')) : undefined
    if (as === 'GET state') { this.states++; return say(200, this.state()) }
    if (as === 'DELETE forget') {
      clearTimeout(this.night)
      this.forgotten++
      this.isReady = this.isLearning = false
      this.last = this.numbers = this.of = undefined
      return say(200, this.state())
    }
    if (as === 'PUT calls') {
      const { zone, knew, calls } = body as { zone: string; knew: number; calls: Call[] }
      // What cannot be learned from is no call: a question, options, and which of them it was.
      if (!Array.isArray(calls) || !zone || !calls.some((one) => one.question && Array.isArray(one.options) && one.options[one.call ?? -1] !== undefined)) return say(400, { error: 'no calls' })
      this.learn(zone, knew, calls)
      return say(202, this.state())
    }
    if (as !== 'POST pick') return say(404, { error: 'not here' })
    if (!this.isReady) return say(409, { error: 'no model is used for them' })
    const texts = (body as { asked: Array<Array<{ content: string }>> }).asked.map((messages) => messages.at(-1)!.content)
    const its = { question: /^Question: (.*)$/m.exec(texts[0]!)?.[1] ?? '', options: optionsIn(texts[0]!), texts, at: Date.now() }, pick = this.picks(its)
    this.asked.push(its)
    const letters = texts.map((text) => {
      const laid = optionsIn(text), named = (pick ? 1 : 0) + (pick?.own === undefined ? 0 : 1), rest = Math.max(0, 1 - (pick?.sure ?? 0) - (pick?.own ?? 0)) / Math.max(1, laid.length - named)
      const sure = (option: string | undefined): number => (option === undefined ? 0 : option === pick?.option ? pick.sure : option === OWN_WAY && pick?.own !== undefined ? pick.own : rest)
      return Array.from({ length: 26 }, (_, place) => Math.log(Math.max(sure(laid[place]), 1e-6)))
    })
    await new Promise((done) => setTimeout(done, this.answerMs))
    if (this.says === 'a page') { res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Welcome</html>'); return }
    if (this.says === 'half of it') { res.writeHead(200, { 'content-type': 'application/json', 'content-length': '4000' }); res.write('{"letters":[['); setTimeout(() => res.destroy(), 100); return }
    say(200, this.says === 'no letters' ? {} : { letters })
  }

  private state(): object { return { ready: this.isReady, learning: this.isLearning, ...this.last, ...this.numbers } }
  /** One night after the other: what comes meanwhile is learned next. */
  private learn(zone: string, knew: number, calls: Call[]): void {
    this.nights.push({ at: Date.now(), zone, knew, calls })
    this.isLearning = true
    clearTimeout(this.night)
    this.night = setTimeout(() => {
      // A decision has a line for each time that more of it was known, the last of them with the answer.
      const its = new Map<string, Call>()
      for (const line of calls) its.set(line.id, { ...its.get(line.id), ...line })
      const answered = [...its.values()].filter(({ call }) => call !== undefined), held = Math.floor(answered.filter(({ call }) => call !== null).length * HELD), of = JSON.stringify(answered)
      this.isLearning = false
      this.last = { at: new Date(this.now()).toISOString(), calls: answered.length, knew, newest: answered.map(({ called, t }) => String(called ?? t)).sort().at(-1) }
      if (held < ENOUGH || this.of === of) return
      this.of = of
      this.isReady = this.isBetter
      this.numbers = { right: Math.round(held * 0.82), of: held, recalled: Math.round(held * (this.isBetter ? 0.79 : 0.84)) }
    }, this.nightMs)
  }
}
