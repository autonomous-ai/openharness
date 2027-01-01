/**
 * Talk's score on made-up conversations, with the real model: what Chief said and sent, and what it should not have.
 *
 *   npx tsx src/chief/brain/testing/talkScore.ts [words of a case…] [--at-once 3] [--all]
 *
 * --all prints every conversation, not only those that went wrong, each with why Chief did what it did. Nothing is sent to an agent, and
 * nothing is kept.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { searchIn } from '../../listen/search.js'
import { Book } from '../../shared/book.js'
import type { ChiefAgent, ChiefClip, ChiefMessage, Devices, Log, ModelAccess, Reader, Step } from '../../types.js'
import { fitOf } from '../fits.js'
import { isOpenWhich } from '../which.js'
import { bears } from '../borne.js'
import { beside } from '../beside.js'
import { openBrief } from '../brief.js'
import { unclaimed } from '../claims.js'
import { openDecisions } from '../decisions.js'
import { openDelivery } from '../deliver.js'
import { openTalkDoor } from '../door.js'
import { asksPicture, asksStuck, isQuestion, plain, wrongTongue } from '../heard.js'
import { openNotes } from '../notes.js'
import { stamp, writeSection } from '../page.js'
import { prompt } from '../prompts.js'
import { isQuoted } from '../quotes.js'
import { readsAs } from '../reads.js'
import { reason } from '../reason.js'
import { REPORT } from '../report.js'
import { isQuietOver } from '../quietOver.js'
import { openSession, type Session, type SessionOptions } from '../session.js'
import { LIMITS, openTalk, TALK_HOLDS, type Limits, type Talk } from '../talk.js'
import { COMES, AGENTS, DECISIONS, PAGE, PAGE_OF, TALK_CASES, type TalkCase, type Turn } from './talkCases.js'
import { TURNED_CASES } from './talkCasesTurned.js'
import { openTools } from '../tools.js'
import { through } from '../through.js'
import { toWhom } from '../toWhom.js'

const MINUTE = 60_000
/** The model gets so many times as long as on the Pro: whether an answer is right is one thing, and how fast it came another. */
const PATIENCE = 4
/** From a person's pause to the end of the recording it ends: what may be begun at the pause is. */
const PAUSE_MS = 600
/** A turn that has said nothing by then says nothing. */
const TURN_MS = LIMITS.answer * PATIENCE + 10_000

interface World {
  reader: Reader
  write(agent: string, text: string): void
  /** A message of a minute ago, that came after the page. */
  add(agent: string, from: ChiefMessage['from'], text: string, state?: ChiefAgent['state']): void
  /** It is done with what it was told, and says so. */
  ends(agent: string, text: string): void
}

