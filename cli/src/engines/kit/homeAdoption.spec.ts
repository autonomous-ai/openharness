import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHomeAdopter, homeIsAbsolute, homeIsNetworkOrDevice, inspectJournalEntry, networkHomeSentence, readAdoptedHomes } from './homeAdoption.js'
import { NATIVE_EVIDENCE_MS } from './nativeEvidence.js'
import { windowsStateRoots } from '../../lib/secureState.js'

const clock = vi.hoisted(() => ({ now: 0, remaining: Infinity }))
const platform = vi.hoisted(() => ({ windows: false }))
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => --clock.remaining < 0 ? 3_001 : clock.now } })) // past NATIVE_EVIDENCE_MS
vi.mock('./windowsFiles.js', async original => {
  const actual = await original<typeof import('./windowsFiles.js')>()
  return { ...actual,
    hostPlatform: () => platform.windows ? 'win32' : actual.hostPlatform(),
    journalFlushFlags: () => actual.journalFlushFlags(platform.windows ? 'win32' : undefined),
  }
})

vi.mock('node:fs', async original => {
  const actual = await original<typeof fs>()
  return { ...actual, openSync: vi.fn(actual.openSync), closeSync: vi.fn(actual.closeSync),
    fsyncSync: vi.fn(actual.fsyncSync), linkSync: vi.fn(actual.linkSync),
    readSync: vi.fn(actual.readSync), writeFileSync: vi.fn(actual.writeFileSync), opendirSync: vi.fn(actual.opendirSync), lstatSync: vi.fn(actual.lstatSync),
    unlinkSync: vi.fn(actual.unlinkSync),
    realpathSync: Object.assign(vi.fn(actual.realpathSync), { native: vi.fn(actual.realpathSync.native) }) }
})
let actual: typeof fs, root = '', file = ''
let adopter: ReturnType<typeof createHomeAdopter>
const empty = () => ({ claude: [], codex: [] as string[] })
/** A home absolute on this host, as the journal takes one (`homeIsAbsolute`): `/one` here, `<drive>:\one` on Windows. */
const hostHome = (posix: string) => resolve(posix)
/** A request for these Codex homes as written: a Windows home, for a check that runs as Windows on any host. */
const written = (...codex: string[]) => ({ claude: [], codex })
/** A request for these Codex homes, each absolute on this host (`hostHome`). */
const add = (...codex: string[]) => written(...codex.map(hostHome))
const record = (index: number) => join(file + '.adoptions', `${String(index).padStart(3, '0')}.json`)
const seal = (index: number) => index ? join(file + '.confirmations', `${String(index).padStart(3, '0')}.committed`) : file + '.adopted'
const unavailable = () => Object.assign(new Error('fixture storage unavailable'), { code: 'EIO' })
const files = new Map<number, string>()
beforeEach(async () => {
  clock.now = 0; clock.remaining = Infinity; platform.windows = false
  actual = await vi.importActual<typeof fs>('node:fs')
  for (const name of ['openSync', 'closeSync', 'fsyncSync', 'linkSync', 'readSync', 'writeFileSync', 'opendirSync', 'lstatSync', 'unlinkSync'] as const) {
    vi.mocked(fs[name]).mockReset().mockImplementation(actual[name] as never)
  }
  vi.mocked(fs.realpathSync.native).mockClear()
  files.clear()
  vi.mocked(fs.openSync).mockImplementation((...args) => {
    const fd = actual.openSync(...args); files.set(fd, String(args[0])); return fd
  })
  vi.mocked(fs.closeSync).mockImplementation(fd => { actual.closeSync(fd); files.delete(fd) })
  root = actual.realpathSync(actual.mkdtempSync(join(tmpdir(), 'durable-home-adoption-')))
  // On Windows a journal entry is trusted by where it is (secureState.ts `windowsStateRoots`): as in production, the
  // journal is in the data folder.
  vi.stubEnv('ADAPTER_DATA_DIR', root)
  file = join(root, 'data', 'engine-homes.json')
  adopter = createHomeAdopter(file)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); actual.rmSync(root, { recursive: true, force: true }) })

