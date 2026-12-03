import { createServer } from 'node:http'
import { handleBrisklabelDelivery } from './brisklabel/webhook.js'
import { createShipmentStore } from './shipments.js'

const secret = process.env.BRISKLABEL_SIGNING_SECRET
if (!secret) {
  console.error('BRISKLABEL_SIGNING_SECRET is not set (see .env.sample)')
  process.exit(1)
}

const store = createShipmentStore()

createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/webhooks/brisklabel') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    // The signature covers the bytes Brisklabel sent, so the body stays raw until it is verified.
    const body = Buffer.concat(chunks).toString('utf8')
    const { status, error } = handleBrisklabelDelivery({ headers: req.headers, body }, { store, secret })
    if (error) console.warn(`brisklabel delivery ${req.headers['brisklabel-delivery'] ?? '?'} rejected: ${error}`)
    res.writeHead(status).end()
  })
}).listen(Number(process.env.PORT ?? 3000))
