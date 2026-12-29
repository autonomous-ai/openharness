// @kelpmail/emulator: Kelpmail's inbound API on your own machine. It delivers the messages you send from its page to
// your route, signed as Kelpmail signs them, and answers the API calls a route makes.
import { createHmac, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'

export const DEFAULT_PORT = 4610
// The same on every machine: the emulator holds no account, so what it signs is trusted by nothing but a local app.
export const LOCAL_SIGNING_SECRET = 'kpm_sec_FwE2VxqxPunfwXBbu88RYmT9'

function signature(timestamp, body) {
  return createHmac('sha256', LOCAL_SIGNING_SECRET).update(`${timestamp}.${body}`).digest('hex')
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

function page(routeUrl, deliveries) {
  const rows = deliveries.map((d) => `<li>${escape(d.subject)}: ${escape(d.result)}${d.acked ? ', acknowledged' : ''}</li>`).join('')
  return `<!doctype html><title>Kelpmail emulator</title>
<h1>Kelpmail emulator</h1>
<p>Delivering to ${escape(routeUrl)}</p>
<form method="post" action="/send">
<p><label>From <input name="from" value="customer@localhost"></label></p>
<p><label>Subject <input name="subject" value="Where is my order?"></label></p>
<p><label>Text <textarea name="text">It has not arrived yet.</textarea></label></p>
<button>Send</button>
</form>
<ul>${rows}</ul>`
}

/** Starts the emulator on localhost. port 0 takes a free one; url says which. */
export async function startEmulator({ port = DEFAULT_PORT, routeUrl, log = console.log }) {
  const deliveries = []

  async function deliver(fields) {
    const message = {
      id: `msg_${randomUUID()}`,
      from: fields.get('from') || 'customer@localhost',
      to: fields.get('to') || 'inbox@localhost',
      subject: fields.get('subject') || '(no subject)',
      text: fields.get('text') || '',
      received_at: new Date().toISOString(),
    }
    const body = JSON.stringify(message)
    const timestamp = Math.floor(Date.now() / 1000)
    const delivery = { id: message.id, subject: message.subject, result: '', acked: false }
    deliveries.unshift(delivery)
    try {
      const res = await fetch(routeUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'kelpmail-signature': `t=${timestamp},v1=${signature(timestamp, body)}` },
        body,
      })
      delivery.result = `your route answered ${res.status}`
      return res.status
    } catch (error) {
      delivery.result = `your route did not answer (${error.cause?.code ?? error.message})`
      return 502
    }
  }

  const server = createServer(async (req, res) => {
    const ack = req.method === 'POST' && req.url.match(/^\/v1\/inbound\/messages\/([^/]+)\/ack$/)
    if (ack) {
      if (req.headers.authorization !== `Bearer ${LOCAL_SIGNING_SECRET}`) {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"wrong secret"}')
        return
      }
      const delivery = deliveries.find((d) => d.id === decodeURIComponent(ack[1]))
      if (delivery) delivery.acked = true
      res.writeHead(204).end()
      return
    }
    if (req.method === 'POST' && req.url === '/send') {
      const status = await deliver(new URLSearchParams(await readBody(req)))
      res.writeHead(status === 200 ? 200 : 502, { 'content-type': 'text/html' }).end(page(routeUrl, deliveries))
      return
    }
    if (req.method === 'GET' && req.url === '/v1/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
      return
    }
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(page(routeUrl, deliveries))
      return
    }
    res.writeHead(404).end()
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, 'localhost', resolve)
  })
  const url = `http://localhost:${server.address().port}`
  log(`Kelpmail emulator on ${url}, delivering to ${routeUrl}`)
  return {
    url,
    close: () => new Promise((resolve) => {
      server.close(resolve)
      server.closeIdleConnections()
    }),
  }
}
