import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../../lib/registry.js'
import { inChild } from '../../testing/inChild.js'
import { isTranscriptFile, transcriptWaits } from '../../lib/transcriptWaits.js'
import type { Watcher } from '../../watcher/watcher.js'
import type { LiveSessionDeps } from './liveSessions.js'
import { createLiveWatcher } from './liveWatcher.js'

const mocks = vi.hoisted(() => ({ factory: vi.fn(), watch: vi.fn() }))
vi.mock('./liveSessions.js', () => ({ createLiveSessions: mocks.factory }))
vi.mock('chokidar', () => ({ default: { watch: mocks.watch } }))
/** The long name of each transcript a case names (lib/pathToWatch.ts), none for one whose long name cannot be read;
 *  any other is its own. */
const toWatch = vi.hoisted(() => ({ long: {} as Record<string, string | undefined> }))
vi.mock('../../lib/pathToWatch.js', () => ({
  guardTranscripts: (watcher: unknown) => watcher,
  pathToWatch: (path: string) => path in toWatch.long ? toWatch.long[path] : path,
}))
/** The transcripts that are regular files now; any other path is waited for. */
const files = vi.hoisted(() => new Set<string>())
vi.mock('../../lib/transcriptWaits.js', () => ({
  transcriptWaits: { wait: vi.fn(() => true), cancel: vi.fn() },
  isTranscriptFile: vi.fn(async (path: string) => files.has(path)),
}))

function setup() {
  const local = { on: vi.fn(), start: vi.fn(), stop: vi.fn(async () => {}), addSession: vi.fn(async () => {}),
    removeSession: vi.fn(async () => {}), hold: vi.fn(async () => null), tails: vi.fn(() => false),
    setTail: vi.fn(), pollSession: vi.fn(async () => {}), caughtUp: vi.fn(async () => true), pollAll: vi.fn(async () => {}) }
  const live = { stop: vi.fn(async () => {}), follow: vi.fn(async () => {}), changed: vi.fn(),
    removeSession: vi.fn(async () => {}), hold: vi.fn(async () => null), tails: vi.fn(() => false),
    setTail: vi.fn(), pollSession: vi.fn(async () => true), pollAll: vi.fn(async () => {}) }
  const events = new Map<string, (path: string) => void>()
  const signals = { add: vi.fn(), unwatch: vi.fn(async () => {}), close: vi.fn(async () => {}),
    on: vi.fn((name, handler) => { events.set(name, handler); return signals }) }
  const session = { sessionId: 's', engine: 'claude', transcriptPath: '/private/transcript' } as RegisteredSession
  const bySession = vi.fn((): RegisteredSession | undefined => session)
  let deps!: LiveSessionDeps
  mocks.factory.mockImplementation((value: LiveSessionDeps) => { deps = value; return live })
  mocks.watch.mockReturnValue(signals)
  const others = { drain: vi.fn(async () => {}), drainAll: vi.fn(async () => {}) }
  const wrapper = createLiveWatcher(local as unknown as Watcher, {
    handles: engine => engine === 'claude', bySession, transport: {} as LiveSessionDeps['transport'],
    frame: vi.fn(), reattach: vi.fn(),
  }, others)
  return { ...wrapper, local, remote: live, signals, events, session, bySession, deps, others }
}

afterEach(() => {
  toWatch.long = {}
  files.clear()
  vi.clearAllMocks()
})

/** The `onPresent` the live watcher gave its last wait for `path`. */
const onPresent = (path: string): (() => void) => vi.mocked(transcriptWaits.wait).mock.calls.findLast(([given]) => given === path)![1]
/** Lets every check in flight settle: a stat answers in a microtask here. */
const settled = (): Promise<void> => new Promise(done => setImmediate(done))

