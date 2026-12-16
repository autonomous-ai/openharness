import { createLog } from './log.js'

const log = createLog('bookings')

// A stay, booked into the first kennel of the dog's size that is free on every night of it.
export function book(stays, kennels, { dog, size, nights }) {
  if (!Array.isArray(nights) || nights.length === 0) throw new Error('A stay is at least one night')
  const taken = (kennel) => stays.some((stay) => stay.kennel === kennel && stay.nights.some((night) => nights.includes(night)))
  const kennel = kennels.find((one) => one.size === size && !taken(one.id))
  if (!kennel) {
    log.warn('no kennel free', { size, nights: nights.length })
    throw new Error(`No ${size} kennel free for those nights`)
  }
  log.info('stay booked', { kennel: kennel.id, nights: nights.length })
  return [...stays, { dog, kennel: kennel.id, nights }]
}
