import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createApp } from './app.js'
import { createBindloomClient } from './bindloom/client.js'
import { createLoanStore } from './loans.js'

const apiKey = process.env.BINDLOOM_API_KEY
if (!apiKey) throw new Error('BINDLOOM_API_KEY is not set: copy .env.sample to .env and add the catalogue key')

const loans = createLoanStore(JSON.parse(readFileSync(new URL('../data/loans.json', import.meta.url), 'utf8')))
const app = createApp({ loans, bindloom: createBindloomClient({ apiKey, tenant: process.env.BINDLOOM_TENANT }) })
const port = Number(process.env.PORT ?? 3000)

createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const { pathname } = new URL(req.url, `http://localhost:${port}`)
  const reply = await app.handle({ method: req.method, path: pathname, body: Object.fromEntries(new URLSearchParams(raw)) })
  const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {})
  res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers })
  res.end(text)
}).listen(port, () => console.log(`catalogue on http://localhost:${port}`))
