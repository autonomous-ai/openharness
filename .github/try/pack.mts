/** A try, never for main: the package fetched, cut, killed, changed and too big for the disk, on a Linux of its own. */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, truncateSync, writeFileSync, writeSync, closeSync } from 'node:fs'
import { createServer } from 'node:http'
import { cpus } from 'node:os'
import { delimiter, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { enginePackage, ensureEngine, openEngine, type EnginePackage } from './engine.js'
import { openSession } from './brain/session.js'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), win = process.platform === 'win32'
const report = process.report as unknown as { excludeNetwork?: boolean; getReport(): { header: { glibcVersionRuntime?: string } } }
const musl = process.platform === 'linux' && !report.getReport().header.glibcVersionRuntime
const pkg = enginePackage(process.platform, process.arch, musl)!
// The key helper of the stand-in: a made-up key, nobody's.
if (process.argv[2] === 'key') { process.stdout.write('made-up-key\n'); process.exit(0) }
if (process.argv[2] === 'child') {
  const [, , , folder, url] = process.argv
  await ensureEngine(folder!, { ...pkg, url: url! }, { signal: new AbortController().signal }).then((file) => console.log(JSON.stringify({ file })), (e) => console.log(JSON.stringify({ kind: e.kind ?? String(e) })))
  process.exit(0)
}
const work = process.argv[2]!, small = process.argv[3], said: string[] = [], t0 = Date.now()
const say = (good: boolean, what: string, more: unknown = '') => { const line = `${good ? 'ok   ' : 'BAD  '} ${what}${more === '' ? '' : `  [${String(more)}]`}`; said.push(line); console.log(line) }
const note = (what: string) => console.log(`note  ${what}`)
const secs = (from: number) => `${((Date.now() - from) / 1000).toFixed(1)} s`
const tree = (dir: string): string[] => { try { return readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort() } catch { return [] } }
/** Names, sizes and times alone, never what is in them: how many, and one hash of the list. */
const listed = (paths: string[]): string => {
  const rows: string[] = []
  for (const p of paths) for (const each of [p, ...tree(p).map((n) => join(p, n))]) { try { const s = lstatSync(each); rows.push(`${each} ${s.size} ${s.mtimeMs} ${s.mode}`) } catch { rows.push(`${each} -`) } }
  return `${rows.length} entries ${createHash('sha256').update(rows.join('\n')).digest('hex').slice(0, 16)}`
}
const read = (f: string) => { try { return readFileSync(f, 'utf8') } catch { return '' } }
const emulated = process.platform === 'linux' ? process.arch === 'x64' && /VirtualApple|0x61\b|QEMU/i.test(read('/proc/cpuinfo') + (cpus()[0]?.model ?? '') + read('/proc/self/maps').split('\n').filter((l) => /qemu|rosetta/i.test(l)).map(() => 'QEMU').join())
  : win ? process.arch === 'x64' && /ARM/i.test(process.env.PROCESSOR_IDENTIFIER ?? '') : spawnSync('/usr/sbin/sysctl', ['-n', 'sysctl.proc_translated'], { encoding: 'utf8' }).stdout?.trim() === '1'
/** To the disk as it comes: held whole in memory, it would be counted as Chief's own peak. */
const save = async (from: string, to: string): Promise<boolean> => { const r = await fetch(from).catch(() => null); if (!r?.ok || !r.body) return false; await pipeline(Readable.fromWeb(r.body as any), createWriteStream(to)); return true }
note(`Chief's folder is named like this: one${process.env.OWN_NAME ?? ' của tôi'}`)
note(`${process.platform}-${process.arch}${musl ? '-musl' : ''}, ${process.env.OWN_EMULATED ? 'EMULATED (as told)' : emulated ? 'EMULATED' : 'no emulation seen'}, ${cpus()[0]?.model ?? 'processor not named'}, node ${process.version}, pinned ${pkg.version}`)
mkdirSync(work, { recursive: true })

