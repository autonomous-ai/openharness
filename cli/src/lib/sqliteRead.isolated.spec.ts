/** Real private SQLite and killable children; no owner home, daemon or credentials. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const control = vi.hoisted(() => ({ ready: new Map<number, number>(), onReady: undefined as undefined | (() => void) }))

vi.mock('./sqliteBuiltin.js', async original => ({
  ...await original<object>(),
  readBuiltin: () => { throw new Error('an isolated lookup must never fall back to the caller thread') },
}))
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, spawn: vi.fn((...args: Parameters<typeof actual.spawn>) => {
    const child = actual.spawn(...args)
    child.stderr?.on('data', (chunk: Buffer) => {
      if (chunk.toString() === 'R') {
        control.ready.set(child.pid!, performance.now())
        control.onReady?.()
      }
    })
    return child
  }) }
})
import { spawn } from 'node:child_process'
import { sqliteReadAll } from './sqliteRead.js'

let root: string, path: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'isolated-sqlite-'))
  path = join(root, 'history.db')
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
  const db = new DatabaseSync(path)
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT); INSERT INTO sessions VALUES ('fixture', 'cli')")
  db.close()
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  control.ready.clear(); control.onReady = undefined
  vi.clearAllMocks()
})
const read = (sql = 'SELECT id, source FROM sessions', options = {}) =>
  sqliteReadAll(path, sql, [], { isolate: true, maxRows: 2, maxBuffer: 4096, timeoutMs: 2000, ...options })

it('reads in a child with the shipped runtime, bounded stdin and no shell or user environment', async () => {
  expect(await read()).toMatchObject({ ok: true, rows: [{ id: 'fixture', source: 'cli' }] })
  const [command, args, options] = vi.mocked(spawn).mock.calls[0]
  expect(command).toBe(process.execPath)
  expect(args).not.toContain(path)
  expect(options).toMatchObject({ shell: false, windowsHide: true, env: {} })
  expect(vi.mocked(spawn).mock.results[0].value.exitCode).toBe(0)
})

it('kills a slow native query and reaps it before allowing a fresh lookup', async () => {
  const sql = 'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<1000000000) SELECT sum(x) FROM n'
  expect(await read(sql, { timeoutMs: 2000 })).toMatchObject({ ok: false, reason: 'transient' })
  const child = vi.mocked(spawn).mock.results[0].value
  expect(control.ready.has(child.pid!)).toBe(true)
  expect(performance.now() - control.ready.get(child.pid!)!).toBeGreaterThan(100)
  expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
  expect(await read()).toMatchObject({ ok: true })
})

it.each([
  ['row', 'SELECT 1 AS id UNION ALL SELECT 2 UNION ALL SELECT 3', { maxRows: 2 }],
  ['bytes', "SELECT printf('%010000d', 1) AS id", { maxBuffer: 256 }],
  ['error', 'SELECT id FROM missing_table', {}],
])('discards partial output after %s failure instead of returning absence', async (_kind, sql, options) => {
  expect(await read(sql, options)).toMatchObject({ ok: false, reason: 'transient' })
})

it('coalesces repeated in-flight reads and refuses excess distinct children', async () => {
  const sql = 'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<1000000000) SELECT sum(x) FROM n'
  const first = read(sql, { timeoutMs: 150 })
  const same = read(sql, { timeoutMs: 150 })
  const second = read(sql + ' /* distinct */', { timeoutMs: 150 })
  const refused = await read(sql + ' /* excess */', { timeoutMs: 150 })
  expect(refused).toMatchObject({ ok: false, reason: 'transient' })
  expect(vi.mocked(spawn)).toHaveBeenCalledTimes(2)
  for (const result of await Promise.all([first, same, second])) expect(result).toMatchObject({ ok: false })
  expect(await read()).toMatchObject({ ok: true })
})

it('rejects invalid limits before starting any child', async () => {
  expect(await read(undefined, { maxRows: 0 })).toMatchObject({ ok: false })
  expect(await read(undefined, { maxBuffer: Infinity })).toMatchObject({ ok: false })
  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
})

it('shortens a coalesced deadline after the child has reached native iteration', async () => {
  const sql = 'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<1000000000) SELECT sum(x) FROM n'
  const ready = new Promise<void>(resolve => { control.onReady = resolve })
  const first = read(sql, { timeoutMs: 2000 })
  await ready
  const second = read(sql, { timeoutMs: 500 })
  const results = await Promise.all([first, second])
  expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1)
  for (const result of results) expect(result).toMatchObject({ ok: false })
  const child = vi.mocked(spawn).mock.results[0].value
  expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
})

it('holds a missing runtime without falling back to synchronous SQLite', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  vi.mocked(spawn).mockImplementationOnce(() => actual.spawn(join(root, 'missing-node'), [], { stdio: 'pipe' }))
  expect(await read()).toMatchObject({ ok: false, reason: 'transient' })
  expect(await read()).toMatchObject({ ok: true })
})

it('discards a malformed child reply even after its readiness signal', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  vi.mocked(spawn).mockImplementationOnce(() => actual.spawn(process.execPath, ['-e',
    'process.stdin.resume(); process.stdin.on("end",()=>{process.stderr.write("R"); process.stdout.end("not-json")})'],
  { env: {}, stdio: 'pipe' }))
  expect(await read()).toMatchObject({ ok: false, reason: 'transient' })
})
