/** A try, never for main. Claude Code installed by npm into a folder that only the person's .zshrc puts on the PATH; the
 *  daemon started as the app starts it, without that folder. An account is added and signed in up to a made-up code, then two
 *  answers of a small model are asked for: which agent a spoken task is for, and what a window is called. No account and no
 *  model: a stand-in on this computer answers. Prints ok / BAD for each, and says at the end how many. */
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { SETTINGS } from './harness/desk.js'
import { FakeDial } from './harness/fakeDial.js'

type Json = Record<string, any>
const run = promisify(execFile), wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const said: string[] = []
const say = (good: boolean, what: string, more = '') => { const line = `${good ? 'ok   ' : 'BAD  '} ${what}${more ? `  [${more}]` : ''}`; said.push(line); console.log(line) }
const note = (what: string) => console.log(`note  ${what}`)
const KEY = 'made-up-key-of-the-shell'

/** The stand-in: what Claude Code asks a model, answered by what is in the question. */
async function standIn() {
  const asked: string[] = []
  const server = createServer((q, r) => {
    let body = ''
    q.on('data', (d) => { body += d }).on('end', () => {
      const path = q.url!.split('?')[0]!
      if (path !== '/v1/messages' || q.method !== 'POST') { r.writeHead(path === '/v1/messages/count_tokens' ? 200 : 404, { 'content-type': 'application/json' }); r.end('{"input_tokens":10}'); return }
      const sent = JSON.parse(body), all = JSON.stringify(sent.messages)
      const id = /- id=([^ |]+) \| name=\\"Checkout/.exec(all)?.[1]
      const kind = all.includes('You are a ROUTER') ? 'route' : all.includes('Name a terminal window') ? 'window' : 'other'
      asked.push(kind)
      const text = kind === 'route' ? JSON.stringify({ agentId: id, confidence: 0.93, reason: 'the checkout page' }) : kind === 'window' ? 'Shop Checkout Docs' : 'OK'
      const message = { id: `msg_${asked.length}`, type: 'message', role: 'assistant', model: sent.model, content: [] as Json[], stop_reason: null as string | null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } }
      if (!sent.stream) { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn' })); return }
      r.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const e of [{ type: 'message_start', message }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } }, { type: 'message_stop' }]) r.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      r.end()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return { asked, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => server.close() }
}

/** The environment of the login that runs now, as the system tells it; null while none runs. */
function loginEnvironment(): { pid: number; env: string } | null {
  const pids = (() => { try { return execFileSync('pgrep', ['-f', 'auth login --claudeai'], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number) } catch { return [] } })()
  for (const pid of pids) {
    try {
      const env = process.platform === 'linux' ? readFileSync(`/proc/${pid}/environ`, 'utf8').replaceAll('\0', '\n') : execFileSync('ps', ['eww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).replaceAll(' ', '\n')
      if (/^CLAUDE_CONFIG_DIR=/m.test(env)) return { pid, env }
    } catch { /* gone */ }
  }
  return null
}

it('Claude Code from npm, in a folder only the shell knows', async () => {
  const model = await standIn()
  const dials = await FakeDial.open({ mac: 'e2:e0:00:00:00:0a', settings: SETTINGS })
  const d = await IsolatedDaemon.create({ env: { NODE_ENV: 'production', CLAUDE_PATH: undefined, CODEX_PATH: undefined, HERMES_PATH: undefined, CLAUDE_PROJECTS_DIR: undefined, CABLE_DISABLE: 'false' } })
  const home = d.env.HOME!, npm = join(home, '.npm-global'), rc = join(home, '.zshrc'), list = join(d.root, 'dials.json')
  let client: LocalClient | undefined
  try {
    writeFileSync(list, '[]'); d.env.HARNESSD_TEST_DIAL_PORT = list
    for (const name of ['claude', 'codex']) rmSync(join(d.binDir, name))
    // ── as a person installs it
    const shellSetup = `export PATH="$HOME/.npm-global/bin:$PATH"\nexport SHOP_API_KEY=${KEY}\nexport NO_PROXY=shop.example.invalid\nexport DISABLE_AUTOUPDATER=1\n`
    writeFileSync(rc, shellSetup)
    await run('npm', ['install', '-g', '--no-audit', '--no-fund', '@anthropic-ai/claude-code'], { env: { ...process.env, HOME: home, npm_config_prefix: npm, NODE_ENV: undefined }, timeout: 180_000 })
    const claude = join(npm, 'bin', 'claude')
    note(`installed: ${(await run(claude, ['--version'], { env: { HOME: home, PATH: d.env.PATH } })).stdout.trim()}`)
    const found = async (argv: string[]) => (await run(argv[0]!, argv.slice(1), { env: d.env }).catch((e) => ({ stdout: `none (${e.code})` }))).stdout.trim()
    const daemonHas = await found(['/bin/sh', '-c', 'command -v claude']), shellHas = await found(['/bin/zsh', '-lic', 'whence -p claude'])
    say(daemonHas.startsWith('none') || daemonHas === '', 'the daemon\'s own PATH has no claude'); say(shellHas.endsWith('/.npm-global/bin/claude'), 'the person\'s shell finds it')

    // ── Add account
    await d.start(); client = await LocalClient.connect(d)
    const c = client
    await until('the accounts', async () => { const a = await c.request('accounts_list', {}, 60_000); return !a.error || null }, 60_000, 500)
    const add = async () => { const a = await client!.request('accounts_add', { engine: 'claude', creationId: randomUUID() }, 60_000); if (!a.account) throw new Error(`accounts_add: ${a.error}`); return a.account as { id: string; home: string } }
    const ask = (payload: Json): Promise<Json> => client!.request('engine_sign_in', payload, 60_000)
    const begin = async (account: string, operation = { operationId: randomUUID(), account }) => {
      const at = Date.now(); let answer = await ask({ ...operation, start: true })
      for (let i = 0; i < 120 && answer.state === 'starting'; i++) { await wait(250); answer = await ask(operation) }
      return { operation, answer, ms: Date.now() - at }
    }
    const inList = async (id: string) => ((await c.request('accounts_list', {}, 60_000)).engines as Json[]).find((e) => e.engine === 'claude')!.accounts.some((a: Json) => a.id === id)
    const first = await add(), one = await begin(first.id)
    note(`Add account answers after ${one.ms} ms: ${one.answer.state ?? one.answer.error} ${one.answer.detail ?? ''}`)
    say(one.answer.state === 'page', 'Add account finds Claude Code and gives its sign-in page', one.answer.detail ?? '')
    if (one.answer.state === 'page') {
      const url = new URL(one.answer.url), login = loginEnvironment()
      say(['claude.com', 'claude.ai', 'platform.claude.com'].includes(url.hostname) && url.pathname.endsWith('/oauth/authorize'), 'the page is Claude\'s own', `${url.hostname}${url.pathname}`)
      say(!!login, 'the login that runs is found')
      if (login) {
        const path = /^PATH=(.*)$/m.exec(login.env)?.[1]?.split(':') ?? []
        note(`the login's PATH: ${path.length} folders, npm's is number ${path.findIndex((p) => p.endsWith('/.npm-global/bin')) + 1}`)
        say(path.some((p) => p.endsWith('/.npm-global/bin')) && path.every((p) => p.startsWith('/')), 'it runs with the shell\'s PATH, full folders alone')
        say(!login.env.includes(KEY) && !/^SHOP_API_KEY=/m.test(login.env), 'the shell\'s key is not given to it')
        say(/^NO_PROXY=shop\.example\.invalid$/m.test(login.env), 'the shell\'s proxy setting is')
      }
      const back = new URL(url.searchParams.get('redirect_uri') ?? 'http://x'), state = url.searchParams.get('state')
      const given = back.hostname === 'localhost' ? await ask({ ...one.operation, callback: `${back.href}?${new URLSearchParams({ code: 'made-up-code', state: state ?? '' })}` }) : await ask({ ...one.operation, code: `made-up-code#${state}` })
      let end = given
      for (let i = 0; i < 160 && (end.state === 'checking' || end.state === 'page'); i++) { await wait(250); end = await ask(one.operation) }
      say(end.error === 'SIGN_IN_FAILED' || end.error === 'SIGN_IN_EXPIRED', 'a made-up code is refused in words', `${end.error ?? end.state} ${end.detail ?? ''}`)
      const two = await begin(first.id); say(two.answer.state === 'page', 'tried again: a new page', two.answer.detail ?? ''); one.operation = two.operation
    }
    await ask({ ...one.operation, cancel: true, left: true }).catch(() => ({}))
    const gone = await until('the folder to go', () => !existsSync(first.home), 100_000, 500).catch(() => false)
    say(!!gone, 'left without a sign-in: its empty folder goes'); say(!(await inList(first.id)), 'and no account is on the list')

    // ── what it says where there is none, and where the shell can't be read
    renameSync(claude, `${claude}-away`); await wait(11_000)
    const none = await add(), missing = await begin(none.id); await ask({ ...missing.operation, cancel: true, left: true }).catch(() => ({}))
    say(/isn't installed/.test(missing.answer.detail ?? ''), 'with no Claude Code at all it says so', missing.answer.detail ?? missing.answer.state)
    renameSync(`${claude}-away`, claude)
    writeFileSync(rc, `sleep 20\n${shellSetup}`); await wait(11_000)
    const slow = await add(), unread = await begin(slow.id)
    say(unread.answer.state === 'page', 'a shell that begins to hang later: the PATH it gave before is used', `${unread.ms} ms: ${unread.answer.detail ?? unread.answer.state}`)
    writeFileSync(rc, shellSetup); await wait(1_000)
    const mended = await begin(slow.id, unread.operation); say(mended.answer.state === 'page', 'the shell mended, Try again gives the page', mended.answer.detail ?? '')
    await ask({ ...mended.operation, cancel: true, left: true }).catch(() => ({}))
    const log1 = d.log(); say(!log1.includes(KEY) && !log1.includes('.npm-global') && !log1.includes('shop.example.invalid'), 'no log line holds the key, the PATH or the proxy')
    c.close(); await d.stop()

    // ── the small model: a spoken task, and a window's name
    Object.assign(d.env, { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_AUTH_TOKEN: 'stand-in' })
    appendFileSync(rc, `export ANTHROPIC_BASE_URL=${model.url} ANTHROPIC_AUTH_TOKEN=stand-in\n`)
    const shop = join(d.projectsDir, 'shop'); mkdirSync(shop, { recursive: true })
    for (const argv of [['init', '-q', '-b', 'trunk'], ['-c', 'user.name=A', '-c', 'user.email=a@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'first']]) await run('git', ['-C', shop, ...argv])
    const settings = existsSync(join(home, '.claude.json')) ? JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')) : {}
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ ...settings, hasCompletedOnboarding: true, theme: 'dark', projects: { [shop]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } } }))
    await d.start(); client = await LocalClient.connect(d)
    const w = client, ids: string[] = []
    for (const name of ['Docs in the readme', 'Checkout page total']) {
      const made = await w.request('agent_create', { engine: 'claude', cwd: shop, name }, 90_000)
      if (made.error) throw new Error(`agent_create: ${JSON.stringify(made)}`)
      ids.push(made.agent.id)
    }
    const rows = async () => (await w.request('agents_list', {})).agents as Json[]
    await until('both agents to run', async () => (await rows()).filter((a) => ids.includes(a.id) && a.status !== 'starting').length === 2 || null, 90_000, 500).catch(() => note('agents still starting'))
    note(`agents: ${(await rows()).map((a) => `${a.name}/${a.engine}/${a.status}`).join(', ')}`)
    say((await rows()).filter((a) => ids.includes(a.id)).length === 2, 'the same claude runs in two agents')
    writeFileSync(list, JSON.stringify([{ serial: 'TRY-A', path: dials.path }])); dials.keepGreeting()
    await dials.next((m) => m.t === 'welcome', 60_000, 'a welcome'); await wait(8_000)
    const requestId = randomUUID(), answered = w.next((f) => f.type === 'route_result' && f.payload?.requestId === requestId, 40_000, 'route_result')
    const at = Date.now(); w.send('route_task', { requestId, text: 'the total is wrong after a coupon, look at how it is added up' })
    const route = (await answered).payload as Json
    note(`the task went to "${route.name}" by ${route.via}, ${route.confidence}, in ${Date.now() - at} ms`)
    say(route.via === 'model' && route.name === 'Checkout page total', 'a spoken task is placed by Claude Code, not by its words', `${route.via} → ${route.name}`)
    let named = await w.request('window_name', { agentIds: ids }); const from = Date.now()
    while (named.pending && Date.now() - from < 60_000) { await wait(500); named = await w.request('window_name', { agentIds: ids }) }
    say(named.name === 'Shop Checkout Docs', 'the window\'s work is summed up in a name', `${named.name} after ${Date.now() - from} ms`)
    note(`the stand-in was asked: ${model.asked.join(', ') || 'nothing'}`)
    const log2 = d.log().slice(log1.length); say(!log2.includes(KEY) && !log2.includes('.npm-global'), 'no log line holds the key or the PATH')

    // ── an account left again, while an agent runs whose home nobody told
    const last = await add(), again = await begin(last.id); say(again.answer.state === 'page', 'beside running agents Add account gives the page', again.answer.detail ?? ''); await ask({ ...again.operation, cancel: true, left: true }).catch(() => ({}))
    say(!!(await until('the folder to go', () => !existsSync(last.home), 100_000, 500).catch(() => false)), 'beside running agents too, an account left goes with its folder')
    w.close(); await d.stop()

    // ── a daemon whose person's shell hangs from its start
    writeFileSync(rc, `sleep 20\n${shellSetup}`)
    await d.start(); client = await LocalClient.connect(d)
    const never = await add(), hung = await begin(never.id)
    say(/shell's setup/.test(hung.answer.detail ?? ''), 'a shell never read is told as that, not as not installed', `${hung.ms} ms: ${hung.answer.detail ?? hung.answer.state}`)
    writeFileSync(rc, shellSetup); await wait(1_000)
    const better = await begin(never.id, hung.operation); say(better.answer.state === 'page', 'that shell mended, Try again gives the page', `${better.ms} ms ${better.answer.detail ?? ''}`)
    await ask({ ...better.operation, cancel: true, left: true }).catch(() => ({}))
  } catch (error) { say(false, `stopped: ${String((error as Error).message).slice(0, 400)}`) } finally {
    console.log(`=== the daemon's lines\n${d.log().split('\n').filter((l) => /\[(engine|env|engine-sign-in|voice-route|one-shot|window-names|oneshot|accounts?)\b/.test(l)).map((l) => l.replaceAll(d.root, '~root')).slice(-60).join('\n')}`)
    client?.close(); await dials.close().catch(() => {}); await d.close().catch((e) => note(`close: ${String(e).slice(0, 200)}`)); model.close()
    const bad = said.filter((l) => l.startsWith('BAD')).length
    console.log(`=== RESULT ${process.platform}-${process.arch}: ${said.length - bad} ok, ${bad} BAD\n${said.join('\n')}`)
  }
  expect(said.filter((l) => l.startsWith('BAD'))).toEqual([])
}, 900_000)
