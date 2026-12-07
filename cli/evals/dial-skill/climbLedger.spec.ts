import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { holdRunLock, LEDGER_FILE, LOCK_FILE, reserve, settle, usedOn } from './lib/climbLedger.js'

const DAY = '2026-12-07'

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

describe('the day ledger', () => {
  it('counts a reservation with no settle, so a killed pass still counts', () => {
    const { file } = tempFile('climb-ledger.jsonl')
    expect(usedOn(file, DAY)).toEqual({ claude: 0, codex: 0 })
    reserve(file, { id: 'p1', day: DAY, who: 'climb flow-climb', claude: 9, codex: 0 })
    reserve(file, { id: 'p2', day: DAY, who: 'climb flow-codex-climb', claude: 6, codex: 6 })
    expect(usedOn(file, DAY)).toEqual({ claude: 15, codex: 6 })
  })

  it('counts a settled pass as what it used', () => {
    const { file } = tempFile('climb-ledger.jsonl')
    reserve(file, { id: 'p1', day: DAY, who: 'climb flow-climb', claude: 9, codex: 0 })
    settle(file, { id: 'p1', claude: 4, codex: 0 })
    expect(usedOn(file, DAY)).toEqual({ claude: 4, codex: 0 })
    const lines = readFileSync(file, 'utf8').split('\n')
    expect(lines.pop()).toBe('')
    const read = lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(read).toEqual([
      { kind: 'reserve', at: expect.any(String), id: 'p1', day: DAY, who: 'climb flow-climb', claude: 9, codex: 0 },
      { kind: 'settle', at: expect.any(String), id: 'p1', claude: 4, codex: 0 },
    ])
    for (const { at } of read) expect(new Date(at as string).toISOString()).toBe(at)
  })

  it('counts only the given day', () => {
    const { file } = tempFile('climb-ledger.jsonl')
    reserve(file, { id: 'p1', day: DAY, who: 'climb flow-climb', claude: 9, codex: 0 })
    reserve(file, { id: 'p2', day: '2026-12-08', who: 'climb flow-codex-climb', claude: 5, codex: 2 })
    // A settle carries no day: a pass that ran past 07:00 still counts on the day it was reserved.
    settle(file, { id: 'p1', claude: 4, codex: 0 })
    expect(usedOn(file, DAY)).toEqual({ claude: 4, codex: 0 })
    expect(usedOn(file, '2026-12-08')).toEqual({ claude: 5, codex: 2 })
    expect(usedOn(file, '2026-12-06')).toEqual({ claude: 0, codex: 0 })
  })

  it('skips a torn last line', () => {
    const { file } = tempFile('climb-ledger.jsonl')
    reserve(file, { id: 'p1', day: DAY, who: 'climb flow-climb', claude: 9, codex: 1 })
    appendFileSync(file, '{"kind":"reserve","at":"2026-12-07T12:00:00.000Z","id":"p2","day":"2026-12-07","who":"cl')
    expect(usedOn(file, DAY)).toEqual({ claude: 9, codex: 1 })
    // The next line starts a line of its own, so it is not lost to the torn one.
    reserve(file, { id: 'p3', day: DAY, who: 'audit', claude: 3, codex: 0 })
    expect(usedOn(file, DAY)).toEqual({ claude: 12, codex: 1 })
  })
})

describe('the run lock', () => {
  it('refuses a second holder while the first lives', async () => {
    const { dir, file } = tempFile('climb.lock')
    writeFileSync(join(dir, 'holder.mts'), `
import { readFileSync, writeSync } from 'node:fs'
const { holdRunLock } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'lib', 'climbLedger.ts')).href)})
const release = holdRunLock(process.argv[2])
writeSync(1, 'up\\n')
// It holds the lock until the test ends its stdin.
readFileSync(0)
release()
`)
    const child = spawn(process.execPath, ['--import', 'tsx', join(dir, 'holder.mts'), file], {
      cwd: join(import.meta.dirname, '..', '..'), stdio: ['pipe', 'pipe', 'inherit'], timeout: 20_000, env: { PATH: '/usr/bin:/bin', TMPDIR: dir },
    })
    children.push(child)
    const closed = once(child, 'close')
    await once(child.stdout!, 'data')
    expect(() => holdRunLock(file)).toThrow(`another climb or audit runs here (pid ${child.pid})`)
    expect(lockOf(file).pid).toBe(child.pid)
    child.stdin!.end()
    expect(await closed).toEqual([0, null])
    expect(existsSync(file)).toBe(false)
  })

  it('takes over the lock of a dead pid', () => {
    const { file } = tempFile('climb.lock')
    const dead = spawnSync(process.execPath, ['-e', '']).pid
    writeFileSync(file, JSON.stringify({ pid: dead, at: '2026-12-07T11:00:00.000Z' }))
    const release = holdRunLock(file)
    const held = lockOf(file)
    expect(held.pid).toBe(process.pid)
    expect(new Date(held.at).toISOString()).toBe(held.at)
    release()
    expect(existsSync(file)).toBe(false)
  })

  it('releases only its own lock', () => {
    const { file } = tempFile('climb.lock')
    holdRunLock(file)()
    expect(existsSync(file)).toBe(false)
    const release = holdRunLock(file)
    // Another process took it over meanwhile, as from a holder it took for dead.
    const other = JSON.stringify({ pid: process.ppid, at: '2026-12-07T11:00:00.000Z' })
    writeFileSync(file, other)
    release()
    expect(readFileSync(file, 'utf8')).toBe(other)
  })

  it('keeps the ledger and the lock beside the kit, out of git', () => {
    const kit = import.meta.dirname
    expect([LEDGER_FILE, LOCK_FILE]).toEqual([join(kit, 'climb-ledger.jsonl'), join(kit, 'climb.lock')])
    const ignored = spawnSync('git', ['check-ignore', LEDGER_FILE, LOCK_FILE], { cwd: kit, encoding: 'utf8' })
    expect(ignored.stdout.split('\n').filter(Boolean)).toEqual([LEDGER_FILE, LOCK_FILE])
  })
})
