import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { KEPT_PLACES_FILE, KEPT_PLACES_MAX, KEPT_PLACES_MAX_BYTES, KeptPlacesFile } from './keptPlaces.js'

const folders: string[] = []
afterEach(() => { vi.restoreAllMocks() })
afterAll(() => { for (const folder of folders) rmSync(folder, { recursive: true, force: true }) })

const aFile = (text?: string) => {
  const folder = mkdtempSync(join(tmpdir(), 'dial-places-'))
  folders.push(folder)
  const file = join(folder, KEPT_PLACES_FILE)
  if (text !== undefined) writeFileSync(file, text)
  return file
}
const SESSION = '3F2504E0-4F89-41D3-9A0C-0305E82C3301'
const CTERM = { TERM_PROGRAM: 'CTerm', CTERM_SESSION: SESSION }
const row = (over: object = {}) => ({ engine: 'claude', pid: 100, start: 'ps:1766000000000', hints: CTERM, ...over })
const fileOf = (...rows: unknown[]) => JSON.stringify({ v: 1, rows })

/** The devices' process on [file]: its file read, its writes held until the spec runs them. */
const start = (file: string, boot: string | null = 'boot-1') => {
  const pending: Array<{ ms: number; run: () => void; off: boolean }> = []
  const logs: string[] = []
  const kept = new KeptPlacesFile({ file, boot: () => boot, log: (line) => { logs.push(line) }, after: (ms, run) => {
    const timer = { ms, run, off: false }
    pending.push(timer)
    return () => { timer.off = true }
  } })
  kept.load()
  const write = () => { for (const timer of pending.splice(0)) if (!timer.off) timer.run() }
  return { kept, logs, pending, write }
}
const rowsIn = (file: string) => (JSON.parse(readFileSync(file, 'utf8')) as { rows: Array<{ pid: number }> }).rows

