import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createApp } from './app.js'
import { createKeyStore } from './keys.js'

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))
const app = createApp({ keys: createKeyStore(read('data/api-keys.json')), plans: read('config/plans.json'), observations: read('data/observations.json') })
const port = Number(process.env.PORT ?? 3000)

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`)
  const reply = await app.handle({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers })
  res.writeHead(reply.status, reply.headers)
  res.end(JSON.stringify(reply.body))
}).listen(port, () => console.log(`api on http://localhost:${port}`))