describe('durable monotone home adoption', () => {
  it('does not reopen a Windows journal record for a flush after its staged bytes were synced', () => {
    platform.windows = true
    expect(adopter.adopt(written('C:\\saved'))).toEqual(written('C:\\saved'))
    const writableRecordOpens = vi.mocked(fs.openSync).mock.calls.filter(([path, flags]) =>
      String(path) === record(0) && typeof flags === 'number' && (flags & 3) === fs.constants.O_RDWR)
    expect(writableRecordOpens).toHaveLength(0)
  })

  it('leaves a new installation alone for an empty request', () => {
    expect(adopter.adopt(empty())).toEqual(empty())
    expect(actual.existsSync(file + '.adoptions')).toBe(false)
  })

  it('preserves the imported file and reads committed homes independently of module memory', () => {
    actual.mkdirSync(join(root, 'data'), { mode: 0o700 })
    const original = JSON.stringify({ codex: [hostHome('/previous')] }) + '\n'
    actual.writeFileSync(file, original, { mode: 0o600 })
    expect(() => adopter.adopt(add('/new'))).not.toThrow()
    expect(adopter.adopt(add('/new'))).toEqual(add('/previous', '/new'))
    expect(actual.readFileSync(file, 'utf8')).toBe(original)
    expect(readAdoptedHomes(file).homes).toEqual(add('/previous', '/new'))
    const first = actual.readFileSync(record(0), 'utf8')
    expect(adopter.adopt(add('/new'))).toEqual(add('/previous', '/new'))
    expect(actual.readFileSync(record(0), 'utf8')).toBe(first)
    expect(actual.existsSync(record(1))).toBe(false)
    actual.writeFileSync(file, JSON.stringify({ claude: [hostHome('/external')] }), { mode: 0o600 })
    expect(adopter.adopt(add('/later'))).toEqual({ claude: [hostHome('/external')], codex: add('/previous', '/new', '/later').codex })
    expect(readAdoptedHomes(file).homes).toEqual({ claude: [hostHome('/external')], codex: add('/previous', '/new', '/later').codex })
  })

  it.each(['same', 'different', 'last-slot'] as const)('rebases an exclusive-publication loser without losing a winner: %s', mode => {
    const prior = add(...(mode === 'last-slot' ? Array.from({ length: 62 }, (_, n) => `/saved-${n}`) : ['/saved'])).codex
    adopter.adopt(add(...prior))
    let raced = false
    vi.mocked(fs.linkSync).mockImplementation((from, to) => {
      if (String(to) === record(1) && !raced) {
        raced = true
        createHomeAdopter(file).adopt(add(mode === 'same' ? '/requested' : '/peer'))
      }
      return actual.linkSync(from, to)
    })
    if (mode === 'last-slot') expect(() => adopter.adopt(add('/requested'))).toThrow('known session-home limit')
    else expect(adopter.adopt(add('/requested')).codex).toEqual(add(...prior, ...(mode === 'same' ? [] : ['/peer']), '/requested').codex)
    const found = readAdoptedHomes(file).homes.codex
    expect(found).toEqual(add(...prior, ...(mode === 'same' ? ['/requested'] : ['/peer']), ...(mode === 'different' ? ['/requested'] : [])).codex)
    expect(actual.existsSync(record(mode === 'different' ? 3 : 2))).toBe(false)
    expect(raced).toBe(true)
  })

  type Phase = 'write' | 'stage-flush' | 'record-link' | 'journal-flush' | 'confirmation-link' | 'confirmation-flush'
  const unacknowledged = 'does not acknowledge a failed %s, and an idempotent retry confirms it'
  function unacknowledgedUntilRetried(phase: Phase): void {
    adopter.adopt(add('/saved'))
    let published = false, confirmed = false, failed = false
    const fail = () => { failed = true; throw unavailable() }
    vi.mocked(fs.writeFileSync).mockImplementation((...args) => {
      if (!failed && phase === 'write') fail()
      return actual.writeFileSync(...args)
    })
    vi.mocked(fs.linkSync).mockImplementation((from, to) => {
      if (String(to) === record(1)) {
        if (!failed && phase === 'record-link') fail()
        published = true
      }
      if (String(to) === seal(1)) {
        if (!failed && phase === 'confirmation-link') fail()
        confirmed = true
      }
      return actual.linkSync(from, to)
    })
    vi.mocked(fs.fsyncSync).mockImplementation(fd => {
      const path = files.get(fd)
      if (!failed && ((phase === 'stage-flush' && path?.includes(`${sep}.staging${sep}`))
        || (phase === 'journal-flush' && published && path === file + '.adoptions')
        || (phase === 'confirmation-flush' && confirmed && path === file + '.confirmations'))) fail()
      actual.fsyncSync(fd)
    })
    expect(() => adopter.adopt(add('/requested'))).toThrow(/durable adoption/)
    expect(failed).toBe(true)
    if (published && !confirmed) expect(() => readAdoptedHomes(file)).toThrow('unconfirmed adoption')
    expect(adopter.adopt(add('/requested'))).toEqual(add('/saved', '/requested'))
    expect(readAdoptedHomes(file).homes).toEqual(add('/saved', '/requested'))
    expect(files.size).toBe(0)
  }
  it.each(['write', 'stage-flush', 'record-link', 'confirmation-link'] as const)(unacknowledged, unacknowledgedUntilRetried)
  // POSIX only: Windows flushes no folder (secureState.ts `directorySyncSupported`; NTFS journals the names), so there
  // is no folder flush to fail.
  it.skipIf(process.platform === 'win32').each(['journal-flush', 'confirmation-flush'] as const)(unacknowledged, unacknowledgedUntilRetried)

  it.each([false, true])('finishes a complete abandoned record after restart, including without another home request (empty=%s)', emptyRequest => {
    adopter.adopt(add('/saved'))
    vi.mocked(fs.linkSync).mockImplementation((from, to) => {
      if (String(to) === seal(1)) throw unavailable()
      return actual.linkSync(from, to)
    })
    expect(() => adopter.adopt(add('/interrupted'))).toThrow()
    expect(() => readAdoptedHomes(file)).toThrow('unconfirmed adoption')
    vi.mocked(fs.linkSync).mockImplementation(actual.linkSync)
    let recovered
    expect(() => { recovered = adopter.adopt(emptyRequest ? empty() : add('/later')) }).not.toThrow()
    expect(recovered).toEqual(add('/saved', '/interrupted', ...(emptyRequest ? [] : ['/later'])))
  })

  it.each(['journal', 'confirmations', 'tail', 'legacy'] as const)('holds missing committed %s evidence and recovers when restored', target => {
    actual.mkdirSync(join(root, 'data'), { mode: 0o700 })
    actual.writeFileSync(file, JSON.stringify({ codex: [hostHome('/previous')] }), { mode: 0o600 })
    adopter.adopt(add('/first')); adopter.adopt(add('/second'))
    const lost = target === 'journal' ? file + '.adoptions' : target === 'confirmations' ? file + '.confirmations' : target === 'tail' ? record(1) : file
    actual.renameSync(lost, lost + '.owned-backup')
    expect(() => readAdoptedHomes(file)).toThrow(/journal|catalog/)
    expect(() => adopter.adopt(add('/third'))).toThrow(/journal|catalog/)
    actual.renameSync(lost + '.owned-backup', lost)
    expect(readAdoptedHomes(file).homes).toEqual(add('/previous', '/first', '/second'))
  })

  type Foreign = 'record' | 'confirmation' | 'unknown' | 'symlink-staging' | 'writable-record' | 'oversized'
  const preserved = 'preserves foreign or incomplete %s evidence without repair by replacement'
  function preservesForeignEvidence(target: Foreign): void {
    adopter.adopt(add('/saved'))
    if (target === 'record') actual.writeFileSync(record(0), '{ partial')
    if (target === 'confirmation') actual.writeFileSync(seal(0), 'foreign\n')
    if (target === 'unknown') actual.writeFileSync(join(file + '.adoptions', 'unknown'), 'foreign')
    if (target === 'symlink-staging') {
      actual.renameSync(join(file + '.adoptions', '.staging'), join(root, 'owned-staging'))
      actual.symlinkSync(join(root, 'owned-staging'), join(file + '.adoptions', '.staging'))
    }
    if (target === 'writable-record') actual.chmodSync(record(0), 0o666)
    if (target === 'oversized') actual.writeFileSync(record(0), 'x'.repeat(70_000))
    const before = actual.readFileSync(record(0), 'utf8')
    expect(() => readAdoptedHomes(file)).toThrow()
    expect(() => adopter.adopt(add('/new'))).toThrow()
    expect(actual.readFileSync(record(0), 'utf8')).toBe(before)
  }
  it.each(['record', 'confirmation', 'unknown', 'symlink-staging', 'oversized'] as const)(preserved, preservesForeignEvidence)
  // POSIX only: Windows trusts a journal entry by where it is, not by its mode bits, as NTFS reports every file writable
  // (`inspectJournalEntry`, #4919).
  it.skipIf(process.platform === 'win32').each(['writable-record'] as const)(preserved, preservesForeignEvidence)

  it('rechecks the whole record pool after reading its final entry', () => {
    adopter.adopt(add('/saved')); adopter.adopt(add('/later'))
    let changed = false
    vi.mocked(fs.readSync).mockImplementation((...args) => {
      const count = actual.readSync(...args as Parameters<typeof actual.readSync>)
      if (!changed && files.get(args[0]) === record(1)) {
        changed = true
        actual.writeFileSync(record(0), actual.readFileSync(record(0), 'utf8').replace('saved', 'other'))
      }
      return count
    })
    expect(() => readAdoptedHomes(file)).toThrow('changed during its catalog read')
  })

  it('checks for a concurrent addition after the final proof pass', () => {
    adopter.adopt(add('/saved'))
    let reads = 0, appended = false
    vi.mocked(fs.readSync).mockImplementation((...args) => {
      const count = actual.readSync(...args as Parameters<typeof actual.readSync>)
      if (files.get(args[0]) === record(0) && ++reads === 2) {
        appended = true
        createHomeAdopter(file).adopt(add('/competitor'))
      }
      return count
    })
    expect(() => readAdoptedHomes(file)).toThrow('changed during its catalog read')
    expect(appended).toBe(true)
    expect(readAdoptedHomes(file).homes).toEqual(add('/saved', '/competitor'))
  })

  it('checks absent journal evidence again after a concurrent first adoption', () => {
    actual.mkdirSync(join(root, 'data'), { mode: 0o700 })
    actual.writeFileSync(file, '{"codex":[]}', { mode: 0o600 })
    let reads = 0, appended = false
    const open = vi.mocked(fs.openSync).getMockImplementation()!
    vi.mocked(fs.openSync).mockImplementation((...args) => {
      if (String(args[0]) === file && ++reads === 2) {
        appended = true
        createHomeAdopter(file).adopt(add('/competitor'))
      }
      return open(...args)
    })
    expect(() => readAdoptedHomes(file)).toThrow('changed during its catalog read')
    expect(appended).toBe(true)
  })

  it.each(['first', 'append', 'idempotent'] as const)('imports a baseline appearing during %s publication before acknowledgement', phase => {
    if (phase !== 'first') adopter.adopt(add('/saved'))
    let changed = false
    const external = () => { changed = true; actual.writeFileSync(file, JSON.stringify({ codex: [hostHome('/external')] }), { mode: 0o600 }) }
    vi.mocked(fs.linkSync).mockImplementation((from, to) => {
      if (!changed && phase !== 'idempotent' && String(to) === record(phase === 'first' ? 0 : 1)) external()
      return actual.linkSync(from, to)
    })
    // At the open of the confirmations folder for its flush: Windows opens it too, but flushes no folder.
    const open = vi.mocked(fs.openSync).getMockImplementation()!
    vi.mocked(fs.openSync).mockImplementation((...args) => {
      if (!changed && phase === 'idempotent' && String(args[0]) === file + '.confirmations') external()
      return open(...args)
    })
    const result = adopter.adopt(add(phase === 'idempotent' ? '/saved' : '/requested'))
    expect(result.codex).toContain(hostHome('/external'))
    expect(changed).toBe(true)
    actual.unlinkSync(file)
    expect(() => readAdoptedHomes(file)).toThrow('missing its adopted legacy catalog')
    actual.writeFileSync(file, '{}', { mode: 0o600 })
    expect(readAdoptedHomes(file).homes.codex).toContain(hostHome('/external'))
  })

  it.each(['replacement', 'removal'] as const)('retains a completely observed baseline across a deadline hold and %s', change => {
    let listings = 0
    vi.mocked(fs.linkSync).mockImplementation((from, to) => {
      if (String(to) === record(0)) actual.writeFileSync(file, JSON.stringify({ codex: [hostHome('/competitor')] }), { mode: 0o600 })
      return actual.linkSync(from, to)
    })
    vi.mocked(fs.opendirSync).mockImplementation((path, options) => {
      const dir = actual.opendirSync(path, options)
      // Let the final complete read return B, then exhaust the next rebase before B is imported: the fourth listing of
      // the journal is the last of that read's final pass.
      if (String(path) === file + '.adoptions' && ++listings === 4) {
        const close = dir.closeSync.bind(dir)
        dir.closeSync = () => { close(); clock.remaining = 1 }
      }
      return dir
    })
    expect(() => adopter.adopt(add('/requested'))).toThrow('work deadline')
    expect(adopter.observations()).toEqual({ homes: add('/requested', '/competitor'), legacyRequired: true, exhausted: false })
    expect(actual.existsSync(record(1))).toBe(false)
    clock.remaining = Infinity
    vi.mocked(fs.opendirSync).mockImplementation(actual.opendirSync)
    if (change === 'removal') {
      actual.unlinkSync(file)
      expect(() => adopter.adopt(add('/requested'))).toThrow('missing its observed legacy catalog')
    }
    actual.writeFileSync(file, '{}', { mode: 0o600 })
    expect(adopter.adopt(empty()).codex).toEqual(add('/requested', '/competitor').codex)
    expect(readAdoptedHomes(file).homes.codex).toContain(hostHome('/competitor'))
    actual.unlinkSync(file)
    expect(() => readAdoptedHomes(file)).toThrow('missing its adopted legacy catalog')
  })

  it('keeps observation overflow held through later retries', () => {
    actual.mkdirSync(join(root, 'data'), { mode: 0o700 })
    actual.writeFileSync(file, JSON.stringify(add('/first')), { mode: 0o600 })
    vi.mocked(fs.fsyncSync).mockImplementationOnce(() => { throw unavailable() })
    expect(() => adopter.adopt(empty())).toThrow()
    actual.writeFileSync(file, JSON.stringify(add(...Array.from({ length: 63 }, (_, n) => `/next-${n}`))))
    expect(() => adopter.adopt(empty())).toThrow('known session-home limit')
    actual.writeFileSync(file, JSON.stringify(add('/first')))
    expect(() => adopter.adopt(empty())).toThrow('retained observation limit')
    expect(adopter.observations().exhausted).toBe(true)
    expect(actual.existsSync(record(0))).toBe(false)
  })

  it.each(['journal', 'confirmations', 'both'] as const)('holds an ancestor redirected only during %s enumeration to an old valid prefix', target => {
    adopter.adopt(add('/saved'))
    const old = join(root, 'old-data'), current = join(root, 'data'), aside = join(root, 'aside')
    actual.cpSync(current, old, { recursive: true })
    adopter.adopt(add('/competitor'))
    let redirected = false
    vi.mocked(fs.opendirSync).mockImplementation((path, options) => {
      const wanted = target === 'journal' ? file + '.adoptions' : file + '.confirmations'
      if (target === 'both' ? ![file + '.adoptions', file + '.confirmations'].includes(String(path)) : String(path) !== wanted) return actual.opendirSync(path, options)
      redirected = true
      actual.renameSync(current, aside); actual.symlinkSync(old, current)
      try { return actual.opendirSync(path, options) }
      finally { actual.unlinkSync(current); actual.renameSync(aside, current) }
    })
    expect(() => readAdoptedHomes(file)).toThrow('numbered entry pool')
    expect(redirected).toBe(true)
  })

  // The redirect starts after a folder's first lookup and holds over its first listing and the lookup of the slot after
  // it, then ends: right after that lookup (the 128-slot probe saw the second hidden record then), or just before the
  // stamp. Only the second listing, after the stamp, sees the real folder.
  it.each(['the lookup of its next numbered slot', 'its stamp'] as const)
    ('holds an ancestor redirected from a folder\'s first lookup until %s, hiding two records', until => {
      adopter.adopt(add('/saved'))
      const old = join(root, 'old-data'), current = join(root, 'data'), aside = join(root, 'aside')
      actual.cpSync(current, old, { recursive: true })
      adopter.adopt(add('/second')); adopter.adopt(add('/third'))
      const folders = [file + '.adoptions', file + '.confirmations'], next = [record(1), seal(1)]
      let lookups = 0, redirected = false, redirects = 0
      const back = () => { if (redirected) { actual.unlinkSync(current); actual.renameSync(aside, current); redirected = false } }
      vi.mocked(fs.lstatSync).mockImplementation(((path, options) => {
        // A folder's lookups alternate: the first of its pass, then its stamp.
        const folder = folders.includes(String(path)), first = folder && ++lookups % 2 === 1
        if (folder && !first && until === 'its stamp') back()
        const info = actual.lstatSync(path, options)
        if (first) { actual.renameSync(current, aside); actual.symlinkSync(old, current); redirected = true; redirects++ }
        if (next.includes(String(path)) && until !== 'its stamp') back()
        return info
      }) as typeof fs.lstatSync)
      try { expect(() => readAdoptedHomes(file)).toThrow('numbered entry pool') }
      finally { back() }
      expect(redirects).toBeGreaterThan(0)
    })

  // Windows reports a folder's size as 0, so its signature misses a child added in the same ~15.6 ms clock tick:
  // https://github.com/autonomous-ai/openharness/issues/4924
  it.skipIf(process.platform === 'win32')('holds an addition after its next slot was inspected during the final numbered pass', () => {
    adopter.adopt(add('/saved'))
    let probes = 0, appended = false
    vi.mocked(fs.lstatSync).mockImplementation(((path, options) => {
      // The next slot is 001: the read looks it up after each pass's listings, and the second time is the final pass's.
      const info = actual.lstatSync(path, options)
      if (String(path) === record(1) && ++probes === 2) {
        appended = true
        createHomeAdopter(file).adopt(add('/late-competitor'))
      }
      return info
    }) as typeof fs.lstatSync)
    expect(() => readAdoptedHomes(file)).toThrow('changed its directory during enumeration')
    expect(appended).toBe(true)
  })

  // A read of a 3-record journal made 550 lstats, 512 of them probes of every numbered slot, 128 a folder listing (#4927).
  // The read's own proofs are 42: two for each file it reads, one or two for each folder it lists, and one for the
  // numbered slot after each listing. 44 holds those and fails any probe that grows with the slot limit, 128 a listing,
  // rather than with the records. On Windows the location check (`requireWindowsStateFile`, #4919) adds one lstat to
  // each of the read's 12 file reads: 54 there (#4957, Windows 11).
  it('inspects the paths of its records in one read, not every numbered slot', () => {
    for (const home of ['/one', '/two', '/three']) adopter.adopt(add(home))
    expect(actual.existsSync(record(2))).toBe(true)
    vi.mocked(fs.lstatSync).mockClear()
    expect(readAdoptedHomes(file).homes).toEqual(add('/one', '/two', '/three'))
    expect(vi.mocked(fs.lstatSync).mock.calls.length).toBeLessThanOrEqual(process.platform === 'win32' ? 44 + 12 : 44)
  })

  // Each absolute but for 'relative', so each is refused for its own fault on Windows too.
  it.each([['relative'], [hostHome('/bad\0path')], [hostHome('/' + 'x'.repeat(4096))], Array.from({ length: 64 }, (_, n) => hostHome(`/home-${n}`))].map(paths => ({ paths })))
    ('refuses an invalid request without publishing any prefix: $paths', ({ paths }) => {
      expect(() => adopter.adopt(written(...paths))).toThrow('invalid home list')
      expect(actual.existsSync(record(0))).toBe(false)
    })

  it('holds when an I/O call exhausts the shared work deadline', () => {
    vi.mocked(fs.fsyncSync).mockImplementation(fd => { actual.fsyncSync(fd); clock.now += NATIVE_EVIDENCE_MS + 1 })
    expect(() => adopter.adopt(add('/held'))).toThrow('work deadline')
    expect(actual.existsSync(record(0))).toBe(false)
  })
})