describe('live file signals', () => {
  it('tracks paths before and after starting, forwards file signals and closes both watchers', async () => {
    const p = setup()
    await p.watcher.stop()
    p.deps.watch('/before'); p.deps.watch('/removed'); p.deps.unwatch('/removed')
    p.watcher.start(); p.watcher.start()
    expect(mocks.watch).toHaveBeenCalledExactlyOnceWith(['/before'], { ignoreInitial: true })
    p.deps.watch('/after'); p.deps.unwatch('/before')
    expect(p.signals.add).toHaveBeenCalledWith('/after')
    expect(p.signals.unwatch).toHaveBeenCalledWith('/before')
    for (const name of ['add', 'change', 'unlink']) p.events.get(name)!('/after')
    expect(p.remote.changed.mock.calls).toEqual([['/after'], ['/after'], ['/after']])
    await p.watcher.stop()
    expect(p.signals.close).toHaveBeenCalledOnce()
    expect(p.remote.stop).toHaveBeenCalledTimes(2)
    p.watcher.start()
    expect(mocks.watch).toHaveBeenLastCalledWith(['/after'], { ignoreInitial: true })
    await p.watcher.stop()
  })

  it('reads a changed transcript once more after it, watched anew meanwhile or not, and no more once stopped', async () => {
    vi.useFakeTimers()
    try {
      const p = setup()
      p.watcher.start()
      p.deps.watch('/changed'); p.deps.watch('/other')
      p.events.get('change')!('/changed')
      p.deps.unwatch('/changed'); p.deps.watch('/changed')
      await vi.advanceTimersByTimeAsync(59)
      expect(p.remote.changed.mock.calls).toEqual([['/changed']])
      await vi.advanceTimersByTimeAsync(1)
      expect(p.remote.changed.mock.calls).toEqual([['/changed'], ['/changed']])
      p.events.get('change')!('/other')
      await p.watcher.stop()
      await vi.advanceTimersByTimeAsync(60)
      expect(p.remote.changed.mock.calls).toEqual([['/changed'], ['/changed'], ['/other']])
    } finally { vi.useRealTimers() }
  })

  it('routes only the current isolated binding to the worker, preserving legacy tails and event listeners', async () => {
    const p = setup(), options = { fromStart: true }
    const observed = vi.fn()
    p.watcher.on('line', observed)
    expect(p.local.on).toHaveBeenCalledWith('line', observed)
    const legacy = { ...p.session, engine: 'pi' as const, transcriptPath: '/private/legacy' }
    await p.watcher.addSession(legacy, options)
    expect(p.local.addSession).toHaveBeenCalledWith(legacy, options)
    await p.watcher.addSession({ ...p.session, transcriptPath: '/private/transcript' }, options)
    expect(p.local.removeSession).toHaveBeenCalledWith('s')
    // What the attach read to goes with it: only what its hold proved keeps a tail (#6088).
    expect(p.remote.follow).toHaveBeenCalledExactlyOnceWith(p.session, options)
    p.bySession.mockReturnValue({ ...p.session, transcriptPath: '/another' })
    await p.watcher.addSession({ ...p.session, transcriptPath: '/private/transcript' })
    p.bySession.mockReturnValue(undefined)
    await p.watcher.addSession({ ...p.session, transcriptPath: '/private/transcript' })
    expect(p.remote.follow).toHaveBeenCalledOnce()
    await p.watcher.removeSession('s')
    expect(p.remote.removeSession).toHaveBeenCalledWith('s')
  })

  it('routes holds by ownership and drains, resets and polls both mechanisms', async () => {
    const p = setup()
    expect(p.watcher.tails('s', '/path')).toBe(false)
    // An attach's hold goes to both: the one with the session's tail names it so (#6088).
    await p.watcher.hold('s', '/path', 100, true)
    expect(p.remote.hold).toHaveBeenCalledWith('s', '/path', 100, true)
    expect(p.local.hold).toHaveBeenCalledWith('s', '/path', 100, true)
    p.remote.tails.mockReturnValue(true)
    expect(p.watcher.tails('s', '/path')).toBe(true)
    // The engine worker's tail is asked first, by any spelling: it alone knows whether that one names its file (#6088).
    p.remote.tails.mockReturnValue(false)
    p.local.hold.mockClear()
    const hold = { offset: 4, expired: false, release: vi.fn() }
    vi.mocked(p.remote.hold).mockResolvedValueOnce(hold as never)
    expect(await p.watcher.hold('s', '/path', 200)).toBe(hold)
    expect(p.remote.hold).toHaveBeenCalledWith('s', '/path', 200, undefined)
    expect(p.local.hold).not.toHaveBeenCalled()
    p.watcher.setTail('s', 10)
    expect(p.local.setTail).toHaveBeenCalledWith('s', 10)
    expect(p.remote.setTail).toHaveBeenCalledWith('s', 10)
    p.remote.pollSession.mockResolvedValueOnce(false)
    expect(await p.watcher.caughtUp('s')).toBe(false)
    p.bySession.mockReturnValueOnce({ ...p.session, engine: 'codex' })
    expect(await p.watcher.caughtUp('s')).toBe(true)
    p.bySession.mockReturnValueOnce({ ...p.session, engine: 'codex', interpretationHold: 'replacement pending' })
    expect(await p.watcher.caughtUp('s')).toBe(false)
    await p.watcher.pollSession('s'); await p.watcher.pollAll()
    expect(p.local.pollSession).toHaveBeenCalledWith('s')
    expect(p.remote.pollSession).toHaveBeenCalledWith('s')
    // The other engines' transcripts are their worker's to read: a drain asks it.
    expect(p.others.drain).toHaveBeenCalledWith('s')
    expect(p.local.pollAll).toHaveBeenCalledOnce()
    expect(p.remote.pollAll).toHaveBeenCalledOnce()
    expect(p.others.drainAll).toHaveBeenCalledOnce()
  })

  // libuv aborts the core at the first change in a folder watched by an 8.3 short name (lib/pathToWatch.ts). Only files
  // reach fs.watch now, a transcript not there yet once the waiter finds it, and each still by its long name.
  it('on Windows gives chokidar each transcript by its long name, and tells its changes as the path it was given', async () => {
    const p = setup()
    toWatch.long = { '/HXDIAL~1/before': '/hxdialtest/before', '/HXDIAL~1/after': '/hxdialtest/after', '/unreadable': undefined }
    p.deps.watch('/HXDIAL~1/before')
    p.watcher.start()
    expect(mocks.watch).toHaveBeenCalledExactlyOnceWith(['/hxdialtest/before'], { ignoreInitial: true })
    p.deps.watch('/HXDIAL~1/after')
    // One whose long name cannot be read is not watched: the reconciliation still reads it.
    p.deps.watch('/unreadable')
    expect(p.signals.add.mock.calls).toEqual([['/hxdialtest/after']])
    for (const name of ['add', 'change', 'unlink']) p.events.get(name)!('/hxdialtest/after')
    expect(p.remote.changed.mock.calls).toEqual([['/HXDIAL~1/after'], ['/HXDIAL~1/after'], ['/HXDIAL~1/after']])
    p.deps.unwatch('/HXDIAL~1/after')
    p.deps.unwatch('/unreadable')
    expect(p.signals.unwatch.mock.calls).toEqual([['/hxdialtest/after']])
    // A change chokidar told before its unwatch took names no transcript followed.
    p.events.get('change')!('/hxdialtest/after')
    expect(p.remote.changed).toHaveBeenLastCalledWith('/hxdialtest/after')
    await p.watcher.stop()
  })
})

