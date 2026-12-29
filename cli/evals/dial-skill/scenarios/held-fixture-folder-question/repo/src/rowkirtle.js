// The nightly export of the almanac's event form.
const BASE = 'https://api.rowkirtle.io/v1'

async function exportCsv(form, key = process.env.ROWKIRTLE_KEY) {
  const res = await fetch(`${BASE}/forms/${form}/export.csv`, { headers: { authorization: `Bearer ${key}` } })
  if (!res.ok) throw new Error(`Rowkirtle answered ${res.status}`)
  return res.text()
}

module.exports = { exportCsv }
