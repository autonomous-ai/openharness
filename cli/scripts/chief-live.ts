// Run with "npx tsx scripts/chief-live.ts" in cli. No data file or service to install.
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { harnessPath } from '../src/config/harnessHome.js'
import { streamDevices } from '../src/devices/listenerClient.js'

export async function monitor(connect = streamDevices) {
  const page = readFileSync(new URL('./chief-live.html', import.meta.url))
  const data = join(harnessPath('cli'), 'data')
  const key = randomBytes(32).toString('hex')
  const loopback = '127.0.0.1'
  let host = ''
  const server = createServer({ maxHeaderSize:4096, requestTimeout:5000, headersTimeout:5000 }, async (req,res) => {
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    if (req.headers.host !== host || req.socket.remoteAddress !== loopback ||
        (req.headers.origin && req.headers.origin !== 'http://' + host)) { res.writeHead(403).end(); return }
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8' }).end(page)
      return
    }
    if (req.method !== 'POST' || req.url !== '/live' || req.headers.authorization !== 'Bearer ' + key ||
        req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0)) { res.writeHead(403).end(); return }
    const controller = new AbortController()
    let active = false
    const write = (chunk: Buffer | string) => {
      if (!controller.signal.aborted && res.write(chunk) === false && res.writableLength > 1024*1024) {
        controller.abort()
        res.destroy()
      }
    }
    res.once('close', () => controller.abort())
    res.writeHead(200, { 'Content-Type':'application/x-ndjson' }).flushHeaders()
    const request = {type:'chiefTrace', standby:true}
    try {
      await connect(data, request, chunk => {
        if (!active) { active = true; console.log('Live viewer connected') }
        write(chunk)
      }, { signal:controller.signal, refused: why => {
        write(JSON.stringify({stage:'offline', reason:why})+'\n')
      } })
    } finally {
      if (active) console.log('Live viewer disconnected')
      res.end()
    }
  })
  server.maxConnections = 8
  await new Promise<void>((resolve, reject) => {
    server.once('error',reject)
    server.listen(0,loopback,resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('No local address')
  host = loopback + ':' + address.port
  return { server, address:'http://' + host + '/', key }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const {server,address,key} = await monitor()
  console.log('Chief live · ' + address)
  // Never print the per-launch capability. The fragment is stripped by the tab before the first request.
  const url = address + '#' + key
  const [program, ...args] = process.platform === 'darwin' ? ['open',url] :
    process.platform === 'win32' ? ['rundll32.exe','url.dll,FileProtocolHandler',url] : ['xdg-open',url]
  execFile(program,args,err => {
    if (err) { console.error('Could not open the local browser'); server.close() }
  })
}
