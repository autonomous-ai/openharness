// Sends one mail from the salon's mailbox.
const BASE = 'https://api.inboxtrundle.com/v1'

async function send(mail, key = process.env.INBOXTRUNDLE_KEY) {
  const res = await fetch(`${BASE}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(mail),
  })
  if (!res.ok) throw new Error(`Inboxtrundle answered ${res.status}`)
}

module.exports = { send }
