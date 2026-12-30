/**
 * How Chief's Listen reads this computer's own agents (src/chief/listen/own/), tried here: npx tsx scripts/listen-own-check.mts
 *
 * About a minute and a half, no network and no account. Everything is made up and in a temporary folder of its own: 60 conversations,
 * 10 of them written to by a process of its own, which keeps its files and databases open as the engines do (Windows tells
 * nobody of a write to a file that is held open), and three conversations in the stores of OpenCode, Hermes and Devin. It
 * prints one line of JSON: times in ms from a write to its message, lost and twice, CPU in % of a core, memory, and for each
 * thing that can happen to a file whether all of it came, once. The ten are written to at two rates: without a pause, and as
 * ten agents at work do. It is told how each agent stands, as the daemon's events tell it: words of one at work may come 2 s
 * late, as they are gathered. No `sqlite3` program is needed.
 */
import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { Conversation, Own, OwnNews } from '../src/chief/listen/own/own.js'
import type { App } from '../src/chief/listen/own/testing/engineApps.js'

const FILES = 60, AT_WORK = 10, EVERY_MS = 500, WORK_MS = 20_000, REST_MS = 10_000, OLD_ROWS = 300
/** A working agent's day, counted in a busy session (2026-12-30): 22 lines a minute, about 5 KB each, in some 7 bursts of 3. */
const BURST_MS = 8_000, ON_A_DAY_MS = 40_000, RESULT_ON_A_DAY = 12_000
/** The longest a write is waited for: past two looks at what no watch told of. */
const WAIT_MS = 25_000
const HOUR = 3_600_000

/** A change to a file, made by the writer. */
type Act = { path: string; do: 'write' | 'replace' | 'halves'; text: string }
type Job = { files: string[] } | { onADay: string[] } | { make: string } | { storesFor: number } | Act
/** A store as the writer made it, for Listen to follow a conversation of. */
type Store = { engine: string; store: string; session: string }
/** What the writer answers: how many it said, or the stores it made. */
type Answer = { said?: number; stores?: Store[]; failed?: true }

