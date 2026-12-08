import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { climbFiles, holdRunLock, reserve, settle } from './lib/climbLedger.js'

const dirs: string[] = []
/** What a test started as a process of its own. It ends with the test, however that comes. */
const children: ChildProcess[] = []
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A file in a temp folder of its own, gone with the test. */
function tempFile(name: string): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'climb-ledger-'))
  dirs.push(dir)
  return { dir, file: join(dir, name) }
}

const lockOf = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as { pid: number; at: string }

const linesOf = (file: string) => readFileSync(file, 'utf8').split('\n')

const LEDGER_URL = JSON.stringify(pathToFileURL(join(import.meta.dirname, 'lib', 'climbLedger.ts')).href)

/** A script of the test's, run as a process of its own on the kit's lib: `up` once it is ready, then `closed` with its
 *  exit. */
function processOf(dir: string, script: string, ...args: string[]): { child: ChildProcess; up: Promise<unknown>; closed: Promise<unknown[]> } {
  const child = spawn(process.execPath, ['--import', 'tsx', join(dir, script), ...args], {
    cwd: join(import.meta.dirname, '..', '..'), stdio: ['pipe', 'pipe', 'inherit'], timeout: 20_000, env: { PATH: '/usr/bin:/bin', TMPDIR: dir },
  })
  children.push(child)
  return { child, up: once(child.stdout!, 'data'), closed: once(child, 'close') }
}

describe('the ledger', () => {
  it("records a pass's reservation and its settle, each a whole line", () => {
    const { file } = tempFile('climb-ledger.jsonl')
    reserve(file, { id: 'p1', who: 'climb flow-climb', claude: 9, codex: 0 })
    settle(file, { id: 'p1', claude: 4, codex: 0 })
    const lines = linesOf(file)
    expect(lines.pop()).toBe('')
    const read = lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(read).toEqual([
      { kind: 'reserve', at: expect.any(String), id: 'p1', who: 'climb flow-climb', claude: 9, codex: 0 },
      { kind: 'settle', at: expect.any(String), id: 'p1', claude: 4, codex: 0 },
    ])
    for (const { at } of read) expect(new Date(at as string).toISOString()).toBe(at)
  })

  it('starts a line of its own after a torn last line', () => {
    const { file } = tempFile('climb-ledger.jsonl')
    reserve(file, { id: 'p1', who: 'climb flow-climb', claude: 9, codex: 1 })
    appendFileSync(file, '{"kind":"reserve","at":"2026-12-07T12:00:00.000Z","id":"p2","who":"cl')
    reserve(file, { id: 'p3', who: 'audit', claude: 3, codex: 0 })
    const lines = linesOf(file)
    expect(lines).toHaveLength(4)
    expect(JSON.parse(lines[2])).toMatchObject({ kind: 'reserve', id: 'p3', who: 'audit', claude: 3 })
  })

  it('keeps every line whole while two processes append at once, as two climbs and an audit may', async () => {
    const { dir, file } = tempFile('climb-ledger.jsonl')
    writeFileSync(join(dir, 'writer.mts'), `
import { once } from 'node:events'
import { writeSync } from 'node:fs'
const { reserve } = await import(${LEDGER_URL})
const [file, tag] = process.argv.slice(2)
writeSync(1, 'up\\n')
// Both start on the test's word, so their appends meet.
await once(process.stdin, 'data')
for (let i = 0; i < 500; i++) reserve(file, { id: tag + '-' + i, who: 'climb flow-climb', claude: 1, codex: 0 })
`)
    const writers = ['a', 'b'].map((tag) => processOf(dir, 'writer.mts', file, tag))
    for (const writer of writers) await writer.up
    for (const writer of writers) writer.child.stdin!.end('go\n')
    for (const writer of writers) expect(await writer.closed).toEqual([0, null])

    const lines = linesOf(file)
    expect(lines.pop()).toBe('')
    // Two writers after a torn line would each start a line of their own: an empty line is the most they may leave.
    const ids = lines.filter((line) => line !== '').map((line) => (JSON.parse(line) as { id: string }).id)
    const want = ['a', 'b'].flatMap((tag) => Array.from({ length: 500 }, (_, i) => `${tag}-${i}`))
    expect(ids.sort()).toEqual(want.sort())
  })
})