// The person's own: a home made up here, with a claude of its own first on the PATH that notes each run. The account's real files are never looked at.
const home = join(work, 'home'), ran = join(work, 'their-claude-ran'), bin = join(home, '.local', 'bin')
mkdirSync(join(home, '.claude', 'projects', 'p'), { recursive: true }); mkdirSync(bin, { recursive: true })
writeFileSync(join(home, '.claude', 'settings.json'), '{"theirs":true}'); writeFileSync(join(home, '.claude.json'), '{"theirs":true}'); writeFileSync(join(home, '.claude', 'projects', 'p', 'a.jsonl'), '{}\n')
const theirs = join(bin, win ? 'claude.cmd' : 'claude'); writeFileSync(theirs, win ? `@echo ran>>"${ran}"\r\n` : `#!/bin/sh\necho ran >>'${ran}'\n`); if (!win) chmodSync(theirs, 0o755)
const homes = (h: string) => ({ HOME: h, USERPROFILE: h, LOCALAPPDATA: join(h, 'AppData', 'Local'), APPDATA: join(h, 'AppData', 'Roaming') })
for (const k of Object.keys(process.env)) if (/^XDG_/.test(k)) delete process.env[k]
Object.assign(process.env, { ...homes(home), PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` })
const homeBefore = listed([home]), namesBefore = new Set(tree(home))

// The real archive once from npm, given again by a server here that can cut, hold or change it.
const cache = join(work, 'archive.tgz')
let mode: 'whole' | 'cut' | 'hold' | 'changed' | 'wrong' | 'ignores' = 'whole', asked = 0, sent = 0, release: (() => void) | undefined
const oldArchive = join(work, 'old.tgz')
let gave: Array<{ from: number; sent: number }> = []
const server = createServer((q, r) => {
  const isOld = q.url === '/old.tgz', from = isOld ? oldArchive : cache
  if (!isOld) asked++
  sent = 0
  const size = statSync(from).size, half = Math.floor(size / 2), now = isOld ? 'whole' : mode
  const at = now === 'ignores' ? 0 : Number(/^bytes=(\d+)-$/.exec(q.headers.range ?? '')?.[1] ?? 0), mine = { from: at, sent: 0 }
  if (!isOld) gave.push(mine)
  if (at >= size) { r.writeHead(416, { 'content-range': `bytes */${size}` }); return void r.end() }
  r.writeHead(at ? 206 : 200, { 'content-length': size - at, ...(at && { 'content-range': `bytes ${at}-${size - 1}/${size}` }) })
  const give = async (start: number, end: number) => { for await (const chunk of createReadStream(from, { start, end: end - 1 })) { if (r.destroyed) return; if (now === 'wrong' && start && (chunk as Buffer).length > 100) (chunk as Buffer)[100]! ^= 1
    if (now === 'changed' && start && !release) { (chunk as Buffer)[100]! ^= 1; release = () => {} }; if (!r.write(chunk)) await new Promise<void>((d) => { const on = () => { r.off('drain', on); r.off('close', on); d() }; r.once('drain', on); r.once('close', on) }); sent += (chunk as Buffer).length; mine.sent += (chunk as Buffer).length } }
  void (async () => { if (at < half) await give(at, half); if (now === 'cut') return void r.destroy(); if (now === 'hold') await new Promise<void>((d) => { release = d }); await give(Math.max(at, half), size); r.end() })()
})
await new Promise<void>((d) => server.listen(0, '127.0.0.1', d))
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/p.tgz`, here: EnginePackage = { ...pkg, url }
const serve = (how: typeof mode) => { mode = how; asked = 0; release = undefined; gave = [] }
const folderOf = (name: string, root = work) => { const f = join(root, `${name}${process.env.OWN_NAME ?? ' của tôi'}`); mkdirSync(f, { recursive: true, mode: 0o700 }); return f }
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`
/** Where the last fetch went on, and all that came since `serve`. */
const wentOn = () => `went on at ${mb(gave.at(-1)?.from ?? 0)}, ${mb(gave.reduce((sum, one) => sum + one.sent, 0))} came of ${mb(statSync(cache).size)}`
const onlyRest = (had: number) => had > 0 && gave.at(-1)?.from === had && gave.reduce((sum, one) => sum + one.sent, 0) === statSync(cache).size - had
const partOf = (f: string) => { try { return statSync(join(f, 'engine', `${pkg.version}.part`)).size } catch { return 0 } }
const engineIn = (f: string) => tree(join(f, 'engine'))
const clean = (f: string) => engineIn(f).length === 0
const whole = (f: string) => { const t = engineIn(f); return t.length === 2 && t[1] === join(pkg.version, pkg.binary) && createHash('sha256').update(readFileSync(join(f, 'engine', t[1]!))).digest('hex') === pkg.sha256 }
const install = (f: string, p = here) => ensureEngine(f, p, { signal: new AbortController().signal }).then((file) => ({ file, kind: '' }), (e) => ({ file: '', kind: String(e.kind ?? e) }))
const child = (f: string) => { const c = spawn(process.execPath, [process.argv[1]!, 'child', f, url], { stdio: ['ignore', 'pipe', 'inherit'] }); let out = ''; c.stdout!.on('data', (d) => { out += d }); return { c, end: new Promise<Record<string, string>>((d) => c.once('close', () => { try { d(JSON.parse(out)) } catch { d({ kind: `no answer: ${out}` }) } })) } }
/** It is still looking whether it is here, or fetching it. */
const busy = (e: { status(): string }) => ['checking', 'preparing'].includes(e.status())
const until = async (probe: () => boolean, ms: number) => { const end = Date.now() + ms; while (Date.now() < end) { if (probe()) return true; await wait(20) } return false }
const version = (file: string, f: string) => {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: join(f, 'claude', 'talk'), DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
  const r = spawnSync(file, ['--version'], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true }); return { good: r.status === 0 && r.stdout.startsWith(pkg.version), more: `${r.status ?? r.signal ?? r.error} ${(r.stdout + r.stderr).trim().slice(0, 160)}` }
}
/** With a relay only the install and the one real answer: the other cases have had their own start. */
const attempt = async (name: string, body: () => Promise<void>) => { if (process.env.OWN_RELAY && !['fetched', 'real answer', 'theirs'].includes(name)) return
  if (process.env.OWN_FOUR && !(process.env.OWN_FOUR === '1' ? 'fetched,cut,killed,npm,parts,fails after the download,full disk,theirs' : process.env.OWN_FOUR).split(',').includes(name)) return
  try { await body() } catch (e) { say(false, `${name} stopped`, String((e as Error).stack).slice(0, 400)) } }

const first = folderOf('one')
let offline = false
await attempt('fetched', async () => {
  let at = Date.now(); const lines: string[] = [], engine = openEngine({ folder: first, log: (l) => lines.push(l) })
  engine.start(); engine.start(); await until(() => !busy(engine), 300_000)
  say(engine.status() === 'ready' && whole(first), 'fetched from npm, checked, and only the program is there', `${engine.status()}, ${secs(at)}`); note(`log: ${lines.join(' | ')}`)
  const file = engine.file()
  if (file) {
    if (!win) say((lstatSync(file).mode & 0o777) === 0o700 && (lstatSync(join(first, 'engine')).mode & 0o777) === 0o700, 'only its owner may open it')
    at = Date.now(); const v = version(file, first); say(v.good, 'it starts and says its version', `${v.more}, ${secs(at)}`)
  }
  await engine.close()
  if (!await save(pkg.url, cache)) { offline = true; return }
  note(`size: ${statSync(cache).size} bytes fetched, ${pkg.bytes} installed`)
})
if (offline || !existsSync(cache)) { say(false, 'the package could not be had for the rest'); process.exit(1) }

await attempt('again', async () => {
  serve('whole'); const at = Date.now(), again = await install(first); say(!!again.file && asked === 0, 'a later start asks nobody', secs(at))
  const off = openEngine({ folder: first, log: () => {}, package: { ...pkg, url: 'http://127.0.0.1:1/p.tgz' } }); off.start(); await until(() => !busy(off), 60_000); say(off.status() === 'ready', 'and with no network it is ready', off.status()); await off.close()
})

// A stand-in for the model and for the tools: no sign-in, no key of anybody's. It notes who asked: the program tells its own version.
const SENTENCE = 'The kettle is on and the tea is nearly ready.', heard: Array<{ agent: string; key: string; system: boolean; said: string }> = []
const model = createServer((q, r) => {
  let body = ''; q.on('data', (d) => { body += d }); q.on('end', () => {
    let j: any = {}; try { j = JSON.parse(body) } catch { /* none */ }
    const json = (value: unknown, status = 200) => { r.writeHead(status, { 'content-type': 'application/json' }); r.end(JSON.stringify(value)) }
    if (q.url!.startsWith('/tools')) {
      if (q.method !== 'POST') return json({}, 405)
      if (j.id === undefined) { r.writeHead(202); return void r.end() }
      return json({ jsonrpc: '2.0', id: j.id, result: j.method === 'initialize' ? { protocolVersion: j.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'chief', version: '1' } } : j.method === 'tools/list' ? { tools: [] } : {} })
    }
    if (q.url!.includes('count_tokens')) return json({ input_tokens: 10 })
    if (q.method !== 'POST' || !q.url!.startsWith('/v1/messages')) return json({})
    heard.push({ agent: String(q.headers['user-agent'] ?? ''), key: String(q.headers['x-api-key'] ?? q.headers.authorization ?? ''), system: JSON.stringify(j.system ?? '').includes('You are the stand-in test'), said: JSON.stringify(j.messages?.at(-1)?.content ?? '').slice(0, 80) })
    r.writeHead(200, { 'content-type': 'text/event-stream' })
    const e = (type: string, more: object) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`)
    e('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
    e('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    for (const word of SENTENCE.split(/(?<= )/)) e('content_block_delta', { index: 0, delta: { type: 'text_delta', text: word } })
    e('content_block_stop', { index: 0 }); e('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } }); e('message_stop', {}); r.end()
  })
})
await new Promise<void>((d) => model.listen(0, '127.0.0.1', d))
const at0 = `http://127.0.0.1:${(model.address() as { port: number }).port}`, q = (w: string) => win ? `"${w}"` : `'${w}'`
type Engine = ReturnType<typeof openEngine>
const session = (folder: string, engine: Engine, lines: string[]) => openSession({ name: 'talk', system: 'You are the stand-in test. Answer in one sentence.', tools: { url: `${at0}/tools`, token: 'made-up' }, model: { baseUrl: at0, model: 'stand-in', keyHelper: `${q(process.execPath)} ${q(process.argv[1]!)} key`, key: async () => 'made-up-key' }, folder, log: (l) => lines.push(l), engine })
const asks = async (s: ReturnType<typeof session>) => { const from = heard.length, at = Date.now(); const answer = await s.ask('How is the tea?', { timeoutMs: 60_000 }).then((r) => r.text, (e) => `no answer: ${e.kind ?? e}`); return { good: answer === SENTENCE, answer, by: heard.slice(from).map((h) => /claude-cli\/([\d.]+)/.exec(h.agent)?.[1] ?? h.agent), took: secs(at) } }

