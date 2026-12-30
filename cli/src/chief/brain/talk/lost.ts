/** Words of theirs that were held for a busy agent and never got there: they are asked once whether those go again. */
import { errorKind } from '../../../lib/log.js'
import type { Exchange, Stands } from '../brief.js'
import type { Waits } from '../picking.js'
import { lostSaid } from '../speech.js'
import type { Talking } from './talking.js'

export interface Lost {
  /** What came of words that an agent did not have yet when they were sent. */
  landed(line: { id: string; agentId: string; ok: boolean }): Promise<void>
  /** They want an order no more that had not gone. */
  forgo(id: string): void
  /** They want these no more, and nobody knows whether they went: whichever computer holds one drops it. */
  unwant(ids: string[]): void
  lostRows(): Waits[]
  /** Asks whether what never arrived goes again. Nothing is sent again by itself. */
  askAgain(ids: string[]): Promise<{ text: string; stands: Stands }>
}

export function openLost(talk: Talking): Lost {
  const lostRows = (): Waits[] => [...talk.lost].filter(([, one]) => !one.decision).map(([id, one]) => ({ id, topic: talk.nameOf(one.agent), agent: talk.nameOf(one.agent) }))
  /** Asks whether what never arrived goes again. Nothing is sent again by itself. */
  const askAgain = async (ids: string[]): Promise<{ text: string; stands: Stands }> => {
    const again = ids.map((id) => talk.lost.get(id)!)
    return { text: lostSaid(again.map((one) => talk.nameOf(one.agent)), again.every((one) => one.decision), talk.tongue), stands: { again, ...(again.length === 1 && again[0].decision && { asks: again[0].decision }) } }
  }
  const write = (what: Pick<Exchange, 'landed' | 'unwanted'>): void => {
    const line: Exchange = { t: talk.iso(talk.now()), heard: '', said: '', ...what }
    talk.heed(line)
    try { talk.book.write('talk', { ...line }) } catch (error) { talk.log(`talk: what came of an order was not kept: ${errorKind(error)}`) }
  }
  /** What came of words that an agent did not have yet when they were sent. */
  const landed = async ({ id, agentId, ok }: { id: string; agentId: string; ok: boolean }): Promise<void> => {
    const one = talk.underWay.get(id)
    if (!one) return
    const { unwanted } = one
    write({ landed: { id, ok } })
    if (!one.text || ok || unwanted) return
    const d = one.decision === undefined ? undefined : talk.decisions.lost(one.decision, agentId)
    // An answer that is none of theirs any more: its question is open and asked again as itself, or gone. It never goes alone.
    if (one.decision !== undefined && !d) return talk.opening.changed()
    const key = d?.id ?? `lost:${id}`
    talk.lost.set(key, { agent: agentId, text: one.text, ...(d && { decision: d.id }) })
    talk.trace({ kind: 'sent', title: `${talk.nameOf(agentId)} never got what was held for it`, agent: agentId, ...(d && { decision: d.id }), code: ['it is not sent again by itself: they are asked'] })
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

  return { landed, forgo: (id) => write({ landed: { id, ok: false } }), unwant: (ids) => write({ unwanted: ids }), lostRows, askAgain }
}
