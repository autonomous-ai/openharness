/**
 * Who speaks of what Chief has just said, with a name out of it, speaks to Chief: silence is no answer to that. And what they say an agent
 * could do is asked back, as what it would be told: "I'm sure the Bakery one could chat to Mia" was met with nothing (2026-12-29).
 */
import { doubts, isQuestion, plain } from './heard.js'
import { literal } from './literal.js'
import { mentioned, NAMED } from './names.js'
import type { ChiefAgent } from '../types.js'

/** What stands before whom they mean. */
const LEAD = /^(?:(?:oh|ah|well|so|but|and|then|ok|okay|yes|no|hm+|surely|of course|probably|i(?:['’]?m| am) (?:pretty |quite )?sure|i (?:think|guess|bet|suppose|believe)|chắc|vậy|thì|à|ờ|ừ)[\s,.]+)*(?:that\s+)?/iu
const COULD = /\s(?:can|could|có thể|cứ)\s+(?:(?:just|simply|also|easily|probably|surely|directly|then|always)\s+)*(?=\p{L})/iu
/** How it is, or was, what it is not to do, and what happens to it: "Site could break again" is a worry, and no order. */
const IS_NO_DOING = /^(?:be|have|not|n['’]t|never|only|do (?:it|that|this|so)?$|need|know|take(?! (?:care|over|down|out|off|it|them|this|that)\b)|lose|fail|break|crash|hang|die|stall|run out|get (?:stuck|worse|better|lost)|see|hear|feel|seem|look (?:like|bad|good)|become|cost|last|happen|không|đừng|chưa|bị|hỏng|chết|biết|cần|mất)(?=[\s,.!]|$)/iu
/** What they say one agent could do: no question, and nothing it was, is or should not. */
export function couldDo(words: string, agents: ChiefAgent[]): { agent: string; words: string } | undefined {
  if (isQuestion(words) || doubts(words)) return undefined
  const said = words.normalize('NFC').replace(LEAD, ''), at = COULD.exec(` ${said}`)
  if (!at) return undefined
  // One place in front of it was put there for the pattern.
  const who = ` ${said}`.slice(0, at.index).trim(), does = ` ${said}`.slice(at.index + at[0].length).trim().replace(/[\s.!]+$/, '').replace(/^you (?=\S)/iu, '')
  const all = mentioned(agents, who).filter(({ score }) => score >= NAMED), [one] = all
  // "The Bakery one", "Bakery": more is said of it than whom it is.
  const rest = one ? plain(who).replace(plain(one.heard), ' ').replace(/(?<=^| )(?:the|my|our|agent|one|pm|guy|team|bên|con|thằng|đứa|em)(?= |$)/gu, ' ').trim() : ''
  return one && new Set(all.map(({ agent }) => agent.id)).size === 1 && rest === '' && does.length > 2 && !IS_NO_DOING.test(does) ? { agent: one.agent.id, words: does } : undefined
}

const CAN = /^(?:can|could|will|would)\s+/iu, RATHER = /^(?:i(?:['’]d| would)(?: much)? (?:rather(?: have)?|prefer(?: it if)?|like(?: it if)?))\s+/iu
const KINDLY = /^(?:(?:please|just|also|maybe|perhaps|quickly)\s+)+/iu
/** "Can Garden come up with a name for it?", "I'd rather Shop wrote the slogan.": by its form a question, or a wish, and most often an order. Whether it is one is for the judge to say (orders.ts). In
 *  [words] it is as it goes to that agent. */
export function wantsOf(heard: string, agents: ChiefAgent[]): { agent: string; words: string } | undefined {
  const said = heard.normalize('NFC').replace(LEAD, '').trim(), lead = CAN.exec(said)?.[0] ?? RATHER.exec(said)?.[0]
  if (lead === undefined || /[.!?…]\s/u.test(said)) return undefined
  const isAsked = CAN.test(said), behind = said.slice(lead.length).replace(/[\s.!?…]+$/u, ''), all = mentioned(agents, behind).filter(({ score }) => score >= NAMED), [one] = all
  if (!one || new Set(all.map(({ agent }) => agent.id)).size > 1 || (isAsked && !said.endsWith('?'))) return undefined
  // Whom they mean stands first in it: "Can you and Garden ...", "I'd rather have the fence that Garden painted" are something else.
  const whom = new RegExp(`^(?:the\\s+)?${literal(one.heard).replace(/\s+/gu, '\\s+')}(?:\\s+(?:one|agent))?\\s+`, 'iu').exec(behind)?.[0]
  const does = whom && behind.slice(whom.length).replace(KINDLY, '')
  // Something stands behind it: that may be for Chief, "but let me hear it first", and only the model can tell.
  if (!does || /[,;]|\s(?:and|but)\s/iu.test(does) || does.split(/\s+/u).length < 2 || IS_NO_DOING.test(does) || /^(?:than|and|or|to be)(?= )/iu.test(does)) return undefined
  return { agent: one.agent.id, words: isAsked ? `${does[0]!.toUpperCase()}${does.slice(1)}.` : `${lead}you ${does}.` }
}

const NO_NAME = /^(?:I|Chief|Mac|Pro|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|Today|Tomorrow|Tonight)$/u
/** The names in [text]. The first word of a sentence has its capital for that alone. */
export const namesIn = (text: string): string[] => [...text.matchAll(/(?<=[\p{L}\p{N},;:'’"”)] )\p{Lu}[\p{L}\p{N}]+/gu)].map(([name]) => name).filter((name) => !NO_NAME.test(name))
/** A name in what Chief said last ([before]) that is in what they say now. */
export function nameOf(before: string, heard: string): string | undefined {
  const said = ` ${plain(heard)} `
  return namesIn(before).find((name) => said.includes(` ${plain(name)} `))
}
/** They speak of what Chief said last: with a name out of it, an agent's or any other. */
export const speaksOfIt = (before: string, heard: string, agents: ChiefAgent[]): boolean => nameOf(before, heard) !== undefined
  || mentioned(agents, heard).some((one) => one.score >= NAMED && ` ${plain(before)} `.includes(` ${plain(one.heard)} `))
