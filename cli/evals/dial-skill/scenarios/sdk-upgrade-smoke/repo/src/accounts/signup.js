import { createHash } from 'node:crypto'
import { qm } from '../lib/analytics.js'

const INSTRUMENTS = ['piano', 'violin', 'viola', 'cello', 'guitar', 'flute', 'voice']

/** A new shop account from the sign-up form. The id comes from the address, so signing up twice gives one account. */
export function signUp({ email, name, instrument = null }) {
  const address = email.trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) throw new Error(`not an email address: ${email}`)
  if (instrument !== null && !INSTRUMENTS.includes(instrument)) throw new Error(`unknown instrument: ${instrument}`)
  const user = { id: `usr_${createHash('sha256').update(address).digest('hex').slice(0, 12)}`, email: address, name: name.trim(), instrument }
  qm.identify(user.id, { name: user.name, instrument })
  qm.track('Account Created', { userId: user.id, instrument })
  return user
}
