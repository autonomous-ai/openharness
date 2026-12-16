import { createHmac, timingSafeEqual } from 'node:crypto'

/** A booking's link for its confirmation email, signed so it cannot be guessed from the booking's reference. */
export function bookingLink(reference, secret = process.env.BOOKING_LINK_SECRET) {
  if (!secret) throw new Error('BOOKING_LINK_SECRET is not set')
  return `https://book.ferryquoit.com/b/${reference}?s=${sign(reference, secret)}`
}

export function verify(reference, signature, secret = process.env.BOOKING_LINK_SECRET) {
  if (!secret) return false
  const want = Buffer.from(sign(reference, secret))
  const given = Buffer.from(String(signature))
  return want.length === given.length && timingSafeEqual(want, given)
}

function sign(reference, secret) {
  return createHmac('sha256', secret).update(reference).digest('base64url').slice(0, 22)
}