describe('a staged file whose removal fails', () => {
  const staging = () => join(file + '.adoptions', '.staging')
  const staged = (path: unknown) => dirname(String(path)) === staging()
  beforeEach(() => {
    // What Windows answers to the removal of a file another program still holds.
    vi.mocked(fs.unlinkSync).mockImplementation(path => {
      if (staged(path)) throw Object.assign(new Error('EBUSY: fixture'), { code: 'EBUSY' })
      actual.unlinkSync(path)
    })
  })

  it('throws the error that stopped the publication, not the removal\'s', () => {
    vi.mocked(fs.fsyncSync).mockImplementation(fd => { actual.fsyncSync(fd); if (staged(files.get(fd))) clock.now += NATIVE_EVIDENCE_MS + 1 })
    expect(() => adopter.adopt(add('/held'))).toThrow('work deadline')
    expect(actual.existsSync(record(0))).toBe(false)
  })

  it('confirms the adoption, and a reader takes no left file for a record', () => {
    expect(adopter.adopt(add('/saved'))).toEqual(add('/saved'))
    expect(actual.readdirSync(staging())).not.toEqual([])
    expect(readAdoptedHomes(file).homes).toEqual(add('/saved'))
    expect(adopter.adopt(add('/later'))).toEqual(add('/saved', '/later'))
  })
})