describe('the hints kept of each outside agent (#6332)', () => {
  it('the next start knows them, for that very process alone', () => {
    const file = aFile()
    const first = start(file)
    first.kept.keep('claude', 100, 'ps:1766000000000', CTERM)
    first.write()
    expect(rowsIn(file)).toEqual([row()])
    const { kept } = start(file)
    expect(kept.hintsOf('claude', 100, 'ps:1766000000000')).toEqual(CTERM)
    expect(kept.hintsOf('claude', 100, 'ps:1766000001000')).toBeUndefined()
    expect(kept.hintsOf('claude', 101, 'ps:1766000000000')).toBeUndefined()
    expect(kept.hintsOf('codex', 100, 'ps:1766000000000')).toBeUndefined()
    expect([kept.names([7, 100]), kept.names([7])]).toEqual([true, false])
  })

  it('a start that counts from the boot is that boot\'s alone', () => {
    const file = aFile()
    const first = start(file, 'boot-1')
    first.kept.keep('claude', 100, 'linux:5000', CTERM)
    first.write()
    expect(start(file, 'boot-1').kept.hintsOf('claude', 100, 'linux:5000')).toEqual(CTERM)
    expect(start(file, 'boot-2').kept.hintsOf('claude', 100, 'linux:5000')).toBeUndefined()
    expect(start(file, null).kept.hintsOf('claude', 100, 'linux:5000')).toBeUndefined()
    const unknown = start(aFile(), null)
    unknown.kept.keep('claude', 100, 'linux:5000', CTERM)
    expect(unknown.pending).toEqual([])
  })

  it('the file is its owner\'s alone, and the same hints again write nothing', () => {
    const file = aFile()
    const { kept, pending, write } = start(file)
    kept.keep('claude', 100, 'ps:1', CTERM)
    kept.keep('claude', 101, 'ps:1', CTERM)
    expect(pending.map(({ ms }) => ms)).toEqual([1_000])
    write()
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    // An hour of hooks: a tool's or a turn's every second, from two agents.
    for (let second = 0; second < 3_600; second++) kept.keep('claude', 100 + second % 2, 'ps:1', { ...CTERM })
    expect(pending).toEqual([])
  })

  it('a row goes once its process is gone or is another; a start not read says neither', () => {
    const { kept } = start(aFile(fileOf(row(), row({ pid: 101 }), row({ pid: 102 }), row({ pid: 103 }))))
    kept.prune(new Map([[100, 'ps:1766000000000'], [101, 'ps:1766000009000'], [103, undefined]]))
    expect([100, 101, 102, 103].map((pid) => kept.names([pid]))).toEqual([true, false, false, true])
  })

  it(`at most ${KEPT_PLACES_MAX} rows, the oldest out first, and at their widest within the file's bound`, () => {
    const file = aFile()
    const { kept, write } = start(file)
    const names = ['__CFBundleIdentifier', 'CMUX_SURFACE_ID', 'CMUX_WORKSPACE_ID', 'KITTY_WINDOW_ID', 'KITTY_LISTEN_ON',
      'ORCA_TERMINAL_HANDLE', 'ORCA_AGENT_SESSION_ID', 'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CTERM_SESSION']
    const widest = Object.fromEntries(names.map((name) => [name, '"'.repeat(64)]))
    for (let pid = 1; pid <= KEPT_PLACES_MAX + 1; pid++) kept.keep('e'.repeat(32), pid, `linux:${'9'.repeat(16)}`, widest)
    write()
    expect(rowsIn(file)).toHaveLength(KEPT_PLACES_MAX)
    expect(rowsIn(file)[0].pid).toBe(2)
    expect(statSync(file).size).toBeLessThan(KEPT_PLACES_MAX_BYTES)
  })

  it.each([
    ['a multiplexer\'s', { ...CTERM, TMUX_PANE: '%1' }],
    ['a Zellij session\'s name', { ...CTERM, ZELLIJ_SESSION_NAME: 'my words' }],
    ['one the hook never sends', { ...CTERM, API_KEY: 'x' }],
    ['one too long', { ...CTERM, KITTY_LISTEN_ON: 'x'.repeat(65) }],
    ['one with a control character', { ...CTERM, KITTY_LISTEN_ON: 'a\nb' }],
    ['none at all', {}],
  ])('hints with %s are neither kept nor read back, and drop what was kept of that process', (_what, hints) => {
    const { kept } = start(aFile(fileOf(row())))
    kept.keep('claude', 100, 'ps:1766000000000', hints)
    expect(kept.names([100])).toBe(false)
    const edited = start(aFile(fileOf(row({ hints }), row({ pid: 101 }))))
    expect([edited.kept.names([100]), edited.kept.names([101])]).toEqual([false, true])
    expect(edited.logs).toEqual(['[device] places · row dropped · shape'])
  })

  it.each([
    ['no pid', { pid: '100' }], ['a pid below one', { pid: 0 }], ['no start', { start: undefined }],
    ['a start in no form', { start: 'yesterday' }], ['no boot for a start that counts from it', { start: 'linux:5' }],
    ['no engine', { engine: '../x' }], ['hints that are a list', { hints: ['CTerm'] }],
  ])('a row with %s is dropped alone', (_what, over) => {
    const { kept, logs } = start(aFile(fileOf(row(over), row({ pid: 101 }))))
    expect([kept.names([100]), kept.names([101])]).toEqual([false, true])
    expect(logs).toEqual(['[device] places · row dropped · shape'])
  })

  it.each([
    ['version', JSON.stringify({ v: 2, rows: [row()] })],
    ['shape', JSON.stringify({ v: 1, rows: {} })],
    ['long', `${fileOf(row())}${' '.repeat(KEPT_PLACES_MAX_BYTES)}`],
  ])('a file dropped for its %s says so in one line, and the next hook writes a new one', (word, text) => {
    const file = aFile(text)
    const { kept, logs, write } = start(file)
    expect(logs).toEqual([`[device] places · file dropped · ${word}`])
    kept.keep('claude', 101, 'ps:1', CTERM)
    write()
    expect(rowsIn(file).map(({ pid }) => pid)).toEqual([101])
  })

  it('a damaged file is set aside once: the next damaged one takes its place', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const file = aFile('{"v":1,"ro')
    expect(start(file).logs).toEqual(['[device] places · file dropped · json'])
    writeFileSync(file, '{"v":1,"rows":[')
    start(file)
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(join(file, '..'))).toEqual([`${KEPT_PLACES_FILE}.unreadable`])
    expect(readFileSync(`${file}.unreadable`, 'utf8')).toBe('{"v":1,"rows":[')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file that cannot be read is not written over', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const file = aFile(fileOf(row()))
    chmodSync(file, 0)
    const { kept, write } = start(file)
    kept.keep('claude', 101, 'ps:1', CTERM)
    write()
    chmodSync(file, 0o600)
    expect(rowsIn(file)).toEqual([row()])
  })

  // A plain open of a pipe waits for its writer, and the devices would never start.
  it.skipIf(process.platform === 'win32')('a pipe at its path is not waited on, nor written over', () => {
    const file = aFile()
    execFileSync('mkfifo', [file])
    const { kept, logs, write } = start(file)
    expect(logs).toEqual(['[device] places · not a file'])
    kept.keep('claude', 101, 'ps:1', CTERM)
    write()
    expect(statSync(file).isFIFO()).toBe(true)
  })

  it('a row holds its own fields alone: one more in the file is not written back', () => {
    const file = aFile(fileOf(row({ note: 'x'.repeat(1_000) })))
    const { kept, write } = start(file)
    kept.keep('claude', 101, 'ps:1766000000000', CTERM)
    write()
    expect(rowsIn(file)).toEqual([row(), row({ pid: 101 })])
  })

  it('a stop writes what waits at once, and nothing after; a write that fails says its kind alone', () => {
    const file = aFile()
    const { kept, pending } = start(file)
    kept.keep('claude', 100, 'ps:1', CTERM)
    kept.close()
    expect(rowsIn(file)).toHaveLength(1)
    kept.prune(new Map())
    expect(pending.filter(({ off }) => !off)).toEqual([])
    const nowhere = start(join(aFile('x'), 'under-a-file'))
    nowhere.kept.keep('claude', 100, 'ps:1', CTERM)
    nowhere.kept.close()
    expect(nowhere.logs.join()).not.toContain(tmpdir())
  })

  it('keeps every name the hook sends but the multiplexers\' and the one for the counts', () => {
    const literal = /const HOST_HINTS = \[([^\]]*)\]/.exec(readFileSync(new URL('../../../hook/notify.mjs', import.meta.url), 'utf8'))?.[1]
    const listed = [...literal!.matchAll(/'([^']+)'/g)].map((match) => match[1])
    const { kept } = start(aFile())
    const refused = listed.filter((name, index) => {
      kept.keep('claude', index + 1, 'ps:1', { [name]: 'x' })
      return !kept.names([index + 1])
    })
    expect(refused).toEqual(['HERDR_PANE_ID', 'ZELLIJ', 'ZELLIJ_PANE_ID', 'ZELLIJ_SESSION_NAME', 'TMUX_PANE', 'SSH_CONNECTION'])
  })
})
