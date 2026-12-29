/**
 * From what the looks made of an agent to a decision that waits for the person. Whether it is theirs is settled by then;
 * this finds the best of the looks' words for it, and takes from Think only what no look could see.
 */
import type { ChiefAgent, Decision, Reader } from '../types.js'
import { alike, checkOpen, findAgent, isOpen, SPOKEN_CHARS, unspeakable, type OpenInput } from './check.js'
import type { Decisions } from './decisions.js'
import type { Answer } from './look.js'

/** The same choice in other words. */
const SAME = 0.6

export interface Desk { reader: Reader; decisions: Decisions; now(): number }
/** The agent's own message that needs the person, and what the looks at it said. */
export interface Seen { agent: ChiefAgent; name: string; message: number; answers: Answer[] }

const choice = (d: { question: string; options: string[] }) => `${d.question} ${d.options.join(' ')}`

/** Its question, with as many of the sentences before it as can be said in time. */
export function shorter(spoken: string): string {
  const sentences = spoken.replace(/[*_`#]/g, '').match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g)?.map((s) => s.trim()) ?? []
  const asks = sentences.findLastIndex((s) => s.endsWith('?'))
  if (asks < 0) return ''
  let said = sentences[asks]!
  for (let i = asks - 1; i >= 0 && `${sentences[i]} ${said}`.length <= SPOKEN_CHARS; i--) said = `${sentences[i]} ${said}`
  return said
}

/**
 * Its options as the person can answer them. "Yes" and "no" are taken at their word later, with no model to ask, so only a
 * question they answer may have options that begin so: "tonight, or after the sale?" has none.
 */
export function answers(options: string[], spoken: string): string[] {
  const asks = spoken.split(/(?<=[.!?])\s+/).findLast((s) => s.endsWith('?')) ?? spoken
  const bare = /\b(?:or|hay|hoặc)\b/iu.test(asks) ? options.map((o) => o.replace(/^(?:yes|no)\s*[,:–-]\s*(?=\S)/i, '')).map((o) => o.charAt(0).toUpperCase() + o.slice(1)) : options
  const kept = [...new Map(bare.map((o) => [o.toLowerCase(), o])).values()].slice(0, 4)
  return kept.length < 2 ? ['Yes', 'No'] : kept
}

/** The looks' words for it, the best first: what can be said as it is, what the others would say too, what is short. */
export function wordings({ name, answers: looks }: Pick<Seen, 'name' | 'answers'>): Array<Omit<OpenInput, 'agent' | 'message'>> {
  const would = looks.filter((a) => a.bring)
  const near = new Map(would.map((a) => [a, would.reduce((sum, b) => sum + (a === b ? 0 : alike(choice(a), choice(b))), 0)]))
  const best = would.toSorted((a, b) => Number(!!unspeakable(a.spoken)) - Number(!!unspeakable(b.spoken)) || near.get(b)! - near.get(a)! || a.spoken.length - b.spoken.length)
  const waits = `${name} waits for a decision only you can make. Do you want to hear it?`
  const say = [
    ...best.map((a) => [a, a.spoken] as const),
    ...best.map((a) => [a, shorter(a.spoken)] as const),
    ...best.map((a) => [a, a.question] as const),
    // A decision is never lost for want of words.
    ...best.slice(0, 1).map((a) => [a, unspeakable(waits) ? 'One of your agents waits for a decision only you can make. Do you want to hear it?' : waits] as const),
  ]
  return say.filter(([, spoken]) => !unspeakable(spoken)).map(([a, spoken]) => {
    const options = answers(a.options, spoken)
    return {
      kind: a.kind, question: a.question || a.asks || spoken, options, spoken, pick: a.pick >= 0 && a.pick < options.length ? a.pick : 0,
       why: a.pick_why || a.why || 'It is what the agent needs to go on.',
      facts: [a, ...best.filter((b) => b !== a)].flatMap((b) => b.facts),
    }
  })
}

/** Opens it. Undefined when nobody waits for it any more, or it waits for the person already. */
export async function bring(seen: Seen, desk: Desk): Promise<Decision | undefined> {
  const { reader, decisions, now } = desk
  const { agent, message } = seen
  const despite = new Set<string>()
  for (const words of wordings(seen)) {
    for (;;) {
      const checked = await checkOpen({ agent: agent.id, message, ...words, despite: [...despite] }, { reader, decisions: decisions.all(), now: now() })
      if (checked.ok) {
        // The answer may have come while the messages were read.
        if ((reader.agent(agent.id)?.answered ?? Infinity) > message) return undefined
        for (const id of checked.replaces) decisions.close(id, 'moved_on')
        return decisions.add(checked.decision)
      }
      const [id] = checked.ids ?? []
      if (checked.because === 'own') {
        const d = decisions.get(id!)
        // The agent asks the same thing again: the person has it already.
        if (!d || d.message === message || alike(choice(d), choice(words)) >= SAME) return undefined
      }
      if (checked.because === 'words' || checked.because === undefined) break
      if (!id || despite.has(id)) return undefined
      despite.add(id)
    }
  }
  return undefined
}

/** Names that mean one thing in the code: a path, a setting, a version. */
const terms = (text: string) => new Set((text.match(/[\w./@-]*[/_.@][\w./@-]*\w/g) ?? []).filter((t) => t.length > 4 && /[a-z]/i.test(t)).map((t) => t.toLowerCase()))

/**
 * Whether [seen] can be the same choice as [d]: its question is like it, or both agents write of the same thing in the
 * code, as two do that undo each other's work. Wrongly put together, one of them would never be asked about.
 */
async function isLike(seen: Seen, d: Decision, { reader }: Desk): Promise<boolean> {
  if (seen.answers.some((a) => a.bring && Math.max(alike(choice(a), choice(d)), alike(a.spoken, d.spoken)) >= 0.4)) return true
  const last = async (agent: string, n: number) => (await reader.read(agent, { before: n + 1, limit: 1 })).at(-1)?.text ?? ''
  const [mine, theirs] = [terms(await last(seen.agent.id, seen.message)), terms(await last(d.agent, d.message))]
  return [...mine].some((t) => theirs.has(t))
}

/** Puts it with [d], open for another agent and the same choice: the person is asked once, and both get the answer. */
export async function join(seen: Seen, d: Decision, desk: Desk): Promise<Decision | undefined> {
  const { reader, decisions, now } = desk
  if (!await isLike(seen, d, desk)) return undefined
  const both = `Two agents wait on this. ${d.spoken}`
  const checked = await checkOpen({
    ...d, agent: seen.agent.id, message: seen.message, also: [{ agent: d.agent, message: d.message }, ...(d.also ?? [])],
    spoken: /^(?:two|both|three)\b/i.test(d.spoken) || unspeakable(both) ? d.spoken : both, despite: [d.id],
  }, { reader, decisions: decisions.all(), now: now() })
  if (!checked.ok) return undefined
  for (const id of checked.replaces) decisions.close(id, 'moved_on')
  return decisions.add(checked.decision)
}

/** What Think says of one the looks would bring. [as]: a decision that is open, or an agent that waits on the same choice. */
export type Word = { is: 'bring' } | { is: 'same'; as: string } | { is: 'settled'; agent: string; message: number }

/**
 * Its line on [name] in what it wrote: "shop: bring", "shop: same as d12", "shop: same as api", "shop: settled by api #14".
 * While [writing], the last line is read only for "bring": d1 may still become d12.
 */
export function wordOn(name: string, text: string, writing = false): Word | undefined {
  const bare = (s: string) => s.replace(/[*`_]/g, '').replace(/^[\s>#•-]+/, '')
  const want = `${bare(name).toLowerCase()}:`
  const lines = text.split('\n').map(bare)
  for (const [i, line] of lines.entries()) {
    if (!line.toLowerCase().startsWith(want)) continue
    const said = line.slice(want.length)
    if (/^\s*bring\b/i.test(said)) return { is: 'bring' }
    if (writing && i === lines.length - 1) continue
    const same = /\bsame (?:\w+ )?as (?:(d\d+)\b|(.+))/i.exec(said)
    if (same) return { is: 'same', as: same[1]?.toLowerCase() ?? same[2]!.replace(/[.\s]+$/, '') }
    const settled = /\b(?:settled|answered) by (.+?),?\s*#(\d+)/i.exec(said)
    if (settled) return { is: 'settled', agent: settled[1]!, message: Number(settled[2]) }
  }
  return undefined
}

/**
 * Whether the message Think names may settle it: the person's own word, or another agent's, and one the looks were not
 * shown. What they were shown they have judged, and a second judge of the same words only loses decisions (measured on
 * 99 real moments, 2026-12-29: 7 of 43).
 */
export async function settles(word: { agent: string; message: number }, seen: Seen, shown: Set<number>, { reader }: Desk): Promise<boolean> {
  const found = findAgent(reader.agents(), word.agent)
  if (!found.ok) return false
  const own = found.agent.id === seen.agent.id
  if (own && shown.has(word.message)) return false
  const message = (await reader.read(found.agent.id, { before: word.message + 1, limit: 1 })).find((m) => m.n === word.message)
  return message?.from === 'person' || (message?.from === 'agent' && !own)
}

/** One that [d] stands for already. */
export const openFor = (d: Decision | undefined, agent: string): boolean => !!d && isOpen(d) && (d.agent === agent || !!d.also?.some((a) => a.agent === agent))
