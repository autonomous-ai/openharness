import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { NEEDS_FILE, NEEDS_FILE_MAX_BYTES, NeedsFile } from './needsFile.js'

afterEach(() => { vi.restoreAllMocks() })

// Every folder made and every line said, so the last test can check no line names a path or what a row says.
const folders: string[] = []
const said: string[] = []

const aFolder = () => {
  const folder = mkdtempSync(join(tmpdir(), 'dial-needs-'))
  folders.push(folder)
  return folder
}
const aFile = () => join(aFolder(), NEEDS_FILE)

afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

const T = 1_766_000_000_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** What the file keeps of a row's words or request: the first 16 hex of their SHA-256. */
const digest = (what: string) => createHash('sha256').update(what).digest('hex').slice(0, 16)
const entry = (key: string, what: string, at: number) => ({ key, digest: digest(what), at })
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
  const needsFile = new NeedsFile({ file, after, clock: () => clock, log: (line) => { logs.push(line); said.push(line) } })
  needsFile.load()
  /** Runs every timer of [ms] still pending, once. */
  const fire = (ms: number) => {
    for (const timer of pending.filter((one) => one.ms === ms && !one.cancelled)) {
      timer.cancelled = true
      timer.run()
    }
  }
  return { needsFile, pending, logs, write: () => fire(1_000), expire: () => fire(120_000) }
}
const rowsIn = (file: string) => (JSON.parse(readFileSync(file, 'utf8')) as { rows: unknown[] }).rows

