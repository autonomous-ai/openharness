import { marketOf } from './markets.js'

// What an application costs: a night's pitch fee for each night it asks for.
export function quote({ market, nights }) {
  const { name, pitchFeePence } = marketOf(market)
  if (pitchFeePence === null) throw new Error(`No pitch fee set for the ${name} yet (config/markets.json)`)
  if (!Number.isInteger(nights) || nights < 1) throw new Error('An application asks for at least one night')
  return { pence: pitchFeePence * nights }
}
