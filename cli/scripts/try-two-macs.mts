/** A try, never for main: two computers of one made-up account, "Studio" (the app's) and "Book", on a stand-in backend. */
import { createServer as httpServer, request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { copyFileSync, lstatSync, readdirSync, readFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setUpTestNode } from '../src/testing/testNode.js'
import { b64e, newIdentity } from '../src/lib/e2ee/core.js'
import { CLI_ROOT, IsolatedDaemon } from '../e2e/harness/daemon.js'
import { FakeBackend } from '../e2e/harness/fakeBackend.js'
import { remoteSettings, signIn, writeE2ee } from '../e2e/harness/fleet.js'
const out = process.argv[2]!, off = setUpTestNode(), backend = await FakeBackend.start(), port = Number(new URL(backend.httpUrl).port), now = Date.now()
const spec = (n: number, name: string) => ({ machineId: String(n).repeat(32), computerId: `cccccccc-0000-0000-0000-00000000000${n}`, name, token: `e2e-token-${n}`, identity: newIdentity() })
const a = spec(1, 'Studio'), b = spec(2, 'Book'), c = spec(3, 'Windows'); for (const m of [a, b, c]) backend.addMachine(m)
const front = httpServer((q, r) => { const up = httpRequest({ host: '127.0.0.1', port, method: q.method, path: q.url, headers: q.headers }, (x) => { r.writeHead(x.statusCode ?? 502, x.headers); x.pipe(r) }); up.on('error', () => { try { r.writeHead(502).end() } catch {} }); q.pipe(up) })
front.on('upgrade', (q, s, head) => { const up = netConnect(port, '127.0.0.1', () => { up.write(`${q.method} ${q.url} HTTP/1.1\r\n` + Object.entries(q.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n'); if (head?.length) up.write(head); up.pipe(s); s.pipe(up) }); up.on('error', () => s.destroy()); s.on('error', () => up.destroy()) })
await new Promise<void>((r) => front.listen(19561, '127.0.0.1', () => r()))
const ids = (m: typeof a) => ({ priv: b64e(m.identity.priv), pub: b64e(m.identity.pub) })
const make = async (m: typeof a, p?: number) => { const d = await IsolatedDaemon.create({ ...(p ? { port: p } : {}), env: { ...remoteSettings(backend), ADAPTER_COMPUTER_ID: m.computerId } }); await signIn(d, m); return d }
const A = await make(a, 18473), B = await make(b), C = await make(c)
await writeE2ee(A, { 'identity.json': ids(a), 'machinePeers.json': [b, c].map((m) => ({ machineId: m.machineId, pub: b64e(m.identity.pub), label: m.name, linkedAt: now })) })
const trust = [{ identityPub: b64e(a.identity.pub), label: a.name, pairedAt: now, role: 'web', machineId: a.machineId, kind: 'machine' }]
await writeE2ee(B, { 'identity.json': ids(b), 'paired.json': trust }); await writeE2ee(C, { 'identity.json': ids(c), 'paired.json': trust })
copyFileSync(join(CLI_ROOT, '../.github/try/windows-answers.json'), join(C.env.HOME!, 'windows-answers.json'))
// A made-up API on this Mac with a long list of models; its key is the words "made up".
httpServer((q, r) => r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: Array.from({ length: 600 }, (_, i) => ({ id: `maker-${i % 20}/model-${String(i).padStart(3, '0')}`, context_length: 200000 })) }))).listen(19565, '127.0.0.1')
const apis = join(A.dataDir, 'api-connections'); mkdirSync(apis, { recursive: true, mode: 0o700 })
writeFileSync(join(apis, 'connections.json'), JSON.stringify({ version: 1, connections: [{ id: 'longlist', provider: 'custom', name: 'Longlist', baseUrl: 'http://127.0.0.1:19565/v1', keyEnv: 'LONGLIST_API_KEY', authHeader: 'Authorization', authPrefix: 'Bearer', apiKey: 'made-up' }] }), { mode: 0o600 })
for (const d of [A, B, C]) await d.start()
// What the app looks for in the home: a Node, a CLI that answers its version, and the address of the stand-in backend.
const home = A.env.HOME!; for (const d of ['.harness/runtime', '.harness/cli', '.harness/desktop-app-v2', 'projects/demo']) mkdirSync(join(home, d), { recursive: true, mode: 0o700 })
const node = join(home, '.harness/runtime/node'); symlinkSync(process.execPath, node); writeFileSync(join(home, '.harness/runtime/current-node'), node)
writeFileSync(join(home, '.harness/cli/cli.js'), `const { spawnSync } = require('node:child_process'), args = process.argv.slice(2)
if (args[0] === 'version' || args[0] === '--version') { console.log('0.8.15'); process.exit(0) }
if (['start','stop','restart','login','logout','update','uninstall','install'].includes(args[0])) process.exit(0)
process.exit(spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: ${JSON.stringify(CLI_ROOT)}, stdio: 'inherit', env: process.env }).status ?? 1)`)
const schema = Number(process.argv[3])
writeFileSync(join(home, '.harness/desktop-app-v2/state.json'), JSON.stringify({ version: schema, values: { app_api_base_url: 'http://127.0.0.1:19561' } }), { mode: 0o600 })
for (const d of ['projects/site', 'Documents']) mkdirSync(join(B.env.HOME!, d), { recursive: true })
writeFileSync(join(out, 'app-env.json'), JSON.stringify({ ...A.env, USER: 'tester', LOGNAME: 'tester' }))
httpServer((q, r) => { const u = new URL(q.url!, 'http://x')
  if (u.pathname === '/up') r.end(JSON.stringify([a, b, c].map((m) => [m.name, backend.nodeUp(m.machineId)])))
  else if (u.pathname === '/log') r.end((u.searchParams.get('m') === 'b' ? B : A).log().split('\n').slice(-80).join('\n'))
  else if (u.pathname === '/said') { const out: string[] = []
    for (const f of readdirSync(join(B.env.HOME!, '..'), { recursive: true, encoding: 'utf8' }).filter((x) => x.endsWith('.jsonl'))) {
      const full = join(B.env.HOME!, '..', f); if (!lstatSync(full).isFile()) continue
      for (const line of readFileSync(full, 'utf8').split('\n')) if (/"type":"(user|assistant)"/.test(line)) out.push(`${f.split('/').at(-1)!.slice(0, 8)} ${line.slice(-700)}`)
    }
    r.end(out.join('\n') || 'no conversation') }
  else if (u.pathname === '/screens') void A.tmux.run('list-panes', '-a', '-F', '#{pane_id}').then(async (x) => { let all = ''; for (const one of x.trim().split('\n')) all += await A.tmux.run('capture-pane', '-p', '-J', '-S', '-200', '-t', one); r.end(all) }, (e) => r.end(String(e)))
  else if (u.pathname === '/panes') void (u.searchParams.get('m') === 'a' ? A : B).tmux.run('list-panes', '-a', '-F', '#{pane_current_path} #{pane_current_command}').then((x) => r.end(x), (e) => r.end(String(e))); else r.end('?') }).listen(19564, '127.0.0.1')
process.on('SIGTERM', () => { void Promise.allSettled([A.close(), B.close(), C.close()]).then(async () => { front.close(); await backend.close(); off(); process.exit(0) }) })
console.log('ready'); setInterval(() => {}, 1 << 30)
