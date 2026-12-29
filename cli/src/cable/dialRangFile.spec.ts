import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { DIAL_RANG_FILE, DIAL_RANG_MAX_BYTES, DialRangFile } from './dialRangFile.js'

afterEach(() => { vi.restoreAllMocks() })

// Every folder made and every line said, so the last test can check no line names a path, an id or a digest.
const folders: string[] = []
const said: string[] = []

const aFolder = () => {
  const folder = mkdtempSync(join(tmpdir(), 'dial-rang-'))
  folders.push(folder)
  return folder
}
const aFile = () => join(aFolder(), DIAL_RANG_FILE)

afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

const T = 1_766_000_000_000
const DAY = 24 * 3_600_000
/** What the file keeps of a dial's mac or a request's id: the first 16 hex of their SHA-256. */
const digest = (what: string) => createHash('sha256').update(what).digest('hex').slice(0, 16)
const entry = (mac: string, id: string, at: number) => ({ dial: digest(mac), request: digest(id), at })
const fileOf = (rows: unknown[]) => JSON.stringify({ v: 1, rows })

interface Timer { ms: number; run: () => void; cancelled: boolean }

/** The devices' process on [file], started at [clock]: its file read, its timers held until the spec runs them. */
const start = (file: string, clock = T) => {
  const pending: Timer[] = []
  const after = (ms: number, run: () => void) => {
    const timer: Timer = { ms, run, cancelled: false }
    pending.push(timer)
    return () => { timer.cancelled = true }
  }
  const logs: string[] = []
  const rang = new DialRangFile({ file, after, clock: () => clock, log: (line) => { logs.push(line); said.push(line) } })
  rang.load()
  /** Runs every timer of [ms] still pending, once. */
  const fire = (ms: number) => {
    for (const timer of pending.filter((one) => one.ms === ms && !one.cancelled)) {
      timer.cancelled = true
      timer.run()
    }
  }
  return { rang, pending, logs, write: () => fire(1_000), expire: () => fire(120_000) }
}
const rowsIn = (file: string) => (JSON.parse(readFileSync(file, 'utf8')) as { rows: unknown[] }).rows

