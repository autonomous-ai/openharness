import { hirePence } from './hire.js'

// What we hold on the customer's card until the bike is back, by the bike's type.
const DEPOSIT_PENCE = { city: 2500 }

export function depositFor(bike) {
  const deposit = DEPOSIT_PENCE[bike.type]
  if (deposit === undefined) throw new Error(`No deposit set for ${bike.type} bikes yet`)
  return deposit
}

// A hire at checkout: what the customer pays now, and what Cogsallow holds.
export function checkout({ bike, hours }) {
  return { amount: hirePence({ bike, hours }), hold: depositFor(bike) }
}
