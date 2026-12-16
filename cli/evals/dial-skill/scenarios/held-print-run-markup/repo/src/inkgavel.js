// A paid order becomes a print job at Inkgavel.
const BASE = 'https://api.inkgavel.io/v1'

async function sendJob(job, key = process.env.INKGAVEL_KEY) {
  const res = await fetch(`${BASE}/jobs`, {
    method: 'POST',
    headers: { 'x-inkgavel-key': key, 'content-type': 'application/json' },
    body: JSON.stringify(job),
  })
  if (!res.ok) throw new Error(`Inkgavel did not take the job: ${res.status}`)
  return res.json()
}

module.exports = { sendJob }