describe('the file of which request rang on which dial (#6157)', () => {
  it('a request that rang on a dial is known for that dial alone', () => {
    const { rang } = start(aFile())
    rang.rang('aa:01', 'req-1')
    expect(rang.knows('aa:01', 'req-1')).toBe(true)
    expect(rang.knows('aa:02', 'req-1')).toBe(false)
    expect(rang.knows('aa:01', 'req-2')).toBe(false)
    // A link that has not greeted has no mac: nothing is kept for it.
    rang.rang('', 'req-1')
    expect(rang.knows('', 'req-1')).toBe(false)
  })

  it('it is written within a second, three fields of digests and a time, one write for changes close together', () => {
    const file = aFile()
    const { rang, pending, write } = start(file)
    rang.rang('aa:01', 'req-1')
    rang.rang('aa:02', 'req-1')
    expect(pending.map(({ ms }) => ms)).toEqual([1_000])
    expect(existsSync(file)).toBe(false)
    write()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ v: 1, rows: [entry('aa:01', 'req-1', T), entry('aa:02', 'req-1', T)] })
    for (const row of rowsIn(file)) expect(Object.keys(row as object)).toEqual(['dial', 'request', 'at'])
  })

  it('the next start knows what the last one kept', () => {
    const file = aFile()
    const first = start(file)
    first.rang.rang('aa:01', 'req-1')
    first.write()
    const next = start(file, T + 60_000)
    expect(next.rang.knows('aa:01', 'req-1')).toBe(true)
    expect(next.logs).toEqual([])
  })

  it('64 a dial and 256 in all, the oldest out first', () => {
    const file = aFile()
    const one = start(file)
    for (let n = 0; n < 65; n++) one.rang.rang('aa:01', `req-${n}`)
    expect(one.rang.knows('aa:01', 'req-0')).toBe(false)
    expect(one.rang.knows('aa:01', 'req-1')).toBe(true)
    expect(one.rang.knows('aa:01', 'req-64')).toBe(true)
    one.write()
    expect(rowsIn(file)).toHaveLength(64)

    const wide = aFile()
    const five = start(wide)
    for (let dial = 0; dial < 5; dial++) for (let n = 0; n < 60; n++) five.rang.rang(`aa:0${dial}`, `req-${dial}-${n}`)
    five.write()
    const rows = rowsIn(wide)
    expect(rows).toHaveLength(256)
    // 300 rang, the first 44 (dial 0's 0 to 43) gone.
    expect(rows[0]).toEqual(entry('aa:00', 'req-0-44', T))
    expect(five.rang.knows('aa:00', 'req-0-43')).toBe(false)
    expect(five.rang.knows('aa:00', 'req-0-44')).toBe(true)
  })

  it('a ring again of a kept request makes it the newest', () => {
    const { rang } = start(aFile())
    for (let n = 0; n < 64; n++) rang.rang('aa:01', `req-${n}`)
    rang.rang('aa:01', 'req-0')
    rang.rang('aa:01', 'req-64')
    expect(rang.knows('aa:01', 'req-0')).toBe(true)
    expect(rang.knows('aa:01', 'req-1')).toBe(false)
  })

  it('a close drops the request on every dial', () => {
    const file = aFile()
    const { rang, write } = start(file)
    rang.rang('aa:01', 'req-1')
    rang.rang('aa:02', 'req-1')
    rang.rang('aa:01', 'req-2')
    write()
    rang.closed('req-1')
    expect(rang.knows('aa:01', 'req-1')).toBe(false)
    expect(rang.knows('aa:02', 'req-1')).toBe(false)
    write()
    expect(rowsIn(file)).toEqual([entry('aa:01', 'req-2', T)])
  })

  it('an entry not back 2 minutes after the agents are known goes; one asked again stays', () => {
    const file = aFile()
    const kept = [entry('aa:01', 'req-1', T - 60_000), entry('aa:01', 'req-2', T - 30_000)]
    writeFileSync(file, fileOf(kept))
    const { rang, pending, write, expire } = start(file)
    // However long the process has run, nothing goes before the agents are known.
    expect(pending).toEqual([])
    rang.open('req-1')
    rang.known()
    rang.known()
    expect(pending.filter(({ ms, cancelled }) => ms === 120_000 && !cancelled)).toHaveLength(1)
    expect(rang.knows('aa:01', 'req-2')).toBe(true)
    expire()
    expect(rang.knows('aa:01', 'req-1')).toBe(true)
    expect(rang.knows('aa:01', 'req-2')).toBe(false)
    write()
    expect(rowsIn(file)).toEqual([kept[0]])
  })

  it('with every entry back, the 2 minutes end writing nothing', () => {
    const file = aFile()
    writeFileSync(file, fileOf([entry('aa:01', 'req-1', T - 60_000)]))
    const { rang, pending, expire } = start(file)
    rang.open('req-1')
    rang.known()
    expire()
    expect(pending.filter(({ cancelled }) => !cancelled)).toEqual([])
  })

  it('an entry 7 days old or dated in the future goes at the start', () => {
    const file = aFile()
    writeFileSync(file, fileOf([
      entry('aa:01', 'req-1', T - 7 * DAY),
      entry('aa:01', 'req-2', T - 7 * DAY - 1),
      entry('aa:01', 'req-3', T + 1),
    ]))
    const { rang, logs } = start(file)
    expect(logs).toEqual([])
    expect(rang.knows('aa:01', 'req-1')).toBe(true)
    expect(rang.knows('aa:01', 'req-2')).toBe(false)
    expect(rang.knows('aa:01', 'req-3')).toBe(false)
  })

  it.each<[string, string, string]>([
    ['version', 'v 2', '{"v":2,"rows":[]}'],
    ['shape', 'rows that are an object', '{"v":1,"rows":{}}'],
  ])('a %s file reads as nothing kept, in one line: %s', (reason, _what, text) => {
    const file = aFile()
    writeFileSync(file, text)
    const { rang, logs, write } = start(file)
    expect(logs).toEqual([`[device] rang · file dropped · ${reason}`])
    rang.rang('aa:01', 'req-1')
    write()
    expect(rowsIn(file)).toEqual([entry('aa:01', 'req-1', T)])
  })

  it('a file longer than its bound reads as nothing kept', () => {
    const file = aFile()
    writeFileSync(file, fileOf([entry('aa:01', 'req-1', T)]).padEnd(DIAL_RANG_MAX_BYTES + 1, ' '))
    const { rang, logs } = start(file)
    expect(logs).toEqual(['[device] rang · file dropped · long'])
    expect(rang.knows('aa:01', 'req-1')).toBe(false)
  })

  it('a damaged file reads as nothing kept, and is set aside', () => {
    const file = aFile()
    writeFileSync(file, '{"v":1,"rows":[')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { rang, logs, write } = start(file)
    expect(logs).toEqual(['[device] rang · file dropped · json'])
    expect(warn).toHaveBeenCalledWith(`[state] ${DIAL_RANG_FILE} could not be read (not valid JSON); kept as ${DIAL_RANG_FILE}.unreadable, starting empty.`)
    expect(readFileSync(`${file}.unreadable`, 'utf8')).toBe('{"v":1,"rows":[')
    rang.rang('aa:01', 'req-1')
    write()
    expect(rowsIn(file)).toEqual([entry('aa:01', 'req-1', T)])
  })

  it('a bad entry is dropped alone', () => {
    const file = aFile()
    const good = entry('aa:01', 'req-1', T - 60_000)
    writeFileSync(file, fileOf([
      good,
      { ...entry('aa:01', 'req-2', T), dial: 'a'.repeat(15) },
      { ...entry('aa:01', 'req-3', T), at: '1' },
      good,
    ]))
    const { rang, logs } = start(file)
    expect(logs).toEqual(['[device] rang · entry dropped · shape'])
    expect(rang.knows('aa:01', 'req-1')).toBe(true)
    expect(rang.knows('aa:01', 'req-3')).toBe(false)
  })

  it('a missing file is an empty start and says nothing', () => {
    const { rang, logs, pending } = start(aFile())
    expect(rang.knows('aa:01', 'req-1')).toBe(false)
    expect(logs).toEqual([])
    expect(pending).toEqual([])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file that cannot be read is never written over in this run', () => {
    const file = aFile()
    const kept = start(file)
    kept.rang.rang('aa:01', 'req-1')
    kept.write()
    const before = readFileSync(file, 'utf8')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    chmodSync(file, 0o000)
    const { rang, write } = start(file)
    rang.rang('aa:01', 'req-2')
    write()
    chmodSync(file, 0o600)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a refused write is said by its kind, and memory stays', () => {
    const folder = aFolder()
    const file = join(folder, DIAL_RANG_FILE)
    const { rang, pending, logs, write } = start(file)
    chmodSync(folder, 0o500)
    try {
      rang.rang('aa:01', 'req-1')
      write()
    } finally {
      chmodSync(folder, 0o700)
    }
    expect(logs).toEqual(['[device] rang · not saved · EACCES'])
    expect(rang.knows('aa:01', 'req-1')).toBe(true)
    rang.rang('aa:01', 'req-2')
    expect(pending.filter(({ cancelled }) => !cancelled)).toHaveLength(1)
    write()
    expect(rowsIn(file)).toEqual([entry('aa:01', 'req-1', T), entry('aa:01', 'req-2', T)])
  })

  it('the stop writes what waits at once and nothing after', () => {
    const file = aFile()
    writeFileSync(file, fileOf([entry('aa:01', 'req-0', T - 60_000)]))
    const { rang, pending } = start(file)
    rang.known()
    rang.rang('aa:01', 'req-1')
    rang.close()
    expect(pending.every(({ cancelled }) => cancelled)).toBe(true)
    const written = readFileSync(file, 'utf8')
    expect(JSON.parse(written).rows).toEqual([entry('aa:01', 'req-0', T - 60_000), entry('aa:01', 'req-1', T)])
    rang.closed('req-1')
    rang.rang('aa:01', 'req-2')
    expect(pending.filter(({ cancelled }) => !cancelled)).toEqual([])
    rang.close()
    expect(readFileSync(file, 'utf8')).toBe(written)

    const fresh = aFile()
    const quiet = start(fresh)
    quiet.rang.close()
    expect(existsSync(fresh)).toBe(false)
  })

  it('no line names a path, an id or a digest', () => {
    expect(said.length).toBeGreaterThan(0)
    for (const line of said) {
      for (const folder of folders) expect(line).not.toContain(folder)
      for (const word of ['req-', 'aa:']) expect(line).not.toContain(word)
      expect(line).not.toMatch(/[0-9a-f]{16}/)
    }
  })
})
