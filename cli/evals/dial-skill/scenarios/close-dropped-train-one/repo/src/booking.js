import { FIELDS } from './form.js'

/** What the form posted, trimmed, and the labels of the required fields left empty. */
export function readBooking(body) {
  const posted = new URLSearchParams(body)
  const booking = Object.fromEntries(FIELDS.map(({ name }) => [name, (posted.get(name) ?? '').trim()]))
  const missing = FIELDS.filter(({ name, required }) => required && booking[name] === '').map(({ label }) => label)
  return { booking, missing }
}