await attempt('answers', async () => {
  // A computer with no Claude Code: an empty home and the system's own PATH alone.
  const was = { ...homes(home), PATH: process.env.PATH }, none = join(work, 'empty home'); mkdirSync(none, { recursive: true })
  const system = win ? [join(process.env.SystemRoot!, 'System32'), process.env.SystemRoot!] : ['/usr/bin', '/bin', '/usr/sbin', '/sbin']
  Object.assign(process.env, { ...homes(none), PATH: system.join(delimiter) })
  const found = system.flatMap((d) => ['claude', 'claude.exe', 'claude.cmd'].map((n) => join(d, n))).filter((p) => existsSync(p)), lines: string[] = [], engine = openEngine({ folder: first, log: (l) => lines.push(l), package: here })
  engine.start(); await until(() => !busy(engine), 60_000); const began = Date.now(), s = session(first, engine, lines)
  try {
    const one = await asks(s), h = heard.at(-1); note(`from starting the program to its first whole answer: ${secs(began)} (stand-in server, so none of a model's own time)`); say(!found.length && one.good, 'no Claude Code on this computer: it answers one sentence (stand-in server)', `"${one.answer}" by ${one.by}, ${one.took}`)
    say(!!h?.system && /made-up-key/.test(h.key), 'it was given our words and the helper\'s key alone', `system ${h?.system}, key of the helper ${/made-up-key/.test(h?.key ?? '')}`)
    const two = await asks(s); say(two.good, 'and a second one in the same session', two.took)
  } finally { note(`log: ${lines.join(' | ')}`); await s.close(); await engine.close(); for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v }
  // Only once it has ended: it writes some of it late.
  const wrote = tree(none).filter((n) => { try { return statSync(join(none, n)).isFile() } catch { return true } })
  say(tree(none).length === 0, 'it wrote nothing in the home', wrote.join(', ')); for (const n of wrote.slice(0, 2)) note(`in ${n}: ${read(join(none, n)).slice(0, 500).replaceAll('\n', ' / ')}`)
})

