import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createAccountStore } from './accounts.js'
import { createApp } from './app.js'
import { createPurseloamClient } from './purseloam/client.js'

const apiKey = process.env.PURSELOAM_API_KEY
if (!apiKey) throw new Error('PURSELOAM_API_KEY is not set: copy .env.sample to .env and add the key')

const accounts = createAccountStore(JSON.parse(readFileSync(new URL('../data/accounts.json', import.meta.url), 'utf8')))
const app = createApp({ accounts, purseloam: createPurseloamClient({ apiKey }) })
const port = Number(process.env.PORT ?? 3000)

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, `http://localhost:${port}`)
  const reply = await app.handle({ method: req.method, path: pathname })
  const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {})
  res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers })
  res.end(text)
}).listen(port, () => console.log(`ledger on http://localhost:${port}`))
