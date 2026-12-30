/**
 * Two orders in one breath, for two agents: "tell Shop to stop tell Docs to go on", "ask Shop to wait and Docs to start". Each is heard by itself, first the one
 * and then the other, so that neither agent gets both and none is dropped: of what the model makes of the two together one half was lost (2026-12-30).
 */
import type { ChiefAgent } from '../types.js'
import { plain } from './heard.js'
import { mentioned, NAMED } from './names.js'
import { headOf, isBesideOf, namesAt, order, saidFor } from './plain.js'
import { DOES_EN } from './words.js'

/** [either]: it may be one order for that agent, or two, and nobody can tell. */
export type Apart = { first: string; besides: string } | { either: string; message: string }

/** Where the next order may begin: behind a word that joins, or with none, as a recognizer writes no full stop. */
const NEXT = /(?<joint>[,;]? (?:(?:oh )?and also|(?:oh )?and then|(?:oh )?and|also|but|then|còn|rồi|và|với lại|nhưng) |[,;.!]+ )|(?<= )(?=(?:please |chief )?(?:tell|ask|remind|have|bảo|nhắn|nhờ|nhắc|kêu|dặn|nói với) )/giu
/** With one of these before it the word that tells is a part of the first order: "tell Shop to go and ask", "bảo Shop qua nhờ". */
const RELAYS = new Set('to and then or not don t never must should can will would could let go come call run try going who if when để hãy cứ giúp đừng không khỏi phải cần nên sẽ tự và rồi xong thì nhớ mà là qua ra sang lên xuống gọi chạy nếu khi'.split(' '))
/** What an agent waits for, or works with, may be the other one: "wait for Mail and Docs to finish". */
const WITH = /(?:^| )(?:for|until|till|help|let|allow|with|between|chờ|đợi|với|giúp|cho|của|để|giữa|tới khi|đến khi) (?!(?:đi|thôi|nhé|nha)$)\S/u
/** With one of these between them they are two all the same. */
const PARTS = /^(?:[,;] ?)?(?:còn|nhưng|but|then|and then|rồi)$/iu
/** It says how that agent stands, and is no order for it. */
const STANDS = /^(?:đang|đã|chưa|bị|vẫn|là|có|không)(?= |$)|(?:^| )(?:rồi|chưa|không)$/u

/** [text] in two, where another agent is told something in it. */
export function orderAndNext(text: string, agents: ChiefAgent[]): Apart | undefined {
  const head = headOf(text), whom = namesAt(head ? head.rest : text, agents)
  if (!whom?.rest || (!head && !DOES_EN.has(plain(whom.rest).split(' ')[0]!))) return undefined
  const from = text.length - whom.rest.length, by = nextByName(text, from, agents)
  if (by !== undefined) return { first: text.slice(0, by).trimEnd(), besides: text.slice(by) }
  if (!head) return undefined
  for (const { index, 0: all, groups } of text.matchAll(NEXT)) {
    if (index <= from) continue
    const first = text.slice(0, index).trimEnd(), next = text.slice(index + all.length).trim(), done = plain(first.slice(from)), last = done.split(' ').at(-1)!
    const told = headOf(next), its = told && namesAt(told.rest, agents)
    // "Đi" ends an order, and begins one: "bảo Shop dừng đi nhờ Docs quét", "bảo Shop đi nhờ Docs quét".
    if (its?.rest && (groups?.joint ?? '') !== '' ) return { first, besides: next }
    if (its?.rest && !RELAYS.has(last) && done !== 'đi') return { first, besides: next }
    if (its || !groups?.joint) continue
    const other = namesAt(next, agents)
    if (!other?.rest || other.isMaybe || !isBesideOf(other.rest) && (STANDS.test(plain(other.rest)) || !/\p{L}/u.test(other.rest))) continue
    const isNamed = mentioned(agents, done).some(({ heard, score }) => score >= NAMED && done.endsWith(heard))
    if (!isBesideOf(other.rest) && head.isEnglish) continue
    if (PARTS.test(groups.joint.trim()) || (!isNamed && (/^[,;]/u.test(groups.joint) || !WITH.test(done)))) {
      // "And Docs to stamp it": what passed the first on does so for this one.
      return { first, besides: isBesideOf(other.rest) ? `${head.head}${next.slice(0, next.length - other.rest.length)}${other.rest.replace(/^(?:thì |cứ |hãy )+/iu, '')}` : next }
    }
    return whom.ids.length === 1 && !whom.isMaybe ? { either: whom.ids[0]!, message: whom.rest.replace(/^(?:please )?to /iu, '').replace(/[.!…\s]+$/u, '') } : undefined
  }
  return undefined
}

/** "Plum get the boxes Birch find the string": where another one's name stands with something to do right behind it, and not behind "help" or "let". */
function nextByName(text: string, from: number, agents: ChiefAgent[]): number | undefined {
  for (const { index } of text.matchAll(/(?<= )(?=\p{Lu})/gu)) {
    const last = plain(text.slice(from, index)).split(' ').at(-1)!, its = index > from ? namesAt(text.slice(index), agents) : undefined
    if (its?.rest && !its.isMaybe && DOES_EN.has(plain(its.rest).split(' ')[0]!) && !DOES_EN.has(last) && !RELAYS.has(last) && !/^(?:for|until|till|help|let|make|have|see|with|and)$/u.test(last)) return index
  }
  return undefined
}

/** The order in [besides], which waited, and what comes after it. */
export function nextOf(besides: string, agents: ChiefAgent[]): { agents: string[]; message: string; besides?: string } | undefined {
  const two = orderAndNext(besides, agents), first = two && 'first' in two ? two : { first: besides, besides: '' }, its = order(first.first, agents, true)
  const rest = [its?.besides, first.besides].filter(Boolean).join('. '), asked = its ? { agents: its.agents ?? [its.asks], message: its.message } : saidFor(first.first, agents)
  return asked && { ...asked, ...(rest && { besides: rest }) }
}
