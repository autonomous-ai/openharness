/**
 * Whether the decisions that are open still wait, as more is said to their agents and by them. What can mean nothing else ends
 * one at once, here or in the store (decisions.ts); the rest is asked of the model (still.ts), never twice about the same words,
 * and with no answer a decision stays: one that is called over and is not is never heard of again.
 */
import { errorKind } from '../../lib/log.js'
import type { ChiefAgent, ChiefMessage, Decision, Log, Reader, Trace } from '../types.js'
import { isIdea, isOpen } from './check.js'
import type { Decisions } from './decisions.js'
import { flat } from './describe.js'
import { isBare, isYesOrNo, optionOf, shares } from './heard.js'
import { STILL_PROMPT, type Asking } from './look.js'
import { failureOf } from './reason.js'
import { asks, closedBy, givenToAnother, PART, readStill, settledItself, stillText, writtenSince } from './still.js'

/** It is asked soon after someone wrote to its agent, and else once in a minute. */
const WEIGH_SOON_MS = 300
const WEIGH_MS = 60_000
/** With each part of what was said, so many messages before that are known to answer nothing. */
const BEFORE = 3
/** They drop more than what was asked last: all of it, or what is of before. "All right" and "hết giờ" are none of it. */
const OF_ALL = /\b(?:all|both|none) (?:of )?(?:them|it|that|this|these|those|the|my|your)\b(?! (?:already|right)\b)|\beverything\b|\b(?:previous|earlier|prior|old|older|past) (?:tasks|questions|ones|things|matters|topics|stuff)\b|(?<!\p{L})(?:tất cả|cả hai|(?:hết|mọi|mấy|các|những) (?:(?:mấy|các|những) )?(?:việc|câu hỏi|câu|chuyện)|(?:việc|câu hỏi|câu|chuyện) (?:cũ|trước))(?!\p{L})/iu

export interface Waits {
  /** More was said to [agent], whose question [id] waits, or by it. [isSoon]: someone wrote to it, or it stopped. */
  weigh(id: string, agent: string, isSoon: boolean): void
  /** Whether it still waits, right before it is said: asked once more when anything was written since that was last known, for
   *  [ms] at most, and then what is known already counts. */
  stillWaits(id: string, ms: number): Promise<boolean>
  /** For the replay, which has no time of its own: asks about all that has come. */
  turn(): Promise<void>
  close(): Promise<unknown>
}

