// Asks the daemon what the app asks it as somebody adds a Claude Code account. Run in cli/ (its ws). It prints no page, no code and no id.
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
const WebSocket = createRequire(process.cwd() + '/package.json')('ws'), home = process.env.HOME, data = `${home}/.harness/cli/data`
const socket = readdirSync(data).find((name) => /^daemon-\d+\.sock$/.test(name))
const ws = new WebSocket(`ws+unix://${data}/${socket}:/api/local-ws`), waiting = new Map()
let connected; const ready = new Promise((r) => { connected = r })
ws.on('error', (e) => { console.log(`the daemon cannot be reached: ${e.code}`); process.exit(3) })
ws.on('open', () => ws.send(JSON.stringify({ type: 'machine_select', payload: { machineId: readFileSync(`${home}/.harness/computer-id`, 'utf8').trim(), localProtocolVersion: 1, tool: true } })))
ws.on('message', (raw, binary) => { if (binary) return; const f = JSON.parse(raw.toString()); if (f.type === 'connected') connected(); waiting.get(f.payload?.requestId)?.(f.payload) })
const ask = (type, payload) => new Promise((done) => { const requestId = randomUUID(), t = setTimeout(() => done({ error: 'NO_ANSWER' }), 60_000); waiting.set(requestId, (p) => { clearTimeout(t); done(p) }); ws.send(JSON.stringify({ type, payload: { requestId, ...payload } })) })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
await ready
let added
for (let i = 0; i < 20; i++) { added = await ask('accounts_add', { engine: 'claude', creationId: 'try-1' }); if (added.error !== 'SERVICE_UNAVAILABLE') break; await wait(1500) }
if (!added.account) { console.log(`accounts_add: ${added.error}`); process.exit(3) }
const account = added.account.id, operationId = randomUUID(), from = Date.now()
let answer = await ask('engine_sign_in', { operationId, account, start: true })
while (!answer.error && answer.state === 'starting' && Date.now() - from < 90_000) { await wait(1000); answer = await ask('engine_sign_in', { operationId, account }) }
console.log(`the sign-in answers after ${((Date.now() - from) / 1000).toFixed(1)} s: ${answer.error ? `${answer.error}: ${answer.detail ?? ''}` : answer.state}`)
if (answer.state !== 'page') process.exit(answer.error === 'ENGINE_UNAVAILABLE' ? 4 : 3)
const page = new URL(answer.url), own = page.protocol === 'https:' && /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(page.hostname)
console.log(`the page is Claude's own: ${own ? 'yes' : 'no'}; the login opened it here itself: ${answer.opened ? 'yes' : 'no'}`)
if (!answer.opened) execFileSync('/usr/bin/open', [page.href])
console.log('page shown'); if (!own) process.exit(3)
// The pictures are taken now; then the sign-in is cancelled, and nobody signed in.
for (let i = 0; i < 60 && !existsSync(process.argv[2]); i++) await wait(1000)
const over = await ask('engine_sign_in', { operationId, account, cancel: true }); console.log(`cancelled: ${over.state ?? over.error}`)
process.exit(0)
