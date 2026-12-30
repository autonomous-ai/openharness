/**
 * What was written of what they ask, put beside their question before the model begins. Nothing else that it reads has it: a project has
 * six lines on the page and an agent one, with its last words. "Is my cover ready?" was answered from another agent with that word in its
 * name, though the one that makes the cover had told them of it four times that night (2026-12-30).
 */
import { redact } from '../listen/redact.js'
import { OTHERS_LETTERS, outward } from './outward.js'
import { nearest } from '../listen/search.js'
import type { ChiefAgent, Reader } from '../types.js'
import { withoutOrders } from './describe.js'
import { asksDecided, content, decidedOf, plain } from './heard.js'
import { stamp } from './page.js'

/** With more of them the one that tells it is not seen. */
const SHOWN = 6
/** What has less of their words is about something else. */
const LEAST = 0.5
/** What they ask is of these days, and this is read while they wait. The model may look for what is older. */
const BACK_MS = 7 * 24 * 60 * 60_000
/** Alone they name nothing: "is it done yet?" is about what was just spoken of. */
const NAMES_NOTHING = new Set(content('done ready finished works working working going start started stop stopped ends over new old good better best bad big small long short next last soon already again back right left '
  + 'time today tonight tomorrow yesterday morning evening night day week month hour minute people everybody everyone somebody update updates status progress happened happening latest project agent agents team '
  + 'yet longer take taking come problem problems trouble worry else told say said ask asked worth wait important doing done plan point expensive cheap went wrong safe true sure matter question answer idea reason way thing things '
  + 'xong chưa chạy hôm nay tối mai sáng chiều tuần tháng bao giờ phút mới cũ tốt xấu dự án ai làm thế sao vấn đề về việc cái'))
/** "What are the tests saying?" is of the tests, and every message says something. In "the tell me more thing" it is what the thing is called. */
const SAYING = new Set(content('say says saying said tell telling told ask asking asked mean means meant know knows think thinks'))
const CALLED_SO = /(?:^| )(?:the|that|this|your|my|our) (\p{L}+)(?= \p{L})/gu
/** "Is that important?", "did it restart?": of what was just spoken of, whatever else has that one word. */
const OF_IT = /(?:^| )(?:it|its|that|this|those|these|nó|(?:cái|vụ|việc) (?:đó|này))(?= |$)/u

/** What [heard] names, without the words that name nothing by themselves. */
export const naming = (heard: string): string[] => [...new Set(content(heard))].filter((word) => !NAMES_NOTHING.has(word))
const HOURS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'], MINUTES: Record<string, number> = { ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50 }
const TIME = new RegExp(`(?<=^| )(${HOURS.join('|')}) (?:oh (five)|(${Object.keys(MINUTES).join('|')})(?: (five))?)(?= |$)`, 'gu')
/** The times of [heard] as they are written: "five fifteen" is 5:15, or 17:15. */
const timesIn = (heard: string): string[] => [...plain(heard).matchAll(TIME)].flatMap(([, hour, oh, tens, five]) => {
  const at = HOURS.indexOf(hour!) + 1, minutes = String((tens ? MINUTES[tens]! : 0) + (oh || five ? 5 : 0)).padStart(2, '0')
  return [`${at}:${minutes}`, `${(at + 12) % 24}:${minutes}`]
})
/** What they call theirs an agent calls "your": of "is my cover ready?" it is the one that writes "your cover". */
const THEIRS = /(?:^| )(?:my|our) ((?:[\p{L}\p{N}]+ )?[\p{L}\p{N}]+)/gu
function yoursOf(heard: string): RegExp | undefined {
  const what = [...plain(heard).matchAll(THEIRS)].flatMap(([, thing]) => content(thing!)).map((word) => word.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean)
  return what.length ? new RegExp(`(?<![\\p{L}])your\\s+(?:[\\p{L}\\p{N}]+\\s+)?(?:${what.join('|')})`, 'iu') : undefined
}

/** What it came to stands at the top of an answer, and the words that they ask with may be a page below. */
const BEGINS = 240
/** How [text] begins, and where [words] stand nearest to one another in it, with what is around them. Not where one of them first comes
 *  up: a long report names the project at its top and its numbers a page below. Past [most] letters, where they stand alone. */
export function around(text: string, words: string, most = Infinity): string {
  const flat = text.replace(/\s+/g, ' ').trim(), { from, to } = nearest(flat.toLowerCase(), words.toLowerCase().split(/\s+/).filter(Boolean))
  const at = Math.max(0, from - 120), end = Math.min(flat.length, Math.max(at + 320, Math.min(to, at + 420) + 80))
  const shown = `${at > BEGINS ? `${flat.slice(0, BEGINS)} … ${flat.slice(at, end)}` : flat.slice(0, end)}${flat.length > end ? '…' : ''}`
  if (shown.length <= most) return shown
  const part = flat.slice(at, Math.min(end, at + most - 4))
  return `${at ? '… ' : ''}${part}${at + part.length < flat.length ? '…' : ''}`
}

/** The lines of it, the oldest first: between the person and the agents they write to themselves. None where they name nothing. */
export async function beside(reader: Reader, heard: string, { nameOf, now }: { nameOf(agent: ChiefAgent): string; now: number }): Promise<string[]> {
  const isOwn = asksDecided(heard), called = new Set([...plain(heard).matchAll(CALLED_SO)].flatMap(([, word]) => content(word!)))
  const times = timesIn(heard), its = times.length ? plain(heard).replace(TIME, '') : heard
  const words = [...new Set([...content(isOwn ? decidedOf(its) : its), ...times])].filter((word) => !SAYING.has(word) || called.has(word)), agents = reader.agents().filter((agent) => agent.person && agent.state !== 'gone').map(({ id }) => id)
  if (!agents.length || naming(words.join(' ')).length + times.length < (OF_IT.test(plain(heard)) ? 2 : 1)) return []
  const yours = isOwn ? undefined : yoursOf(heard)
  const found = await reader.search(words.join(' '), { agents, by: isOwn ? ['person'] : ['person', 'agent'], limit: SHOWN * 4, since: new Date(now - BACK_MS).toISOString(), ...(yours && { called: yours }) }), seen = new Set<string>()
  return found.filter(({ part }) => part >= LEAST).flatMap(({ agent, message }) => {
    // For Talk, whose model is of others: no code, and no more than a message's few sentences (outward.ts).
    const text = outward(around(redact(message.from === 'person' ? message.text : withoutOrders(message.text)), words.join(' '), OTHERS_LETTERS), { flat: true })
    if (seen.has(text)) return []
    seen.add(text)
    return [{ at: message.at, line: `${stamp(message.at)} · ${message.from === 'person' ? `they wrote to ${nameOf(agent)}` : `${nameOf(agent)} wrote to them`}: "${text}"` }]
  }).slice(0, SHOWN).sort((a, b) => (a.at < b.at ? -1 : 1)).map(({ line }) => line)
}