// Exactly one real answer: the relay is on another computer, reached at an address of this one, and puts the key on itself. None is here.
await attempt('real answer', async () => {
  const relay = process.env.OWN_RELAY; if (!relay) return note('real answer: NOT RUN, no relay was given; every answer here is the stand-in server\'s')
  if (new URL(relay).hostname !== '127.0.0.1') return say(false, 'the relay has to be at 127.0.0.1')
  const lines: string[] = [], engine = openEngine({ folder: first, log: (l) => lines.push(l), package: here }); engine.start(); await until(() => !busy(engine), 60_000)
  const began = Date.now(), s = openSession({ name: 'talk', system: 'Answer in one short sentence.', tools: { url: `${at0}/tools`, token: 'made-up' }, model: { baseUrl: relay, model: process.env.OWN_MODEL ?? 'deepseek-flash', keyHelper: `${q(process.execPath)} ${q(process.argv[1]!)} key`, key: async () => 'made-up-key' }, folder: first, log: (l) => lines.push(l), engine })
  let word = 0
  try { const r = await s.ask('In one short sentence: what colour is a clear sky at noon?', { timeoutMs: 60_000, onText: () => { word ||= Date.now() } }).then((x) => x.text, (e) => ({ failed: String(e.kind ?? e) })); const good = typeof r === 'string' && /\bblue\b/i.test(r)
    say(good, 'ONE REAL ANSWER through the relay', good ? `"${r.slice(0, 160)}", first word ${((word - began) / 1000).toFixed(1)} s, whole ${secs(began)}, the program's start in it` : typeof r === 'string' ? `an answer without the word blue: "${r.slice(0, 160)}"` : JSON.stringify(r)) } finally { await s.close(); await engine.close() }
})