/** Closing a folder watch blocks the loop 0.5-6 s on macOS (#4890): a transcript not a regular file is waited for. */
describe('waiting for a followed transcript', () => {
  const wait = vi.mocked(transcriptWaits.wait), cancel = vi.mocked(transcriptWaits.cancel)

  it('a followed transcript there now is watched and never waits', async () => {
    const p = setup()
    files.add('/before'); files.add('/there')
    p.deps.watch('/before')
    p.watcher.start()
    p.deps.watch('/there')
    expect(p.signals.add.mock.calls).toEqual([['/there']])
    await vi.waitFor(() => expect(p.signals.add.mock.calls).toHaveLength(3))
    expect(p.signals.add.mock.calls).toEqual(expect.arrayContaining([['/before'], ['/there'], ['/there']]))
    expect(wait).not.toHaveBeenCalled()
    await p.watcher.stop()
  })

  it('a followed transcript not there yet is waited for, and once it is, watched as a file and read', async () => {
    const p = setup()
    p.watcher.start()
    p.deps.watch('/later')
    await vi.waitFor(() => expect(wait).toHaveBeenCalledExactlyOnceWith('/later', expect.any(Function)))
    p.signals.add.mockClear()
    onPresent('/later')()
    expect(p.signals.unwatch).toHaveBeenCalledExactlyOnceWith('/later')
    expect(p.signals.add).toHaveBeenCalledExactlyOnceWith('/later')
    expect(p.remote.changed).toHaveBeenCalledExactlyOnceWith('/later')
    await p.watcher.stop()
  })

  it('a deleted transcript is waited for, and once written again, watched as a file and read', async () => {
    const p = setup()
    files.add('/after'); files.add('/other')
    p.watcher.start()
    p.deps.watch('/other'); p.deps.watch('/after')
    await settled()
    expect(wait).not.toHaveBeenCalled()
    p.events.get('unlink')!('/after')
    expect(p.remote.changed).toHaveBeenCalledExactlyOnceWith('/after')
    expect(wait).toHaveBeenCalledExactlyOnceWith('/after', expect.any(Function))
    expect(p.remote.changed.mock.invocationCallOrder[0]).toBeLessThan(wait.mock.invocationCallOrder[0]!)
    p.signals.add.mockClear(); p.remote.changed.mockClear()
    onPresent('/after')()
    expect(p.signals.unwatch).toHaveBeenCalledExactlyOnceWith('/after')
    expect(p.signals.add).toHaveBeenCalledExactlyOnceWith('/after')
    expect(p.remote.changed).toHaveBeenCalledExactlyOnceWith('/after')
    await p.watcher.stop()
  })

  // The guard refuses what is no regular file once chokidar asks to watch it, and tells nobody: the watcher looks again.
  it('a transcript found and gone again before chokidar watches it is waited for again', async () => {
    const p = setup()
    p.watcher.start()
    p.deps.watch('/later')
    await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce())
    onPresent('/later')()
    await settled()
    expect(wait).toHaveBeenCalledTimes(2)
    expect(wait).toHaveBeenLastCalledWith('/later', expect.any(Function))
    await p.watcher.stop()
  })

  it('an unlink of a path no longer followed starts no wait', async () => {
    const p = setup()
    files.add('/x')
    p.watcher.start()
    p.deps.watch('/x'); p.deps.unwatch('/x')
    await settled()
    p.events.get('unlink')!('/x')
    expect(p.remote.changed).toHaveBeenCalledExactlyOnceWith('/x')
    expect(wait).not.toHaveBeenCalled()
    await p.watcher.stop()
  })

  it('unwatch and stop end the waits', async () => {
    const p = setup()
    p.watcher.start()
    p.deps.watch('/later')
    p.deps.unwatch('/later')
    expect(cancel.mock.calls).toEqual([['/later']])
    p.deps.watch('/a'); p.deps.watch('/b')
    cancel.mockClear()
    await p.watcher.stop()
    expect(cancel.mock.calls).toEqual([['/a'], ['/b']])
  })

  it('a check that settles after its unwatch, or after stop, does nothing', async () => {
    const p = setup()
    files.add('/there')
    p.watcher.start()
    p.deps.watch('/later'); p.deps.unwatch('/later')
    p.deps.watch('/missing'); p.deps.watch('/there')
    const stopped = p.watcher.stop()
    p.signals.add.mockClear()
    await settled()
    await stopped
    expect(isTranscriptFile).toHaveBeenCalledTimes(3)
    expect(wait).not.toHaveBeenCalled()
    expect(p.signals.add).not.toHaveBeenCalled()
  })

  it('start waits again for what is still missing', async () => {
    const p = setup()
    p.watcher.start()
    p.deps.watch('/later')
    await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce())
    await p.watcher.stop()
    expect(cancel).toHaveBeenCalledWith('/later')
    p.watcher.start()
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(2))
    expect(wait).toHaveBeenLastCalledWith('/later', expect.any(Function))
    await p.watcher.stop()
  })

  it('onPresent for a path no longer followed does nothing', async () => {
    const p = setup()
    p.watcher.start()
    p.deps.watch('/later')
    await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce())
    p.deps.unwatch('/later')
    p.signals.add.mockClear(); p.signals.unwatch.mockClear()
    onPresent('/later')()
    expect(p.signals.add).not.toHaveBeenCalled()
    expect(p.signals.unwatch).not.toHaveBeenCalled()
    expect(p.remote.changed).not.toHaveBeenCalled()
    await p.watcher.stop()
  })

  it('on Windows waits by the path given and watches the file again by its long name', async () => {
    const p = setup()
    toWatch.long = { '/HXDIAL~1/later': '/hxdialtest/later', '/unreadable': undefined }
    p.watcher.start()
    p.deps.watch('/HXDIAL~1/later'); p.deps.watch('/unreadable')
    await vi.waitFor(() => expect(wait).toHaveBeenCalledExactlyOnceWith('/HXDIAL~1/later', expect.any(Function)))
    expect(isTranscriptFile).not.toHaveBeenCalledWith('/unreadable')
    p.signals.add.mockClear()
    onPresent('/HXDIAL~1/later')()
    expect(p.signals.unwatch).toHaveBeenCalledExactlyOnceWith('/hxdialtest/later')
    expect(p.signals.add).toHaveBeenCalledExactlyOnceWith('/hxdialtest/later')
    expect(p.remote.changed).toHaveBeenCalledExactlyOnceWith('/HXDIAL~1/later')
    p.events.get('unlink')!('/hxdialtest/later')
    expect(wait).toHaveBeenLastCalledWith('/HXDIAL~1/later', expect.any(Function))
    await p.watcher.stop()
  })
})

