/** Chief's neighbours for the specs: agents in memory, and a Pro that keeps what it was given. */
import type { Chances } from '../pause.js'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { searchIn, type Found, type SearchOptions } from '../../listen/search.js'
import type { PageMarks } from '../../shared/book.js'
import type { About, ChiefAccount, ChiefAgent, ChiefChange, ChiefClip, ChiefMessage, ChiefRow, Devices, Mode, Reader } from '../../types.js'
import type { Claimed } from '../claims.js'
import type { Delivery } from '../deliver.js'
import { plain } from '../heard.js'
import { literal } from '../literal.js'
import type { Hands } from '../moment.js'
import { sectionsOf } from '../page.js'
import type { Session } from '../session.js'
import type { Talk } from '../talk.js'
import type { Answering } from '../talk/talking.js'

/** Chief's folder on one computer: what is opened there is `d1-aaa`, `d2-aaa` and on. */
export const folder = (letters = 'aaaaaaaa'): string => {
  const at = mkdtempSync(join(tmpdir(), 'chief-brain-'))
  writeFileSync(join(at, 'book.json'), JSON.stringify({ me: letters }))
  return at
}

/** An order for an agent that they call by its very name, or by two last words of it, as Talk's model hands it to its `tell`; and in [first] what they said before it. */
export function told(heard: string, agents: ReadonlyArray<Pick<ChiefAgent, 'name'>>): { first: string; agents: string[]; message: string; who: string; words: string } | undefined {
  const [, before = '', all = ''] = /^(?:(.+?)[,.;!]? (?:(?:and|then|và|rồi) )?)??((?:tell|ask|have|bảo|nhắn) .+)$/isu.exec(heard.trim().replace(/[.,](?= (?:to|that|là) )/u, '')) ?? []
  // "Okay, tell Shelf to wait" begins as any sentence does. "Yes" is an answer, before the order or behind it.
  const first = /^(?:ok|okay|sure|go ahead|al(?:l )?right|fine|exactly|so|well|and|please|hey|chief|được|rồi)$/iu.test(before) ? '' : before || (/,? and (yes|no)[.!]?$/iu.exec(all)?.[1] ?? '')
  const words = all.split(/(?<=[.!?]) |,? and (?=(?:tell|ask|is|are|did|what|how|yes|no)(?: |[.!]?$))/u)[0]!, rest = words.replace(/^\S+ (?:the )?/iu, '')
  const called = agents.flatMap(({ name }) => name.split(' ').map((_, i, parts) => ({ name, who: parts.slice(i).join(' ') })).filter(({ who }) => who === name || who.includes(' ')))
  const at = (text: string): (typeof called)[number] | undefined => called.filter(({ who }) => new RegExp(`^${literal(who)}[ ,:]`, 'iu').test(text)).sort((a, b) => b.who.length - a.who.length)[0]
  const whom: typeof called = []
  let left = rest
  // "Site, Docs and Shop".
  const next = /^(?:,|and|và|với) /iu
  for (let one = at(left); one; one = next.test(left) ? at(left.replace(next, '')) : undefined) {
    left = left.replace(next, '').slice(one.who.length).trim()
    whom.push(one)
  }
  const own = whom.length && !/^(?:as well|too)[.!]?$/iu.test(left) && left.replace(/^(?:: |(?:one|agent) )?(?:(?:to|that|là) )?/iu, '')
  return own ? { first, agents: whom.map(({ name }) => name), who: whom.map(({ who }) => who).join(' and '), message: `${own[0]!.toUpperCase()}${own.slice(1).replace(/[.!?…]*$/u, '')}${/^(?:how|what|when|who|where)(?= )/iu.test(own) ? '?' : '.'}`, words } : undefined
}
/** Talk's model does what it is there for with such an order, and with an answer before it, and [ask] all else. For specs in which an order is only how they got where they
 *  are: whom the real one takes an order to be for is orderCases.ts's. */
export const obeys = (talk: () => Pick<Talk, 'turn'>, delivery: Pick<Delivery, 'tell' | 'decide'>, agents: () => ChiefAgent[], ask: Session['ask']): Session['ask'] => async (text, options) => {
  const turn = talk().turn() as Partial<Answering> & ReturnType<Talk['turn']>, asked = turn?.asked, its = turn && told(turn.heard, agents())
  // "Yes. Tell Site to stop", to Site's own question, is no yes with an order for another beside it.
  if (its?.first && (!asked || agents().some(({ id, name }) => id === asked.agent && its.agents.includes(name)))) return await ask(text, options)
  const option = asked && (/^(?:no|nope|không)$/iu.test(its?.first ?? '') ? asked.options[asked.no ?? 1] : /^(?:yes|yeah|có)$/iu.test(its?.first ?? '') ? asked.options[asked.yes ?? 0] : undefined)
  if (its?.first && asked) await delivery.decide(turn, { decision: asked.id, option, words: its.first, clear: true })
  let sent = its && await delivery.tell(turn, its)
  // It has nothing for the other one that they named: it says so by the same call once more.
  if (its && sent && !sent.ok && sent.why.includes('call this one again as it was')) sent = await delivery.tell(turn, its)
  return sent?.ok && !turn.left ? { text: '<say></say>', tokens: 1, run: { out: '<say></say>', ms: 1 } } : await ask(text, options)
}

