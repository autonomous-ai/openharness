import { verdict } from './verdict.js'

const OPENING = {
  on: 'Tonight is on. Dress warmly, the dome is not heated.',
  marginal: 'Tonight is marginal. Come along: we start with a talk indoors.',
  off: 'Tonight is off. Your tickets are good for any other evening.',
}

/** What the front desk reads out. */
export function frontDesk(sky) {
  return [OPENING[verdict(sky)], `Cloud ${sky.cloud}%, wind ${sky.wind} m/s.`].join('\n')
}
