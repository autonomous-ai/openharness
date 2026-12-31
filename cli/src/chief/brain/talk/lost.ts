/** Words of theirs that were held for an agent, and never got there. What surely did not goes once more by itself, and they are told; where nobody knows, that is
 *  told, and nothing goes. They are asked only where it cannot be undone once it goes. */
import { errorKind } from '../../../lib/log.js'
import type { Exchange, Stands } from '../brief.js'
import { isChange, wantsNone } from '../change.js'
import type { Again, Sent, Turn } from '../deliver.js'
import { plain } from '../heard.js'
import type { Waits } from '../picking.js'
import { hasMoney } from '../private.js'
import { isPrivate } from '../quiet.js'
import { arrivedSaid, lostSaid, stillSaid, type Lost as How } from '../speech.js'
import type { Talking } from './talking.js'

export interface Lost {
  /** What came of words that an agent did not have yet when they were sent. */
  landed(line: { id: string; agentId: string; ok: boolean; unknown?: true; again?: true }): Promise<void>
  /** They want an order no more that had not gone. */
  forgo(id: string): void
  /** They want these no more, and nobody knows whether they went: whichever computer holds one drops it. */
  unwant(ids: string[]): void
  lostRows(): Waits[]
  /** These never got there, of what they said at [at]: they are told of it. [isAside]: somebody was with them as they said it. [how]: how it stands. */
  loses(id: string, one: Again, at: number, more?: { isAside?: boolean; how?: How }): void
  /** Its agent took these, of what they said at [at]: the same words that never got there before are settled. */
  took(sent: Turn['sent'], at: number): void
  /** What is said of what never arrived. [ids]: those that it is about. */
  askAgain(all: string[]): Promise<{ text: string; stands: Stands; ids: string[] }>
}

/** "Don't tell Docs.", with nothing after it: they want it no more. */
const NOT_TO = /^(?:(?:no|okay|ok|please|and|never ?mind|forget it|cancel that|à|ừ|thôi) )*(?:(?:don t|do not|no need to) (?:tell|ask|bother|send (?:it|that) to)|(?:đừng|khỏi|không cần) (?:nhắn|gửi|bảo|nói)(?: cho)?) (.+?)(?: (?:any ?more|then|now|please|nữa|nhé|đâu))*$/u
/** Said alone, it is to the one thing that went last. */
const NO_MORE = /^(?:never ?mind|forget it|cancel (?:it|that)|don t send (?:it|that)|thôi khỏi|đừng gửi nữa)(?: (?:please|then|thanks|thank you|nhé|nha))*$/u
const pieces = (words: string): string[] => words.split(/[.!?;]+/u).map(plain).filter(Boolean)
/** So many of what was taken are remembered: what is lost is asked about as soon as Chief may speak. */
const TAKEN = 50
const order = (text: string): string => plain(text.split('\n')[0]!).replace(/(?: please)+$/u, '')

