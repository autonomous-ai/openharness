/** Words of theirs that never got to their agent: the very same go once more by themselves, and where those do not arrive either they are asked. */
import { errorKind } from '../../../lib/log.js'
import type { Exchange, Stands } from '../brief.js'
import { isChange, mayLeave, needless, wantsNone } from '../change.js'
import type { Again, Turn } from '../deliver.js'
import { sentOf } from './says.js'
import { plain } from '../heard.js'
import type { Waits } from '../picking.js'
import { arrivedSaid, lostSaid, notYetSaid, stillSaid } from '../speech.js'
import type { Talking } from './talking.js'

export interface Lost {
  /** What came of words that an agent did not have yet when they were sent. */
  landed(line: { id: string; agentId: string; ok: boolean; unknown?: true; again?: true }): Promise<void>
  /** They want an order no more that had not gone. */
  forgo(id: string): void
  /** They want these no more, and nobody knows whether they went: whichever computer holds one drops it. */
  unwant(ids: string[]): void
  lostRows(): Waits[]
  /** These never got there, of what they said at [at]: they are asked about it. [isAsked]: not in this talk, but as Chief may begin one. */
  loses(id: string, one: Again, at: number, how?: { isAsked?: boolean }): void
  /** What never got there goes once more, as soon as they are not speaking and Chief has answered them. */
  sendsLost(): void
  /** That is not known yet of [id]: nothing is asked about it meanwhile. */
  isGoingAgain(id: string): boolean
  /** Its agent took these, of what they said at [at]: the same words that never got there before are settled. */
  took(sent: Turn['sent'], at: number): void
  /** Asks whether what did not arrive the second time either goes again. [ids]: those that it asks about. */
  askAgain(all: string[]): Promise<{ text: string; stands: Stands; ids: string[] }>
}

/** "Don't tell Docs.", with nothing after it: they want it no more. */
const NOT_TO = /^(?:(?:no|okay|ok|please|and|never ?mind|forget it|cancel that|à|ừ|thôi) )*(?:(?:don t|do not|no need to) (?:tell|ask|bother|send (?:it|that) to)|(?:đừng|khỏi|không cần) (?:nhắn|gửi|bảo|nói)(?: cho)?) (.+?)(?: (?:any ?more|then|now|please|nữa|nhé|đâu))*$/u
/** Said alone, it is to the one thing that went last. */
const NO_MORE = /^(?:never ?mind|forget it|cancel (?:it|that)|don t send (?:it|that)|thôi khỏi|đừng gửi nữa)(?: (?:please|then|thanks|thank you|nhé|nha))*$/u
const pieces = (words: string): string[] => words.split(/[.!?;]+/u).map(plain).filter(Boolean)
/** So many of what was taken are remembered: what is lost is asked about as soon as Chief may speak. */
const TAKEN = 50
/** So long after an agent took it, it stands in its conversation. */
const TOLD_MS = 5_000
const order = (text: string): string => plain(text.split('\n')[0]!).replace(/(?: please)+$/u, '')