/** Talk's model, asked which sentences would have them think that something went (claims.ts): those that begin so, and those that a spec tells of. */
const SENT = /^(?:sent|done|i told|i['’]ve told|i['’]ll tell|on it|đã (?:gửi|nhắn|hỏi))(?!\p{L})/iu
export const readsSent = (also: (sentence: string, said: string) => boolean = () => false) => async ({ said, sentences }: Claimed): Promise<string[]> => sentences.filter((one) => !SENT.test(one) && !also(one, said))

/** Talk's model, asked at a pause whether they are through (through.ts): [halves] are half sentences, and all else is whole. */
export const readsHalf = (halves: ReadonlySet<string>) => async ({ said }: { said: string }): Promise<Chances> => ({ through: halves.has(said) ? 0.04 : 0.96, telling: 0 })

export class FakeReader implements Reader {
  readonly list = new Map<string, ChiefAgent>()
  readonly said = new Map<string, ChiefMessage[]>()
  readsOutside = false
  /** They were told that it reads other apps: it may. */
  isReadingOutside = false
  readOutside(): void { this.isReadingOutside = true }
  asksAbout?: Reader['asksAbout']
  away: string[] = []
  /** Those of a Harness from before computers told each other what their agents say. */
  old: string[] = []
  private readonly followers = new Set<(change: ChiefChange) => void>()

  constructor(private readonly now: () => number = Date.now) {}

  add(name: string, more: Partial<ChiefAgent> = {}): ChiefAgent {
    const agent: ChiefAgent = {
      id: `${name.toLowerCase().replace(/\W/g, '-')}-0000-4000`, machine: 'm1', machineName: 'Mac 1', name, engine: 'Claude Code', folder: `/work/${name}`,
      state: 'idle', last: 0, answered: 0, person: 0, personAt: '', at: new Date(this.now()).toISOString(), ...more,
    }
    this.list.set(agent.id, agent)
    this.said.set(agent.id, [])
    return agent
  }

  /** One more message in its conversation, and what that changes. */
  write(agent: ChiefAgent, from: ChiefMessage['from'], text: string, more: Partial<ChiefAgent> = {}): ChiefMessage {
    const is = this.list.get(agent.id)!
    const at = new Date(this.now()).toISOString()
    const message: ChiefMessage = { n: is.last + 1, at, from, text }
    this.said.get(agent.id)!.push(message)
    this.change(agent, {
      last: message.n, at, ...(from === 'person' && { person: message.n, personAt: at, answered: message.n }), ...(from === 'other' && { answered: message.n }), ...more,
    }, [message])
    return message
  }

  change(agent: ChiefAgent, more: Partial<ChiefAgent>, messages: ChiefMessage[] = []): void {
    const next = { ...this.list.get(agent.id)!, ...more }
    this.list.set(agent.id, next)
    for (const follower of this.followers) follower({ agent: next, messages, ended: next.state !== 'working' })
  }