describe('the run lock', () => {
  /** A process holding the lock `file` for `engine` until the test ends its stdin. What it holds comes on stdin: a
   *  'codex' among a start's arguments is Codex started, to the scan (testing/scan.ts). */
  async function holder(dir: string, file: string, engine: string) {
    writeFileSync(join(dir, 'holder.mts'), `
import { once } from 'node:events'
import { writeSync } from 'node:fs'
const { holdRunLock } = await import(${LEDGER_URL})
const [line] = await once(process.stdin, 'data')
const { file, engine } = JSON.parse(String(line))
const release = holdRunLock(file, engine)
writeSync(1, 'up\\n')
await once(process.stdin, 'end')
release()
`)
    const held = processOf(dir, 'holder.mts')
    held.child.stdin!.write(`${JSON.stringify({ file, engine })}\n`)
    await held.up
    return held
  }

  it('holds a Claude Code lock and a Codex lock at once, and refuses a second of one engine while the first lives', async () => {
    const { dir, file: claude } = tempFile('climb-claude.lock')
    const other = join(dir, 'climb-codex.lock')
    const a = await holder(dir, claude, 'Claude Code')
    const b = await holder(dir, other, 'Codex')

    expect(lockOf(claude).pid).toBe(a.child.pid)
    expect(lockOf(other).pid).toBe(b.child.pid)
    expect(() => holdRunLock(claude, 'Claude Code')).toThrow(`another Claude Code climb or audit runs here (pid ${a.child.pid}); if none does, remove ${claude}`)
    expect(() => holdRunLock(other, 'Codex')).toThrow(`another Codex climb or audit runs here (pid ${b.child.pid}); if none does, remove ${other}`)
    expect(lockOf(claude).pid).toBe(a.child.pid)
    expect(lockOf(other).pid).toBe(b.child.pid)

    for (const held of [a, b]) held.child.stdin!.end()
    for (const held of [a, b]) expect(await held.closed).toEqual([0, null])
    expect(existsSync(claude)).toBe(false)
    expect(existsSync(other)).toBe(false)
  })

  it('takes over the lock of a dead pid', () => {
    const { file } = tempFile('climb-claude.lock')
    const dead = spawnSync(process.execPath, ['-e', '']).pid
    writeFileSync(file, JSON.stringify({ pid: dead, at: '2026-12-07T11:00:00.000Z' }))
    const release = holdRunLock(file, 'Claude Code')
    const held = lockOf(file)
    expect(held.pid).toBe(process.pid)
    expect(new Date(held.at).toISOString()).toBe(held.at)
    release()
    expect(existsSync(file)).toBe(false)
  })

  it('releases only its own lock', () => {
    const { file } = tempFile('climb-claude.lock')
    holdRunLock(file, 'Claude Code')()
    expect(existsSync(file)).toBe(false)
    const release = holdRunLock(file, 'Claude Code')
    // Another process took it over meanwhile, as from a holder it took for dead.
    const other = JSON.stringify({ pid: process.ppid, at: '2026-12-07T11:00:00.000Z' })
    writeFileSync(file, other)
    release()
    expect(readFileSync(file, 'utf8')).toBe(other)
  })

  it("refuses either engine while the one lock of both from before is in the folder, its holder alive or not, and leaves it", () => {
    const { dir, file: claude } = tempFile('climb-claude.lock')
    const other = join(dir, 'climb-codex.lock')
    const former = join(dir, 'climb.lock')
    const dead = spawnSync(process.execPath, ['-e', '']).pid
    for (const pid of [process.ppid, dead]) {
      const text = JSON.stringify({ pid, at: '2026-12-07T11:00:00.000Z' })
      writeFileSync(former, text)

      const message = `a climb or audit from before the lock per engine may run here (pid ${pid}) and holds both engines; if none does, remove ${former}`
      expect(() => holdRunLock(claude, 'Claude Code')).toThrow(message)
      expect(() => holdRunLock(other, 'Codex')).toThrow(message)

      expect(existsSync(claude)).toBe(false)
      expect(existsSync(other)).toBe(false)
      expect(readFileSync(former, 'utf8')).toBe(text)
    }
  })

  it("keeps the ledger and each engine's lock in one folder of git's own, which every checkout of the repo shares", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'climb-repo-')))
    dirs.push(dir)
    const repo = join(dir, 'repo')
    const git = (cwd: string, ...args: string[]) => {
      const out = spawnSync('git', ['-c', 'user.name=climb', '-c', 'user.email=climb@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
      expect(out.status, out.stderr).toBe(0)
    }
    mkdirSync(join(repo, 'kit'), { recursive: true })
    git(repo, 'init', '-q')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'start')
    git(repo, 'worktree', 'add', '-q', join(dir, 'other'))
    mkdirSync(join(dir, 'other', 'kit'))

    const claude = climbFiles(join(repo, 'kit'), 'claude')
    const codex = climbFiles(join(repo, 'kit'), 'codex')

    // The folder the one lock of both engines was in before, so a lock left from before is found beside them.
    const shared = join(repo, '.git', 'dial-climb')
    expect(claude).toEqual({ ledger: join(shared, 'climb-ledger.jsonl'), lock: join(shared, 'climb-claude.lock') })
    expect(codex).toEqual({ ledger: join(shared, 'climb-ledger.jsonl'), lock: join(shared, 'climb-codex.lock') })
    expect(climbFiles(join(dir, 'other', 'kit'), 'claude')).toEqual(claude)
    expect(climbFiles(join(dir, 'other', 'kit'), 'codex')).toEqual(codex)
    // The folder is there to write in, so the first climb or audit of a repo needs nothing made by hand.
    reserve(claude.ledger, { id: 'p1', who: 'audit', claude: 1, codex: 0 })
    holdRunLock(claude.lock, 'Claude Code')()
    holdRunLock(codex.lock, 'Codex')()
  })
})
