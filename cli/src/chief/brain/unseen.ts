/**
 * What no look at one agent can see: that the same choice is open for another, or that a message elsewhere settles it.
 * Code finds what could; whether it does is one reasoned question to the model, asked only where there is something to
 * ask about. What it answers is held to the messages themselves.
 */
import type { ChiefAgent, ChiefMessage, Decision } from '../types.js'
import { flat, quoted } from './describe.js'
import type { Answer } from './look.js'
import { stamp } from './page.js'

const DAY_MS = 24 * 60 * 60_000
/** Over all agents: a busy day of a person who runs fifty. */
const MOST = 4_000
const TEXT_CHARS = 700
const SHOWN = 10
/** Words in this share of all messages tell nothing about any of them. */
const EVERYWHERE = 0.2

export interface Said { agent: string; message: ChiefMessage }
interface Kept extends Said { at: number; words: Set<string>; /** It was heard as the so-manieth. */ nth: number }

const COMMON = new Set(('about after again agent already also another because been before being both could does done each else ever every first from have here into just like made make many more most much need '
  + 'next none only other over please ready same should some still such take than that them then there these they thing this those through today want well were what when where which while will with would your').split(' '))
/** The words that carry a text's meaning, by their first letters: "migrating" meets "migration". */
function words(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_./-]*[\p{L}\p{N}]/gu) ?? []).filter((w) => w.length > 2 && !COMMON.has(w)).map((w) => (/[\d_./-]/.test(w) ? w : w.slice(0, 5))))
}

/** The last day of what the person said to every agent, and of what each agent said, in memory. */
export interface Memory {
  hear(agent: string, messages: ChiefMessage[]): void
  forget(agent: string): void
  /** How many were heard by now. */
  heard(): number
  /** Those that could settle [answers], the likeliest first, without the ones of [agent] that a look was [shown], and with what the person said to an agent right
   *  behind such words of its: "yes, go ahead" shares none with what it is of. [after]: only where one of the two was heard past that many. */
  about(answers: Array<Pick<Answer, 'bring' | 'asks' | 'question' | 'options'>>, agent: string, shown: Set<number>, now: number, after?: number): Said[]
}

export function openMemory(): Memory {
  let kept: Kept[] = [], nth = 0
  return {
    hear(agent, messages) {
      for (const message of messages) {
        // What an agent did step by step answers nothing; what was said to it by a program does not either.
        if (message.from !== 'person' && message.from !== 'agent') continue
        kept.push({ agent, message, at: Date.parse(message.at), words: words(message.text), nth: ++nth })
      }
      if (kept.length > MOST * 1.2) kept = kept.sort((a, b) => a.at - b.at).slice(-MOST)
    },
    forget(agent) { kept = kept.filter((k) => k.agent !== agent) },
    heard: () => nth,
    about(answers, agent, shown, now, after = 0) {
      const wanted = words(answers.filter((a) => a.bring).map((a) => `${a.asks} ${a.question} ${a.options.join(' ')}`).join(' '))
      const recent = kept.filter((k) => now - k.at < DAY_MS)
      const often = new Map([...wanted].map((w) => [w, recent.reduce((n, k) => n + Number(k.words.has(w)), 0)]))
      const seen = new Set<string>()
      return recent.filter((k) => {
        const key = `${k.agent} ${k.message.n}`
        // Its own words settle nothing, and what it was asked the looks have read.
        if (seen.has(key) || (k.agent === agent && (k.message.from !== 'person' || shown.has(k.message.n)))) return false
        seen.add(key)
        return true
      }).map((k) => {
        const shared = [...wanted].filter((w) => k.words.has(w) && (recent.length < 10 || often.get(w)! / recent.length < EVERYWHERE))
        // The rarer a word, the more it says; the person's own say more than an agent's.
        const score = shared.reduce((sum, w) => sum + Math.log(1 + recent.length / often.get(w)!), 0) * (k.message.from === 'person' ? 1.5 : 1)
        return { k, score, shared: shared.length }
      }).filter((one) => one.shared >= 2).map((one) => {
        const next = one.k.message.from === 'agent' ? recent.reduce<Kept | undefined>((first, k) => (k.agent === one.k.agent && k.message.n > one.k.message.n && k.message.n < (first?.message.n ?? Infinity) ? k : first), undefined) : undefined
        return { ...one, all: [one.k, ...(next?.message.from === 'person' ? [next] : [])] }
      }).filter(({ all }) => all.some((k) => k.nth > after)).sort((a, b) => b.score - a.score).slice(0, SHOWN)
        .flatMap(({ all }) => all).filter((k, i, all) => all.findIndex((one) => one.agent === k.agent && one.message.n === k.message.n) === i).map((k) => ({ agent: k.agent, message: k.message }))
    },
  }
}