  /** Whether the person is there, and who is told as they go and come. */
  is: ReturnType<Reader['presence']> = { there: true, since: new Date(0).toISOString(), lastWord: '' } as ReturnType<Reader['presence']>
  private readonly watchers = new Set<Parameters<Reader['followPresence']>[0]>()
  presence(): ReturnType<Reader['presence']> { return this.is }
  followPresence(told: Parameters<Reader['followPresence']>[0]): () => void { this.watchers.add(told); return () => { this.watchers.delete(told) } }
  goes(is: ReturnType<Reader['presence']>): void { this.is = is; for (const told of this.watchers) told(is) }
  private readonly atDesk = new Set<() => void>()
  followDesk(touched: () => void): () => void { this.atDesk.add(touched); return () => { this.atDesk.delete(touched) } }
  /** Something at the desk is touched, after so long without. */
  touches(): void { this.is = { ...this.is, deskAt: new Date(this.now()).toISOString() }; for (const touched of this.atDesk) touched() }
  private readonly withHands = new Set<(one: Hands) => void>()
  /** The first line of the desk comes at once: they were there a minute ago. */
  followHands(did: (one: Hands) => void): () => void { const at = this.now() - 60_000; did({ touched: at, worked: at, keys: 0, mouse: 0 }); this.withHands.add(did); return () => { this.withHands.delete(did) } }
  /** They type, or are at the mouse, in so many of the last seconds. */
  works(keys: number, mouse = 0): void { for (const did of [...this.withHands]) did({ touched: this.now(), worked: this.now(), keys, mouse }) }
  line(): void {}
  spoke(_at: number): void {}
  used: ChiefAccount[] = []
  accounts(): ChiefAccount[] { return this.used }
  agents(): ChiefAgent[] { return [...this.list.values()] }
  agent(id: string): ChiefAgent | undefined { return this.list.get(id) }
  /** What still runs of an agent whose turn is over: of one in another app nobody can tell (listen/own/outside.ts). */
  readonly still = new Map<string, number | null>()
  async runs(id: string): Promise<number | null> { return this.still.has(id) ? this.still.get(id)! : (this.list.get(id)?.app === undefined ? 0 : null) }
  async read(id: string, { before = Infinity, after, limit = 50, by, since = '' }: Parameters<Reader['read']>[1] = {}): Promise<ChiefMessage[]> {
    const found = (this.said.get(id) ?? []).filter((message) => message.n < before && message.n > (after ?? 0) && (!by || message.from === by) && message.at >= since)
    return after === undefined ? found.slice(-limit) : found.slice(0, limit)
  }
  async search(words: string, options?: SearchOptions): Promise<Found[]> {
    return searchIn(this.agents().flatMap((agent) => this.said.get(agent.id)!.map((message) => ({ agent, message }))), words, options)
  }
  follow(changed: (change: ChiefChange) => void): () => void {
    this.followers.add(changed)
    return () => { this.followers.delete(changed) }
  }
  machines(): ReturnType<Reader['machines']> {
    return [...new Set([...this.agents().map((agent) => agent.machineName), ...this.old])].map((name) => ({ id: name, name, reachable: !this.away.includes(name) && !this.old.includes(name), ...(this.old.includes(name) && { isOld: true as const }) }))
  }
  async close(): Promise<void> { this.followers.clear() }
}

export class FakeDevices implements Devices {
  /** DECISIONS each time it was sent, and how many rows it had. */
  readonly rows: ChiefRow[][] = []
  get lights(): number[] { return this.rows.map((rows) => rows.length) }
  readonly clips: ChiefClip[] = []
  readonly sends: Array<{ agentId: string; text: string }> = []
  /** The question that each of those answers. */
  readonly abouts: Array<About | undefined> = []
  /** How often nothing was said to what was heard. */
  ends = 0
  /** And how often of those they were not listened to for longer: noise, or words for somebody else. */
  missed = 0
  /** What the agent does with words: takes them, unless a spec says otherwise. */
  taking: (to: { agentId: string; text: string; stops?: true }) => ReturnType<Devices['send']> = async () => ({ ok: true })
  private waiting: Array<() => void> = []
  private seen = 0

