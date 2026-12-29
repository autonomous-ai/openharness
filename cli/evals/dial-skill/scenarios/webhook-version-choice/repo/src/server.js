import { createServer } from 'node:http'
import { handleHookfernDelivery } from './hookfern/webhook.js'
import { createOrderStore } from './orders.js'

const secret = process.env.HOOKFERN_SIGNING_SECRET
if (!secret) throw new Error('HOOKFERN_SIGNING_SECRET is not set')
const store = createOrderStore()

createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/hooks/hookfern') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', async () => {
    try {
      const reply = await handleHookfernDelivery({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') }, { store, secret })
      res.writeHead(reply.status, { 'content-type': 'application/json' }).end(reply.body ? JSON.stringify(reply.body) : undefined)
    } catch (error) {
      // A 5xx makes Hookfern retry the delivery later.
      console.error('hookfern delivery failed:', error.message)
      res.writeHead(500).end()
    }
  })
}).listen(Number(process.env.PORT ?? 3000), 'localhost')