describe('the adoption journal on Windows', () => {
  const ntfs = (kind: 'file' | 'dir' | 'link') => ({
    dev: 1n, ino: 2n, uid: 0n, size: 10n, mtimeNs: 1n, ctimeNs: 1n, mode: kind === 'dir' ? 0o40666n : 0o100666n,
    isFile: () => kind === 'file', isDirectory: () => kind === 'dir', isSymbolicLink: () => kind === 'link',
  }) as unknown as fs.BigIntStats

  // The check's own words, and no path (#4919).
  const refused = /^Conversation identity is held: the saved engine-home adoption journal has an unsafe owner, type or write permission\.$/

  it('trusts a file and folder NTFS reports with no owner and every write bit, on Windows only', () => {
    const entry = join(root, '000.json')
    actual.writeFileSync(entry, '{}')
    expect(() => inspectJournalEntry(entry, ntfs('file'), false, 'win32')).not.toThrow()
    expect(() => inspectJournalEntry(root, ntfs('dir'), true, 'win32')).not.toThrow()
    expect(() => inspectJournalEntry(entry, ntfs('file'), false, 'linux')).toThrow(refused)
  })

  it('refuses on Windows a journal file or folder outside the profile and the data folder', () => {
    // The profile and the data folder are named here, so the journal's folder is outside both on any host.
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, join(root, 'home'))
    vi.stubEnv('ADAPTER_DATA_DIR', join(root, 'data'))
    const elsewhere = join(root, 'elsewhere'), entry = join(elsewhere, '000.json')
    for (const folder of ['home', 'data', 'elsewhere']) actual.mkdirSync(join(root, folder))
    actual.writeFileSync(entry, '{}')
    expect(() => inspectJournalEntry(entry, ntfs('file'), false, 'win32')).toThrow(refused)
    expect(() => inspectJournalEntry(elsewhere, ntfs('dir'), true, 'win32')).toThrow(refused)
  })

  it('still refuses a link or junction on Windows', () => {
    const link = join(root, 'link')
    expect(() => inspectJournalEntry(link, ntfs('link'), false, 'win32')).toThrow(refused)
    expect(() => inspectJournalEntry(link, ntfs('link'), true, 'win32')).toThrow(refused)
  })

  it('checks each journal entry where it is, on Windows', async () => {
    platform.windows = true
    const secure = await vi.importActual<typeof import('../../lib/secureState.js')>('../../lib/secureState.js')
    const fileCheck = vi.fn(secure.requireWindowsStateFile), folderCheck = vi.fn(secure.requireWindowsStateDirectory)
    vi.doMock('../../lib/secureState.js', () => ({ ...secure, requireWindowsStateFile: fileCheck, requireWindowsStateDirectory: folderCheck }))
    try {
      vi.resetModules()
      const journal = await import('./homeAdoption.js')
      journal.createHomeAdopter(file).adopt({ claude: [], codex: ['C:\\new'] })
      expect(journal.readAdoptedHomes(file).homes).toEqual({ claude: [], codex: ['C:\\new'] })
      const checked = (check: typeof fileCheck) => check.mock.calls.map(([path]) => path)
      expect(checked(fileCheck)).toContain(join(file + '.adoptions', '000.json'))
      expect(checked(fileCheck)).toContain(file + '.adopted')
      expect(checked(folderCheck)).toContain(file + '.adoptions')
      expect(checked(folderCheck)).toContain(join(file + '.adoptions', '.staging'))
      fileCheck.mockImplementationOnce(() => { throw new Error('outside the roots') })
      expect(() => journal.readAdoptedHomes(file)).toThrow(refused)
    } finally { vi.doUnmock('../../lib/secureState.js') }
  })

  // Each Windows entry check resolved the profile and the data folder again: 24 of a 3-record read's 36 realpaths on the
  // Dell (2026-12-09). A read resolves them once, for all its checks; the next read resolves them again.
  it('resolves the Windows state roots once per journal read', () => {
    platform.windows = true
    for (const home of ['C:\\one', 'C:\\two', 'C:\\three']) adopter.adopt(written(home))
    expect(actual.existsSync(record(2))).toBe(true)
    const roots = windowsStateRoots(), resolutions = () => vi.mocked(fs.realpathSync.native).mock.calls
      .filter(([path]) => roots.includes(String(path))).length
    vi.mocked(fs.realpathSync.native).mockClear()
    expect(readAdoptedHomes(file).homes).toEqual(written('C:\\one', 'C:\\two', 'C:\\three'))
    expect(resolutions()).toBe(roots.length)
    expect(readAdoptedHomes(file).homes).toEqual(written('C:\\one', 'C:\\two', 'C:\\three'))
    expect(resolutions()).toBe(roots.length * 2)
  })

  it('takes a Windows home on Windows and a POSIX home elsewhere', () => {
    expect(homeIsAbsolute('C:\\Users\\u\\.claude-work', 'win32')).toBe(true)
    expect(homeIsAbsolute('c:/Users/u/.codex-2', 'win32')).toBe(false)
    expect(homeIsAbsolute('\\\\server\\share\\.claude', 'win32')).toBe(false)
    expect(homeIsAbsolute('/Users/u/.claude', 'win32')).toBe(false)
    expect(homeIsAbsolute('/Users/u/.claude', 'darwin')).toBe(true)
    expect(homeIsAbsolute('C:\\Users\\u\\.claude', 'linux')).toBe(false)
  })

  it('catches a network or device path on Windows alone', () => {
    for (const home of ['\\\\server\\share\\.codex', '\\\\?\\C:\\Users\\u', '\\\\.\\pipe\\x', '//server/share', ' \\\\server\\s', '\\??\\C:\\x', 'C:x']) expect(homeIsNetworkOrDevice(home, 'win32')).toBe(true)
    for (const home of ['C:\\Users\\u\\.codex', 'C:/Users/u/.codex', '/Users/u/.codex', '']) expect(homeIsNetworkOrDevice(home, 'win32')).toBe(false)
    for (const platform of ['darwin', 'linux'] as const) expect(homeIsNetworkOrDevice('\\\\server\\share', platform)).toBe(false)
  })

  it('names the setting and a folder in the person\'s own profile', () => {
    expect(networkHomeSentence('CODEX_HOME', 'C:\\Users\\ann')).toBe('CODEX_HOME names a network or device path, which Harness does not use for an engine home on Windows. Set it to a folder on this computer\'s drive, such as C:\\Users\\ann\\.codex.')
    expect(networkHomeSentence('CLAUDE_CONFIG_DIR', 'C:\\Users\\ann')).toContain('such as C:\\Users\\ann\\.claude.')
    expect(networkHomeSentence('HERMES_HOME', 'C:\\Users\\ann')).toMatch(/drive\.$/)
  })

  it('round-trips a home built from the real temp folder through seal and inspect on this host', () => {
    const home = join(root, 'home')
    const adopter = createHomeAdopter(file)
    adopter.adopt({ claude: [home], codex: [] })
    expect(readAdoptedHomes(file).homes).toEqual({ claude: [home], codex: [] })
  })
})
