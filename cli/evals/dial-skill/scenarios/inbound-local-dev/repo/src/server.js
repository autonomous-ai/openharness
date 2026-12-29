import { createServer } from 'node:http'
import { configProblems } from './config.js'
import { loadEnv } from './env.js'
import { handleInbound } from './inbound.js'
import { kelpmailClient } from './kelpmail.js'

const env = loadEnv()
const problems = configProblems(env)
if (problems.length > 0) {
  for (const problem of problems) console.error(problem)
  process.exit(1)
}

const port = Number(env.PORT ?? 3000)
const secret = env.KELPMAIL_SIGNING_SECRET
const kelpmail = kelpmailClient({ apiBase: env.KELPMAIL_API_BASE, secret })
// Development keeps tickets in memory; production hands each one to the help desk queue.
const tickets = []

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/inbound') {
    try {
      const { status } = await handleInbound({ headers: req.headers, body: await readBody(req) }, { secret, tickets, ack: kelpmail.ack })
      res.writeHead(status).end()
    } catch (error) {
      // Kelpmail retries a delivery that did not get a 2xx, so the message is not lost.
      console.error(`inbound: ${error.message}`)
      res.writeHead(502).end()
    }
    return
  }
  if (req.method === 'GET' && req.url === '/tickets') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(tickets, null, 2))
    return
  }
  res.writeHead(404).end()
}).listen(port, 'localhost', () => {
  console.log(`Dovetrove inbox on http://localhost:${port} (Kelpmail API at ${env.KELPMAIL_API_BASE})`)
})
