/**
 * What Chief has to say of itself: that it cannot think now, that it is back, and that a new version of it runs. While the model
 * refuses us (reach.ts) they are told so once and the talk is over, as nothing they say in it could be answered; the Pro shows it from
 * then on. What they had asked is kept, and answered once the model is back. It tells these by the rules of every talk that it
 * begins (opening.ts).
 */
import type { Turn } from '../deliver.js'
import { asksPicture, asksStatus, isForChief, isQuestion, type Tongue } from '../heard.js'
import { namedIn } from '../names.js'
import { isNear, newsAndSaid } from '../opening.js'
import { inWords } from '../picking.js'
import { aloud, backSaid_, SAID, saysUnseen, sayable, withoutClaims } from '../speech.js'
import type { Stands } from '../brief.js'
import { heardFirst, type Answering, type Talking } from './talking.js'

/** What they asked is old after an hour. */
const OLD_MS = 60 * 60_000
/** Out for longer than this, they may have seen it. */
const SEEN_MS = 60_000
/** That it is back is news for this long, where they had asked it nothing. */
const NEWS_MS = 15 * 60_000
/** The Pro is told that Chief is out once they heard the sentence, or after this. */
const HEARD_MS = 8_000

/** One thing it has to say of itself. */
export interface Own { id: string; text: string; stands: Stands; ids: string[]; /** Told once they have it. */ done?: () => void }

export interface Self {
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
  /** A version of its own runs for the first time, and can think. */
  isNew(version: string, done: () => void): void
  own(): Own | undefined
  /** It was said. */
  ownTold(id: string): void
  /** They come first: what is asked for the time after that is left. */
  letBe(): void
}

export function openSelf(talk: Talking): Self {
  /** Whether the Pro was told that the model is out. [isSaying]: they hear it first. */
  let isOut = false, isTold = false, isSaying = false, noticed = false
  let asked: { heard: string; at: number; tongue: Tongue } | undefined, asking: AbortController | undefined, answering: Promise<void> | undefined
  let late: { heard: string; said: string; tongue: Tongue } | undefined
  let back: string | undefined, backAt = 0, version: { id: string; done: () => void } | undefined

  const tellPro = (): void => { if (isOut && !isTold && !isSaying && !talk.current) { isTold = true; talk.devices.model(true) } }
  const heardIt = (): void => { if (isSaying) { isSaying = false; tellPro() } }
  /** What they had asked, now that it can be answered. */
  const answerLate = async (): Promise<void> => {
    if (!asked || talk.now() - asked.at > OLD_MS) { asked = undefined; return }
    const { heard, tongue } = asked, stop = asking = new AbortController()
    const turn: Turn = { heard, before: '', signal: stop.signal, sent: [], done: new Map(), step: '' }
    const { text: told } = talk.brief.compose(turn, { past: talk.past, unheard: talk.unheard, tongue, behind: talk.behind() })
    const step = talk.trace({ kind: 'talk', title: `The model answers again, and they had asked: ${heard}`, prompt: 'talk', in: told })
    try {
      const reply = await talk.session.ask(told, { timeoutMs: talk.limits.answer, signal: stop.signal, begins: heardFirst(tongue) })
      const said = sayable(withoutClaims(talk.feelings.words(aloud(reply.run?.out ?? reply.text).said ?? '')).text, 240), isNews = said !== '' && !saysUnseen(said)
      asked = undefined
      if (isNews) late = { heard, said, tongue }
      talk.trace({ id: step, ...(reply.run && { runs: [reply.run] }), code: [isNews ? 'they are told as Chief says that it is back' : 'it found nothing, so nothing is said of it'] })
    } catch { talk.brief.fresh() } finally { if (asking === stop) asking = undefined }
  }

  return {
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
      answering = answerLate()
    },
    turnOver: tellPro,
    heardIt,
    seenOut() { noticed = true },
    cameBack(since) {
      // Out at night with nobody there, it is no news in the morning.
      const isSeen = noticed || (talk.now() - Date.parse(since) > SEEN_MS && isNear(talk.reader.presence(), talk.now()))
      noticed = false
      if (!isSeen) return
      void (answering ?? Promise.resolve()).then(() => { back = `back:${since}`; backAt = talk.now(); talk.opening.changed() })
    },
    isNew(name, done) { version = { id: `version:${name}`, done }; talk.opening.changed() },
    own() {
      if (back && talk.now() - backAt > (late ? OLD_MS : NEWS_MS)) back = late = undefined
      const rows = back || version ? talk.waits() : [], ids = rows.map(({ id }) => id)
      if (back) {
        const agent = late && namedIn(talk.reader.agents(), late.heard)[0], tongue = late?.tongue ?? talk.tongue
        return {
          id: back, text: backSaid_(late && { ...late, who: agent && talk.nameOf(agent.id) }, rows.map(({ topic }) => inWords(topic, tongue)), tongue),
          stands: late || !ids.length ? { tells: true } : { opens: ids }, ids: late ? [] : ids,
        }
      }
      // With what waits in the same breath: by itself "Ready when you are" led nowhere, and the decisions came ten minutes later.
      const isOn = SAID.isNew[talk.tongue]
      return version && { id: version.id, text: ids.length ? newsAndSaid(isOn, rows, { tongue: talk.tongue }) : `${isOn} ${SAID.isReady[talk.tongue]}`, stands: ids.length ? { opens: ids } : { tells: true }, ids, done: version.done }
    },
    ownTold(id) {
      if (id === back) back = late = undefined
      else if (id === version?.id) { version.done(); version = undefined }
    },
    letBe() { asking?.abort() },
  }
}