/** The question, with all there is to answer it from; undefined with nothing that could cover the choice. */
export function checkText({ name, choice, open, answered = [], said, names, wrote }: { name: string; choice: Pick<Answer, 'question' | 'options' | 'spoken'>; open: Decision[]; /** What they answered a moment ago. */ answered?: Decision[]; said: Said[]; names: ReadonlyMap<string, string>; /** Of those open, by id, what its agent wrote where it asks for much the same, and what this one wrote. */ wrote?: { this: string; those: Map<string, string> } }): string | undefined {
  if (!open.length && !answered.length && !said.length) return undefined
  const called = (id: string) => names.get(id) ?? 'an agent that is gone'
  return [
    `The choice, of the agent ${name}:\n${quoted([choice.question, ...choice.options.map((o) => `- ${o}`), `Said aloud as: ${choice.spoken}`].join('\n'))}`,
    `Open already:\n${open.map((d) => `${d.id}, of ${[d.agent, ...(d.also ?? []).map((a) => a.agent)].map(called).join(' and ')}:\n${quoted([d.question, ...d.options.map((o) => `- ${o}`)].join('\n'))}`).join('\n') || 'nothing'}`,
    ...(wrote?.those.size ? [`What the two wrote where they ask for much the same, whole:\n${[[name, wrote.this], ...[...wrote.those].map(([id, text]) => [id, text])].map(([of, text]) => `${of}:\n${quoted(text!)}`).join('\n')}`] : []),
    ...(answered.length ? [`Answered by them in the last minutes:\n${answered.map((d) => `${d.id}, of ${[d.agent, ...(d.also ?? []).map((a) => a.agent)].map(called).join(' and ')}:\n${quoted([d.question, ...d.options.map((o) => `- ${o}`), `They said: ${flat(d.words || d.options[d.call!]!, 300)}`].join('\n'))}`).join('\n')}`] : []),
    `What was said elsewhere in the last day that shares words with it, the likeliest first:\n${said.map(({ agent, message }) => `${called(agent)} #${message.n} · ${stamp(message.at)} · ${message.from === 'person' ? 'THE PERSON' : 'the agent'}:\n${quoted(message.text.length > TEXT_CHARS ? `${flat(message.text, TEXT_CHARS)} …` : message.text)}`).join('\n') || 'nothing'}`,
  ].join('\n\n')
}

/** What covers the choice, by the model's word. Nothing when it says so, or says nothing that can be read. */
export type Cover = { is: 'none' } | { is: 'same'; as: string; /** What one answer would not settle for both, by the model's word, empty where it sees nothing. Not there where it did not say. */ apart?: string } | { is: 'settled'; agent: string; message: number }

export function readCover(text: string): { cover: Cover; why: string } | undefined {
  let said: { same?: unknown; apart?: unknown; settled?: { agent?: unknown; message?: unknown } | null; why?: unknown }
  try { said = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as typeof said } catch { return undefined }
  if (!said || typeof said !== 'object') return undefined
  const why = typeof said.why === 'string' ? said.why.trim() : ''
  const same = /\bd\d+(?:-[a-z0-9]+)?\b/i.exec(typeof said.same === 'string' ? said.same : '')?.[0]
  const apart = typeof said.apart === 'string' ? said.apart.trim() : undefined
  if (same) return { cover: { is: 'same', as: same.toLowerCase(), ...(apart !== undefined && { apart }) }, why }
  const { agent, message } = said.settled ?? {}
  const n = Number(String(message ?? '').replace('#', ''))
  if (typeof agent === 'string' && agent.trim() && Number.isInteger(n) && n > 0) return { cover: { is: 'settled', agent: agent.trim(), message: n }, why }
  return { cover: { is: 'none' }, why }
}

/** For whoever watches: what was there to check. */
export const hadToCheck = (open: Decision[], said: Said[], agents: Map<string, ChiefAgent>, answered: Decision[] = []): string =>
  `There was something no look could see: ${[open.length && `${open.length} open ${open.length === 1 ? 'decision' : 'decisions'}`,
    answered.length && `${answered.length} that they answered a moment ago`,
    said.length && `${said.length} ${said.length === 1 ? 'message' : 'messages'} of ${new Set(said.map((s) => agents.get(s.agent)?.name ?? s.agent)).size} agents that share words with it`].filter(Boolean).join(' and ')}.`
