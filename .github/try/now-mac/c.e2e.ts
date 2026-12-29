import { mkdirSync, writeFileSync, statSync, appendFileSync, readFileSync, existsSync, readdirSync, unlinkSync, copyFileSync, lstatSync, readlinkSync, renameSync, symlinkSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
const AT: Record<string, number> = { msgx0: 0, msgx300: 300, msgx1000: 1000, msgx2000: 2000, msgt0: 0, msgt300: 300, msgt1000: 1000, msgt2000: 2000, msgthree: 1500, msgperson: 1000, msglines: 1000, msglabel: 1500, msgtaken: 2500 }
import { basename, dirname, join } from 'node:path'
import { afterAll, beforeAll, it } from 'vitest'
import { AccountAgent, AccountsDaemon, type Json, type TestAccount } from './harness/accounts.js'
import { fakeEngineShim, sourcesCli, until } from './harness/daemon.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
const NAME = process.env.RUN!, ENGINE = process.env.ENGINE as 'claude' | 'codex', CASES = process.env.CASES!.split(','), N = +(process.env.N ?? 3)
const services = (): number[] => execFileSync('sh', ['-c', 'ps -axo pid=,args='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(`${process.env.RIG!}/cli/`) && /__service \S*accounts/.test(l)).map((l) => +l.trim().split(' ')[0]!)
const RIG = process.env.RIG!, CLAUDE = process.env.CLAUDE_BIN!, CODEX = process.env.CODEX_BIN!, NOW_MS = `perl -MTime::HiRes=time -e 'printf "%d", time*1000'`
const DIR = `${RIG}/out/${NAME}`; mkdirSync(DIR, { recursive: true })
const T0 = Date.now()
const say = (what: string, v: unknown = ''): void => appendFileSync(`${DIR}/log`, `${((Date.now() - T0) / 1000).toFixed(3)} ${what} ${typeof v === 'string' ? v : JSON.stringify(v)}\n`)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const sleepers = (): number[] => execFileSync('sh', ['-c', 'ps -eo pid,args'], { encoding: 'utf8' }).split('\n').filter((l) => /^\s*\d+ sleep 29[89]$/.test(l)).map((l) => +l.trim().split(' ')[0]!)
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const ME: FakeMachine = { machineId: 'c7'.repeat(16), computerId: 'e2e-way-c', name: 'studio', token: 'e2e-token-way-c' }
const PLAIN = NAME.startsWith('p')
const MSG = CASES.some((c) => c.startsWith('msg'))
const lines = (s: string): string[] => s.split('\n').filter((l) => l.trim())
interface Req { t: number; id: number; acct: string; main: boolean; what: string; marks: Record<string, number>; tail: unknown[] }
const reqs = (): Req[] => lines(readFileSync(`${DIR}/api.jsonl`, 'utf8')).map((l) => JSON.parse(l)).filter((r) => r.engine)
interface Start { t: number; pid: number; dir: string; args: string }
const starts = (): Start[] => existsSync(`${DIR}/starts`) ? lines(readFileSync(`${DIR}/starts`, 'utf8')).map((l) => { const [t, pid, dir, ...args] = l.split(' '); return { t: +t!, pid: +pid!, dir: dir!.slice(4), args: args.join(' ') } }) : []
let on: AccountsDaemon, relay: FakeBackend
beforeAll(async () => {
  if (MSG) { relay = await FakeBackend.start(); relay.addMachine(ME); relay.experiments.agent_messages = true }
  on = await AccountsDaemon.start(MSG ? { backend: relay, machine: ME } : undefined)
  const { d } = on, fake = join(d.binDir, ENGINE + '-fake')
  writeFileSync(fake, fakeEngineShim(ENGINE, { ...d.engineConfig, accounts: {} }), { mode: 0o755 })
  writeFileSync(join(d.binDir, ENGINE), ENGINE === 'claude' ? `#!/bin/bash
case "$1 $2" in "auth "*|"-p /usage"*) exec ${fake} "$@";; esac
[ "$1" = --version ] && exec ${CLAUDE} "$@"
case "$1" in agents|--help|stop) ;; *) echo "$(${NOW_MS}) $$ dir=$CLAUDE_CONFIG_DIR $*" >> ${DIR}/starts; python3 -I ${RIG}/prep.py "\${CLAUDE_CONFIG_DIR:+$CLAUDE_CONFIG_DIR/.claude.json}" "$PWD";; esac
export TMPDIR=${RIG}/etmp CLAUDE_CODE_TMPDIR=${RIG}/etmp
export ANTHROPIC_CUSTOM_HEADERS="x-acct: $(basename "\${CLAUDE_CONFIG_DIR:-default}")"
export ANTHROPIC_BASE_URL=http://127.0.0.1:8123 ANTHROPIC_API_KEY=sk-ant-stand-in-0000000000000000000000000000 DISABLE_AUTOUPDATER=1 IS_SANDBOX=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
a=(); for x in "$@"; do [ "$x" = auto ] && x=bypassPermissions; a+=("$x"); done
case "$1 $PWD" in agents*|--help*|stop*) ;; */perm-*) a+=(--permission-mode default);; esac
exec ${CLAUDE} "\${a[@]}"
` : `#!/bin/bash
case "$1" in app-server|login|logout) exec ${fake} "$@";; --version|--help|-V|-h|features|exec) exec ${CODEX} "$@";; esac
case " $* " in *" --help "*) exec ${CODEX} "$@";; esac
echo "$(${NOW_MS}) $$ dir=$CODEX_HOME $*" >> ${DIR}/starts
export TMPDIR=${RIG}/etmp
a=(); for x in "$@"; do [ "$x" = --approve-for-me ] && x=--dangerously-bypass-approvals-and-sandbox; a+=("$x"); done; set -- "\${a[@]}"
more=(-c 'sandbox_mode="danger-full-access"'); case "$PWD" in */perm-*) more=(-c 'approval_policy="on-request"' -c 'sandbox_mode="workspace-write"');; esac
exec ${CODEX} "$@" -c 'model="gpt-6-luna"' -c 'model_provider="mock"' -c check_for_update_on_startup=false -c 'model_providers.mock={name="Mock",base_url="http://127.0.0.1:8123/v1",wire_api="responses",supports_websockets=false,requires_openai_auth=false,stream_max_retries=0,request_max_retries=0,http_headers={x-acct="'"$(basename "\${CODEX_HOME:-default}")"'"}}' -c "projects.\\"$PWD\\".trust_level=\\"trusted\\"" "\${more[@]}"
`, { mode: 0o755 })
}, 180_000)
afterAll(async () => { writeFileSync(`${DIR}/daemon`, on.d.log()); await on.close(); await relay?.close() }, 60_000)
const cli = (...args: string[]): Promise<Json> => new Promise((resolve) => {
  const { TMUX: _, TMUX_PANE: __, ...env } = on.d.env
  const child = spawn('script', process.platform === 'darwin' ? ['-q', '/dev/null', process.execPath, ...sourcesCli(), ...args]
    : ['-qec', [process.execPath, ...sourcesCli(), ...args].map((x) => `'${x}'`).join(' '), '/dev/null'], { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''
  child.stdout.on('data', (c) => { out += c }); child.stderr.on('data', (c) => { out += c }); child.on('close', (code) => resolve({ code, out: out.trim() }))
})
const TRIG: Record<string, string> = { text: 'STREAMTEXT please', tool: 'RUNSLEEP please', perm: 'ASKPERM please', ask: 'ASKQ please', bg: 'RUNBG please', bgtext: 'RUNBG please', subfg: 'SUBAGFG please', subbg: 'SUBAGBG please',
  silent: 'SLOWTURN please', early: 'STREAMTEXT please', loop: 'LOOPTOOLS please', rest: '', draft: 'STREAMTEXT please', msgbefore: 'STREAMTEXT please', msgafter: 'STREAMTEXT please', msgstart: 'STREAMTEXT please', msgrest: '', msgtool: 'RUNSLEEP please',
  copytext: 'STREAMTEXT please', copyloop: 'LOOPTOOLS please', two: 'STREAMTEXT please', clitext: 'STREAMTEXT please', permsg: 'STREAMTEXT please' }
const field = ENGINE === 'claude' ? 'claudeHome' : 'codexHome'
async function begin(a: TestAccount, tag: string, name: string): Promise<{ agent: AccountAgent; pane: string }> {
  const cwd = join(on.d.projectsDir, tag); mkdirSync(cwd); const from = on.d.log().length; let pane = ''
  const made = await on.client.request('agent_create', { engine: ENGINE, cwd, bypassPermission: !tag.startsWith('perm-'), name, [field]: a.home }, 90_000)
  if (made.error) throw new Error(JSON.stringify(made))
  const agent = new (AccountAgent as any)(on, a, made.agent.id, cwd) as AccountAgent
  try {
    pane = await until('its box', async () => { const p = (await agent.row()).tmuxPane; pane = p ?? pane; return p && /[❯›]/.test(await on.d.capture(p)) && p }, 40_000)
    await wait(2000)
    await on.d.tmux.run('send-keys', '-t', pane, '-l', 'PLAIN hello'); await wait(700); await on.d.tmux.run('send-keys', '-t', pane, 'Enter')
    await agent.bound(from)
    await until('first reply', async () => /Reply number/.test(await agent.screen()), 30_000, 50)
    await until('rest', async () => (await agent.row()).activity?.state === 'idle', 20_000, 100); await wait(1200)
  } catch (e) { if (pane) writeFileSync(`${DIR}/${tag}-begin-failed.txt`, await on.d.capture(pane)); throw e }
  return { agent, pane }
}
it('way c', async () => {
  const a = await on.account(ENGINE), b = PLAIN ? a : await on.account(ENGINE), A = basename(a.home!), B = basename(b.home!)
  const list = await on.client.request('accounts_list', { labels: true }, 60_000); say('labels', list)
  const flat = JSON.stringify(list), LABEL = (flat.match(/Account 2/) ?? ['Account 2'])[0]
  say('homes', { A, B })
  try { say('ports', execFileSync('sh', ['-c', process.platform === 'darwin' ? 'lsof -nP -a -iTCP -sTCP:LISTEN -g $(ps -o pgid= -p $$) || true' : 'cat /proc/net/tcp | awk \'$4=="0A"{print $2}\''], { encoding: 'utf8' })) } catch {}
  let lead: { agent: AccountAgent; pane: string } | undefined
  if (MSG) lead = await begin(a, 'lead', 'lead')
  for (let i = 1; i <= N; i++) for (const kind of CASES) {
    const tag = `${kind}-${i}`, out: Json = { engine: ENGINE, case: kind, run: i }
    let agent: AccountAgent | undefined, pane = '', putBack: (() => void) | undefined
    const shot = async (label: string): Promise<string> => { const s = await on.d.capture(pane); writeFileSync(`${DIR}/${tag}-${label}.txt`, s); return s }
    const st = async (): Promise<Json> => { const r = await agent!.row(); return { status: r.status, act: r.activity?.state, text: r.statusText, q: !!r.question, launch: r.launch?.state, home: r[field] === b.home ? 'B' : r[field] === a.home ? 'A' : r[field] ?? null, acc: r.accountState } }
    try {
      ({ agent, pane } = await begin(a, tag, 'reviewer-' + tag)); const its = agent
      if (ENGINE === 'codex' && kind === 'ask') { await on.d.tmux.run('send-keys', '-t', pane, 'BTab'); await wait(1000) }
      const path = its.transcript(a)!, size = (): number => statSync(path).size
      const mark = its.mark, had = sleepers()
      let to = ''
      if (MSG) {
        relay.agentMessages = { revision: Date.now(), machines: [{ machineId: ME.machineId, name: 'studio' }], tabs: [{ id: 'app', name: 'app', panes: [lead!.agent.id, its.id].map((agentId) => ({ machineId: ME.machineId, agentId })) }] }
        to = await until('its name', async () => { const r = await on.client.request('agent_messages', { action: 'send', pane: lead!.pane }, 40_000); return String(r.roster ?? '').match(new RegExp(`\\S*-${its.id.slice(0, 4)}`))?.[0] ?? null }, 40_000, 500)
      }
      const trig = TRIG[kind] ?? (/^msgt\d/.test(kind) ? 'RUNSLEEP please' : kind === 'msgtaken' ? 'LOOPTOOLS please' : kind === 'notice' || kind === 'msgmix' ? 'RUNBG please' : 'STREAMTEXT please')
      if (trig) its.send(trig)
      if (/text|^msg(?!rest|t\d|taken|tool|mix)|draft|two|permsg/.test(kind) && !kind.startsWith('bg')) await until('text', async () => /word2\d/.test(await its.screen()), 20_000, 50)
      if (/^(tool|sub|bg|msgt\d|msgtool|msgmix|notice)/.test(kind)) await until('sleep', async () => sleepers().length > had.length, 20_000, 50)
      if (/loop|taken/.test(kind)) await until('loops', () => reqs().length > 8 && /loop/.test(readFileSync(path, 'utf8')), 20_000, 50)
      if (/loop/.test(kind)) await wait(2000)
      if (kind.startsWith('sub') || kind === 'tool') await wait(1500)
      if (/^bg|notice|mix/.test(kind)) { await until('reply after', async () => ((await its.screen()).match(/Reply number/g) ?? []).length >= 2, 40_000, 100); await wait(2500) }
      if (kind === 'bgtext' || kind === 'notice' || kind === 'msgmix') { its.send('STREAMTEXT please'); await until('text', async () => /word2\d/.test(await its.screen()), 20_000, 50) }
      if (kind === 'perm') { await until('permission', async () => /proceed\?|Would you like|Yes, /.test(await its.screen()), 20_000, 50); await wait(800) }
      if (kind === 'ask') { await until('question', async () => /Which colour/.test(await its.screen()), 20_000, 50); await wait(+(process.env.ASKWAIT ?? 800)) }
      if (kind === 'silent') { await on.client.waitFor((f) => f.type === 'turn_started' && f.agentId === its.id, 20_000, 'turn_started', mark); await wait(300) }
      if (kind === 'draft') { await on.d.tmux.run('send-keys', '-t', pane, '-l', 'my unsent words'); await wait(500) }
      if (kind === 'early') await wait(150)
      out.before = await st()
      const wordsSeen = [...(await shot('1-before')).matchAll(/word(\d+)/g)].map((m) => +m[1]!)
      out.lastWordSeen = wordsSeen.length ? Math.max(...wordsSeen) : null
      const oldPid = starts().filter((s) => s.dir === a.home && s.args.includes(its.cwd) || s.dir === a.home).at(-1)!.pid
      const child = sleepers().filter((p) => !had.includes(p))
      let apart = '', copyBytes = 0
      if (kind.startsWith('copy')) {
        const rel = ENGINE === 'claude' ? join('projects', basename(dirname(path)), basename(path)) : path.slice(path.lastIndexOf('/sessions/') + 1)
        const link = join(b.home!, rel.split('/')[0]!)
        if (lstatSync(link).isSymbolicLink()) { const to = readlinkSync(link); unlinkSync(link); putBack = () => { renameSync(link, `${link}.copied-${tag}`); symlinkSync(to, link) } }
        apart = join(b.home!, rel); mkdirSync(dirname(apart), { recursive: true }); copyFileSync(path, apart); copyBytes = statSync(apart).size
      }
      const M = `MSGMARK${ENGINE}${kind}${i}`, sent: Json = {}; let sentAnswer: Promise<unknown> = Promise.resolve()
      const message = (): void => {
        sent.at = Date.now()
        sentAnswer = kind === 'permsg' ? Promise.resolve(on.client.send('message', { agentId: its.id, content: `PLAIN ${M}`, messageId: randomUUID() }))
          : on.client.request('agent_messages', { action: 'send', pane: lead!.pane, to: [to], text: `PLAIN ${M}` }, 60_000).then((r) => { sent.answerMs = Date.now() - sent.at; sent.answer = r.error ? r : { delivered: r.results ?? r.statuses ?? r.recipients ?? r.text ?? r }; sent.id = r.id ?? r.messageId }, (e) => { sent.answer = String(e) })
      }
      const sendOne = (text: string): Promise<unknown> => { sent.at ??= Date.now(); const from = Date.now()
        return sentAnswer = on.client.request('agent_messages', { action: 'send', pane: lead!.pane, to: [to], text: `PLAIN ${text}` }, 60_000).then((r) => { (sent.answers ??= []).push({ ms: Date.now() - from, ...(r.error ? r : { delivered: r.results ?? r.statuses ?? r.recipients ?? r.text ?? r }) }); sent.answer = sent.answers.at(-1) }, (e) => { sent.answer = String(e) }) }
      const BEFORE = kind === 'msgtool' ? 1000 + i * 200 : [0, 100, 300, 600, 1000][(i - 1) % 5]!
      if (kind === 'msgbefore' || kind === 'permsg' || kind === 'msgtool') { message(); out.sentBefore = BEFORE; await wait(BEFORE) }
      if ((kind in AT || /^msgstop/.test(kind))) {
        if (kind === 'msgthree') { await sendOne(`${M}a`); await wait(300); await sendOne(`${M}b`); await wait(300) }
        if (kind === 'msgperson') { sent.at = Date.now(); on.client.send('message', { agentId: its.id, content: `PLAIN ${M}`, messageId: randomUUID() }) }
        else if (kind === 'msglabel') {
          sent.at = Date.now(); const k = (...a: string[]) => on.d.tmux.run('send-keys', '-t', pane, ...a)
          await k('-l', 'PLAIN before '); writeFileSync(`${RIG}/tmp/paste`, [M, ...Array.from({ length: 29 }, (_, j) => `PLAIN paste row ${j}`)].join('\n'))
          await on.d.tmux.run('load-buffer', `${RIG}/tmp/paste`); await on.d.tmux.run('paste-buffer', '-p', '-t', pane); await wait(400); await k('-l', ' after'); await wait(300); await k('Enter')
        } else void sendOne(kind === 'msgthree' ? `${M}c` : kind === 'msglines' ? `${M}\nsecond line\n\n  fourth, indented \`code\` "quoted" $\{x}\nlast line` : M)
        out.sentBefore = (AT[kind] ?? 1000) === 0 ? (NAME.startsWith('mf') ? i + 2 : i - 1) * 25 : (AT[kind] ?? 1000); await wait(out.sentBefore)
      }
      if (kind === 'msgboth') { void sendOne(M + 'early'); await wait(1500) }
      if (kind === 'msgdraft') { await on.d.tmux.run('send-keys', '-t', pane, '-l', 'my unsent words'); await wait(500); void sendOne(M); await wait(1000) }
      if (kind === 'msgmix') { void sendOne(M); await wait(1200); for (const p of child) process.kill(p, 'SIGTERM'); await wait(1200) }
      if (kind === 'notice') { for (const p of child) process.kill(p, 'SIGTERM'); await wait(1500) }
      const bytesAt = size(), whole = readFileSync(path), logAt = on.d.log().length, frames = its.mark, t0 = Date.now()
      const press: Promise<Json> = PLAIN ? on.client.request('agent_restart', { agentId: its.id }, 90_000).then((r) => ({ state: r.error ? r.state : 'done', error: r.error }))
        : kind.startsWith('copy') ? on.client.request('agent_restart', { agentId: its.id, home: b.home, sessionId: its.sessionId, creationId: randomUUID() }, 90_000).then((r) => ({ state: r.state, failure: r.failure, error: r.error }))
        : kind === 'clitext' ? cli('switch', 'reviewer-' + tag, '--account', LABEL, '--now')
        : kind === 'two' ? (async () => { const first = (await its.tap({ to: b.id })).answer; await wait(1500); const t = Date.now(); const second = (await its.tap({ action: 'now', mayEnd: 9, stopsWork: true })).answer; return { first, second, nowAt: t - t0 } })()
        : on.client.request('accounts_switch', { agentId: its.id, label: LABEL, by: 'tap', now: true, stopsWork: true }, 60_000).then(({ requestId: _, ...r }) => r)
      const pressed = press.then((r) => { out.answer = r; out.answerMs = Date.now() - t0 }, (e) => { out.answer = String(e); out.answerMs = Date.now() - t0 })
      const stopAt = +(/^msgstop(\d+)/.exec(kind)?.[1] ?? 0)
      if (stopAt) {
        await wait(Math.max(0, stopAt - (Date.now() - t0))); const its = services(); if (!its.length) throw new Error('no service of the rig found')
        out.ended = { ms: Date.now() - t0, services: its.length, starts: starts().filter((s) => s.t >= t0).map((s) => s.dir === b.home ? 'B' : 'A') }
        for (const p of its) process.kill(p, 'SIGKILL')
      }
      if (kind === 'msgafter') { await wait(300); message() }
      if (kind === 'msgpafter') { await wait(300); sent.at = Date.now(); on.client.send('message', { agentId: its.id, content: `PLAIN ${M}`, messageId: randomUUID() }) }
      if (kind === 'msgboth') { await wait(300); void sendOne(M + 'late') }
      if (kind === 'msgstart') { await until('the new engine', () => starts().some((s) => s.t >= t0 && s.dir === b.home), 30_000, 10).catch(() => {}); message() }
      const rows: Json[] = []; const screens: string[] = []; let restSince = 0
      const mine = (): Req[] => reqs().filter((r) => r.t >= t0 && r.main && r.acct === B)
      while (Date.now() - t0 < (/stop/.test(kind) ? 45_000 : 25_000)) {
        const s = await st(), l = rows.at(-1); if (!l || JSON.stringify({ ...l, ms: 0 }) !== JSON.stringify({ ms: 0, ...s })) rows.push({ ms: Date.now() - t0, ...s })
        const c = await on.d.capture(pane).catch(() => ''); const key = lines(c).slice(-14).join('\n'); if (key !== screens.at(-1)?.split('\n§\n')[1]) screens.push(`${Date.now() - t0} ms\n§\n${key}`)
        const calm = out.answer !== undefined && s.act === 'idle' && s.home === 'B'
        restSince = calm ? restSince || Date.now() : 0
        if (restSince && Date.now() - restSince > (mine().length ? 2500 : 6000)) break
        await wait(100)
      }
      await pressed; await sentAnswer
      out.rows = rows; writeFileSync(`${DIR}/${tag}-2-screens.txt`, screens.join('\n\n=====\n'))
      const ours = starts().filter((s) => s.t >= t0 && (s.dir === b.home || s.dir === a.home) && !s.args.includes('app-server'))
      out.started = ours.map((s) => ({ ms: s.t - t0, home: s.dir === b.home ? 'B' : 'A', args: s.args.slice(0, 160) }))
      const asked = reqs().filter((r) => r.t >= t0 && r.main); out.requests = asked.map((r) => ({ ms: r.t - t0, acct: r.acct === B ? 'B' : r.acct === A ? 'A' : r.acct, what: r.what, marks: r.marks }))
      out.firstB = out.requests.find((r: Json) => r.acct === 'B') ?? null
      if (out.firstB) writeFileSync(`${DIR}/${tag}-first-request.json`, JSON.stringify(mine()[0]!.tail, null, 1))
      out.told = its.told(b); out.shown = its.shown(frames)
      out.oldEngineAlive = alive(oldPid); out.oldChildrenAlive = child.filter((p) => sleepers().includes(p)).length; out.oldChildren = child.length; out.sleepersNow = sleepers().filter((p) => !had.includes(p)).length
      out.after = await st(); await shot('3-after')
      const now = readFileSync(apart || path); if ((kind in AT || /^msgstop/.test(kind)) || kind === 'notice' || MSG || kind === 'permsg') {
        const stand = (l: string): Json | null => { try { const e = JSON.parse(l), t = e.type === 'user' ? JSON.stringify(e.message?.content) : e.attachment?.type === 'queued_command' ? JSON.stringify(e.attachment.prompt) : e.type === 'response_item' && e.payload?.role === 'user' ? JSON.stringify(e.payload.content) : ''
          const what = [...new Set([...t.matchAll(/MSGMARK\w+|Continue where you left off|task-notification/g)].map((m) => m[0]))]; return what.length ? { ms: Date.parse(e.timestamp) - t0, what, ...(e.attachment ? { midTurn: true } : {}) } : null } catch { return null } }
        const list = lines(now.toString()); out.order = list.map(stand).filter(Boolean)
        out.queue = list.filter((l) => l.includes('"queue-operation"')).map((l) => { const e = JSON.parse(l); return { ms: Date.parse(e.timestamp) - t0, op: e.operation, words: String(e.content ?? '').match(/MSGMARK\w+|Continue|task-notification|afterwards/)?.[0] ?? null } })
      }
      out.filePrefixKept = now.subarray(0, apart ? copyBytes : whole.length).equals(whole.subarray(0, apart ? copyBytes : whole.length))
      out.badLines = lines(now.toString()).filter((l) => { try { JSON.parse(l); return false } catch { return true } }).length
      const added = now.subarray(apart ? copyBytes : whole.length).toString(); const w = [...now.toString().matchAll(/word(\d+)/g)].map((m) => +m[1]!); out.lastWordInFile = w.length ? Math.max(...w) : null
      out.addedLines = lines(added).slice(0, 12).map((l) => l.slice(0, 260))
      if (apart) { const old = readFileSync(path); out.copy = { copyBytes, oldFileBytes: old.length, lostBytes: old.length - copyBytes, lostLines: lines(old.subarray(copyBytes).toString()).length, lost: lines(old.subarray(copyBytes).toString()).slice(0, 6).map((l) => l.slice(0, 220)), rowTranscript: (await its.row()).transcriptPath === apart ? 'copy' : (await its.row()).transcriptPath }; writeFileSync(`${DIR}/${tag}-old.jsonl`, old) }
      if (MSG) {
        const line: string[] = [], till = Date.now() + 45_000
        for (;;) {
          const h = await on.client.request('agent_messages', { action: 'history' }, 30_000).catch(() => ({})) as Json, s = (h.messages ?? []).find((m: Json) => String(m.text).includes(M))?.statuses?.[0] ?? {}
          const now = [s.state, s.via, s.code, s.reason].filter(Boolean).join(' '); if (!line.at(-1)?.endsWith(now)) line.push(`${Date.now() - t0} ms ${now}`)
          if (s.state !== 'queued' || Date.now() > till) break
          await wait(500)
        }
        sent.states = line; await wait(4000)
        sent.afterPress = sent.at - t0; delete sent.at
      }
      const m2 = its.mark; its.send(`PLAIN afterwards ${tag}`)
      try { await on.client.waitFor((f) => f.type === 'turn_ended' && f.agentId === its.id, 25_000, 'turn_ended', m2); out.goesOn = true } catch { out.goesOn = false }
      await wait(1500); out.end = await st(); await shot('4-went-on')
      const all = reqs(), lastB = all.findLast((r) => r.main && r.acct === B && r.t > t0)
      if (MSG || kind === 'permsg') {
        const seen = all.filter((r) => r.main && r.marks[M]); sent.seenBy = [...new Set(seen.map((r) => r.acct === B ? 'B' : 'A'))]; sent.inLastRequest = lastB?.marks[M] ?? 0
        sent.inFile = (readFileSync(path, 'utf8').match(new RegExp(M, 'g')) ?? []).length; out.message = sent
      }
      if (MSG || kind === 'permsg') sent.reached = Object.fromEntries([A, B].map((x) => [x === A ? 'A' : 'B', all.filter((r) => r.main && r.acct === x && r.marks[M]).slice(0, 1).map((r) => ({ ms: r.t - t0, what: r.what, times: r.marks[M] }))[0] ?? null]))
      out.promptInFile = !TRIG[kind] || readFileSync(apart || path, 'utf8').includes(TRIG[kind]!.split(' ')[0]!)
      out.afterwardsAcct = all.filter((r) => r.main && r.t > t0).at(-1)?.acct === B ? 'B' : 'A'
      if (!apart && !PLAIN) {
        const t = Date.now(), m3 = its.mark; const { answer } = await its.tap({ to: a.id, mayEnd: 9 }); out.back = { answer }
        if (!answer.error) { try { out.back.ended = await its.ended(m3, 20_000) ?? 'moved' } catch { out.back.ended = 'not in 20 s' } }
        out.back.ms = Date.now() - t; out.back.home = (await st()).home
      }
      out.daemon = on.d.log().slice(logAt).split('\n').filter((l) => /\[restart\]|\[accounts\]|agent-messages|home|\[input-ack\]|\[inject\]|attached|turn|\[messages?\]|gate/.test(l)).slice(0, 90)
      writeFileSync(`${DIR}/${tag}.jsonl`, readFileSync(apart || path))
    } catch (e) { out.err = String(e).slice(0, 500); if (pane) { try { out.screen = lines(await shot('err')).slice(-12) } catch {} } }
    appendFileSync(`${DIR}/results.jsonl`, JSON.stringify(out) + '\n')
    for (const p of sleepers()) try { process.kill(p, 'SIGKILL') } catch {}
    if (agent) { const r = await agent.row(); if (r) { const x = await on.client.request('agent_close', { agentId: agent.id, sessionId: r.sessionId, createdAt: r.createdAt, mode: 'now' }, 60_000).catch(String); say(tag + ' closed', x) } }
    putBack?.()
  }
}, 7_200_000)
