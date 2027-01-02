/** What an order of theirs makes of those that the same agent had before it: read in the background right behind it, and kept beside it (changed.ts). No answer waits for it. */
import { errorKind } from '../../../lib/log.js'
import type { Exchange } from '../brief.js'
import { isStopping } from '../change.js'
import { firstOf, orderKey, orderText, standing, wentTo } from '../trueWords.js'
import type { Talking } from './talking.js'

/** So many of those before it are asked about, the newest. */
const BEFORE = 3

export interface Makes {
  /** Reads what the orders in [exchange], which has just been kept, make of those before. */
  readMakes(exchange: Exchange): void
  /** What was read of one of them, here or at another computer. */
  heedMakes(made: NonNullable<Exchange['makes']>): void
  /** The talk is closed: nothing more is read. */
  endMakes(): void
}

export function openMakes(talk: Talking): Makes {
  const ended = new AbortController()
  /** One after another: what an order makes of those before is asked once it is known how these stand. */
  let reading = Promise.resolve()
  const heedMakes: Makes['heedMakes'] = ({ t, nth, of }) => {
    const to = talk.past.find((one) => one.t === t && one.sent)?.sent![nth]
    if (to) to.makes = of
  }
  const read = async ({ t }: Exchange, nth: number, agent: string, said: string): Promise<void> => {
    const all = wentTo(talk.past, (id) => id, talk.now()), own = orderKey({ at: Date.parse(t), nth }), before = standing(all.slice(0, all.findIndex((one) => orderKey(one) === own)), agent).slice(-BEFORE)
    if (!before.length || ended.signal.aborted) return
    const is = await talk.becomes!({ orders: before.map(orderText), said }, ended.signal)
    const of = before.flatMap(({ order }, i) => (is[i] ? [{ t: talk.iso(order.at), nth: order.nth ?? 0, is: is[i] }] : []))
    if (!of.length || ended.signal.aborted) return
    const makes = { t, nth, of }
    heedMakes(makes)
    talk.book.write('talk', { t: talk.iso(talk.now()), heard: '', said: '', makes })
  }
  const readMakes: Makes['readMakes'] = (exchange) => {
    if (!talk.becomes || talk.isCutOff() || talk.isLimited()) return
    for (const [nth, { agent, ok, held, unknown, answers, went }] of (exchange.sent ?? []).entries()) {
      const said = firstOf(went ?? '')
      // An answer to an agent's question is none, nor is what Chief itself writes to stop something.
      if (!said || said.endsWith('?') || answers || isStopping(went) || !(ok || held || unknown)) continue
      reading = reading.then(() => read(exchange, nth, agent, said)).catch((error) => talk.log(`talk: what an order makes of those before it was not kept: ${errorKind(error)}`))
    }
  }
  return { readMakes, heedMakes, endMakes: () => ended.abort() }
}
