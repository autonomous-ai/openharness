/**
 * What Chief has to say of itself: that it cannot think now, that it is back, and that a new version of it runs. While the model
 * refuses us (reach.ts) they are told so once and the talk is over, as nothing they say in it could be answered; the Pro shows it from
 * then on. What they had asked is kept, and answered once the model is back. It tells these by the rules of every talk that it
 * begins (opening.ts).
 */
import type { Turn } from '../deliver.js'
import { asksPicture, asksStatus, isForChief, isQuestion, type Tongue, languageOf } from '../heard.js'
import { namedIn } from '../names.js'
import { BACK_MS, introSaid, isNear, newsAndSaid, READING_MS, restOfFirst } from '../opening.js'
import { topicsSaid } from '../picking.js'
import { byVoice } from '../byVoice.js'
import { withoutPair } from '../pronouns.js'
import { aloud, backSaid_, isBehind, SAID, saysUnseen, sayable, sentences } from '../speech.js'
import type { Stands } from '../brief.js'
import type { EngineStatus } from '../../engine.js'
import { heardFirst, type Answering, type Talking } from './talking.js'

/** What they asked is old after an hour. */
const OLD_MS = 60 * 60_000
/** What nobody heard is said so often again, where the voice goes under it each time. */
const MOST_AGAIN = 2
/** Out for longer than this, they may have seen it. */
const SEEN_MS = 60_000
/** That it is back is news for this long, where they had asked it nothing. */
const NEWS_MS = 15 * 60_000
/** The Pro is told that Chief is out once they heard the sentence, or after this. */
const HEARD_MS = 8_000
/** Who has never spoken with Chief is told of their agents once all of them are read, or after this. */
const FIRST_MS = 3 * 60_000
/** What Chief says of itself first of all (types of `own`): all of it. Or, where their agents are not read yet, who it is and that it reads, and what it found
 *  once they are. The light had been Chief's for twenty seconds before it said a word: that silence was the first they had of it. */
export const FIRST = 'first', HELLO = 'hello', REST = 'rest'
export const SETUP = 'setup'
type Question = { heard: string; at: number; tongue: Tongue }
/** Where all is read by then it is one sentence. */
const SOON_MS = 5_000
/** More than are read by then. */
const MANY_UNREAD = 8
/** The count belongs to the introduction for so long. */
const REST_MS = 10 * 60_000
/** So many of the agents they wrote to last tell which language they write in. */
const WRITES_TO = 12

/** One thing it has to say of itself. */
export interface Own { id: string; text: string; stands: Stands; ids: string[]; /** Nobody has ever said a word to Chief: whatever it begins with, it says who it is. */ isFirst?: true; /** Told once they have it. */ done?: () => void }

export interface Self {
  /** While the private program is starting, only questions can wait for an answer. */
  preparing(turn: Answering, state: EngineStatus | undefined, order: boolean): Promise<void>
  /** The model refuses us. [turn]: what they said just now, which it cannot answer. */
  toldOut(turn: Answering): Promise<void>
  /** The model went out, or is back. */
  model(isOut: boolean): void
  /** A turn is over: if the model went out in it, the Pro is told now. */
  turnOver(): void
  /** What Chief said was heard to its end, or cut off. */
  heardIt(): void
  /** They touched a Pro while Chief is out. */
  seenOut(): void
  /** All is there again, the voice too: out since [since]. */
  cameBack(since: string): void
  /** Where nobody has spoken with Chief yet it says who it is, once, with the first that it has to say. */
  meets(): void
  /** The first words of all, [begins] by itself: undefined once they were said, or anything else was. */
  intro(begins?: boolean): string | undefined
  /** Somebody new is here: nothing is begun with them before this, as they hear first who it is, and then what it found once it has read. */
  notYet(): number | undefined
  /** They heard who it is and that it reads, and are to hear what it found. */
  owesRest(): boolean
  /** What of that they hear with these words of theirs: who Chief is, where it says so to them, or what it found. */
  toldFirst(what: 'who' | 'found'): string[]
  /** Until they have said a word, Chief speaks as they write to their agents. */
  findTongue(): Promise<void>
  /** A version of its own runs for the first time, and can think. */
  isNew(version: string, done: () => void): void
  /** Nobody heard [text], as the Pro had no voice: it is said once there is one. Without it: they went on, and what was owed is not said any more. */
  owes(text?: string, stands?: Stands): void
  own(): Own | undefined
  /** It was said. */
  ownTold(id: string): void
  /** They come first: what is asked for the time after that is left. */
  letBe(): void
}

