'use strict'

const BASE = 'https://api.hirepintle.com/v1'

/** A Hirepintle payment link for a quote: the hire and the deposit as two lines, the deposit held to refund. */
async function paymentLink(q, booker) {
  const res = await fetch(`${BASE}/payment_links`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.HIREPINTLE_SECRET_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      currency: 'gbp',
      customer: { name: booker.name, email: booker.email },
      lines: [
        { description: `${q.room}, ${q.start} to ${q.end}`, amount: q.hire },
        { description: 'Refundable deposit', amount: q.deposit, refundable: true },
      ],
    }),
  })
  if (!res.ok) throw new Error(`Hirepintle answered ${res.status}`)
  return (await res.json()).url
}

module.exports = { paymentLink }