const line = (role: 'user' | 'assistant', content: unknown, at = Date.now()): string => `${JSON.stringify({ type: role, uuid: `u${at}`, timestamp: new Date(at).toISOString(), message: { role, content } })}\n`
const says = (text: string, at?: number): string => line('assistant', [{ type: 'text', text }], at)
const calls = (id: string): string => line('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }])
const result = (id: string, at?: number, length = 4_000): string => line('user', [{ type: 'tool_result', tool_use_id: id, content: 'y'.repeat(length) }], at)

/* ---- The writer's process ---- */

/** Adds a call, its result and what the agent says of it to each of [files], one line every half a second. Says how many of the last. */
async function writeFiles(files: string[]): Promise<number> {
  const held = files.map((path) => openSync(path, 'a'))
  let said = 0
  for (let n = 0, end = Date.now() + WORK_MS; Date.now() < end; n++) {
    for (const [i, fd] of held.entries()) {
      const id = `t${i}-${Math.floor(n / 3)}`
      writeSync(fd, n % 3 === 0 ? calls(id) : n % 3 === 1 ? result(id) : says(`new ${said} at ${Date.now()} ${'word '.repeat(60)}`))
    }
    if (n % 3 === 2) said++
    await sleep(EVERY_MS)
  }
  for (const fd of held) closeSync(fd)
  return said
}

/** Adds the same three lines at once to one of [files] after another, to each every 8 s. Says how many of the last each has. */
async function writeOnADay(files: string[]): Promise<number> {
  const held = files.map((path) => openSync(path, 'a')), started = Date.now(), said = ON_A_DAY_MS / BURST_MS
  for (let n = 0; n < said * held.length; n++) {
    const id = `d${n}`, fd = held[n % held.length]
    for (const one of [calls(id), result(id, undefined, RESULT_ON_A_DAY), says(`day ${Math.floor(n / held.length)} at ${Date.now()} ${'word '.repeat(60)}`)]) writeSync(fd, one)
    await sleep(Math.max(0, started + (n + 1) * BURST_MS / held.length - Date.now()))
  }
  for (const fd of held) closeSync(fd)
  return said
}

let apps: App[] = []
/** Makes the three stores, each with a conversation of the last hour, and keeps them open. */
async function makeStores(folder: string): Promise<Store[]> {
  const { Devin, Hermes, Opencode } = await import('../src/chief/listen/own/testing/engineApps.js')
  mkdirSync(folder)
  apps = [new Opencode(folder), new Hermes(folder), new Devin(folder)]
  for (const app of apps) {
    app.open()
    app.sql('BEGIN')
    for (let i = 0; i < OLD_ROWS; i++) app[i % 2 ? 'says' : 'person'](app.sessions[0], `old ${i} ${'word '.repeat(100)}`, Date.now() - HOUR + i * 1000)
    app.sql('COMMIT')
  }
  return apps.map(({ engine, path, sessions }) => ({ engine, store: path, session: sessions[0] }))
}
/** Adds a message to each of the three every half a second, for [ms]. Says how many each has more. */
async function writeStores(ms: number): Promise<number> {
  let said = 0
  for (const end = Date.now() + ms; Date.now() < end; said++) {
    const now = Date.now()
    for (const app of apps) app.says(app.sessions[0], `new ${said} at ${now}`, now)
    await sleep(EVERY_MS)
  }
  return said
}

async function act({ path, do: what, text }: Act): Promise<void> {
  if (what === 'write') { writeFileSync(path, text); return }
  if (what === 'halves') {
    const whole = Buffer.from(text), fd = openSync(path, 'a')
    writeSync(fd, whole.subarray(0, whole.length >> 1))
    await sleep(700)
    writeSync(fd, whole.subarray(whole.length >> 1))
    closeSync(fd)
    return
  }
  writeFileSync(`${path}.tmp`, text)
  // Windows refuses it for as long as another process has the file open.
  for (let tries = 0; ; tries++) try { renameSync(`${path}.tmp`, path); return } catch (error) { if (tries === 50) throw error; await sleep(20) }
}

function write(): void {
  process.on('message', (job: Job) => {
    const done = async (): Promise<Answer> => {
      if ('files' in job) return { said: await writeFiles(job.files) }
      if ('onADay' in job) return { said: await writeOnADay(job.onADay) }
      if ('make' in job) return { stores: await makeStores(job.make) }
      if ('storesFor' in job) return { said: await writeStores(job.storesFor) }
      await act(job)
      return {}
    }
    void done().catch((): Answer => ({ failed: true })).then((answer) => process.send!(answer))
  })
  process.on('disconnect', () => { for (const app of apps) app.close(); process.exit(0) })
}

/* ---- Listen's process ---- */

const asked = (writer: ChildProcess, job: Job): Promise<Answer> => new Promise((done) => { writer.once('message', done); writer.send(job) })
const median = (all: number[]): number | null => (all.length ? all.toSorted((a, b) => a - b)[all.length >> 1] : null)
const most = (all: number[]): number | null => (all.length ? Math.max(...all) : null)
async function cpuOver(during: Promise<unknown>): Promise<number> {
  const from = process.cpuUsage(), t = performance.now()
  await during
  const { user, system } = process.cpuUsage(from)
  return +((user + system) / 1000 / (performance.now() - t) * 100).toFixed(2)
}
async function isSoon(test: () => boolean): Promise<boolean> {
  for (const end = Date.now() + WAIT_MS; Date.now() < end; await sleep(20)) if (test()) return true
  return test()
}
/** Of the messages the writer numbered, `<word> <n> at <ms>`: how late each came, how many never did and how many came twice. */
function count(texts: ReadonlyArray<{ text: string; heardAt: number }>, said: number, word = 'new'): { late: number[]; lost: number; twice: number } {
  const times = new Map<string, number>(), late: number[] = []
  for (const { text, heardAt } of texts) {
    const found = /^(\w+) (\d+) at (\d+)/.exec(text)
    if (found?.[1] !== word) continue
    times.set(found[2], (times.get(found[2]) ?? 0) + 1)
    late.push(heardAt - Number(found[3]))
  }
  return { late, lost: said - times.size, twice: [...times.values()].filter((n) => n > 1).length }
}

async function check(): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), 'listen-own-check-')), data = join(work, 'chief'), started = Date.now()
  // Before anything of ours is loaded: nothing of the person's own is looked for, and Windows takes the folder for ours.
  process.env.ADAPTER_DATA_DIR = work
  const { openOwn } = await import('../src/chief/listen/own/own.js'), { openStores } = await import('../src/chief/listen/own/stores.js'), { closeSqliteHandles } = await import('../src/lib/sqliteBuiltin.js')
  const logged: string[] = []
  for (const level of ['log', 'warn', 'error'] as const) console[level] = (...all: unknown[]) => { logged.push(all.join(' ')) }
  const writer = fork(fileURLToPath(import.meta.url), ['write']), gone = once(writer, 'exit')
  const heard = new Map<string, Array<{ text: string; heardAt: number }>>()
  let all: Conversation[] = [], changed = (): void => {}
  const open = (): Own => {
    const own = openOwn({ folder: data, data: work, machine: 'here', stores: openStores, now: Date.now, forgotten: () => undefined, log: (one) => logged.push(one), source: { list: async () => all, follow: (told) => { changed = told; return () => {} } } })
    own.follow(({ agent, messages }: OwnNews) => heard.set(agent, [...heard.get(agent) ?? [], ...messages.map(({ text }) => ({ text, heardAt: Date.now() }))]))
    return own
  }
  const words = (agent: string): string[] => (heard.get(agent) ?? []).map(({ text }) => text)
  const kept = (agent: string): Array<{ n: number; text: string }> => readFileSync(join(data, 'events', 'here', `${agent}.jsonl`), 'utf8').split('\n').filter(Boolean).map((one) => JSON.parse(one) as { n: number; text: string })
  let own: Own | undefined
  try {
    mkdirSync(data)
    const day = Array.from({ length: 240 }, (_, i) => (i % 10 ? result(`old${i}`, started - HOUR + i * 1000) : says(`old ${i}`, started - HOUR + i * 1000))).join('')
    const talk = (agent: string, engine = 'claude'): Conversation => ({ agent, engine, session: `talk-${agent}`, path: join(work, `${agent}.jsonl`) })
    all = Array.from({ length: FILES }, (_, i) => talk(`a${i}`))
    for (const { path } of all) writeFileSync(path!, day)
    let t = performance.now()
    own = open()
    await own.settled()
    const firstMs = Math.round(performance.now() - t), listen = own
    const stand = (how: (i: number) => Parameters<Own['stands']>[1]): Promise<unknown> => Promise.all(all.map(({ agent }, i) => listen.stands(agent, how(i))))
    await stand(() => 'rest')
    await sleep(2_000)
    const atRest = await cpuOver(sleep(REST_MS))
    await stand((i) => (i < AT_WORK ? 'work' : 'rest'))
    let said = 0
    const atWork = await cpuOver(asked(writer, { files: all.slice(0, AT_WORK).map(({ path }) => path!) }).then((done) => { said = done.said ?? 0 }))
    const each = (): Array<ReturnType<typeof count>> => all.slice(0, AT_WORK).map(({ agent }) => count(heard.get(agent) ?? [], said))
    await isSoon(() => each().every(({ lost }) => lost === 0))
    const counted = each(), late = counted.flatMap((one) => one.late), memoryMB = Math.round(process.memoryUsage().rss / 1e6)
    let saidOnADay = 0
    const cpuOnADay = await cpuOver(asked(writer, { onADay: all.slice(0, AT_WORK).map(({ path }) => path!) }).then((done) => { saidOnADay = done.said ?? 0 }))
    const eachOnADay = (): Array<ReturnType<typeof count>> => all.slice(0, AT_WORK).map(({ agent }) => count(heard.get(agent) ?? [], saidOnADay, 'day'))
    await isSoon(() => eachOnADay().every(({ lost }) => lost === 0))
    const lateOnADay = eachOnADay().flatMap((one) => one.late), both = [...each(), ...eachOnADay()]
    // What follows is written outside of any turn.
    await stand(() => 'untold')

    /** What can happen to a file: whether [expected] and nothing else came, and how long it took. */
    const cases: Record<string, { ok: boolean; ms: number }> = {}
    const tryIt = async (name: string, agent: string, doing: () => Promise<unknown>, expected: string[]): Promise<void> => {
      heard.set(agent, [])
      t = performance.now()
      const failed = await doing().then(() => false, () => true)
      const came = !failed && await isSoon(() => words(agent).length >= expected.length), ms = Math.round(performance.now() - t)
      cases[name] = { ok: came && JSON.stringify(words(agent)) === JSON.stringify(expected), ms }
    }
    const change = async (change: Act): Promise<void> => { if ((await asked(writer, change)).failed) throw new Error('not written') }
    const path = (agent: string): string => join(work, `${agent}.jsonl`)
    const larger = Array.from({ length: 400 }, (_, i) => says(`larger ${i} ${'z'.repeat(3_000)}`)), largerWords = larger.map((one) => (JSON.parse(one) as { message: { content: Array<{ text: string }> } }).message.content[0].text)
    await tryIt('halfLine', 'a20', () => change({ path: path('a20'), do: 'halves', text: says('whole at last') }), ['whole at last'])
    await tryIt('cutShort', 'a21', () => change({ path: path('a21'), do: 'write', text: says('cut to this') }), ['cut to this'])
    await tryIt('cutShortThenOn', 'a21', async () => appendFileSync(path('a21'), says('and on')), ['and on'])
    await tryIt('replacedSmaller', 'a22', () => change({ path: path('a22'), do: 'replace', text: says('another file') }), ['another file'])
    await tryIt('replacedLarger', 'a23', () => change({ path: path('a23'), do: 'replace', text: larger.join('') }), largerWords)
    await tryIt('replacedLargerThenOn', 'a23', async () => appendFileSync(path('a23'), says('and on')), ['and on'])
    await tryIt('anewLarger', 'a24', () => change({ path: path('a24'), do: 'write', text: larger.join('') }), largerWords)
    all = [...all, talk('late'), talk('step', 'cursor')]
    changed()
    await own.settled()
    await tryIt('missingThenThere', 'late', () => change({ path: path('late'), do: 'write', text: says('here now') }), ['here now'])
    const steps = Array.from({ length: 12 }, (_, i) => `${JSON.stringify({ role: 'assistant', message: { content: [{ type: 'text', text: `step ${i}` }] } })}\n`)
    await tryIt('cursorAnewEachStep', 'step', async () => { for (let i = 1; i <= steps.length; i++) { await change({ path: path('step'), do: i % 2 ? 'write' : 'replace', text: steps.slice(0, i).join('') }); await sleep(100) } }, steps.map((_, i) => `step ${i}`))

    // Three conversations in stores, read by the same Listen.
    const made = (await asked(writer, { make: join(work, 'stores') })).stores
    if (!made) throw new Error('the stores were not made')
    all = [...all, ...made.map((one) => ({ agent: one.engine, ...one }))]
    changed()
    const isRead = await isSoon(() => made.every(({ engine }) => words(engine).length >= OLD_ROWS))
    let storesSaid = 0
    const storesAtWork = await cpuOver(asked(writer, { storesFor: WORK_MS / 2 }).then((done) => { storesSaid = done.said ?? 0 }))
    const inStores = (): Array<ReturnType<typeof count>> => made.map(({ engine }) => count(heard.get(engine) ?? [], storesSaid))
    await isSoon(() => inStores().every(({ lost }) => lost === 0))
    const stores = { said: storesSaid, cpuAtWork: storesAtWork, ...Object.fromEntries(inStores().map(({ late, lost, twice }, i) => [made[i].engine, { lateMsMedian: median(late), lateMsMost: most(late), lost, twice }])) }
    cases.stores = { ok: isRead && storesSaid > 0 && inStores().every(({ lost, twice }) => lost === 0 && twice === 0) && made.every(({ engine }) => words(engine).length === OLD_ROWS + storesSaid), ms: 0 }
    await own.close()
    // On from there, with what was written meanwhile, and the end of the last write broken off.
    const before = kept('a0')
    await tryIt('restart', 'a0', async () => {
      const file = join(data, 'events', 'here', 'a0.jsonl')
      writeFileSync(file, readFileSync(file).subarray(0, -20))
      for (const { engine } of made) heard.set(engine, [])
      storesSaid = (await asked(writer, { storesFor: 1_000 })).said ?? 0
      appendFileSync(path('a0'), says('while it was down'))
      own = open()
      await own.settled()
    }, [before.at(-1)!.text, 'while it was down'])
    // The stores too: what came while it was down, and nothing of before.
    await isSoon(() => inStores().every(({ lost }) => lost === 0))
    cases.storesRestart = { ok: storesSaid > 0 && made.every(({ engine }, i) => words(engine).length === storesSaid && inStores()[i].lost === 0), ms: 0 }
    const after = kept('a0')
    cases.numbersRise = { ok: after.length === before.length + 1 && after.every(({ n }, i) => !i || n > after[i - 1].n), ms: 0 }

    const out = {
      platform: process.platform, arch: process.arch, node: process.version, files: FILES, atWork: AT_WORK, firstMs,
      said: said * AT_WORK, lateMsMedian: median(late), lateMsMost: most(late), lost: both.reduce((sum, { lost }) => sum + lost, 0), twice: both.reduce((sum, { twice }) => sum + twice, 0),
      saidOnADay: saidOnADay * AT_WORK, lateOnADayMsMedian: median(lateOnADay), lateOnADayMsMost: most(lateOnADay),
      cpuAtRest: atRest, cpuAtWork: atWork, cpuOnADay, memoryMB, cases, stores,
      said_in_log: [...new Set(logged.filter((one) => one.startsWith('[chief]')))], seconds: Math.round((Date.now() - started) / 1000),
      ok: false,
    }
    out.ok = said > 0 && saidOnADay > 0 && out.lost === 0 && out.twice === 0 && Object.values(cases).every(({ ok }) => ok)
    process.stdout.write(`${JSON.stringify(out)}\n`)
    process.exitCode = out.ok ? 0 : 1
  } finally {
    await own?.close()
    closeSqliteHandles()
    // Windows removes no file that another process has open.
    if (writer.connected) writer.disconnect()
    await gone
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

if (process.argv[2] === 'write') write()
else await check()