export function openWaits({ reader, decisions, ask, nameOf, isLooking, trace, log, now, timed, signal }: {
  reader: Reader
  decisions: Decisions
  ask: Pick<Asking, 'still'>
  nameOf: (agent: ChiefAgent) => string
  /** Whether a message of [agent]'s between these two numbers is being looked at: it may be a question of its own. */
  isLooking: (agent: string, after: number, before: number) => boolean
  trace: Trace
  log: Log
  now: () => number
  timed: boolean
  signal: AbortSignal
}): Waits {
  /** By decision and agent: what was said since is weighed, or will be, and when it last was. */
  const weighed = new Map<string, { timer?: NodeJS.Timeout; running?: Promise<void>; /** That one is asked beside a talk. */ isFresh?: boolean; again?: boolean; last: number }>()

  /** More was said to an agent whose question waits, or by it. [isSoon]: someone wrote to it, or it stopped. */
  const weigh = (id: string, agent: string, isSoon: boolean) => {
    const key = `${id} ${agent}`
    const w = weighed.get(key) ?? { last: -Infinity }
    weighed.set(key, w)
    if (w.running || !timed) { w.again = true; return }
    // The store closes at once what is an answer to anyone: the model is asked about the rest.
    const wait = isSoon ? WEIGH_SOON_MS : Math.max(WEIGH_SOON_MS, w.last + WEIGH_MS - now())
    if (w.timer && !isSoon) return
    clearTimeout(w.timer)
    w.timer = setTimeout(() => { w.timer = undefined; void run(key, id, agent) }, wait)
  }
  const run = async (key: string, id: string, agent: string, isFresh = false): Promise<void> => {
    const w = weighed.get(key) ?? { last: -Infinity }
    weighed.set(key, w)
    w.again = false
    w.last = now()
    let isAsked = true
    const running = stillWaits(id, agent, isFresh).then((is) => { isAsked = is }).catch((error: unknown) => {
      if (!signal.aborted) log(`[chief] think: whether one still waits could not be asked (${errorKind(error)})`)
      isAsked = false
    })
    Object.assign(w, { running, isFresh })
    await running
    if (w.running === running) w.running = undefined
    if (signal.aborted) return
    const d = decisions.get(id)
    if (!d || !isOpen(d)) weighed.delete(key)
    // Without an answer it stays open, and is asked again: never closed for want of one.
    // Once they are done with it, at once: they may have answered it at the keyboard right after they heard it.
    else if (timed && (w.again || !isAsked)) weigh(id, agent, !isAsked && decisions.busy(id) && !decisions.busy(id, true))
  }

  /** Asks whether [id] still waits, with all that was said in the conversation of [agent] since, part by part. False: ask
   *  again later. [isFresh]: it is about to be said, so with what the agent writes at this moment, and while they talk. */
  const stillWaits = async (id: string, agent: string, isFresh = false): Promise<boolean> => {
    /** The number of the last message read here: a time alone may be that of two. */
    let read = 0
    for (;;) {
      const d = decisions.get(id)
      if (!d || !isOpen(d)) return true
      if (decisions.busy(id, isFresh)) return false
      const message = d.agent === agent ? d.message : d.also?.find((a) => a.agent === agent)?.message
      if (!message) return true
      // A delivery settles only the question it was sent for, in called(). Never offer it as a keyboard answer here.
      const all = await writtenSince(reader, agent, message, isFresh)
      // To the agent itself or through Chief: it is of all that was asked before it.
      const end = closedBy(all, (await reader.read(agent, { before: message + 1, limit: 1 }))[0])
      if (end) {
        if (decisions.busy(id, isFresh)) return false
        const it = reader.agent(agent), why = `They closed all that ${it ? nameOf(it) : 'the agent'} had asked before, in #${end.n}.`
        decisions.settled(id, agent, 'moved_on', { outcome: why })
        trace({ kind: 'decision', title: `No longer waits: ${d.question}`, agent, decision: id, code: [`${why} "${flat(end.text, 400)}"`] })
        log(`[chief] think: ${id} no longer waits`)
        return true
      }
      const said = all.filter((m) => m.from !== 'harness' && !decisions.sentByUs(agent, m))
      const from = said.findIndex((m) => (read ? m.n > read : !d.still || m.at > d.still))
      if (from < 0 || said.slice(from).every((m) => isAnothers(d, m))) return true
      const part = said.slice(from, from + PART)
      const is = await stillOpen(d, agent, message, said.slice(Math.max(0, from - BEFORE), from + PART), part, Math.max(0, from - BEFORE), isFresh)
      if (is !== 'open') return is === 'over'
      read = part.at(-1)!.n
    }
  }

  /** It is their answer to another question of its agent, given through Chief. */
  const isAnothers = (d: Decision, m: ChiefMessage): boolean => m.from === 'person' && givenToAnother(d, m.text, decisions.all()) !== undefined

  /** The newer question of the same agent that [words] are for, by its message: brought by itself, and they fit it as well. A bare
   *  yes at the keyboard is for what was asked last, and the older one still waits. */
  const askedAfter = (d: Decision, agent: string, message: number, words: ChiefMessage, isEnd: boolean, later: ChiefMessage[]): number | undefined => {
    const at = (o: Decision) => (o.agent === agent ? o.message : o.also?.find((side) => side.agent === agent)?.message) ?? 0
    const newer = decisions.all().filter((o) => o.id !== d.id && at(o) > message && at(o) < words.n).sort((a, b) => at(b) - at(a))[0]
    // "Never mind", however long, says nothing of either, and is for what was asked last, also where that was never brought.
    if (isEnd) return OF_ALL.test(words.text) || shares(words.text, `${d.question} ${d.options.join(' ')}`) ? undefined : later.findLast((m) => m.from === 'agent' && m.n < words.n && asks(m.text))?.n
    return newer && ((isYesOrNo(words.text) && isBare(words.text)) || optionOf(newer.options, words.text) !== undefined) ? at(newer) : undefined
  }

  /** The same, with one [part] of what was said since; [near] has a few before it that are known to answer nothing, after
   *  [left] others. `unknown`: no answer. */
  const stillOpen = async (d: Decision, agent: string, message: number, near: ChiefMessage[], part: ChiefMessage[], left: number, isTheirs: boolean): Promise<'open' | 'over' | 'unknown'> => {
    const { id } = d
    const newest = part.at(-1)!
    const [asked] = await reader.read(agent, { before: message + 1, limit: 1 })
    const it = reader.agent(agent)
    const name = it ? nameOf(it) : 'the agent'
    const text = stillText({ name, decision: d, asked, since: near, left, isAnothers: (m) => isAnothers(d, m) })
    const own = settledItself(d.options, part)
    if (own) {
      const why = `${name} settled it itself, in #${own.by.n}: ${own.why}`
      decisions.settled(id, agent, 'moved_on', { outcome: flat(why, 400) })
      trace({ kind: 'decision', title: `No longer waits: ${d.question}`, agent, decision: id, code: [`${why}. "${flat(own.by.text, 400)}"`] })
      log(`[chief] think: ${id} no longer waits`)
      return 'over'
    }
    const step = trace({ kind: 'check', title: `Checking whether ${id} still waits`, agent, decision: id, in: text, prompt: STILL_PROMPT, code: ['More was said in its conversation since it was asked. That is no answer by itself.'] })
    const began = Date.now()
    try {
      const { text: out, ...ran } = await ask.still(text, signal, trace.words?.(step), isTheirs)
      const read = readStill(out, near, d.options)
      const isEnd = read?.still.is === 'moot', said = read && read.still.is !== 'open' && read.still.by.from === 'person' ? read.still.by : undefined
      // The model took the answer to another question for this one's. What else they wrote is judged without it, as they may have answered in that.
      const isOthers = said !== undefined && isAnothers(d, said)
      if (isOthers && part.some((m) => !isAnothers(d, m))) {
        trace({ id: step, title: `Whether ${id} still waits: asked once more`, ms: Date.now() - began, runs: [{ ...ran, out }], code: [`"${flat(said.text, 100)}" in #${said.n} was given to another question of ${name}.`] })
        return await stillOpen(d, agent, message, near.filter((m) => !isAnothers(d, m)), part, left, isTheirs)
      }
      if (read && isOthers) Object.assign(read, { still: { is: 'open' }, why: `"${flat(said.text, 100)}" in #${said.n} was given to another question of ${name}, so it stays on the light.` })
      const newer = said && !isOthers ? askedAfter(d, agent, message, said, isEnd, isEnd ? await writtenSince(reader, agent, message, isTheirs) : []) : undefined
      if (said && !isOthers && newer === undefined && isBare(said.text) && isLooking(agent, message, said.n)) {
        trace({ id: step, title: `${id} still waits: ${d.question}`, ms: Date.now() - began, runs: [{ ...ran, out }], code: [`${name} asked something after it that is being looked at, and "${flat(said.text, 100)}" may be for that. It is asked again once that is known.`] })
        return 'unknown'
      }
      if (read && newer !== undefined) Object.assign(read, { still: { is: 'open' }, why: `"${flat(said!.text, 100)}" in #${said!.n} is for what ${name} asked after it, in #${newer}, so it stays on the light.` })
      const still = read?.still ?? { is: 'open' as const }
      const title = !read ? `Whether ${id} still waits: no answer that can be read` : still.is === 'open' ? `${id} still waits: ${d.question}` : still.is === 'moot' ? `${id} no longer matters` : `${id} is answered`
      trace({ id: step, title, ms: Date.now() - began, runs: [{ ...ran, out, ...(!read && { failed: 'unreadable' }) }], code: [read ? (newer !== undefined || isOthers ? read.why : still.is === 'open' ? `It stays on the light. ${read.why}` : read.why) : 'It stays on the light, and is asked again.'] })
      if (!read) return 'unknown'
      if (!isOpen(decisions.get(id) ?? d)) return 'over'
      // They hear it or answer it at this moment: asked again once they are done.
      if (decisions.busy(id, isTheirs)) return 'unknown'
      if (still.is === 'open') {
        decisions.stands(id, newest.at)
        return 'open'
      }
      const isAnswer = still.is === 'answered' && still.by.from === 'person'
      const why = isAnswer ? `they answered it in ${name} #${still.by.n}` : still.is === 'answered' ? `another agent answered it, in ${name} #${still.by.n}` : still.by.from === 'person' ? `they closed it, in ${name} #${still.by.n}` : `${name} settled it itself, in #${still.by.n}`
      decisions.settled(id, agent, isAnswer ? 'typed' : 'moved_on', isAnswer ? { words: flat(still.by.text, 500), ...(still.option !== undefined && { call: still.option }) } : { outcome: flat(`${why}: ${read.why}`, 400) })
      trace({ kind: 'decision', title: `${isAnswer ? 'Answered' : 'No longer waits'}: ${d.question}`, agent, decision: id, from: [step], code: [`${why}: "${flat(still.by.text, 400)}"`, ...(isAnswer && still.is === 'answered' ? [still.option === undefined ? 'It is none of the options: their own words are the answer.' : `That is the option "${d.options[still.option]}".`] : [])] })
      log(`[chief] think: ${id} ${isAnswer ? 'was answered at the keyboard' : 'no longer waits'}`)
      return 'over'
    } catch (error) {
      if (signal.aborted) return 'over'
      const failed = failureOf(error)
      trace({ id: step, title: `Whether ${id} still waits: no answer`, ms: Date.now() - began, runs: [{ out: '', ms: Date.now() - began, failed }], code: ['It stays on the light, and is asked again.'] })
      return 'unknown'
    }
  }

  return {
    weigh,
    async stillWaits(id, ms) {
      const d = decisions.get(id)
      if (!d || !isOpen(d)) return false
      // Nobody waits for an idea of Chief's own: what was written to its agent, or by it, answers nothing.
      if (isIdea(d)) return true
      const sides = [d.agent, ...(d.also ?? []).map((a) => a.agent)]
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<void>((done) => { timer = setTimeout(done, ms) })
      // One that began by itself waits for the end of the talk, and this is in the middle of it.
      await Promise.race([late, Promise.all(sides.map((agent) => {
        const key = `${id} ${agent}`, w = weighed.get(key)
        return w?.running && w.isFresh ? w.running : run(key, id, agent, true)
      }))])
      clearTimeout(timer)
      return isOpen(decisions.get(id) ?? d)
    },
    async turn() {
      await Promise.all([...weighed].filter(([, w]) => w.again).map(([key]) => { const [id, agent] = key.split(' '); return run(key, id!, agent!) }))
    },
    close() {
      for (const w of weighed.values()) clearTimeout(w.timer)
      return Promise.all([...weighed.values()].map((w) => w.running))
    },
  }
}