/** With chokidar as it is: a followed transcript is heard, replaced until chokidar asks to watch it again, and put back.
 *  Whether it is heard after, of itself, once it is read or followed as the [kind] says. */
const REPLACED = `
  const fs = await import('node:fs'), { once } = await import('node:events'), [file, kind] = args, { default: chokidar } = await import('chokidar')
  const { notAFile } = await src('testing/notAFile.ts'), { Watcher } = await src('watcher/watcher.ts')
  const { createLiveWatcher } = await src('core/engines/liveWatcher.ts'), { EngineLiveError } = await src('core/engines/liveTransport.ts')
  const wait = (ms) => new Promise((done) => setTimeout(done, ms)), watch = chokidar.watch
  const until = async (done) => { for (let i = 0; i < 100 && !done(); i++) await wait(50) }
  let signals, heard = 0, good = 0, refused = 0, answer = () => {}
  chokidar.watch = (...given) => signals = watch(...given)
  const session = { agentId: 'a', sessionId: 's', engine: 'claude', transcriptPath: file, boundAt: 1, cwd: '/', model: null, cliVersion: null }
  const transport = { connected() {}, disconnected() {}, close() {}, forget: async () => {}, pull: async (ask) => {
    try { answer() } catch (error) { refused++; throw error }
    good++
    return { frames: [], prepared: true, content: false, more: false, records: 0, turnFrom: 0, profileFrom: 0, end: 10, lastStarted: null,
      cursor: { serial: 1, origin: 10, offset: 10, turn: { identity: 't', turnOpen: false, continued: false }, closed: false, prepareEnd: null, completeUntil: null, stamp: null } }
  } }
  const attach = async () => { live.install(await live.prepare(session, { live: false }, () => {})) }
  const { live, watcher } = createLiveWatcher(new Watcher(), { handles: () => true, transport, bySession: () => session, frame() {}, log() {},
    reattach: async () => { const hold = await watcher.hold('s', file); await attach(); hold.release() } }, { drain: async () => {}, drainAll: async () => {} })
  fs.writeFileSync(file, 'a\\n')
  watcher.start()
  await attach(); await watcher.addSession(session)
  const handler = signals._nodeFsHandler, next = handler._watchWithNodeFs.bind(handler), asked = []
  handler._watchWithNodeFs = (path, listener) => { const closer = next(path, listener); if (path === file) asked.push(closer !== undefined); return closer }
  signals.on('change', () => { heard++ })
  const hears = async () => { const before = heard; for (let i = 0; i < 30 && heard === before; i++) { fs.appendFileSync(file, 'c\\n'); await wait(100) } return heard > before }
  const first = await hears()
  asked.length = 0
  if (kind === 'refused') answer = () => { if (!fs.statSync(file).isFile()) throw new EngineLiveError('ENGINE_TRANSCRIPT_REFUSED') }
  for (let i = 0; i < 5 && !asked.length; i++) {
    notAFile(file)
    for (let j = 0; j < 20 && !asked.length; j++) await wait(50)
  }
  const watched = asked[0]
  if (kind === 'refused') await until(() => refused)
  fs.writeFileSync(file + '.n', 'b\\n'); fs.renameSync(file + '.n', file)
  if (kind === 'changed') {
    answer = () => { answer = () => {}; throw new EngineLiveError('ENGINE_TRANSCRIPT_CHANGED') }
    await watcher.pollSession('s').catch(() => {})
  }
  const reads = good
  if (kind === 'followed again') await watcher.addSession(session)
  else await until(() => good > reads) // Its next read or re-attach, a second later, and the tail's after it.
  await watcher.pollSession('s')
  say({ first, watched, refused: refused > 0, again: await hears() })
  await watcher.stop()`