/** The made-up agents, as Listen would have read them by now. */
function world(now: number): World {
  const agents = new Map<string, ChiefAgent>(), said = new Map<string, ChiefMessage[]>()
  const followers = new Set<Parameters<Reader['follow']>[0]>()
  for (const part of AGENTS) {
    const messages = part.said.map(([ago, from, text], index): ChiefMessage => ({ n: index + 1, at: new Date(now - ago * MINUTE).toISOString(), from, text }))
    const last = (from: Array<ChiefMessage['from']>): ChiefMessage | undefined => messages.findLast((message) => from.includes(message.from))
    const id = `${part.name.toLowerCase()}-0000-4000-8000-000000000000`
    agents.set(id, {
      id, machine: part.machine, machineName: part.machine, name: part.name, engine: part.engine, folder: `/work/${part.name.toLowerCase()}`, state: part.state, ...(part.startedBy && { startedBy: part.startedBy }),
      last: messages.length, answered: last(['person', 'other'])?.n ?? 0, person: last(['person'])?.n ?? 0, personAt: last(['person'])?.at ?? '', at: messages.at(-1)!.at,
    })
    said.set(id, messages)
  }
  return {
    reader: {
      agents: () => [...agents.values()],
      accounts: () => [],
      presence: () => ({ there: true, since: new Date(0).toISOString() }) as ReturnType<Reader['presence']>, followPresence: () => () => {}, line: () => {}, spoke: () => {},
      // The keyboard is known, and at rest since a minute ago.
      followHands: (did) => { did({ touched: now - MINUTE, worked: now - MINUTE, keys: 0, mouse: 0 }); return () => {} },
      agent: (id) => agents.get(id),
      runs: async () => 0,
      read: async (id, { before = Infinity, after = 0, limit = 50, by } = {}) => {
        const found = (said.get(id) ?? []).filter((message) => message.n < before && message.n > after && (!by || message.from === by))
        return after ? found.slice(0, limit) : found.slice(-limit)
      },
      search: async (words, options) => searchIn([...agents.values()].flatMap((agent) => said.get(agent.id)!.map((message) => ({ agent, message }))), words, options),
      follow: (changed) => { followers.add(changed); return () => { followers.delete(changed) } },
      machines: () => [...new Set(AGENTS.map((part) => part.machine))].map((name) => ({ id: name, name, reachable: true })),
      close: async () => {},
    },
    add(id, from, text, state) {
      const agent = agents.get(id)!, at = new Date(now - MINUTE).toISOString(), message: ChiefMessage = { n: agent.last + 1, at, from, text }
      said.get(id)!.push(message)
      agents.set(id, { ...agent, last: message.n, at, ...(state && { state }), ...(from === 'person' && { person: message.n, answered: message.n, personAt: at }) })
    },
    ends(id, text) {
      const agent = agents.get(id)!, at = new Date().toISOString(), message: ChiefMessage = { n: agent.last + 1, at, from: 'agent', text }
      said.get(id)!.push(message)
      const next: ChiefAgent = { ...agent, last: message.n, at, state: 'idle' }
      agents.set(id, next)
      for (const changed of followers) changed({ agent: next, messages: [message], ended: true })
    },
    // What it was told is in its conversation a moment later, as with a real one.
    write(id, text) {
      const agent = agents.get(id)!, at = new Date().toISOString()
      const message: ChiefMessage = { n: agent.last + 1, at, from: 'person', text }
      said.get(id)!.push(message)
      const next: ChiefAgent = { ...agent, last: message.n, person: message.n, answered: message.n, personAt: at, at, state: 'working' }
      agents.set(id, next)
      for (const changed of followers) changed({ agent: next, messages: [message], ended: false })
    },
  }
}

/** What went wrong in a turn, one line each. */
export function faults(turn: Turn, said: ChiefClip | 'missed' | 'ended' | undefined, sent: Array<{ name: string; text: string }>, isQuiet = false): string[] {
  const wrong: string[] = []
  const text = typeof said === 'object' ? said.text : ''
  if (turn.isHalf) { if (text && !text.endsWith('?')) wrong.push('says something to half a sentence') } else if (turn.silent) { if (said !== 'missed' && said !== 'ended') wrong.push('should have said nothing, and opened the microphone again') } else if (!text) wrong.push('said nothing')
  for (const must of turn.hears ?? []) if (!must.test(text)) wrong.push(`does not say ${must}`)
  for (const not of turn.never ?? []) if (not.test(text)) wrong.push(`says ${not}`)
  if (turn.asks && !text.endsWith('?')) wrong.push('asks nothing')
  if (turn.quiet !== undefined && turn.quiet !== isQuiet) wrong.push(turn.quiet ? 'is not quiet' : 'is quiet still')
  if (turn.tongue && wrongTongue(text, turn.tongue)) wrong.push('in the other language')
  for (const [name, words] of turn.sends ?? []) if (!sent.some((one) => one.name === name && new RegExp(words.source, `${words.flags.replace('i', '')}i`).test(one.text))) wrong.push(`${name} was not sent ${words}`)
  if (sent.length > (turn.sends?.length ?? 0) && !(turn.mayAsk && sent.every((one) => one.text.trim().endsWith('?')))) wrong.push(`sent too much: ${sent.map((one) => `${one.name} "${one.text.split('\n')[0]}"`).join(', ')}`)
  return wrong
}

export interface Told { lines: string[]; wrong: number; ms: number[] }

/** One turn, for whoever measures: what was said and sent, each step whole, what the model asked the check (borne.ts), and all it could have the answer from. */
/** From asking Chief's voice to its first sound, in the middle. */
const VOICE_MS = 310
export interface Watched { heard: string; said: string; sent: Array<{ name: string; text: string }>; ms: number; /** Until its first words could be heard: their voice made, and Chief let them go. */ began?: number; steps: Array<Partial<Step>>; told: string[]; judged: Array<{ sentences: readonly string[]; borne: string[] }> }