  /** And in which mode that was. */
  readonly modes: Array<Mode | undefined> = []
  async list(rows: ChiefRow[], mode?: Mode): Promise<void> { this.rows.push(rows); this.modes.push(mode); this.wake() }
  /** The green tiles of LIVE, each time they were sent. */
  readonly green: string[][] = []
  async news(ids: readonly string[]): Promise<void> { this.green.push([...ids]); this.wake() }
  /** How the keys of LIVE stand, each time it was told. */
  readonly orders: string[][] = []
  async keys(ids: readonly string[]): Promise<void> { this.orders.push([...ids]) }
  level: number | undefined = 8
  /** How loud each clip was. */
  readonly loud: Array<number | undefined> = []
  async volume(level?: number): Promise<number | undefined> {
    if (level !== undefined && this.level !== undefined) this.level = level
    return this.level
  }
  /** Whether the Pro takes a clip. */
  takes: (clip: ChiefClip) => boolean = () => true
  /** Each piece as it came. [clips] has them whole, once their last piece is there. */
  readonly pieces: ChiefClip[] = []
  private going?: ChiefClip
  /** The words of each piece as the voice gets them, with their feelings. The specs read them without. */
  readonly felt: string[] = []
  async say(said: ChiefClip): Promise<boolean> {
    const clip = { ...said, text: said.text.replace(/\[[^\]]*\]\s*/g, '') }
    if (!this.takes(clip)) return false
    this.felt.push(said.text)
    this.pieces.push(clip)
    const { more, ...piece } = clip
    const whole = this.going?.id === clip.id ? { ...piece, text: [this.going.text, piece.text].filter(Boolean).join(' ') } : piece
    this.going = more ? whole : undefined
    if (!more) {
      this.clips.push(whole)
      this.loud.push(this.level)
    }
    this.wake()
    return true
  }
  /** What the voice was made of before it was said, '' where that was thrown away. */
  readonly made: string[] = []
  async makes(text = ''): Promise<void> { this.made.push(text.replace(/\[[^\]]*\]\s*/g, '')); this.wake() }
  /** How likely it was that they were through, by the pause it was read of. */
  readonly read: Array<[id: string, chance: number]> = []
  async through(id: string, chance: number): Promise<void> { this.read.push([id, chance]); this.wake() }
  /** The pauses it had an answer to, and whether that was a plain one; and those whose words were the room's. */
  readonly readies: Array<[id: string, isPlain: boolean]> = []
  /** The pauses whose words were a question and nothing else, and its answer words alone. */
  readonly asks: Array<[string, boolean]> = []
  async ready(id: string, isPlain?: true, isAsking?: boolean): Promise<void> { this.readies.push([id, isPlain === true]); if (isAsking !== undefined) this.asks.push([id, isAsking]); this.wake() }
  readonly rooms: string[] = []
  /** Whether what was softer in a pause was theirs, by its number. */
  readonly asides: Array<[id: string, n: number, isTheirs: boolean]> = []
  async aside(id: string, n: number, isTheirs: boolean): Promise<void> { this.asides.push([id, n, isTheirs]); this.wake() }
  async room(id: string): Promise<void> { this.rooms.push(id); this.wake() }
  /** The note that each silence ended. */
  ended: Array<string | undefined> = []
  async end(renews?: true, answers?: string): Promise<void> { this.ends++; this.ended.push(answers); if (!renews) this.missed++; this.wake() }
  /** How often it ended the talk that is on, as another app took the microphone. */
  overs = 0
  async over(): Promise<void> { this.overs++ }
  /** Those they answered at another computer. */
  readonly elsewhere = new Set<string>()
  /** Orders that wait behind a question, by their ids, and those they dropped. */
  readonly waiting_ = new Set<string>()
  readonly dropped: string[] = []
  isAway = false
  async drop(id: string): Promise<boolean | undefined> { this.dropped.push(id); return this.isAway ? undefined : this.waiting_.delete(id) }
  async take(id: string, _forThem?: true): Promise<boolean> { return !this.elsewhere.has(id) }
  wrote(): void { /* no other computer */ }
  /** That the model is out, or answers again, each time it was told. */
  readonly outs: boolean[] = []
  model(out: boolean, until?: number): void { this.outs.push(out); this.outUntil = until; this.wake() }
  outUntil: number | undefined
  /** Of each that was sent, whether it was to go only while its agent rests. */
  readonly resting: Array<true | undefined> = []
  /** Those whose turn was to be stopped first. */
  readonly stopping: string[] = []
  async send(to: Parameters<Devices['send']>[0]): ReturnType<Devices['send']> {
    this.sends.push({ agentId: to.agentId, text: to.text })
    this.abouts.push(to.about)
    this.resting.push(to.rests)
    if (to.stops) this.stopping.push(to.agentId)
    this.wake()
    const took = await this.taking(to)
    if (took.asks && took.id) this.waiting_.add(took.id)
    return took
  }
  /** What Chief says next. */
  async says(): Promise<ChiefClip> {
    while (this.clips.length <= this.seen) await new Promise<void>((done) => this.waiting.push(done))
    return this.clips[this.seen++]
  }
  async until(true_: () => boolean): Promise<void> {
    while (!true_()) await new Promise<void>((done) => this.waiting.push(done))
  }
  private wake(): void { for (const done of this.waiting.splice(0)) done() }
}

/** What the model wrote, an offer in it (`<offer to="Shop">…</offer>`) with the code that this talk gave it at the end of [asked]. */
export const coded = (wrote: string, asked: string): string => wrote.replace('<offer to=', `<offer code="${/with code="(\w+)"/.exec(asked)?.[1] ?? ''}" to=`)
/** [text] as it is to be heard, and what it offers behind it. */
export const written = (text: string, asked: string): string => { const at = text.indexOf('<offer '), end = at < 0 ? text.length : at; return coded(`<say>${text.slice(0, end)}</say>${text.slice(end)}`, asked) }

/** Marks of a page that took in all [reader] has, each project on it of no agent: where nothing is newer than the page (fresh.ts). */
export const takenIn = (reader: Reader, page: string): PageMarks =>
  ({ read: Object.fromEntries(reader.agents().map((one) => [one.id, one.last])), of: Object.fromEntries(sectionsOf(page, Date.now()).map((one) => [plain(one.project), []])) })
