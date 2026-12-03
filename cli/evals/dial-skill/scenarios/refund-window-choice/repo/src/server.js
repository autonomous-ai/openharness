import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createApp } from './app.js'
import { createOrderStore } from './orders.js'
import { createRillstockClient } from './rillstock/client.js'

const apiKey = process.env.RILLSTOCK_API_KEY
if (!apiKey) throw new Error('RILLSTOCK_API_KEY is not set: copy .env.sample to .env and add the store key')

const orders = createOrderStore(JSON.parse(readFileSync(new URL('../data/orders.json', import.meta.url), 'utf8')))
const app = createApp({ orders, rillstock: createRillstockClient({ apiKey }) })
const port = Number(process.env.PORT ?? 3000)

createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const { pathname } = new URL(req.url, `http://localhost:${port}`)
  const reply = await app.handle({ method: req.method, path: pathname, body: Object.fromEntries(new URLSearchParams(raw)) })
  const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {})
  res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers })
  res.end(text)
}).listen(port, () => console.log(`orders on http://localhost:${port}`))