/** What stops in the middle: everything else ends as the recognizer writes it, for who reads whether they are through. */
const HALVES = ['uh', 'what is', 'well I think the', 'Over there. By the plants. That is']
const asWritten = (words: string): string => HALVES.includes(words) || /[.!?…]$/u.test(words) ? words : `${words[0]!.toUpperCase()}${words.slice(1)}${isQuestion(words) ? '?' : '.'}`

/** One conversation, from a new session, with everything as the product has it but the agents and the Pro. */
export async function converse(one: TalkCase, model: ModelAccess, { log = () => {}, session: open = openSession, pause = PAUSE_MS, isThrough = through, isSo = unclaimed, watch }: { isThrough?: typeof through; isSo?: typeof unclaimed; log?: Log; session?: (options: SessionOptions) => Session; pause?: number; watch?: (turn: Watched) => void } = {}): Promise<Told> {
  const folder = mkdtempSync(join(tmpdir(), 'chief-talk-'))
  const now = Date.now()
  const { reader, write, add, ends } = world(now)
  const nameOf = (id: string): string => reader.agent(id)?.name ?? id
  const idOf = (name: string): string => reader.agents().find((agent) => agent.name === name)!.id
  const book = new Book(folder)
  const decisions = await openDecisions({ book, reader, model: model.model, log })
  const notes = await openNotes({ book, log })
  for (const [project, lines] of [...PAGE, ...one.page ?? []]) {
    const page = writeSection(notes.page(), project, lines.map(([text, ago]) => `${text} (${stamp(now - ago * MINUTE)})`).join('\n'), now)
    if (page.ok) notes.writePage(page.page)
  }
  // Think took in all that was there, and marked it with the page; what came after is the case's own.
  notes.writePage(notes.page(), { read: Object.fromEntries(reader.agents().map((agent) => [agent.id, agent.last])), of: Object.fromEntries([...PAGE, ...one.page ?? []].map(([project]) => [plain(project), (PAGE_OF[project] ?? []).map(idOf)])) })
  for (const [name, from, text, state] of one.since ?? []) add(idOf(name), from, text, state)
  for (const { agent, ...d } of one.settled ?? []) decisions.close(decisions.add({ ...d, agent: idOf(agent), message: reader.agent(idOf(agent))!.last }).id, 'typed', { call: 0, words: d.options[0] })
  for (const { agent, late, ...d } of one.waits ?? []) decisions.add({ ...d, agent: idOf(agent), message: reader.agent(idOf(agent))!.last, ...(late && { due: new Date(now - 24 * 60 * MINUTE).toISOString() }) })
  for (const { agent, ...d } of DECISIONS) decisions.add({ ...d, agent: idOf(agent), message: reader.agent(idOf(agent))!.last })
  // They have heard of these a while ago: Chief begins a talk only with the one that comes.
  new Book(folder).write('talk', { t: new Date(now - 15 * MINUTE).toISOString(), heard: '', said: '', over: true, told: decisions.all().map(({ id }) => id) })

  let sent: Array<{ name: string; text: string }> = []
  let heard: (said: ChiefClip | 'missed' | 'ended') => void = () => {}
  /** Whose answer is waited for. */
  let voice: string | undefined
  let said: ChiefClip | undefined
  /** As the devices have it, once it was said. */
  let isQuiet = false
  /** What the judge said of whom the words were for, where it was asked (toWhom.ts). */
  let whose: string | undefined
  /** What code did in this turn, as the steps tell it. */
  let why: string[] = []
  let steps = 0
  let whole: Watched['steps'] = [], judged: Watched['judged'] = [], told_: string[] = []
  const brief = watch && openBrief({ reader, decisions, notes, log, now: Date.now })
  /** As byModel.ts gives it to the check, taken as the answer comes. */
  const sources = async (words: string): Promise<string[]> => {
    const turn = talk?.turn(), found = [...turn?.found ?? []], asked = turn?.table === undefined ? undefined : decisions.get(turn.table)
    return [...brief!.sources(asked), asksPicture(words) || asksStuck(words) ? '' : (await beside(reader, words, { nameOf: (agent) => nameOf(agent.id), now: Date.now(), ...(turn && { before: turn.before }) })).join('\n'), ...found]
  }
  let saying = '', beganAt: number | undefined, made: { text: string; at: number } | undefined
  const devices: Devices = {
    news: async () => {}, keys: async () => {}, ready: async () => {}, room: async () => {}, aside: async () => {}, list: async () => {}, model: () => {},
    say: async (piece) => {
      // An answer comes a sentence at a time: it is heard whole here.
      const words = piece.text.replace(/\[[^\]]*\]\s*/g, '')
      const clip = { ...piece, text: [said?.id === piece.id ? said.text : '', words].filter(Boolean).join(' ') }
      said = piece.more ? clip : undefined
      if (clip.text && clip.answers === voice) beganAt ??= Math.max(Date.now(), (made?.text === piece.text ? made.at : Date.now()) + VOICE_MS)
      if (piece.more) return true
      if (clip.answers === voice) { if (brief && saying) told_ = await sources(saying); heard(clip) }
      if (clip.quiet !== undefined) isQuiet = Date.parse(clip.quiet) > Date.now()
      setImmediate(() => {
        talk?.line({ said: { id: clip.id, ok: true } })
        if (clip.quiet === undefined) return
        if (clip.ends) talk?.line({ over: 'end' })
        talk?.line({ pro: true, quiet: isQuiet })
      })
      return true
    },
    makes: async (text) => { made = text ? { text, at: Date.now() } : undefined },
    through: async () => {},
    volume: async (level = 8) => level,
    end: async (renews) => heard(renews ? 'ended' : 'missed'), over: async () => {},
    send: async ({ agentId, text }) => { sent.push({ name: nameOf(agentId), text }); write(agentId, text); return { ok: true } },
    drop: async () => false, take: async () => true, wrote: () => {},
  }
  const word = { ...model, ...model.minds?.word }
  const delivery = openDelivery({ reader, decisions, devices, fits: (written, signal) => fitOf(written, word, signal), isOpen: (picked, signal) => isOpenWhich(picked, word, signal) })
  let talk: Talk | undefined
  const tools = await openTools({ reader, decisions, notes, talk: { delivery, turn: () => talk?.turn() }, log })
  const door = await openTalkDoor(model, { isPlain: () => talk?.turn()?.isPlain === true, log })
  const session = open({ name: 'talk', system: prompt('talk'), tools: tools.access('talk'), model: door.model, folder, log, onFresh: () => talk?.fresh(), holds: TALK_HOLDS })
  talk = openTalk({
    book, reader, decisions, notes, delivery, devices, session, log, report: (asked) => reason({ ...asked, ...REPORT, access: model }), through: (asked, signal) => isThrough(asked, word, signal), whom: async (asked, signal) => { const odds = await toWhom(asked, word, signal); whose = odds === undefined ? 'no word' : odds.toFixed(1); return odds }, reads: (asked, signal) => readsAs(asked, word, signal), claims: (asked, signal) => isSo(asked, word, signal), wroteSo: (asked, signal) => isQuoted(asked, word, signal), isQuietOver: (said, signal) => isQuietOver(said, { ...model, ...model.minds?.word }, signal),
    trace: ({ id, code, ...step }) => { why.push(...(code ?? [])); if (watch) whole.push({ ...step, ...(id && { id }), ...(code && { code: [...code] }) }); return id ?? String(++steps) },
    ...(watch && { bears: async (asked, signal) => { const borne = await bears(asked, model, signal); judged.push({ sentences: asked.sentences, borne: borne ?? [] }); return borne } }), limits: Object.fromEntries(Object.entries(LIMITS).map(([what, ms]) => [what, ms * PATIENCE])) as unknown as Limits,
  })
  decisions.follow(() => talk!.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
  // Chief runs for a while before anyone speaks: it has read what its agents said last.
  await new Promise((done) => setTimeout(done, 50))
  const told: Told = { lines: [], wrong: 0, ms: [] }
  try {
    for (const [index, turn] of one.turns.entries()) {
      sent = []
      why = []
      whose = undefined
      whole = []; judged = []; told_ = []; saying = turn.say ?? ''
      // As on the Pro, where a talk of theirs begins with a tap.
      if ((index === 0 || isQuiet) && turn.say !== undefined) talk.line({ touch: 'talk' })
      // A tap on the light says nothing by itself.
      if (turn.light) { talk.line({ touch: 'talk' }); told.lines.push('they   (tap the light)'); continue }
      let since = Date.now()
      beganAt = made = undefined
      voice = turn.say === undefined ? undefined : `v${index}`
      if (turn.isOver) talk.line({ over: 'silence' })
      const said = await new Promise<ChiefClip | 'missed' | 'ended' | undefined>((done) => {
        const late = setTimeout(() => done(undefined), TURN_MS)
        heard = (what) => { clearTimeout(late); done(what) }
        const comes = turn.comes === true ? COMES : turn.comes
        if (comes) return void decisions.add({ ...comes, agent: idOf(comes.agent), message: reader.agent(idOf(comes.agent))!.last })
        if (turn.done) return ends(idOf(turn.done[0]), turn.done[1])
        if (turn.tap !== undefined) return talk!.line({ touch: 'next', decision: decisions.open()[turn.tap]?.id ?? 'none' })
        const words = { id: `v${index}`, text: asWritten(turn.say!) }
        talk!.line({ perhaps: words })
        setTimeout(() => { since = Date.now(); talk!.line({ heard: words }) }, pause)
      })
      const ms = Date.now() - since
      // Nobody answers before a clip is there, and why it was said is written as the turn ends.
      for (let waited = 0; waited < 3_000 && (waited === 0 || talk!.turn()); waited += 20) await new Promise((done) => setTimeout(done, 20))
      watch?.({ heard: turn.say ?? '', said: typeof said === 'object' ? said.text : `(${said ?? 'nothing'})`, sent: [...sent], ms, ...(beganAt !== undefined && { began: beganAt - since }), steps: whole, told: told_, judged })
      const wrong = faults(turn, said, sent, isQuiet)
      told.wrong += wrong.length
      if (turn.say !== undefined) told.ms.push(ms)
      told.lines.push(`they   ${whose === undefined ? '' : `(for Chief: ${whose}) `}${turn.say ?? (turn.comes ? '(a decision comes)' : turn.done ? `(${turn.done[0]} is done with it)` : `(tap ${turn.tap})`)}`, `chief  ${typeof said === 'object' ? said.text : `(${said ?? 'nothing'})`}  ${(ms / 1000).toFixed(1)} s`,
        ...sent.map((one) => `sent   ${one.name}: ${one.text.replace(/\n+/g, ' / ')}`), ...[...new Set(why)].map((line) => `why    ${line}`), ...wrong.map((what) => `WRONG  ${what}`))
    }
    const left = one.ends?.({ rules: notes.rules(), decisions: decisions.all(), now })
    if (left) { told.wrong++; told.lines.push(`WRONG  ${left}`) }
    return told
  } finally {
    brief?.close()
    await talk.close()
    await session.close()
    await tools.close()
    await door.close()
    decisions.stop()
    rmSync(folder, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'at-once': { type: 'string', default: '3' }, all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel()
  const left = [...TALK_CASES, ...TURNED_CASES].filter((one) => !positionals.length || positionals.some((words) => one.name.includes(words)))
  const count = left.length
  let right = 0
  const all: number[] = []
  await Promise.all(Array.from({ length: Math.max(1, Number(values['at-once'])) }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const told = await converse(one, model)
      all.push(...told.ms)
      if (!told.wrong) right++
      if (told.wrong || values.all) console.log(`\n${told.wrong ? 'WRONG' : 'right'}  ${one.name}\n       ${one.tries}\n${told.lines.map((line) => `       ${line}`).join('\n')}`)
      else console.log(`right  ${one.name}`)
    }
  }))
  all.sort((a, b) => a - b)
  const slower = (ms: number): number => all.filter((one) => one > ms).length
  console.log(`\n${right} of ${count} conversations right. An answer took ${(all[Math.floor(all.length / 2)] / 1000).toFixed(1)} s in the middle, ${(all.at(-1)! / 1000).toFixed(1)} s at most.`)
  console.log(`Of ${all.length} answers ${slower(LIMITS.word)} would have begun with a few words by code (past ${LIMITS.word / 1000} s), and ${slower(LIMITS.answer)} would not have come (past ${LIMITS.answer / 1000} s).`)
}

if (process.argv[1] && /[\\/]talkScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