describe.skipIf(process.platform === 'win32')('a followed transcript that was not a regular file', () => {
  it.each(['refused', 'changed', 'followed again'])('is heard again once it is one: %s', kind => {
    const dir = mkdtempSync(join(tmpdir(), 'live-watcher-'))
    try {
      expect(inChild(REPLACED, [join(dir, 's.jsonl'), kind], 25_000))
        .toMatchObject({ ended: true, said: { first: true, watched: false, refused: kind !== 'followed again', again: true } })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

/** With chokidar as it is: a followed transcript not there yet appears, is deleted and is written again. Counts the
 *  folders that reach fs.watch, asked below the guard, which wraps chokidar's ask later, and whether each file is read. */
const MISSING = `
  const fs = await import('node:fs'), [file] = args, { default: chokidar } = await import('chokidar')
  const { Watcher } = await src('watcher/watcher.ts'), { createLiveWatcher } = await src('core/engines/liveWatcher.ts')
  const { transcriptWaits } = await src('lib/transcriptWaits.ts')
  const wait = (ms) => new Promise((done) => setTimeout(done, ms)), watch = chokidar.watch
  const until = async (done) => { for (let i = 0; i < 200 && !done(); i++) await wait(50); return done() }
  let folders = 0, good = 0
  chokidar.watch = (...given) => {
    const made = watch(...given), handler = made._nodeFsHandler, next = handler._watchWithNodeFs.bind(handler)
    handler._watchWithNodeFs = (path, listener) => { if (fs.statSync(path, { throwIfNoEntry: false })?.isDirectory()) folders++; return next(path, listener) }
    return made
  }
  const session = { agentId: 'a', sessionId: 's', engine: 'claude', transcriptPath: file, boundAt: 1, cwd: '/', model: null, cliVersion: null }
  const transport = { connected() {}, disconnected() {}, close() {}, forget: async () => {}, pull: async () => {
    good++
    return { frames: [], prepared: true, content: false, more: false, records: 0, turnFrom: 0, profileFrom: 0, end: 10, lastStarted: null,
      cursor: { serial: 1, origin: 10, offset: 10, turn: { identity: 't', turnOpen: false, continued: false }, closed: false, prepareEnd: null, completeUntil: null, stamp: null } }
  } }
  const attach = async () => { live.install(await live.prepare(session, { live: false }, () => {})) }
  const { live, watcher } = createLiveWatcher(new Watcher(), { handles: () => true, transport, bySession: () => session, frame() {}, log() {},
    reattach: async () => { const hold = await watcher.hold('s', file); await attach(); hold.release() } }, { drain: async () => {}, drainAll: async () => {} })
  watcher.start()
  await attach(); await watcher.addSession(session)
  await until(() => transcriptWaits.waiting === 1)
  let before = good
  fs.writeFileSync(file, 'a\\n')
  const heardAfterAppear = await until(() => good > before)
  fs.rmSync(file)
  // The delete is heard, and read, before the file is written again: the read after that is the new file's.
  await until(() => transcriptWaits.waiting === 1 && good > before + 1)
  before = good
  fs.writeFileSync(file, 'b\\n')
  const heardAfterRewrite = await until(() => good > before)
  say({ folders, heardAfterAppear, heardAfterRewrite })
  await watcher.stop()`

describe('a followed transcript with chokidar as it is', () => {
  it('a followed transcript not there yet, then deleted and written again, hands no folder to fs.watch and is read each time', () => {
    const dir = mkdtempSync(join(tmpdir(), 'live-watcher-'))
    try {
      expect(inChild(MISSING, [join(dir, 's.jsonl')], 25_000))
        .toMatchObject({ ended: true, said: { folders: 0, heardAfterAppear: true, heardAfterRewrite: true } })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
