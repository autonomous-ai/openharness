/**
 * What someone who watches Chief reads of Think's steps (types.ts `Step`): one plain line for what happened, and the rule
 * that held in words for a person who never read this code.
 */
import type { ChiefAgent, ChiefMessage } from '../types.js'
import { flat } from './describe.js'
import type { LookFailed } from './look.js'

const GIST = 140
const cut = (text: string) => (text.length <= GIST ? text : `${text.slice(0, GIST).replace(/\s+\S*$/, '')}…`)

/** What a text comes down to: its last question, else how it begins. No model has a hand in it. */
export function gist(text: string): string {
  const sentences = flat(text.replace(/[*_`#>|]+/g, ' '), 20_000).match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g)?.map((s) => s.trim()) ?? []
  return cut(sentences.findLast((s) => s.endsWith('?')) ?? sentences[0] ?? '')
}

/** Why an agent is looked at or told of now. */
export function stopTitle(agent: ChiefAgent, name: string, news: ChiefMessage[], circle?: number): string {
  if (circle) return `${name} goes in circles: the same call ${circle} times`
  const last = gist(agent.question?.text ?? news.findLast((m) => m.from === 'agent' || m.from === 'harness')?.text ?? '')
  const what = agent.state === 'asking' ? 'asks' : agent.state === 'failed' ? 'stopped on a failure' : agent.state === 'stopped' ? 'was closed' : last.endsWith('?') ? 'stopped and asks' : 'finished'
  return last ? `${name} ${what}: ${last}` : `${name} ${what}`
}

/** All of what an agent wrote since it was last told of. */
export const wrote = (news: ChiefMessage[]): string => news.map((m) => `#${m.n} ${m.from}: ${m.text}`).join('\n\n')

export const FAILED: Record<LookFailed['kind'], string> = {
  cancelled: 'was stopped', timeout: 'ran out of time', refused: 'was refused: the key is not good', 'used up': 'was refused: today\'s share of the model is used up',
  model: 'failed: the model answered with an error', unreachable: 'failed: the model could not be reached', unreadable: 'wrote something else than the answer it was asked for',
}

export function lookTitle(name: string, would: number, of: number): string {
  return `Looked at ${name}: ${of === 0 ? 'no answer' : would === 0 ? 'nothing for them' : `${would} of ${of} would bring it`}`
}

/** While too few have answered: what comes of it is not known, and the others are asked again. */
export const lookedTitle = (name: string, answered: number, all: number): string =>
  `Looked at ${name}: ${answered ? `${answered} of ${all} ${answered === 1 ? 'has' : 'have'} answered, ${all - answered === 1 ? 'the last is' : 'the others are'} asked again` : 'no answer'}`

/** What code makes of three looks. [again]: the second time, half an hour after it stopped. */
export function lookRules({ would, of, failed, again, need }: { would: number; of: number; failed: LookFailed['kind'][]; again: boolean; need: number }): string[] {
  const rules = failed.map((kind) => `One look ${FAILED[kind]}.`)
  if (!of) return rules
  const count = `${would} of ${of} would bring it`
  if (again) {
    rules.push('It stopped half an hour ago and nobody answered, so it was looked at a second time. Now all of them must agree.')
    rules.push(would >= need && would === of ? `${count}, so it opens, unless something no look could see covers it.` : `${count}, so it is left alone.`)
  } else if (would >= need) rules.push(`${count}, and ${need} are enough: it opens, unless something no look could see covers it.`)
  else rules.push(would ? `${count}, and it takes ${need}: Think hears of it as news.` : 'None would bring it: Think hears of it as news.')
  return rules
}

/** "Site", "Site and Docs", "Site, Docs and 3 more". */
export function listed(names: string[]): string {
  return names.length <= 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
}
