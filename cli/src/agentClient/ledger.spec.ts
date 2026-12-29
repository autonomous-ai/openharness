import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync, type PathLike } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Ledger, LedgerBusyError, ledgerPath, parsePending, parseStarted, PENDING_WITHIN_MS, ROTATE_BYTES, type Closed, type Pending, type Started, type Told } from './ledger.js'

// Every file opened for writing and every rename, in order; each call passes through (lib/secureState.ts imports
// node:fs too).
const disk = vi.hoisted(() => ({ calls: [] as Array<[op: 'write' | 'rename', path: string, to?: string]> }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  const { O_WRONLY, O_RDWR } = actual.constants
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      const flags = args[1]
      if (typeof flags === 'number' ? flags & (O_WRONLY | O_RDWR) : flags !== undefined && flags !== 'r') disk.calls.push(['write', String(args[0])])
      return actual.openSync(...args)
    },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (typeof args[0] !== 'number') disk.calls.push(['write', String(args[0])])
      return actual.writeFileSync(...args)
    },
    appendFileSync: (...args: Parameters<typeof actual.appendFileSync>) => {
      if (typeof args[0] !== 'number') disk.calls.push(['write', String(args[0])])
      return actual.appendFileSync(...args)
    },
    renameSync: (from: PathLike, to: PathLike) => { disk.calls.push(['rename', String(from), String(to)]); return actual.renameSync(from, to) },
  }
})