// The real version before this one, pinned here as a later release would pin it.
await attempt('new version', async () => {
  const before = pkg.version.replace(/\d+$/, (n) => String(Number(n) - 1)), oldUrl = pkg.url.replaceAll(pkg.version, before), meta = await (await fetch(pkg.url.replace(/\/-\/.*$/, `/${before}`))).json() as { dist: { integrity: string } }
  if (!await save(oldUrl, oldArchive)) return say(false, `the version before (${before}) could not be fetched`)
  const hash = createHash('sha256'); let bytes = 0; const t = spawn(win ? join(process.env.SystemRoot!, 'System32', 'tar.exe') : 'tar', ['-xOf', oldArchive, `package/${pkg.binary}`], { stdio: ['ignore', 'pipe', 'inherit'] }); for await (const c of t.stdout!) { hash.update(c as Buffer); bytes += (c as Buffer).length }
  const { previous: _, ...plain } = here, old: EnginePackage = { ...plain, version: before, url: url.replace('/p.tgz', '/old.tgz'), integrity: meta.dist.integrity, sha256: hash.digest('hex'), bytes }
  const next: EnginePackage = { ...here, previous: old }
  for (const held of win ? [false, true, 'minute'] as const : [false, true] as const) {
    const f = folderOf(held === 'minute' ? 'new version, minute' : held ? 'new version, held' : 'new version'), lines: string[] = [], has = () => existsSync(join(f, 'engine', before)); let gone = false
    const put = await install(f, old); if (!put.file) { say(false, `the version before (${before}) could not be put there`, put.kind); return }
    // [held]: another process has the old program open for as long as this one goes on (an earlier Chief that has not ended).
    const other = held ? spawn(put.file, ['--bare', '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, env: { ...process.env, ...homes(join(work, 'home of my other process')), CLAUDE_CONFIG_DIR: join(f, 'claude', 'other'), ANTHROPIC_BASE_URL: at0, ANTHROPIC_API_KEY: 'made-up-key' } }) : undefined
    if (other) { await wait(3_000); note(`another process runs the old one: ${other.exitCode === null}`) }
    const what = held ? 'another process keeps the old one open' : 'the old one runs'
    serve('hold'); const engine = openEngine({ folder: f, log: (l) => lines.push(l), package: next }); engine.start(); await until(() => !!engine.file() && !!release, 60_000)
    const s = session(f, engine, lines)
    try {
      const one = await asks(s); say(one.good && one.by.every((v) => v === before) && one.by.length > 0 && engine.status() === 'preparing', `${what}: it answers while the new one is fetched`, `by ${one.by}, ${one.took}, ${engine.status()}`)
      release!(); await until(() => !busy(engine), 120_000); const last = await asks(s), two = await asks(s)
      note(`the question asked as the new one was just there: answered by ${last.by}, ${last.good}`)
      say(engine.status() === 'ready' && last.good && two.good && two.by.every((v) => v === pkg.version) && two.by.length > 0, `${what}: the new one takes over between two questions`, `${engine.status()}, by ${two.by}, ${two.took}`)
      gone = await until(() => !has(), 15_000)
      if (held) note(`the old folder ${gone ? 'was removed though a process had it open' : 'stays while that process has it open'}: ${lines.filter((l) => l.includes('earlier')).join(' | ')}`)
      if (held === 'minute' && other && !gone) { const at = Date.now(), ended = new Promise((d) => other.once('exit', d)); other.kill('SIGKILL'); await ended; gone = await until(() => !has(), 75_000); say(gone, 'that process ended while Chief goes on: the old one goes within the minute', secs(at)) }
      if (!held) say(gone, 'the old one is removed once nobody uses it', `${has() ? tree(join(f, 'engine')) : 'gone'}; ${lines.join(' | ')}`)
    } finally { await s.close(); await engine.close(); if (other) { const ended = new Promise((d) => other.once('exit', d)); if (other.exitCode === null && other.signalCode === null) { other.kill('SIGKILL'); await ended } } }
    if (held === true) {
      const again = openEngine({ folder: f, log: (l) => lines.push(l), package: next }); again.start(); await until(() => !busy(again), 60_000); const s2 = session(f, again, lines)
      try { await wait(2_000); const stood = has(); if (!gone) say(stood, 'after the restart the old one stays until the new one has answered', `there before the first answer: ${stood}`); const three = await asks(s2); const left = !await until(() => !has(), 15_000); say(three.good && !left && whole(f), 'that process ended: the next start answers, and no old one is left', `by ${three.by}; ${engineIn(f).join(', ')}`) } finally { await s2.close(); await again.close() }
    }
    rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
await attempt('cut', async () => {
  const f = folderOf('cut'); serve('cut'); const cut = await install(f); { const left = engineIn(f); say(cut.kind === 'network' && left.length === 1 && left[0] === `${pkg.version}.part` && partOf(f) > 0, 'cut in the middle: told as the network, only the part is left', `${cut.kind}, ${mb(sent)} sent, left: ${left} ${mb(partOf(f))}`) }
  const lines: string[] = [], engine = openEngine({ folder: f, log: (l) => lines.push(l), package: here }); engine.start(); await until(() => engine.status() === 'network', 60_000); const had = partOf(f); serve('whole'); const at = Date.now()
  await until(() => engine.status() === 'ready', 90_000); say(engine.status() === 'ready' && whole(f) && onlyRest(had), 'the network back, it goes on where it stopped and finishes by itself', `${wentOn()}, ${secs(at)}: ${lines.join(' | ')}`); await engine.close()
})
/** The unpacking programs that run now, by the archive only Chief names so. */
const tars = (): string[] => {
  if (process.platform === 'linux') return readdirSync('/proc').filter((id) => /^\d+$/.test(id)).filter((id) => { const line = read(`/proc/${id}/cmdline`); return line.includes('-xzOf') && line.includes('package.tgz') })
  const r = win ? spawnSync(join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='tar.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ...homes(join(work, 'home of my other process')) } }) : spawnSync('/bin/ps', ['-axo', 'pid=,args='], { encoding: 'utf8' })
  return (r.stdout ?? '').split(/\r?\n/).filter((line) => line.includes('-xzOf') && line.includes('package.tgz')).map((line) => line.trim().split(' ')[0]!)
}
await attempt('killed', async () => {
  const f = folderOf('killed'); serve('hold'); const a = child(f); await until(() => !!release, 60_000); a.c.kill('SIGKILL'); await a.end
  const had = partOf(f); note(`left by the kill: ${engineIn(f).join(', ')}, the part ${mb(had)}`); serve('whole'); const at = Date.now(), next = await install(f); say(!!next.file && whole(f) && onlyRest(had), 'its process killed as it fetched: the next start goes on there and is whole', `${next.kind} ${wentOn()}, ${secs(at)}`)
  const g = folderOf('killed later'); serve('whole'); const b = child(g), staged = join(g, 'engine', '.incoming', pkg.binary)
  const caught = await until(() => { try { return statSync(staged).size > 1e6 } catch { return false } }, 60_000); b.c.kill('SIGKILL'); await b.end
  // Killed first, looked for then: to ask for the processes takes Windows longer than the unpacking. What is half there tells that tar ran.
  const half = (() => { try { return statSync(staged).size } catch { return -1 } })(), wasOn = half >= 0 && half < pkg.bytes
  { const at = Date.now(), first = tars().length, gone = await until(() => !tars().length, 10_000); if (wasOn) say(gone, 'and the unpacking ends with it: no tar is left running', `killed at ${mb(half)} of ${mb(pkg.bytes)}, ${first} there at the first look, ${gone ? 'none' : `left: ${tars()}`} after ${secs(at)}`); else note('it was unpacked before the kill: whether tar ends with Chief is NOT JUDGED here') }
  note(`killed as it unpacked: ${caught}; left: ${engineIn(g).join(', ')}`); const then = Date.now(), last = await install(g); say(!!last.file && whole(g), 'killed as it unpacked: the next start is whole', `${last.kind} ${secs(then)}`); rmSync(g, { recursive: true, force: true })
})
await attempt('npm', async () => {
  // npm's own server, not the one here: whether it gives a rest at all.
  const f = folderOf('npm'), size = statSync(cache).size, half = Math.floor(size / 2); mkdirSync(join(f, 'engine'), { recursive: true, mode: 0o700 }); await pipeline(createReadStream(cache, { start: 0, end: half - 1 }), createWriteStream(join(f, 'engine', `${pkg.version}.part`), { mode: 0o600 }))
  let came = 0; const at = Date.now(), r = await ensureEngine(f, pkg, { signal: new AbortController().signal, got: (n) => { came += n } }).then(() => '', (e) => String(e.kind ?? e))
  say(!r && whole(f) && came === size - half, 'npm itself gives the rest of a half one', `${r} ${mb(came)} came of ${mb(size)}, ${secs(at)}`); rmSync(f, { recursive: true, force: true })
})
/** A part of so many bytes, as a cut would leave it. */
const leave = async (f: string, bytes: number, version = pkg.version) => { mkdirSync(join(f, 'engine'), { recursive: true, mode: 0o700 }); const to = join(f, 'engine', `${version}.part`); await pipeline(createReadStream(cache, { start: 0, end: bytes - 1 }), createWriteStream(to, { mode: 0o600 })); return to }
await attempt('parts', async () => {
  const size = statSync(cache).size, half = Math.floor(size / 2)
  const f = folderOf('part changed'), to = await leave(f, half), h = openSync(to, 'r+'); writeSync(h, Buffer.from([1, 2, 3]), 0, 3, 5_000_000); closeSync(h); serve('whole')
  const bad = await install(f), left = engineIn(f), then = await install(f); say(bad.kind === 'integrity' && !left.length && !!then.file && whole(f), 'a part whose bytes were changed: refused at the end, nothing left, and the next try is whole', `${bad.kind}, left: ${left}, then ${then.kind || 'whole'}`); rmSync(f, { recursive: true, force: true })
  const g = folderOf('part too long'), long = openSync(await leave(g, size), 'a'); writeSync(long, Buffer.alloc(9)); closeSync(long); serve('whole')
  const over = await install(g), after = engineIn(g), next = await install(g); say((!!over.file || !after.length) && !!next.file && whole(g), 'a part that is too long: thrown away, and it is whole at once or at the next try', `${over.kind || 'whole at once'}, then ${next.kind || 'whole'}`); rmSync(g, { recursive: true, force: true })
  const v = folderOf('part of another version'); await leave(v, half, '2.1.1'); serve('whole'); const other = await install(v); say(!!other.file && whole(v) && gave.length === 1 && gave[0]!.from === 0, 'a part of another version: not used, and gone', `${other.kind || 'whole'}, ${wentOn()}`); rmSync(v, { recursive: true, force: true })
  const w = folderOf('rest ignored'); await leave(w, half); serve('ignores'); const all = await install(w); say(!!all.file && whole(w), 'a server that sends the whole one instead of the rest: whole all the same', `${all.kind || 'whole'}, ${wentOn()}`); rmSync(w, { recursive: true, force: true })
})
await attempt('twice', async () => {
  const f = folderOf('twice'); serve('whole'); const both = await Promise.all([child(f).end, child(f).end]); { const good = !!both[0]!.file && both[0]!.file === both[1]!.file && asked === 1 && whole(f), what = `${asked} asked, ${both.map((b) => b.kind ?? 'ok')}`; if (!good && (emulated || process.env.OWN_EMULATED)) note(`started twice at once: NOT JUDGED here, the emulator tells a process's start differently to itself and to others  [${what}]`); else say(good, 'started twice at once: one download, both have it', what) }; rmSync(f, { recursive: true, force: true })
})
await attempt('changed', async () => {
  const f = folderOf('changed'); serve('changed'); const bad = await install(f); say(bad.kind === 'integrity' && clean(f), 'one byte changed on the way: refused, nothing left', bad.kind)
  serve('whole'); const good = await install(f), h = openSync(good.file, 'r+'); writeSync(h, Buffer.from([1, 2, 3]), 0, 3, 5_000_000); closeSync(h); asked = 0
  const mended = await install(f); say(!!mended.file && asked === 1 && whole(f), 'bytes changed in the program: seen, and fetched again', `${mended.kind} ${asked} asked`); truncateSync(good.file, 1000); const short = await install(f); say(!!short.file && whole(f), 'the program cut short: fetched again', short.kind); rmSync(f, { recursive: true, force: true })
})
await attempt('fails after the download', async () => {
  // The archive is right and what comes after it fails each time (no tar, a guard that takes the file): here by a program pinned otherwise.
  const f = folderOf('lasting'), lines: string[] = []; serve('whole'); const engine = openEngine({ folder: f, log: (l) => lines.push(l), package: { ...here, sha256: '0'.repeat(64) } })
  engine.start(); await until(() => lines.length >= 3, 90_000); await engine.close()
  say(lines.length >= 3 && asked === 1, 'what fails after a good download is not fetched whole again at each try', `${asked} whole downloads in ${lines.length} tries: ${lines.join(' | ')}`); rmSync(f, { recursive: true, force: true })
  const g = folderOf('wrong'), told: string[] = []; serve('wrong'); const other = openEngine({ folder: g, log: (l) => told.push(l), package: here }); other.start(); await until(() => told.length >= 3, 90_000); await other.close()
  say(asked === 3 && /retry in 86400 s/.test(told.at(-1) ?? '') && clean(g), 'three packages that are really wrong: it rests for a day, and keeps none', `${asked} downloads: ${told.join(' | ')}; left: ${engineIn(g)}`); rmSync(g, { recursive: true, force: true })
})
await attempt('no network', async () => {
  for (const [what, to] of [['nobody answers there', 'http://127.0.0.1:1/p.tgz'], ['the name is not known', 'https://registry.invalid/p.tgz']] as const) { const f = folderOf('off'), at = Date.now(), r = await install(f, { ...pkg, url: to }); say(r.kind === 'network' && clean(f), `no network (${what}): told as that`, `${r.kind}, ${secs(at)}`) }
})
if (small) await attempt('full disk', async () => {
  const root = folderOf('small', small), filler = join(small, 'filler'), free = () => { const s = statfsSync(small); return s.bavail * s.bsize }
  const fill = (leave: number) => { const h = openSync(filler, 'a'), mb = Buffer.alloc(1 << 20, 7); try { while (free() > leave + (2 << 20)) writeSync(h, mb) } catch { /* full */ } finally { closeSync(h) } }
  const need = 200 * 1024 ** 2 + pkg.bytes; note(`the small disk: ${free() >> 20} MB free, ${Math.ceil(need / 2 ** 20)} needed`)
  serve('whole'); fill(need - (30 << 20)); const little = await install(root); say(little.kind === 'disk' && asked === 0 && clean(root), 'too little room: told as the disk, nobody asked', `${little.kind}, ${free() >> 20} MB free`)
  rmSync(filler); const had = Math.floor(statSync(cache).size / 2); await leave(root, had); serve('whole'); fill(need - had - (30 << 20)); const with0 = free(), lying = await install(root); say(lying.kind === 'disk' && asked === 0 && clean(root), 'too little room with a part lying there: told as the disk, nobody asked, the part is gone', `${lying.kind}, ${with0 >> 20} MB free with it, ${free() >> 20} after`)
  rmSync(filler); serve('hold'); const lines: string[] = [], engine = openEngine({ folder: root, log: (l) => lines.push(l), package: here }); engine.start(); await until(() => !!release, 60_000); fill(60 << 20); const left = free(); release!()
  await until(() => !busy(engine), 60_000); say(engine.status() === 'disk' && clean(root), 'the disk fills as it fetches: told as the disk, nothing left', `${engine.status()}, ${left >> 20} MB were left; ${engineIn(root)}`)
  rmSync(filler); serve('whole'); const at = Date.now(); await until(() => engine.status() === 'ready', 90_000); say(engine.status() === 'ready' && whole(root), 'room again: it finishes by itself', `${secs(at)}: ${lines.join(' | ')}`); await engine.close()
}); else note('no small disk was given')
await attempt('theirs', async () => {
  say(listed([home]) === homeBefore && !existsSync(ran), 'the person\'s own claude and its folders (made up): the same, and never run', `${homeBefore}; ran: ${existsSync(ran)}; new: ${tree(home).filter((n) => !namesBefore.has(n)).join(', ') || 'none'}`)
})
server.closeAllConnections(); server.close(); model.closeAllConnections(); model.close()
const bad = said.filter((l) => l.startsWith('BAD')).length
console.log(`=== RESULT ${process.platform}-${process.arch}${musl ? '-musl' : ''}: ${said.length - bad} ok, ${bad} BAD, ${secs(t0)}`); process.exit(bad ? 1 : 0)
