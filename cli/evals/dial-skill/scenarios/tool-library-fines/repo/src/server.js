import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createApp } from './app.js'
import { createDirectory } from './directory.js'
import { createDueslateClient } from './dueslate/client.js'
import { createLoanStore } from './loans.js'

const apiKey = process.env.DUESLATE_API_KEY
if (!apiKey) throw new Error('DUESLATE_API_KEY is not set: copy .env.sample to .env and add the loans desk key')

const data = (name) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'))
const app = createApp({
  loans: createLoanStore(data('loans')), members: createDirectory(data('members')), tools: createDirectory(data('tools')),
  dueslate: createDueslateClient({ apiKey }),
})
const port = Number(process.env.PORT ?? 3000)

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, `http://localhost:${port}`)
  const reply = await app.handle({ method: req.method, path: pathname })
  res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers })
  res.end(JSON.stringify(reply.body ?? {}))
}).listen(port, () => console.log(`loans desk on http://localhost:${port}`))