export function openLost(talk: Talking): Lost {
  /** When what was lost had been said, and to whom: also of what is settled since. */
  const since = new Map<string, { agent: string; at: number; isUnknown: boolean }>()
  const taken: Array<{ agent: string; order: string; at: number }> = []
  /** What is to go once more, or goes now, with what is to be done once that is known. */
  const again = new Map<string, () => void>()
  /** When something went once more by itself, as its agent's conversation has it: nothing that they wrote to it since. */
  const byItself: Array<{ agent: string; from: number; to: number }> = []
  const took = (sent: Turn['sent'], at: number): void => {
    for (const one of sent) if (one.ok && one.text) taken.push({ agent: one.agent, order: order(one.text), at })
    taken.splice(0, taken.length - TAKEN)
  }
  const loses = (id: string, one: Again, at: number, { isAsked = false, isUnknown = false } = {}): void => {
    // The same order said again, and refused again: one yes sends it once.
    if (!one.decision) for (const [was, { agent, text, decision }] of [...talk.lost]) if (!decision && agent === one.agent && order(text) === order(one.text)) talk.lost.delete(was)
    talk.lost.set(id, one); since.delete(id); since.set(id, { agent: one.agent, at, isUnknown })
    if (since.size > TAKEN) since.delete(since.keys().next().value!)
    if (!isAsked) again.set(id, () => { void ask(id).catch((error) => talk.log(`talk: what did not arrive was not told: ${errorKind(error)}`)) })
  }
  /** An order has no question that closes: it is settled where that agent took the same since, or they took it back in so many words. In doubt they are
   *  asked: that costs a "no", and a refusal that is never told costs the order. */
  const isSettled = ([id, { agent, text }]: [string, Again]): boolean => taken.some((one) => one.agent === agent && one.order === order(text) && one.at > (since.get(id)?.at ?? Infinity)) || talk.past.some(({ t, heard, said: told, sent, again: isAgain }, i) => {
    if (Date.parse(t) <= (since.get(id)?.at ?? Infinity)) return false
    // They asked whether it got there, and were told: of the last one.
    const isLast = ![...since.values()].some((one) => one.agent === agent && one.at > since.get(id)!.at && one.at < Date.parse(t))
    if (isLast && (['en', 'vi'] as const).some((tongue) => told.includes(arrivedSaid({ who: [talk.nameOf(agent)], how: 'not' }, tongue)))) return true
    // At another computer: the same order, by the words that went. Where nobody knows of that one either, it is the one that is followed.
    if (sent?.some((one) => one.agent === agent && (one.ok || (one.unknown && !isAgain)) && order(one.went ?? '') === order(text))) return true
    // To another that never arrived, and was asked about just then.
    if (talk.past[i - 1]?.stands?.again) return false
    // "The logo is new. Don't tell Docs." is about the logo.
    const said = pieces(heard), notTo = said.filter((one) => NOT_TO.exec(one)?.[1] === plain(talk.nameOf(agent)))
    if (!sent?.length && notTo.length && said.every((one) => notTo.includes(one) || NO_MORE.test(one))) return true
    // Said alone it is to what went last: an older order, or one to another, is none of that.
    const last = talk.past.slice(0, i).findLast((line) => line.sent?.length)
    return NO_MORE.test(plain(heard)) && talk.lost.size === 1 && !talk.past[i - 1]?.said.trim().endsWith('?') && (!last || last.sent!.some((one) => one.agent === agent && (one.went === undefined || order(one.went) === order(text))))
  })
  const lostRows = (): Waits[] => {
    for (const row of [...talk.lost]) if (!row[1].decision && isSettled(row)) talk.lost.delete(row[0])
    // Of two they are asked in one breath: once it is known of both.
    return [...talk.lost].filter(([, one]) => !one.decision && !again.size).map(([id, one]) => ({ id, topic: talk.nameOf(one.agent), agent: talk.nameOf(one.agent) }))
  }
  /** That agent took something of theirs since, by any Chief or typed: they may have said this another way. */
  const hasNewer = (id: string): boolean => {
    const { agent } = talk.lost.get(id)!, at = since.get(id)?.at ?? Infinity
    const wrote = Date.parse(talk.reader.agent(agent)?.personAt ?? '')
    return (wrote > at && !byItself.some((one) => one.agent === agent && one.from <= wrote && wrote <= one.to + TOLD_MS)) || talk.past.some(({ t, sent, again: isAgain }) => !isAgain && Date.parse(t) > at && sent?.some((one) => one.agent === agent && one.ok))
  }
  /** Two that never went to one agent: "send it" would be of either. */
  const hasTwin = (id: string): boolean => { const one = talk.lost.get(id)!; return one.words !== undefined && [...talk.lost.values()].some((other) => other !== one && other.words !== undefined && other.agent === one.agent) }
  /** Asks whether what did not arrive the second time either goes again. */
  const askAgain = async (all: string[]): Promise<{ text: string; stands: Stands; ids: string[] }> => {
    const isUnknown = since.get(all[0]!)?.isUnknown === true, isUnsent = talk.lost.get(all[0]!)?.words !== undefined, bare = all.filter((id) => !hasNewer(id) && !hasTwin(id) && (since.get(id)?.isUnknown === true) === isUnknown && (talk.lost.get(id)?.words !== undefined) === isUnsent), ids = bare.length ? bare : all.slice(0, 1), again = ids.map((id) => talk.lost.get(id)!)
    const [{ agent }] = again as [Again]
    return { ids, text: isUnsent && bare.length ? notYetSaid([...new Set(again.map((one) => talk.nameOf(one.agent)))], talk.tongue) : !bare.length && !isUnknown ? stillSaid(talk.nameOf(agent), again[0]!.text.split('\n')[0]!, talk.tongue) : lostSaid(again.map((one) => talk.nameOf(one.agent)), again.every((one) => one.decision), talk.tongue, isUnknown), stands: { again, ...(again.length === 1 && again[0].decision && { asks: again[0].decision }) } }
  }
  const write = (what: Pick<Exchange, 'landed' | 'unwanted'>): void => {
    const line: Exchange = { t: talk.iso(talk.now()), heard: '', said: '', ...what }
    talk.heed(line)
    try { talk.book.write('talk', { ...line }) } catch (error) { talk.log(`talk: what came of an order was not kept: ${errorKind(error)}`) }
  }
  /** What came of words that an agent did not have yet when they were sent. */
  const landed: Lost['landed'] = async ({ id, agentId, ok, unknown, again: mayAgain }) => {
    const one = talk.underWay.get(id)
    if (!one) return
    const { unwanted } = one
    write({ landed: { id, ok, ...(unknown && { unknown }) } })
    if (!one.text || ok || unwanted) return
    const d = one.decision === undefined ? undefined : talk.decisions.lost(one.decision, agentId)
    // An answer that is none of theirs any more: its question is open and asked again as itself, or gone. It never goes alone.
    if (one.decision !== undefined && !d) return talk.opening.changed()
    // Since they said it, and not since it was lost: they may have typed it while it was held.
    const key = d?.id ?? `lost:${id}`, said = talk.past.find((line) => line.sent?.some((to) => to.id === id))
    // Only what surely never got there, and may the next time, goes by itself: else its agent could have it twice, and nobody would hear of it.
    // Nor where so much was said since that nobody knows what came after it.
    const isAsked = said?.again === true || !said || !mayAgain, isUnknown = unknown === true
    loses(key, { agent: agentId, text: one.text, ...(mayAgain && { mayAgain }), ...(d && { decision: d.id }) }, said ? Date.parse(said.t) : talk.now(), { isAsked, isUnknown })
    talk.trace({ kind: 'sent', title: `${talk.nameOf(agentId)} never got what was held for it`, agent: agentId, ...(d && { decision: d.id }), code: [said?.again ? 'it had gone once more by itself: they are asked' : isUnknown ? 'nobody knows whether it arrived: they are asked' : isAsked ? 'it would not get there the next time either: they are asked' : 'it goes once more by itself'] })
    if (isAsked) return await ask(key)
    sendsLost()
  }
  /** They are asked about [key]. */
  const ask = async (key: string): Promise<void> => {
    // In a talk, between two turns, it is said as it is known. Else Chief begins one with it.
    if (talk.isQuiet() || !talk.talking || talk.current || talk.speaking) return talk.opening.changed()
    const { text, stands } = await askAgain([key]), was = { before: talk.before, table: talk.table }
    if (stands.asks) talk.table = { id: stands.asks, at: talk.now() }
    if (await talk.speak({ text, ...stands, from: [] }) === undefined) {
      // Not taken: it is still to be told.
      ({ before: talk.before, table: talk.table } = was)
      return talk.opening.changed()
    }
    talk.lost.delete(key)
    talk.keep({ t: talk.iso(talk.now()), heard: '', said: talk.feelings.words(text), stands, began: [key] }, false)
  }

  /** The very same words to the same agent, once. They hear nothing of it where it takes them. */
  const goesAgain = async (id: string): Promise<boolean> => {
    const one = talk.lost.get(id), at = since.get(id)?.at ?? talk.now()
    if (!one || (!one.decision && isSettled([id, one]))) {
      talk.lost.delete(id)
      return true
    }
    // Something of theirs was for that agent since, whatever became of it, the next they said was a no or a wait, or it is a word to stop, that would stop what came after: they are asked.
    const isOver = (): boolean => {
      const next = talk.past.find((line) => line.heard && Date.parse(line.t) > at)
      return hasNewer(id) || talk.past.some(({ t, sent, again: isAgain }) => !isAgain && Date.parse(t) > at && sent?.some((to) => to.agent === one.agent && order(to.went ?? '') !== order(one.text))) || (next !== undefined && (wantsNone(next.heard) || needless(next.heard) || mayLeave(next.heard)))
    }
    if (!one.mayAgain || isOver() || isChange(one.text.split('\n')[0]!)) return false
    const turn: Turn = { heard: one.text.split('\n')[0]!, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '' }
    // What cannot be taken back is asked about first, as is what nobody could tell that of: what was said around their yes is long over.
    const d = one.decision === undefined ? undefined : talk.decisions.get(one.decision)
    const lasting = await Promise.all([talk.delivery.whole(turn, { agents: [one.agent], words: one.text }), d && typeof d.call === 'number' ? talk.delivery.whole(turn, { decision: d.id, option: d.call }) : undefined])
    // They may have taken it back while that was looked at.
    if (!one.decision && isSettled([id, one])) {
      talk.lost.delete(id)
      return true
    }
    if (lasting.some(Boolean) || talk.lost.get(id) !== one || isOver() || talk.current || talk.speaking || talk.guess) return false
    const own = { agent: one.agent, from: talk.now(), to: Infinity }
    byItself.push(own)
    byItself.splice(0, byItself.length - TAKEN)
    const given = await talk.delivery.again(turn, [one]).finally(() => { own.to = talk.now() }), [went] = turn.sent
    if (!went) return !given.ok && one.decision !== undefined
    if (went.ok) {
      talk.lost.delete(id)
      took(turn.sent, at)
    }
    // It may have arrived this time, and that is what they are asked.
    if (went.unknown) since.set(id, { ...since.get(id)!, isUnknown: true })
    // Beside what they had said, and never the last thing that was: what stands before them is as it was.
    const line: Exchange = { t: talk.iso(at + 1), heard: '', said: '', again: true, sent: sentOf(turn.sent) }
    talk.past = [...talk.past, line].sort((a, b) => (a.t < b.t ? -1 : 1))
    talk.heed(line)
    try { talk.book.write('talk', { ...line }) } catch (error) { talk.log(`talk: that something went once more was not kept: ${errorKind(error)}`) }
    return went.ok || went.unknown === true
  }
  let isAtIt = false
  const sendsLost = (): void => {
    const [next] = [...again]
    if (!next || isAtIt || talk.closed || talk.current || talk.speaking || talk.guess) return
    const [id, failed] = next
    isAtIt = true
    void goesAgain(id).catch((error) => { talk.log(`talk: what did not arrive could not go once more: ${errorKind(error)}`); return false }).then((isDone) => {
      again.delete(id)
      isAtIt = false
      if (talk.closed) return
      if (!isDone) failed()
      // What waited for that to be known is asked about now.
      if (!again.size && talk.lost.size) talk.opening.changed()
      sendsLost()
    })
  }

  return { loses, sendsLost, isGoingAgain: (id) => again.has(id), took, landed, forgo: (id) => write({ landed: { id, ok: false } }), unwant: (ids) => write({ unwanted: ids }), lostRows, askAgain }
}
