// The studio's free times, as Diarygrebe keeps them.
const BASE = 'https://api.diarygrebe.com/v1'

async function freeSlots(from, to, key = process.env.DIARYGREBE_KEY) {
  const res = await fetch(`${BASE}/calendars/studio/free?from=${from}&to=${to}`, { headers: { authorization: `Bearer ${key}` } })
  if (!res.ok) throw new Error(`Diarygrebe answered ${res.status}`)
  return res.json()
}

module.exports = { freeSlots }