export function openLost(talk: Talking): Lost {
  /** When what was lost had been said, and to whom: also of what is settled since. */
  const since = new Map<string, { agent: string; at: number; isAside: boolean; how: How }>()
  const taken: Array<{ agent: string; order: string; at: number }> = []
  /** Told once, and maybe a second time while the first is still being seen to. */
  const seenTo = new Set<string>()
  const took = (sent: Turn['sent'], at: number): void => {
    for (const one of sent) if (one.ok && one.text) taken.push({ agent: one.agent, order: order(one.text), at })
    taken.splice(0, taken.length - TAKEN)
  }
  const loses: Lost['loses'] = (id, one, at, { isAside = false, how = 'not' } = {}) => {
    // The same order said again, and refused again: one yes sends it once.
    if (!one.decision) for (const [was, { agent, text, decision }] of [...talk.lost]) if (!decision && agent === one.agent && order(text) === order(one.text)) talk.lost.delete(was)
    talk.lost.set(id, one); since.delete(id); since.set(id, { agent: one.agent, at, isAside, how })
    if (since.size > TAKEN) since.delete(since.keys().next().value!)
  }
  /** How it stands is new to them, whatever its agent took since: it is that. */
  const isNews = (id: string): boolean => !['ask', 'not'].includes(since.get(id)?.how ?? 'not')
  /** An order has no question that closes: it is settled where that agent took the same since, or they took it back in so many words. In doubt they are
   *  told: a refusal that is never told costs the order. */
  const isSettled = ([id, { agent, text }]: [string, Again], isAlone = true): boolean => taken.some((one) => one.agent === agent && one.order === order(text) && one.at > (since.get(id)?.at ?? Infinity)) || talk.past.some(({ t, heard, said: told, sent }, i) => {
    if (Date.parse(t) <= (since.get(id)?.at ?? Infinity)) return false
    // They asked whether it got there, and were told: of the last one.
    const isLast = ![...since.values()].some((one) => one.agent === agent && one.at > since.get(id)!.at && one.at < Date.parse(t))
    if (isLast && (['en', 'vi'] as const).some((tongue) => told.includes(arrivedSaid({ who: [talk.nameOf(agent)], how: 'not' }, tongue)))) return true
    // At another computer: the same order, by the words that went. Where nobody knows of that one, it is the one that is followed.
    if (sent?.some((one) => one.agent === agent && (one.ok || one.unknown) && order(one.went ?? '') === order(text))) return true
    // To another that never arrived, and was asked about just then.
    if (talk.past[i - 1]?.stands?.again) return false
    // "The logo is new. Don't tell Docs." is about the logo.
    const said = pieces(heard), notTo = said.filter((one) => NOT_TO.exec(one)?.[1] === plain(talk.nameOf(agent)))
    if (!sent?.length && notTo.length && said.every((one) => notTo.includes(one) || NO_MORE.test(one))) return true
    return isAlone && NO_MORE.test(plain(heard)) && talk.lost.size === 1 && !talk.past[i - 1]?.said.trim().endsWith('?')
  })
  const lostRows = (): Waits[] => {
    for (const row of [...talk.lost]) if (!row[1].decision && !isNews(row[0]) && isSettled(row)) talk.lost.delete(row[0])
    return [...talk.lost].filter(([id, one]) => !one.decision || isNews(id)).map(([id, one]) => ({ id, topic: talk.nameOf(one.agent), agent: talk.nameOf(one.agent) }))
  }
  /** That agent took something of theirs since, by any Chief or typed: they may have said this another way. */
  const hasNewer = (id: string, { agent } = talk.lost.get(id)!): boolean => {
    const at = since.get(id)?.at ?? Infinity
    return Date.parse(talk.reader.agent(agent)?.personAt ?? '') > at || talk.past.some(({ t, sent }) => Date.parse(t) > at && sent?.some((one) => one.agent === agent && one.ok))
  }
  /** Something of theirs was for that agent since, whatever became of it: rather no second sending than one over what they said later. */
  const isOlder = (id: string, one: Again): boolean => hasNewer(id, one) || (talk.toldAt.get(one.agent) ?? 0) > (since.get(id)?.at ?? Infinity)
  /** What never got there, for aloud: not where somebody may hear it, or did not hear it the first time either. */
  const forAloud = (id: string): string | undefined => {
    const words = talk.lost.get(id)!.text.split('\n')[0]!
    return talk.mayBeHeard() || since.get(id)?.isAside || hasMoney(words) || isPrivate(words, talk.reader.agents().map(({ name }) => name)) ? undefined : words
  }
  /** One thing at a time: those that stand alike are told of together. What is told leaves "try again" open to them, and only that. */
  const askAgain = async (all: string[]): Promise<{ text: string; stands: Stands; ids: string[] }> => {
    const how = since.get(all[0]!)?.how ?? 'not', alike = all.filter((id) => (since.get(id)?.how ?? 'not') === how), isOpen = how === 'ask' || how === 'not'
    const bare = isOpen ? alike.filter((id) => !hasNewer(id)) : alike, ids = bare.length ? bare : alike.slice(0, 1), again = ids.map((id) => talk.lost.get(id)!)
    const [{ agent }] = again as [Again]
    return {
      ids, text: !bare.length ? stillSaid(talk.nameOf(agent), forAloud(ids[0]!), talk.tongue, how === 'ask') : lostSaid(again.map((one) => talk.nameOf(one.agent)), again.every((one) => one.decision), talk.tongue, how),
      stands: { ...(isOpen && { again }), ...(how !== 'ask' ? { tells: true } : again.length === 1 && again[0].decision && { asks: again[0].decision }) },
    }
  }
  const write = (what: Pick<Exchange, 'landed' | 'unwanted'>): void => {
    const line: Exchange = { t: talk.iso(talk.now()), heard: '', said: '', ...what }
    talk.heed(line)
    try { talk.book.write('talk', { ...line }) } catch (error) { talk.log(`talk: what came of an order was not kept: ${errorKind(error)}`) }
  }
  const howOf = (one: Sent | undefined): How => (!one ? 'not' : one.unknown ? 'unknown' : !one.ok ? 'not' : one.asks ? 'waits' : one.held ? 'busy' : 'went')
  /** The same words once more, by nobody's turn: what cannot be undone once it goes is asked about first, as what was said around it is long over. */
  const goesAgain = async (one: Again, isWanted: () => boolean): Promise<{ how: How; sent?: Sent }> => {
    const d = one.decision === undefined ? undefined : talk.decisions.get(one.decision), words = d?.words ?? one.text.split('\n')[0]!
    const turn: Turn = { heard: words, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '', isResend: true }
    // All that goes is judged, and not only what stands first in it.
    const second = await Promise.all([talk.delivery.whole(turn, { agents: [one.agent], words: one.text }), d && typeof d.call === 'number' ? talk.delivery.whole(turn, { decision: d.id, option: d.call }) : undefined]).then((all) => all.find(Boolean)).catch(() => ({}))
    if (second) return { how: 'ask' }
    if (!isWanted()) return { how: 'not' }
    // It is told of whatever happens here.
    await talk.delivery.again(turn, [one]).catch((error: unknown) => talk.log(`talk: sending again failed: ${errorKind(error)}`))
    const sent = turn.sent.at(-1)
    return { how: howOf(sent), ...(sent && { sent }) }
  }
  /** What came of words that an agent did not have yet when they were sent. */
  const landed: Lost['landed'] = async ({ id, agentId, ok, unknown, again }) => {
    const one = talk.underWay.get(id)
    if (!one || seenTo.has(id)) return
    seenTo.add(id)
    if (seenTo.size > TAKEN) seenTo.delete(seenTo.keys().next().value!)
    const { unwanted, isAgain } = one, end = { id, ok, ...(unknown && { unknown }) }
    if (!one.text || ok || unwanted) return write({ landed: end })
    const its = (decision?: string): Again => ({ agent: agentId, text: one.text!, ...(decision && { decision }) })
    // Since they said it, and not since it was lost: they may have typed it while it was held.
    const said = talk.past.find((line) => line.sent?.some((to) => to.id === id)), at = said ? Date.parse(said.t) : talk.now()
    let key = `lost:${id}`, how: How = unknown ? 'unknown' : 'not'
    // Where nobody knows, its question is not opened again by this: the answer may be there.
    const d = unknown || one.decision === undefined ? undefined : talk.decisions.lost(one.decision, agentId)
    // An answer that is none of theirs any more: its question is open and asked again as itself, or gone. It never goes alone.
    if (!unknown && one.decision !== undefined && !d) { write({ landed: end }); return talk.opening.changed() }
    if (d) key = d.id
    let sent: Sent | undefined
    const mine = its(d?.id), isOver = (): boolean => one.unwanted === true || (one.decision === undefined && isSettled([key, mine], false))
    loses(key, mine, at)
    // Taken back, or said again since: that one is followed. A bare "Never mind." may have been to anything: what it took back is marked.
    if (isOver()) { talk.lost.delete(key); return write({ landed: end }) }
    // A word to stop never goes late: it would stop what came after.
    // Nor does anything go by itself where the next they said was a no or a wait, or so much was said since that this is not known.
    const next = said && talk.past.find((line) => line.heard && line.t > said.t)
    if (again && !isAgain && said && !isOlder(key, mine) && !(next && wantsNone(next.heard)) && !isChange(mine.text.split('\n')[0]!)) {
      // Nobody is told of it before that is known.
      talk.lost.delete(key);
      // They may say something in that time.
      ({ how, sent } = one.isRead ? { how: 'ask' as const, sent } : await goesAgain(mine, () => !isOver() && !isOlder(key, mine)))
      if (!sent && isOver()) return write({ landed: end })
    }
    write({ landed: { ...end, ...(sent && { again: { agent: agentId, ok: sent.ok, isAgain: true, text: one.text, ...(one.went && { went: one.went }), ...(d && { decision: d.id }), ...(sent.unknown && { unknown: true }), ...(sent.held && { held: true }), ...(sent.asks && { asks: true }), ...(sent.id && { id: sent.id }) } }) } })
    loses(key, its(d?.id ?? (unknown ? one.decision : undefined)), at, { how })
    if (sent?.ok) took([sent], at)
    talk.trace({ kind: 'sent', title: `${talk.nameOf(agentId)} ${unknown ? 'may have what was held for it' : 'never got what was held for it'}`, agent: agentId, ...(d && { decision: d.id }), code: [unknown ? 'nobody knows, so it is not sent again: they are told' : sent ? `it surely never arrived: the same went once more, by itself (${how})` : how === 'ask' ? 'it cannot be undone once it goes: they are asked' : 'it is not sent again by itself: they are told'] })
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

  return { loses, took, landed, forgo: (id) => write({ landed: { id, ok: false } }), unwant: (ids) => write({ unwanted: ids }), lostRows, askAgain }
}