const dirs: string[] = []
const fresh = (): Ledger => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-'))
  dirs.push(dir)
  return new Ledger(ledgerPath(dir))
}
afterEach(() => { disk.calls = []; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const row = (by: string, child: string, depth = 1, at = 1): Started => ({
  at, depth,
  by: { machineId: 'm', agentId: by, name: by, engine: 'claude' },
  child: { machineId: 'm', agentId: child, name: child },
})

describe('the ledger of who started which harness', () => {
  it('reads nothing from a file that is not there', () => {
    const ledger = fresh()
    expect(ledger.all()).toEqual([])
    expect(ledger.parentOf({ machineId: 'm', agentId: 'x' })).toBeNull()
    expect(ledger.depthOf({ machineId: 'm', agentId: 'x' })).toBe(0)
  })

  it('answers parents, children and depth from what was appended', () => {
    const ledger = fresh()
    ledger.append(row('lead', 'a'))
    ledger.append(row('lead', 'b'))
    ledger.append(row('a', 'a1', 2))
    expect(ledger.childrenOf({ machineId: 'm', agentId: 'lead' }).map((r) => r.child.agentId)).toEqual(['a', 'b'])
    expect(ledger.parentOf({ machineId: 'm', agentId: 'a1' })?.by.agentId).toBe('a')
    expect(ledger.depthOf({ machineId: 'm', agentId: 'a1' })).toBe(2)
    // Another machine's harness with the same id is another harness.
    expect(ledger.childrenOf({ machineId: 'other', agentId: 'lead' })).toEqual([])
    expect(ledger.parentOf({ machineId: 'other', agentId: 'a1' })).toBeNull()
    expect(statSync(ledger.path).mode & 0o777).toBe(0o600)
  })

  it('reads the file again only when it changed, and skips lines it cannot read', () => {
    const ledger = fresh()
    ledger.append(row('lead', 'a'))
    const first = ledger.all()
    expect(ledger.all()).toBe(first)
    writeFileSync(ledger.path, `${readFileSync(ledger.path, 'utf8')}not json\n{"at":1}\n${JSON.stringify(row('lead', 'b'))}\n`)
    expect(ledger.all().map((r) => r.child.agentId)).toEqual(['a', 'b'])
  })

  it('gives each harness its latest line, and reads again only when a file changed', () => {
    const ledger = fresh()
    ledger.append(row('X', 'K', 1, 1))
    ledger.append(row('Y', 'K', 1, 2))
    ledger.append(row('X', 'L', 1, 3))
    const latest = ledger.latestLines()
    expect(latest.map((r) => [r.child.agentId, r.by.agentId, r.at])).toEqual([['K', 'Y', 2], ['L', 'X', 3]])
    expect(ledger.latestLines()).toBe(latest)
    ledger.append(row('X', 'M', 1, 4))
    expect(ledger.latestLines()).not.toBe(latest)
    expect(ledger.latestLines().map((r) => r.child.agentId)).toEqual(['K', 'L', 'M'])
  })

  it('moves its lines aside past its size, and still reads them', () => {
    const ledger = fresh()
    ledger.append(row('lead', 'first'))
    writeFileSync(ledger.path, `${JSON.stringify(row('lead', 'first'))}\n`.padEnd(ROTATE_BYTES + 1, ' ') + '\n')
    ledger.append(row('lead', 'second'))
    expect(existsSync(ledger.previous)).toBe(true)
    expect(existsSync(ledger.path)).toBe(false)
    ledger.append(row('lead', 'third'))
    expect(ledger.all().map((r) => r.child.agentId)).toEqual(['first', 'second', 'third'])
  })

  it('checks every line it reads', () => {
    expect(parseStarted('')).toBeNull()
    expect(parseStarted('null')).toBeNull()
    expect(parseStarted(JSON.stringify({ ...row('a', 'b'), depth: 0 }))).toBeNull()
    expect(parseStarted(JSON.stringify({ ...row('a', 'b'), by: { machineId: 'm' } }))).toBeNull()
    expect(parseStarted(JSON.stringify({ ...row('a', 'b'), child: { machineId: '', agentId: 'b' } }))).toBeNull()
    const bare = { at: 1, depth: 1, by: { machineId: 'm', agentId: 'a' }, child: { machineId: 'm', agentId: 'b' } }
    expect(parseStarted(JSON.stringify(bare))).toEqual({ at: 1, depth: 1, by: { machineId: 'm', agentId: 'a', name: '', engine: '' }, child: { machineId: 'm', agentId: 'b', name: '' } })
  })

  it('keeps a harness asked for and not started until it has a started line, for half an hour, one line a creation', () => {
    const ledger = fresh()
    const lead = { machineId: 'm', agentId: 'lead' }
    const asked = (creationId: string, at = 10, name = 'cx'): Pending => ({ at, depth: 1, by: { ...lead, name: 'lead', engine: 'claude' },
      creation: { machineId: 'm', creationId, name, engine: 'codex' } })
    ledger.append(asked('c1')); ledger.append(asked('c1', 20, 'cx2')); ledger.append(asked('c2')); ledger.append(asked('c3', 10 - PENDING_WITHIN_MS))
    ledger.append(row('other', 'x'))
    expect(ledger.pendingOf(lead, 10).map((p) => [p.creation.creationId, p.creation.name])).toEqual([['c1', 'cx2'], ['c2', 'cx']])
    expect(ledger.pendingOf({ machineId: 'm', agentId: 'other' }, 10)).toEqual([])
    // Started: its line names the creation, and it is no longer pending. Older readers see only started lines.
    ledger.append({ ...row('lead', 'k1'), child: { machineId: 'm', agentId: 'k1', name: 'cx', creationId: 'c1' } })
    expect(ledger.pendingOf(lead, 10).map((p) => p.creation.creationId)).toEqual(['c2'])
    expect(ledger.all().map((r) => r.child.agentId)).toEqual(['x', 'k1'])
    expect(ledger.parentOf({ machineId: 'm', agentId: 'k1' })?.child.creationId).toBe('c1')
    // Recorded once, whichever verb sees it made first.
    ledger.record({ ...row('lead', 'k1'), child: { machineId: 'm', agentId: 'k1', name: 'cx', creationId: 'c1' } })
    ledger.record(row('lead', 'k2'))
    expect(ledger.all().map((r) => r.child.agentId)).toEqual(['x', 'k1', 'k2'])
  })

  it('keeps a start pending while its line names no creation, until the one that does (#5656)', () => {
    const ledger = fresh()
    const lead = { machineId: 'm', agentId: 'lead' }
    ledger.append({ at: 10, depth: 1, by: { ...lead, name: 'lead', engine: 'claude' }, creation: { machineId: 'm', creationId: 'c1', name: 'cx', engine: 'codex', tabId: 't-solo' } })
    // Another's verb saw it made: whose it is, and its depth, while its tab is still its starter's to add it to.
    for (let i = 0; i < 2; i++) ledger.record(row('lead', 'k1'))
    expect(ledger.all()).toHaveLength(1)
    expect(ledger.pendingOf(lead, 10)).toHaveLength(1)
    for (let i = 0; i < 2; i++) ledger.record({ ...row('lead', 'k1'), child: { machineId: 'm', agentId: 'k1', name: 'cx', creationId: 'c1' } })
    expect(ledger.all()).toHaveLength(2)
    expect(ledger.pendingOf(lead, 10)).toEqual([])
    expect(ledger.childrenOf(lead)).toMatchObject([{ child: { agentId: 'k1', creationId: 'c1' } }])
  })

  it('checks every pending line it reads', () => {
    const line = { at: 1, depth: 1, by: { machineId: 'm', agentId: 'a' }, creation: { machineId: 'm', creationId: 'c' } }
    expect(parsePending(JSON.stringify(line))).toEqual({ at: 1, depth: 1, by: { machineId: 'm', agentId: 'a', name: '', engine: '' }, creation: { machineId: 'm', creationId: 'c', name: '', engine: '' } })
    for (const bad of ['', 'null', JSON.stringify({ ...line, depth: 0 }), JSON.stringify({ ...line, creation: { machineId: 'm' } }), JSON.stringify({ ...line, creation: undefined })]) {
      expect(parsePending(bad), bad).toBeNull()
    }
  })

  // A tab's id is sent to the desk: one it would not take is dropped, and who asked for the harness is still known.
  it('keeps the tab a harness was asked for in, and drops an id no tab has, never the line (#5656)', () => {
    const ledger = fresh()
    const line = (creationId: string, tabId: unknown) => ({ at: 10, depth: 1, by: { machineId: 'm', agentId: 'lead', name: 'lead', engine: 'claude' },
      creation: { machineId: 'm', creationId, name: 'cx', engine: 'codex', tabId } }) as Pending
    ledger.append(line('c1', 't-solo'))
    expect(ledger.pendingOf(null, 10)).toEqual([line('c1', 't-solo')])
    for (const bad of ['', 'a/b', 'x'.repeat(65), 't-solo\n', 7, null]) {
      const read = parsePending(JSON.stringify(line('c2', bad)))
      expect(read?.creation, String(bad)).toEqual({ machineId: 'm', creationId: 'c2', name: 'cx', engine: 'codex' })
    }
  })
})

describe('one lock for every writer of the ledger', () => {
  const ME = { machineId: 'm', agentId: 'lead' }
  const KID = { machineId: 'm', agentId: 'kid' }
  const STARTED = row('lead', 'kid')
  const told = (agentId: string, probe: string): Told => ({ at: 1, by: ME, told: { machineId: 'm', agentId }, probe })
  const CLOSED: Closed = { at: 1, by: ME, closed: KID }
  const lines = (...rows: unknown[]): string => rows.map((r) => typeof r === 'string' ? r : JSON.stringify(r)).join('\n') + '\n'
  const placed = (): Ledger => {
    const ledger = fresh()
    mkdirSync(dirname(ledger.path), { recursive: true })
    return ledger
  }
  // Another process's writer: it writes the lock naming itself, and lets go 300 ms later.
  const HOLD_LOCK = `const fs = require('node:fs'); const lock = process.argv[1]
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startMarker: '' }), { flag: 'wx', mode: 0o600 })
setTimeout(() => fs.unlinkSync(lock), 300)`
  const until = (ok: () => boolean): Promise<true> => vi.waitUntil(ok, { timeout: 10_000, interval: 5 })
  const exited = async (child: ChildProcess): Promise<number | null> => child.exitCode ?? (await once(child, 'exit'))[0] as number | null
  // A process that ran and was reaped: its pid names no one.
  const deadPid = (): number => spawnSync(process.execPath, ['-e', '']).pid

  it('forgets what a harness was told, in both files, and keeps every other line', () => {
    const ledger = placed()
    writeFileSync(ledger.previous, lines(STARTED, told('kid', 'email zanzibar'), told('other', 'keep me')))
    writeFileSync(ledger.path, lines(CLOSED, told('kid', 'again'), 'not json'))
    expect(ledger.forgetTold('kid')).toBe(2)
    const text = readFileSync(ledger.previous, 'utf8') + readFileSync(ledger.path, 'utf8')
    expect(text).not.toContain('zanzibar'); expect(text).not.toContain('again')
    expect(text).toContain('keep me'); expect(text).toContain('not json')
    // Every other line, byte for byte.
    expect(readFileSync(ledger.previous, 'utf8')).toBe(lines(STARTED, told('other', 'keep me')))
    expect(readFileSync(ledger.path, 'utf8')).toBe(lines(CLOSED, 'not json'))
    expect(ledger.parentOf(KID)).not.toBeNull()
    expect(ledger.closedBy(ME, KID)).not.toBeNull()
    expect(ledger.toldBy(ME, KID)).toBeNull()
    expect(statSync(ledger.path).mode & 0o777).toBe(0o600)
    expect(existsSync(`${ledger.path}.lock`)).toBe(false)
    // Nothing to forget, and no file at all: nothing written.
    expect(ledger.forgetTold('kid')).toBe(0)
    const none = fresh()
    expect(none.forgetTold('kid')).toBe(0)
    expect(existsSync(none.path)).toBe(false)
  })

  it('the rewrite goes through a temporary file renamed onto the ledger', () => {
    const ledger = placed()
    writeFileSync(ledger.path, lines(STARTED, told('kid', 'email zanzibar')))
    disk.calls = []
    expect(ledger.forgetTold('kid')).toBe(1)
    expect(disk.calls.filter(([op, path]) => op === 'write' && path === ledger.path)).toEqual([])
    const renames = disk.calls.filter(([op, , to]) => op === 'rename' && to === ledger.path)
    expect(renames).toHaveLength(1)
    expect(renames[0][1]).not.toBe(ledger.path)
    expect(dirname(renames[0][1])).toBe(dirname(ledger.path))
  })

  it('a file at the old temporary name is left alone', () => {
    const ledger = placed()
    writeFileSync(ledger.path, lines(STARTED, told('kid', 'email zanzibar')))
    writeFileSync(`${ledger.path}.tmp`, 'another writer')
    expect(ledger.forgetTold('kid')).toBe(1)
    expect(readFileSync(`${ledger.path}.tmp`, 'utf8')).toBe('another writer')
    expect(readFileSync(ledger.path, 'utf8')).toBe(lines(STARTED))
  })

  it('an append made while another process holds the lock lands once it is released', async () => {
    const ledger = placed()
    const holder = spawn(process.execPath, ['-e', HOLD_LOCK, `${ledger.path}.lock`])
    await until(() => existsSync(`${ledger.path}.lock`))
    ledger.append(STARTED)
    expect(ledger.all()).toHaveLength(1)
    // The append returned after the holder let go, and the holder removed its own lock: it was waited for, not taken.
    expect(existsSync(`${ledger.path}.lock`)).toBe(false)
    expect(await exited(holder)).toBe(0)
  })

  it('takes over a lock whose owner is gone', () => {
    const ledger = placed()
    writeFileSync(`${ledger.path}.lock`, JSON.stringify({ pid: deadPid(), startMarker: '' }))
    ledger.append(STARTED)
    expect(ledger.all()).toHaveLength(1)
    expect(existsSync(`${ledger.path}.lock`)).toBe(false)
  })

  // Another process's writer: it appends a line for [name]. It stops before it first removes the lock when told to, and,
  // holding the lock, until the other writer is in too or has been turned away.
  const WRITER = `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
const [source, dir, path, name, other, stops, row] = process.argv.slice(1)
const { appendFileSync, rmSync, openSync } = fs
const lock = path + '.lock', at = (file) => join(dir, file), mark = (file) => fs.writeFileSync(at(file), '')
const say = (text) => appendFileSync(at('log'), text + ' ' + name + '\\n')
const cell = new Int32Array(new SharedArrayBuffer(4)), giveUp = Date.now() + 20000
const until = (ok) => { while (!ok()) { if (Date.now() > giveUp) process.exit(9); Atomics.wait(cell, 0, 0, 5) } }
let refused = 0, stopped = stops !== 'stops'
fs.openSync = (file, ...rest) => {
  try { return openSync(file, ...rest) } catch (error) {
    if (file === lock && ++refused === 3) mark('refused-' + name)
    throw error
  }
}
fs.rmSync = (file, options) => {
  if (file === lock && !stopped) { stopped = true; mark('stopped-' + name); until(() => fs.existsSync(at('resume'))) }
  return rmSync(file, options)
}
fs.appendFileSync = (file, ...rest) => {
  if (file !== path) return appendFileSync(file, ...rest)
  say('in')
  until(() => fs.existsSync(at('refused-' + other)) || fs.readFileSync(at('log'), 'utf8').includes('in ' + other))
  appendFileSync(file, ...rest)
  say('out')
}
syncBuiltinESMExports()
const { Ledger } = await import(source)
new Ledger(path, 20000).append(JSON.parse(row))`

  it('two writers that find one dead process\'s lock run one after the other', async () => {
    const ledger = placed()
    const dir = dirname(dirname(ledger.path))
    const has = (file: string): boolean => existsSync(join(dir, file))
    const log = (): string[] => has('log') ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n') : []
    const writers: Array<{ child: ChildProcess; ended: Promise<number | null> }> = []
    const writer = (name: string, other: string, stops: string): void => {
      const child = spawn(process.execPath, ['--import', new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href, '--input-type=module', '-e', WRITER,
        new URL('./ledger.ts', import.meta.url).href, dir, ledger.path, name, other, stops, JSON.stringify(row('lead', name))], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true })
      writers.push({ child, ended: new Promise((resolve, reject) => { child.once('error', reject).once('close', resolve) }) })
    }
    writeFileSync(`${ledger.path}.lock`, JSON.stringify({ pid: deadPid(), startMarker: '' }))
    try {
      // The first has judged the lock dead, read it again unchanged, and is about to remove it.
      writer('a', 'b', 'stops')
      await vi.waitUntil(() => has('stopped-a'), { timeout: 20_000, interval: 5 })
      // The second finds the same one, and has either taken it over or been turned away from it.
      writer('b', 'a', 'runs')
      await vi.waitUntil(() => has('refused-b') || log().includes('in b'), { timeout: 20_000, interval: 5 })
      writeFileSync(join(dir, 'resume'), '')
      expect(await Promise.all(writers.map(({ ended }) => ended))).toEqual([0, 0])
    } finally {
      for (const { child, ended } of writers) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await ended
      }
    }
    expect([['in a', 'out a', 'in b', 'out b'], ['in b', 'out b', 'in a', 'out a']]).toContainEqual(log())
    expect(ledger.all().map((r) => r.child.agentId).sort()).toEqual(['a', 'b'])
    // Neither the lock nor anything of its taking over is left.
    expect(readdirSync(dirname(ledger.path))).toEqual(['started.jsonl'])
  }, 60_000)

  // A writer makes the lock, then writes its name into it: one that reads it between the two must not take it.
  it('waits for a lock that names no one yet, and takes it over only once it is old', () => {
    const path = placed().path
    writeFileSync(`${path}.lock`, '')
    expect(() => new Ledger(path, 50).append(STARTED)).toThrow(new LedgerBusyError())
    expect(existsSync(`${path}.lock`)).toBe(true)
    const old = new Date(Date.now() - 60_000)
    utimesSync(`${path}.lock`, old, old)
    new Ledger(path, 50).append(STARTED)
    expect(new Ledger(path).all()).toHaveLength(1)
    expect(existsSync(`${path}.lock`)).toBe(false)
  })

  it('gives up after its wait with nothing written, an append and a rewrite alike', () => {
    const path = placed().path
    const held = new Ledger(path, 50)
    writeFileSync(`${path}.lock`, JSON.stringify({ pid: process.ppid, startMarker: '' }))
    expect(() => held.append(STARTED)).toThrow(new LedgerBusyError())
    expect(() => held.forgetTold('kid')).toThrow('The agent ledger is busy. Try again.')
    expect(existsSync(path)).toBe(false)
    // A live owner's lock is its own.
    expect(existsSync(`${path}.lock`)).toBe(true)
  })
})