describe('the file of the Needs you rows\' first times (#5735)', () => {
  it('no file reads as none, and says nothing', () => {
    const { needsFile, logs, pending } = start(aFile())
    expect(needsFile.opened('u:a1', 'Run it?', T)).toBe(T)
    expect(logs).toEqual([])
    expect(pending.map(({ ms }) => ms)).toEqual([1_000])
  })

  it('an open row is written a second later, its key, digest and first time alone, and the next start gives that time back', () => {
    const folder = aFolder()
    const file = join(folder, NEEDS_FILE)
    const first = start(file)
    expect(first.needsFile.opened('u:a1', 'Run it?', T)).toBe(T)
    expect(first.pending).toEqual([{ ms: 1_000, run: expect.any(Function), cancelled: false }])
    expect(existsSync(file)).toBe(false)
    first.write()
    expect(readFileSync(file, 'utf8')).toBe(`${fileOf([{ key: 'u:a1', digest: digest('Run it?'), at: T }])}\n`)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readdirSync(folder)).toEqual([NEEDS_FILE])
    expect(start(file, T + HOUR).needsFile.opened('u:a1', 'Run it?', T + HOUR)).toBe(T)
  })

  it('a row back with other words, or under another key, takes its own time, and the time kept goes', () => {
    const file = aFile()
    const first = start(file)
    first.needsFile.opened('u:a1', 'Run it?', T)
    first.needsFile.opened('q:a2', 'r1', T + 1)
    first.write()
    const next = start(file, T + HOUR)
    expect(next.needsFile.opened('u:a1', 'Deploy it?', T + HOUR)).toBe(T + HOUR)
    expect(next.needsFile.opened('u:a3', 'Run it?', T + HOUR)).toBe(T + HOUR)
    expect(next.needsFile.opened('q:a2', 'r2', T + HOUR)).toBe(T + HOUR)
    next.write()
    expect(rowsIn(file)).toEqual([entry('u:a1', 'Deploy it?', T + HOUR), entry('u:a3', 'Run it?', T + HOUR), entry('q:a2', 'r2', T + HOUR)])
    expect(start(file, T + 2 * HOUR).needsFile.opened('u:a1', 'Run it?', T + 2 * HOUR)).toBe(T + 2 * HOUR)
  })

  // A queued question that follows another in the same turn keeps its row under a new request id (#5520).
  it('a pane question whose request changes keeps its time, and the next start knows it by its newest request alone', () => {
    const file = aFile()
    const first = start(file)
    first.needsFile.opened('q:a1', 'r1', T)
    first.needsFile.moved('q:a1', 'r2')
    first.write()
    expect(rowsIn(file)).toEqual([entry('q:a1', 'r2', T)])
    expect(start(file, T + HOUR).needsFile.opened('q:a1', 'r2', T + HOUR)).toBe(T)
    expect(start(file, T + HOUR).needsFile.opened('q:a1', 'r1', T + HOUR)).toBe(T + HOUR)
  })

  it('a row that closes leaves the file', () => {
    const file = aFile()
    const { needsFile, write } = start(file)
    needsFile.opened('u:a1', 'Run it?', T)
    needsFile.opened('u:a2', 'Usage limit reached', T + 1)
    write()
    needsFile.closed('u:a1')
    write()
    expect(rowsIn(file)).toEqual([entry('u:a2', 'Usage limit reached', T + 1)])
    expect(start(file, T + HOUR).needsFile.opened('u:a1', 'Run it?', T + HOUR)).toBe(T + HOUR)
  })

  it('changes that come close together are one write, of the rows as the write runs', () => {
    const file = aFile()
    const { needsFile, pending, write } = start(file)
    needsFile.opened('u:a1', 'Run it?', T)
    needsFile.moved('u:a1', 'Run the tests?')
    needsFile.opened('q:a2', 'r1', T + 1)
    expect(pending).toHaveLength(1)
    needsFile.closed('q:a2')
    write()
    expect(rowsIn(file)).toEqual([entry('u:a1', 'Run the tests?', T)])
    needsFile.closed('u:a1')
    expect(pending).toHaveLength(2)
  })

  // The stop's own detach and endings (the dialog rows the last dial's going closes, the waits of an emptied list) are no
  // row's end: the next start has its own.
  it('close writes what waits and nothing after; with nothing waiting it writes nothing', () => {
    const file = aFile()
    const { needsFile, pending, write } = start(file)
    needsFile.opened('u:a1', 'Run it?', T)
    write()
    needsFile.opened('q:a2', 'r1', T + 1)
    needsFile.known()
    needsFile.close()
    expect(pending.every(({ cancelled }) => cancelled)).toBe(true)
    const written = readFileSync(file, 'utf8')
    expect(JSON.parse(written).rows).toEqual([entry('u:a1', 'Run it?', T), entry('q:a2', 'r1', T + 1)])
    needsFile.closed('u:a1')
    needsFile.closed('q:a2')
    expect(pending.filter(({ cancelled }) => !cancelled)).toEqual([])
    needsFile.close()
    expect(readFileSync(file, 'utf8')).toBe(written)

    const fresh = aFile()
    const quiet = start(fresh)
    quiet.needsFile.close()
    expect(existsSync(fresh)).toBe(false)
  })

  it('the file never holds what a row says, nor its request\'s id', () => {
    const file = aFile()
    const { needsFile, write } = start(file)
    const words = ['Run the staging tests on the VPN?', 'req-7f3a', 'Usage limit reached · Resets 15:40', 'Choose a Claude account']
    needsFile.opened('u:a1', words[0], T)
    needsFile.opened('q:a2', words[1], T)
    needsFile.opened('u:a3', words[2], T)
    needsFile.opened('q:a4', words[3], T)
    write()
    const text = readFileSync(file, 'utf8')
    for (const word of [...words, 'VPN', 'staging', 'req-']) expect(text).not.toContain(word)
    for (const row of rowsIn(file)) expect(Object.keys(row as object)).toEqual(['key', 'digest', 'at'])
  })

  // The dial keeps an agent id of 47 bytes at most (needs.ts AGENT_MAX): a row of a longer one is on no dial.
  it('a row whose owner no dial keeps is not written, and the others are', () => {
    const file = aFile()
    const { needsFile, write } = start(file)
    needsFile.opened(`u:${'a'.repeat(48)}`, 'Run it?', T)
    needsFile.opened(`u:${'a'.repeat(47)}`, 'Run it?', T + 1)
    write()
    expect(rowsIn(file)).toEqual([entry(`u:${'a'.repeat(47)}`, 'Run it?', T + 1)])
  })

  it('knows a row of an earlier run by its key and words, until it is made again', () => {
    const file = aFile()
    const first = start(file)
    first.needsFile.opened('c:a1', 'd'.repeat(16), T)
    expect(first.needsFile.knows('c:a1', 'd'.repeat(16))).toBe(false)
    first.write()
    const { needsFile } = start(file, T + HOUR)
    expect(needsFile.knows('c:a1', 'e'.repeat(16))).toBe(false)
    expect(needsFile.knows('c:a2', 'd'.repeat(16))).toBe(false)
    expect(needsFile.knows('c:a1', 'd'.repeat(16))).toBe(true)
    expect(needsFile.opened('c:a1', 'd'.repeat(16), T + HOUR)).toBe(T)
    expect(needsFile.knows('c:a1', 'd'.repeat(16))).toBe(false)
  })

  it('keeps 192 entries: past them the oldest by its first time goes', () => {
    const file = aFile()
    const { needsFile, write } = start(file)
    // Opened newest first, so the order they came in is not what decides.
    for (let n = 193; n >= 0; n--) needsFile.opened(`u:a${n}`, 'Run it?', T - n * 1_000)
    write()
    const rows = rowsIn(file) as Array<{ key: string; at: number }>
    expect(rows).toHaveLength(192)
    expect(rows[0]).toEqual(entry('u:a191', 'Run it?', T - 191_000))
    expect(rows.at(-1)).toEqual(entry('u:a0', 'Run it?', T))
    const next = start(file, T + HOUR).needsFile
    expect(next.opened('u:a192', 'Run it?', T + HOUR)).toBe(T + HOUR)
    expect(next.opened('u:a191', 'Run it?', T + HOUR)).toBe(T - 191_000)
  })

  it('a file of more than 192 entries keeps the newest 192', () => {
    const file = aFile()
    writeFileSync(file, fileOf(Array.from({ length: 194 }, (_, n) => entry(`u:a${n}`, 'Run it?', T - n * 1_000))))
    const { needsFile, logs } = start(file, T + HOUR)
    expect(needsFile.opened('u:a193', 'Run it?', T + HOUR)).toBe(T + HOUR)
    expect(needsFile.opened('u:a192', 'Run it?', T + HOUR)).toBe(T + HOUR)
    expect(needsFile.opened('u:a191', 'Run it?', T + HOUR)).toBe(T - 191_000)
    expect(logs).toEqual([])
  })

  // Every entry at its widest: an owner of 47 bytes, a time of 13 digits. Past 24 KB the next start would drop them all.
  it('192 entries at their widest are written whole within 24 KB, and read back', () => {
    const file = aFile()
    const at = 9_999_999_999_999
    const { needsFile, write } = start(file, at)
    for (let n = 0; n < 192; n++) needsFile.opened(`q:${String(n).padStart(3, '0')}${'~'.repeat(44)}`, 'Stopped mid-turn', at)
    write()
    expect(statSync(file).size).toBeLessThanOrEqual(NEEDS_FILE_MAX_BYTES)
    expect(rowsIn(file)).toHaveLength(192)
    const next = start(file, at)
    expect(next.needsFile.opened(`q:191${'~'.repeat(44)}`, 'Stopped mid-turn', at + 1)).toBe(at)
    expect(next.logs).toEqual([])
  })

  it('a file at 24 KB is read, one byte longer is not', () => {
    expect(NEEDS_FILE_MAX_BYTES).toBe(24 * 1024)
    const file = aFile()
    const text = fileOf([entry('u:a1', 'Run it?', T)])
    writeFileSync(file, text.padEnd(NEEDS_FILE_MAX_BYTES, ' '))
    const at = start(file, T + HOUR)
    expect(at.needsFile.opened('u:a1', 'Run it?', T + HOUR)).toBe(T)
    expect(at.logs).toEqual([])
    writeFileSync(file, text.padEnd(NEEDS_FILE_MAX_BYTES + 1, ' '))
    const over = start(file, T + HOUR)
    expect(over.needsFile.opened('u:a1', 'Run it?', T + HOUR)).toBe(T + HOUR)
    expect(over.logs).toEqual(['[device] needs · file dropped · long'])
  })

  it('an entry older than 7 days is dropped at the start, one of 7 days is kept', () => {
    const file = aFile()
    writeFileSync(file, fileOf([entry('u:a1', 'Run it?', T - 7 * DAY), entry('u:a2', 'Run it?', T - 7 * DAY - 1)]))
    const { needsFile, logs, write } = start(file)
    expect(logs).toEqual([])
    needsFile.opened('u:a3', 'Run it?', T)
    write()
    expect(rowsIn(file)).toEqual([entry('u:a1', 'Run it?', T - 7 * DAY), entry('u:a3', 'Run it?', T)])
    expect(needsFile.opened('u:a1', 'Run it?', T)).toBe(T - 7 * DAY)
    expect(needsFile.opened('u:a2', 'Run it?', T)).toBe(T)
  })

  // A clock set back, or a file from another computer: a time to come would never age past the 7 days, and would be kept
  // for good.
  it('an entry of a time still to come is dropped at the start, one of now is kept', () => {
    const file = aFile()
    writeFileSync(file, fileOf([entry('u:a1', 'Run it?', T), entry('u:a2', 'Run it?', T + 1)]))
    const { needsFile, logs, write } = start(file)
    expect(logs).toEqual([])
    needsFile.opened('u:a3', 'Run it?', T)
    write()
    expect(rowsIn(file)).toEqual([entry('u:a1', 'Run it?', T), entry('u:a3', 'Run it?', T)])
    expect(needsFile.opened('u:a1', 'Run it?', T)).toBe(T)
    expect(needsFile.opened('u:a2', 'Run it?', T)).toBe(T)
  })

  // Not after the process's start: a slow start must not lose good times. Before a dial's attach read this computer's
  // agents, nothing could have come back.
  it('an entry whose row is not back 2 minutes after the agents are known goes; until they are known, it waits', () => {
    const file = aFile()
    const kept = [entry('u:a1', 'Run it?', T - 3 * HOUR), entry('q:a2', 'r1', T - 2 * HOUR), entry('u:a3', 'Usage', T - HOUR)]
    writeFileSync(file, fileOf(kept))
    const { needsFile, pending, write, expire } = start(file)
    expect(needsFile.opened('u:a1', 'Run it?', T)).toBe(T - 3 * HOUR)
    write()
    // However long the process has run, nothing goes before the agents are known.
    expect(pending.filter(({ ms }) => ms === 120_000)).toEqual([])
    expect(rowsIn(file)).toEqual(kept)
    needsFile.known()
    // A second attach changes nothing: the first counts.
    needsFile.known()
    expect(pending.filter(({ ms, cancelled }) => ms === 120_000 && !cancelled)).toHaveLength(1)
    // One back within the 2 minutes keeps its time.
    expect(needsFile.opened('q:a2', 'r1', T + 60_000)).toBe(T - 2 * HOUR)
    write()
    expect(rowsIn(file)).toEqual(kept)
    expire()
    write()
    expect(rowsIn(file)).toEqual(kept.slice(0, 2))
    // Back after the 2 minutes, it is a row of its own.
    expect(needsFile.opened('u:a3', 'Usage', T + 3 * 60_000)).toBe(T + 3 * 60_000)
  })

  it('with every entry back, the 2 minutes end writing nothing', () => {
    const file = aFile()
    writeFileSync(file, fileOf([entry('u:a1', 'Run it?', T - HOUR)]))
    const { needsFile, pending, write, expire } = start(file)
    needsFile.opened('u:a1', 'Run it?', T)
    write()
    needsFile.known()
    expire()
    expect(pending.filter(({ cancelled }) => !cancelled)).toEqual([])
  })

  it('unknown fields are ignored and not carried', () => {
    const file = aFile()
    writeFileSync(file, JSON.stringify({ v: 1, extra: true, rows: [{ ...entry('u:a1', 'Run it?', T), text: 'Run it?' }] }))
    const { needsFile, logs, write } = start(file)
    expect(logs).toEqual([])
    needsFile.opened('u:a2', 'Deploy?', T + 1)
    write()
    expect(readFileSync(file, 'utf8')).toBe(`${fileOf([entry('u:a1', 'Run it?', T), entry('u:a2', 'Deploy?', T + 1)])}\n`)
  })

  it.each<[string, string, string]>([
    ['version', 'v 2', '{"v":2,"rows":[]}'],
    ['version', 'no v', '{"rows":[]}'],
    ['shape', 'no rows', '{"v":1}'],
    ['shape', 'rows that are an object', '{"v":1,"rows":{}}'],
  ])('a %s file is dropped whole, in one line with the reason alone: %s', (reason, _what, text) => {
    const file = aFile()
    writeFileSync(file, text)
    const { needsFile, logs, write } = start(file)
    expect(logs).toEqual([`[device] needs · file dropped · ${reason}`])
    needsFile.opened('u:a1', 'Run it?', T)
    write()
    expect(rowsIn(file)).toEqual([entry('u:a1', 'Run it?', T)])
  })

  const BAD: Array<[string, unknown]> = [
    ['a null entry', null],
    ['a string', 'u:a1'],
    ['a key of another kind', { ...entry('u:a1', 'x', T), key: 'x:a1' }],
    // Nothing tells a wait or a stopped turn again after a restart: a time kept for one could only go to a new one.
    ["a wait's key", { ...entry('u:a1', 'x', T), key: 'w:a1' }],
    ["a stopped turn's key", { ...entry('u:a1', 'x', T), key: 's:a1' }],
    ['a key with no owner', { ...entry('u:a1', 'x', T), key: 'u:' }],
    ['a key with no kind', { ...entry('u:a1', 'x', T), key: 'a1' }],
    ['an owner of 48 bytes', { ...entry('u:a1', 'x', T), key: `u:${'a'.repeat(48)}` }],
    ['an owner with a space', { ...entry('u:a1', 'x', T), key: 'u:a 1' }],
    ['an owner with a quote', { ...entry('u:a1', 'x', T), key: 'u:a"1' }],
    ['an owner with a backslash', { ...entry('u:a1', 'x', T), key: 'u:a\\1' }],
    ['an owner with a control letter', { ...entry('u:a1', 'x', T), key: 'u:a\u00071' }],
    ['an owner of letters past ASCII', { ...entry('u:a1', 'x', T), key: 'u:ế' }],
    ['a key that is a number', { ...entry('u:a1', 'x', T), key: 7 }],
    ['a digest of 15 hex', { ...entry('u:a1', 'x', T), digest: 'a'.repeat(15) }],
    ['a digest of 17 hex', { ...entry('u:a1', 'x', T), digest: 'a'.repeat(17) }],
    ['a digest in capitals', { ...entry('u:a1', 'x', T), digest: 'A'.repeat(16) }],
    ['no digest', { key: 'u:a1', at: T }],
    ['an at below 0', { ...entry('u:a1', 'x', T), at: -1 }],
    ['an at that is a fraction', { ...entry('u:a1', 'x', T), at: 1.5 }],
    ['an at that is a string', { ...entry('u:a1', 'x', T), at: String(T) }],
    ['an at of 14 digits', { ...entry('u:a1', 'x', T), at: 10_000_000_000_000 }],
  ]

  it.each(BAD)('an entry with %s is dropped alone, in one line with the reason alone', (_what, bad) => {
    const file = aFile()
    writeFileSync(file, fileOf([entry('u:a2', 'Run it?', T - HOUR), bad, entry('u:a3', 'Run it?', T - HOUR)]))
    const { needsFile, logs } = start(file)
    expect(logs).toEqual(['[device] needs · entry dropped · shape'])
    expect(needsFile.opened('u:a2', 'Run it?', T)).toBe(T - HOUR)
    expect(needsFile.opened('u:a3', 'Run it?', T)).toBe(T - HOUR)
    expect(needsFile.opened('u:a1', 'x', T)).toBe(T)
  })

  it('several bad entries are one line, and a second entry of one key is one of them', () => {
    const file = aFile()
    writeFileSync(file, fileOf([entry('u:a1', 'Run it?', T - HOUR), null, entry('u:a1', 'Deploy?', T - 1), 7]))
    const { needsFile, logs } = start(file)
    expect(logs).toEqual(['[device] needs · entry dropped · shape'])
    expect(needsFile.opened('u:a1', 'Run it?', T)).toBe(T - HOUR)
  })

  it.each<[string, string, string]>([
    ['not valid JSON', 'torn', '{"'],
    ['not valid JSON', 'not json', '{not json'],
    ['not valid JSON', 'empty', ''],
    ['unexpected content', 'a list', '[]'],
    ['unexpected content', 'null', 'null'],
  ])('a dial-needs.json that is %s (%s) is set aside, not written over', (failure, _what, text) => {
    const file = aFile()
    writeFileSync(file, text)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { needsFile, logs, write } = start(file)
    expect(logs).toEqual([])
    expect(warn).toHaveBeenCalledWith(`[state] ${NEEDS_FILE} could not be read (${failure}); kept as ${NEEDS_FILE}.unreadable, starting empty.`)
    needsFile.opened('u:a1', 'Run it?', T)
    write()
    expect(readFileSync(`${file}.unreadable`, 'utf8')).toBe(text)
    expect(rowsIn(file)).toEqual([entry('u:a1', 'Run it?', T)])
  })

  // Nothing was read to judge (a folder there, EACCES, EMFILE, a Windows scanner's EBUSY): what is there stays.
  it('a path that cannot be read is left, and nothing is written over it', () => {
    const folder = aFolder()
    const file = join(folder, NEEDS_FILE)
    mkdirSync(file)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { needsFile, logs, write } = start(file)
    expect(warn).toHaveBeenCalledWith(`[state] ${NEEDS_FILE} could not be read (EISDIR); left as it is, read again next time.`)
    expect(needsFile.opened('u:a1', 'Run it?', T)).toBe(T)
    write()
    expect(logs).toEqual([])
    expect(readdirSync(folder)).toEqual([NEEDS_FILE])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file this account cannot read is not written over', () => {
    const file = aFile()
    const kept = start(file)
    kept.needsFile.opened('u:a2', 'Run it?', T)
    kept.write()
    const before = readFileSync(file, 'utf8')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    chmodSync(file, 0o000)
    const { needsFile, write } = start(file)
    needsFile.opened('u:a1', 'Run it?', T)
    write()
    chmodSync(file, 0o600)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('a write that fails says the error\'s code, and the next change tries again', () => {
    const folder = aFolder()
    const file = join(folder, NEEDS_FILE)
    const { needsFile, pending, logs, write } = start(file)
    mkdirSync(file)
    needsFile.opened('u:a1', 'Run it?', T)
    write()
    expect(logs).toEqual(['[device] needs · not saved · EISDIR'])
    needsFile.closed('u:a1')
    expect(pending.filter(({ cancelled }) => !cancelled)).toHaveLength(1)
  })

  it('no line holds the path or what a row says', () => {
    expect(said.length).toBeGreaterThan(0)
    for (const line of said) {
      for (const folder of folders) expect(line).not.toContain(folder)
      for (const word of ['Run it?', 'Usage', 'u:a1', 'r1']) expect(line).not.toContain(word)
    }
  })
})
