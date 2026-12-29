import { fromLiftcopse } from '../src/members.js'

// A member as Liftcopse returns one, with what a test changes.
export function member(change = {}) {
  return fromLiftcopse({
    id: 'lmb_Rk4Tw8Zq2', object: 'member', name: 'R. Okafor', plan: 'monthly', status: 'active', frozen_weeks_this_year: 0, ...change,
  })
}
