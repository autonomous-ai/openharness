// Each confirmed booking goes on to Hirequern, which the boathouse staff work from.
const BASE = 'https://api.hirequern.com/v2'

async function pushBooking(booking, key = process.env.HIREQUERN_API_KEY) {
  const res = await fetch(`${BASE}/bookings`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(booking),
  })
  if (!res.ok) throw new Error(`Hirequern refused the booking: ${res.status}`)
  return res.json()
}

module.exports = { pushBooking }