export function openSelf(talk: Talking): Self {
  /** Whether the Pro was told that the model is out. [isSaying]: they hear it first. */
  let isOut = false, isTold = false, isSaying = false, noticed = false
  let asked: Question | undefined, asking: AbortController | undefined, answering: Promise<void> | undefined
  let toldSetup = false
  const waiting: Question[] = []
  const setupSaid = (state: EngineStatus | undefined) => SAID[state === 'network' ? 'setupNetwork' : state === 'disk' ? 'setupDisk' : 'preparing'][talk.tongue]
  let late: { heard: string; said: string; tongue: Tongue } | undefined
  /** Since when somebody is here who has never spoken with Chief. */
  let met: number | undefined
  // Without a model no agent was looked at.
  // Said to an empty room it is said once more; to who never answers it is not said a third time.
  const toldAt = (id: string): number => talk.begun.raised.get(id)?.at ?? -Infinity
  const running = (): number => talk.reader.agents().filter(({ state }) => state !== 'stopped' && state !== 'gone').length
  // The named warning is already a first word. A later count cannot stand in for it, even after a restart.
  const warned = (): boolean => talk.past.some((one) => one.warned || one.stands?.offer?.warning || one.stands?.replyTo)
  const owesRest = (): boolean => !warned() && !talk.isOut() && talk.now() - toldAt(HELLO) < REST_MS && toldAt(REST) < toldAt(HELLO)
  const isNobodys = (): boolean => !warned() && !talk.past.some((one) => one.heard !== '') && talk.past.filter((one) => one.began?.includes(FIRST)).length < 2
  const isFirst = (): boolean => met !== undefined && isNobodys() && !talk.isOut()
  const firstWords = (n: number, isReading: boolean): string =>
    introSaid(n, { agents: running(), isReading, tongue: talk.tongue, readsOutside: talk.reader.readsOutside })
  const intro = (begins?: boolean): string | undefined => isFirst() && (begins || talk.now() - toldAt(FIRST) > REST_MS) ? firstWords(talk.waits().length, isBehind(talk.behind())) : undefined
  /** What was said once more for that, and how often. */
  let again: { text: string; times: number } | undefined
  let owed: { id: string; at: number; text: string; stands: Stands } | undefined, back: string | undefined, backAt = 0, version: { id: string; done: () => void } | undefined

  const tellPro = (): void => { if (isOut && !isTold && !isSaying && !talk.current) { isTold = true; talk.devices.model(true) } }
  const heardIt = (): void => { if (isSaying) { isSaying = false; tellPro() } }
  /** What they had asked, now that it can be answered. */
  const answerLate = async (question = asked): Promise<typeof late> => {
    if (!question || talk.now() - question.at > OLD_MS) { if (question === asked) asked = undefined; return }
    const { heard, tongue } = question, stop = asking = new AbortController()
    const turn: Turn = { heard, before: '', signal: stop.signal, sent: [], done: new Map(), step: '' }
    const { text: told } = talk.brief.compose(turn, { past: talk.past, unheard: talk.unheard, tongue, behind: talk.behind() })
    const step = talk.trace({ kind: 'talk', title: `The model answers again, and they had asked: ${heard}`, prompt: 'talk', in: told })
    try {
      const reply = await talk.session.ask(told, { timeoutMs: talk.limits.answer, signal: stop.signal, begins: heardFirst(tongue) })
      const all = sentences(byVoice(talk.feelings.words(aloud(reply.run?.out ?? reply.text).said ?? '')).text), bare = (one: string): string => one.replace(/\[\w+\]\s*/g, ''), open = await talk.claims?.({ said: heard, sentences: all.map(bare) }, stop.signal)
      const said = sayable(((text) => tongue === 'vi' ? withoutPair(text) : text)(all.filter((one) => open?.includes(bare(one)) ?? true).join(' ')), 240), isNews = said !== '' && !saysUnseen(said)
      if (question === asked) { asked = undefined; if (isNews) late = { heard, said, tongue } }
      talk.trace({ id: step, ...(reply.run && { runs: [reply.run] }), code: [isNews ? 'they are told as Chief says that it is back' : 'it found nothing, so nothing is said of it'] })
      if (isNews) return { heard, said, tongue }
    } catch { talk.brief.fresh() } finally { if (asking === stop) asking = undefined }
  }

  const answerWaiting = async (): Promise<void> => {
    while (waiting.length && !talk.closed && !talk.isQuiet() && !talk.isLocked && talk.pro?.pro && !talk.current && !talk.speaking && !talk.onLive()) {
      const question = waiting[0]!, answer = await answerLate(question)
      if (talk.closed || talk.current || talk.speaking || talk.isQuiet() || talk.isLocked || !talk.pro?.pro || talk.onLive()) return
      if (answer) {
        if (await talk.speak({ text: answer.said, from: [], tells: true }) === undefined) return
        talk.keep({ t: new Date(talk.now()).toISOString(), heard: '', said: answer.said }, false)
      }
      waiting.shift()
    }
  }
  let resuming = false
  const resume = (): void => {
    if (resuming || !waiting.length || talk.session.setup?.()) return
    resuming = true
    void answerWaiting().finally(() => { resuming = false })
  }
  void talk.session.ready?.then(() => { if (!talk.closed) { talk.opening.changed(); resume() } })

  return {
    async preparing(turn, state, order) {
      const unsent = order ? (talk.tongue === 'vi' ? 'Chưa gửi gì cả.' : 'Nothing was sent.') : ''
      if (!order && talk.session.ready && !turn.forRoom && isQuestion(turn.heard) && waiting.length < 12) {
        waiting.push({ heard: turn.heard, at: talk.now(), tongue: talk.tongue })
      }
      const text = [unsent, toldSetup ? '' : setupSaid(state)].filter(Boolean).join(' ')
      toldSetup = true
      if (!text) {
        talk.keep(talk.exchange(turn, ''), false)
        return talk.leave(turn, { as: 'heard', why: 'setup was already announced: listen on' })
      }
      await talk.finish(turn, text)
    },
    async toldOut(turn) {
      const { heard } = turn, isOrder = turn.acting || turn.maybe
      const isAsked = !isOrder && (isQuestion(heard) || isForChief(heard) || asksStatus(heard) || asksPicture(heard))
      noticed = true
      if (isAsked) { asked = { heard, at: talk.now(), tongue: talk.tongue }; late = undefined }
      turn.code.push('the model server refuses us, so it is not asked, and the talk is over', ...(isAsked ? ['what they asked is kept, and answered once it is back'] : []))
      const said = turn.sent.length ? '' : (isOrder ? SAID.unsentAway : isAsked ? SAID.away : SAID.down)[talk.tongue]
      // The devices say nothing more once they are told.
      isSaying = true
      setTimeout(heardIt, HEARD_MS).unref()
      await talk.finish(turn, said, { ends: true })
    },
    model(is) {
      isOut = is
      // In a turn it is told as that ends.
      if (is) return tellPro()
      isTold = false
      talk.devices.model(false)
      answering = answerLate().then(() => {})
    },
    turnOver() { tellPro(); resume() },
    heardIt,
    seenOut() { noticed = true },
    cameBack(since) {
      // Out at night with nobody there, it is no news in the morning.
      const isSeen = noticed || (talk.now() - Date.parse(since) > SEEN_MS && isNear(talk.reader.presence(), talk.now()))
      noticed = false
      if (!isSeen) return
      void (answering ?? Promise.resolve()).then(() => { back = `back:${since}`; backAt = talk.now(); talk.opening.changed() })
    },
    meets() { if (isNobodys() && !talk.decisions.all().some((d) => d.how === 'said')) { met = talk.now(); talk.opening.changed() } },
    notYet() {
      if (talk.session.setup?.()) return undefined
      const now = talk.now(), behind = talk.behind(), isReading = isBehind(behind), from = (at: number): number | undefined => (at > now ? at : undefined)
      if (owesRest()) return isReading && now - toldAt(HELLO) < FIRST_MS ? now + READING_MS : undefined
      if (!isFirst() || toldAt(FIRST) > 0) return undefined
      const since = Math.max(met!, talk.proAt ?? now)
      if (!isReading) return from(since + BACK_MS)
      // None is there yet that it could speak of.
      if (!running()) return now - met! < FIRST_MS ? now + READING_MS : undefined
      return from(since + (behind.agents > MANY_UNREAD ? BACK_MS : SOON_MS))
    },
    owesRest,
    toldFirst: (what) => (what === 'found' ? owesRest() && !isBehind(talk.behind()) ? [REST] : [] : isBehind(talk.behind()) && running() ? [HELLO, FIRST] : [FIRST]),
    intro,
    async findTongue() {
      if (!isFirst()) return
      const lately = talk.reader.agents().filter(({ person }) => person > 0).toSorted((a, b) => (a.personAt < b.personAt ? 1 : -1)).slice(0, WRITES_TO)
      const wrote = (await Promise.all(lately.map(async ({ id, person }) => (await talk.reader.read(id, { before: person + 1, limit: 1 })).at(-1)?.text))).filter((one) => one !== undefined)
      if (isFirst()) talk.tongue = wrote.map(languageOf).find((one) => one !== undefined) ?? talk.tongue
    },
    isNew(name, done) { version = { id: `version:${name}`, done }; talk.opening.changed() },
    // The newest alone: what came before it is answered by now, or waits by itself.
    owes(text, stands = {}) {
      if (text === undefined) return void (owed = undefined)
      // It fails each time, and the Pro does not say why: they are not begun with for ever.
      again = again?.text.endsWith(text) ? { text, times: again.times + 1 } : undefined
      if (again && again.times >= MOST_AGAIN) return
      owed = { id: `unheard:${talk.now()}`, at: talk.now(), text, stands }
      talk.opening.changed()
    },
    own() {
      const setup = talk.session.setup?.()
      if (setup && !toldSetup) return { id: SETUP, text: setupSaid(setup), stands: { tells: true }, ids: [], isFirst: true }
      const { asks, opens } = owed?.stands ?? {}, isOpen = (id: string): boolean => talk.decisions.open().some((d) => d.id === id)
      // What it asks was answered elsewhere meanwhile.
      if (owed && (talk.now() - owed.at > OLD_MS || (asks !== undefined && !isOpen(asks)) || (opens?.length && !opens.some(isOpen)))) owed = undefined
      if (owed) return { id: owed.id, text: owed.text, stands: owed.stands, ids: asks === undefined ? opens ?? [] : [asks] }
      if (back && talk.now() - backAt > (late ? OLD_MS : NEWS_MS)) back = late = undefined
      const rows = back || version || isFirst() || owesRest() ? talk.waits() : [], ids = rows.map(({ id }) => id)
      // At the deadline the plan drops out of the clock before the agent's report arrives. A count must not fill that gap.
      if ((isFirst() || owesRest()) && ids.some((id) => talk.decisions.get(id)?.warning && !talk.toldOf(id))) return undefined
      if (owesRest()) return { id: REST, text: restOfFirst(ids.length, isBehind(talk.behind()), talk.tongue), stands: { tells: true }, ids, isFirst: true }
      if (isFirst()) {
        // To somebody new no version is news.
        version?.done()
        version = undefined
        if (toldAt(FIRST) < 0 && isBehind(talk.behind()) && running()) return { id: HELLO, text: firstWords(0, true), stands: { tells: true }, ids: [FIRST], isFirst: true }
        return { id: FIRST, text: intro(true)!, stands: { tells: true }, ids, isFirst: true }
      }
      if (back) {
        const agent = late && namedIn(talk.reader.agents(), late.heard)[0], tongue = late?.tongue ?? talk.tongue
        return {
          id: back, text: backSaid_(late && { ...late, who: agent && talk.nameOf(agent.id) }, topicsSaid(rows, tongue), tongue),
          stands: late || !ids.length ? { tells: true } : { opens: ids }, ids: late ? [] : ids,
        }
      }
      // With what waits in the same breath: by itself "Ready when you are" led nowhere, and the decisions came ten minutes later.
      const isOn = SAID.isNew[talk.tongue]
      return version && { id: version.id, text: ids.length ? newsAndSaid(isOn, rows, { tongue: talk.tongue }) : `${isOn} ${SAID.isReady[talk.tongue]}`, stands: ids.length ? { opens: ids } : { tells: true }, ids, done: version.done }
    },
    ownTold(id) {
      if (id === SETUP) toldSetup = true
      if (id === owed?.id) { again ??= { text: owed.text, times: 0 }; owed = undefined }
      else if (id === back) back = late = undefined
      else if (id === version?.id) { version.done(); version = undefined }
    },
    letBe() { asking?.abort() },
  }
}