// Hachi left the product (#5466), and with it its hand-over: what older CLIs wrote for it is read as ordinary lines.
describe('lines an older CLI wrote for Hachi', () => {
  it('reads a Handed line as nothing: the harness is still its starter\'s', () => {
    const ledger = fresh()
    const lead = { machineId: 'm', agentId: 'lead' }, kid = { machineId: 'm', agentId: 'kid' }
    ledger.append(row('lead', 'kid', 1, 1))
    writeFileSync(ledger.path, `${readFileSync(ledger.path, 'utf8')}${JSON.stringify({ at: 2, from: lead, handed: kid })}\n`)
    expect(ledger.parentOf(kid)?.by).toMatchObject({ agentId: 'lead' })
    expect(ledger.depthOf(kid)).toBe(1)
    expect(ledger.childrenOf(lead).map((r) => r.child.agentId)).toEqual(['kid'])
    expect(ledger.all()).toEqual([row('lead', 'kid', 1, 1)])
  })

  it('reads a starter marked hachi as an ordinary starter, in a started line and a pending one', () => {
    const by = { machineId: 'm', agentId: 'h', name: 'Hachi', engine: 'claude' }
    expect(parseStarted(JSON.stringify({ at: 1, depth: 1, by: { ...by, hachi: true }, child: { machineId: 'm', agentId: 'k', name: 'k' } }))?.by).toEqual(by)
    expect(parsePending(JSON.stringify({ at: 1, depth: 1, by: { ...by, hachi: true }, creation: { machineId: 'm', creationId: 'c' } }))?.by).toEqual(by)
  })
})
