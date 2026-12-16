'use strict'

const API = 'https://api.postwrasse.io/v1/messages'

// One message through Postwrasse's API, with the shop's key from .env.
async function send(message, key = process.env.POSTWRASSE_KEY) {
  if (!key) throw new Error('Set POSTWRASSE_KEY (see .env.sample).')
  const response = await fetch(API, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(message),
  })
  if (!response.ok) throw new Error(`Postwrasse answered ${response.status}`)
  return response.json()
}

module.exports = { send }
