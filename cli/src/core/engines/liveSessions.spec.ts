import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../../lib/registry.js'
import type { LiveFrame } from '../../engines/worker/liveProtocol.js'
import { LIVE_PREPARE, LIVE_READ } from '../../engines/worker/liveProtocol.js'
import { engineLiveRequests } from '../../engines/worker/liveRequests.js'
import { createLiveTransport } from './liveTransport.js'
import { createLiveSessions, type LiveSessionDeps, type LiveSessions } from './liveSessions.js'
import { transcriptRealpath } from '../../engines/kit/transcriptOpen.js'
import { HOLD_TIMEOUT_MS } from '../../watcher/watcher.js'

/** Each real-path look of a transcript: counted, and held back, below (#6088). */
vi.mock('../../engines/kit/transcriptOpen.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../engines/kit/transcriptOpen.js')>()
  return { ...actual, transcriptRealpath: vi.fn(actual.transcriptRealpath) }
})

const dirs: string[] = [], sessions: LiveSessions[] = []
const prompt = (message: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: message } }) + '\n'
const done = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'finished' }], stop_reason: 'end_turn' } }) + '\n'
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }

async function setup(content = '', prepareFrames?: LiveSessionDeps['prepareFrames']) {
  const dir = await mkdtemp(join(tmpdir(), 'core-engine-stream-')); dirs.push(dir)
  const file = join(dir, 'transcript.jsonl'); await writeFile(file, content)
  const session = { agentId: 'agent', sessionId: 'session', engine: 'claude', transcriptPath: file,
    cwd: dir, model: null, cliVersion: null, boundAt: 1 } as RegisteredSession
  let bound: RegisteredSession | undefined = session
  let worker = engineLiveRequests('claude', { fields: () => [] })
  let connected = false
  let intercept: ((method: string, reply: Record<string, unknown>) => Promise<Record<string, unknown>>) | null = null
  const transport = createLiveTransport({ call: async (service, method, payload) => {
    if (!connected) { connected = true; transport.connected(service) }
    const reply = await worker[method](payload, { local: true, owner: true }) as Record<string, unknown>
    return intercept ? intercept(method, reply) : reply
  } })
  const frames: LiveFrame[] = []
  const reattach = vi.fn(async () => {})
  const watch = vi.fn(), unwatch = vi.fn(), log = vi.fn()
  const live = createLiveSessions({ handles: engine => engine === 'claude', transport, bySession: () => bound,
    frame: (_session, frame) => { frames.push(frame) }, prepareFrames, reattach, watch, unwatch, log })
  sessions.push(live)
  const prepare = (first = false) => live.prepare(session, { live: first }, () => {})
  const attach = async (first = false) => {
    const prepared = await prepare(first)
    expect(live.install(prepared)).toBe(true)
    await live.follow(session)
    return prepared
  }
  return { file, session, frames, live, prepare, attach, reattach, watch, unwatch, log,
    events: () => frames.flatMap(frame => frame.events),
    unbind: () => { bound = undefined },
    /** The registry takes [path] for the session, as a hook's or a restart's binding does: the row it is bound by now. */
    bind: (path: string): RegisteredSession => (bound = { ...session, transcriptPath: path }),
    intercept: (fn: typeof intercept) => { intercept = fn },
    restart: () => { transport.disconnected('engine-claude'); worker = engineLiveRequests('claude', { fields: () => [] }); connected = false },
  }
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map(live => live.stop()))
  vi.useRealTimers()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('core engine stream authority', () => {
  it('keeps a failed profile page unacknowledged and retries it exactly once without another file event', async () => {
    const prepareFrames = vi.fn(async (): Promise<() => boolean> => () => true)
    const t = await setup('', prepareFrames), prepared = await t.attach()
    const initial = prepared.state.ask.cursor
    await appendFile(t.file, prompt('profile first') + done)
    prepareFrames.mockRejectedValueOnce(new Error('ENGINE_UNAVAILABLE'))
    await expect(t.live.pollSession(t.session.sessionId)).rejects.toThrow('ENGINE_UNAVAILABLE')
    expect(prepared.state.ask.cursor).toBe(initial)
    expect(t.frames).toEqual([])
    await vi.waitFor(() => expect(t.events().filter(e => e.type === 'turn_ended')).toHaveLength(1), { timeout: 2500 })
    await t.live.pollSession(t.session.sessionId)
    expect(t.events().filter(e => e.type === 'turn_started')).toHaveLength(1)
    expect(t.events().filter(e => e.type === 'turn_ended')).toHaveLength(1)
  })

  it('does not accept a profile or cursor if a turn closes while profile interpretation is in flight', async () => {
    const prepareFrames = vi.fn(async (): Promise<() => boolean> => () => true)
    const t = await setup(prompt('old'), prepareFrames), prepared = await t.attach()
    const entered = deferred<void>(), resume = deferred<void>(), commit = vi.fn(() => true)
    prepareFrames.mockImplementationOnce(async () => { entered.resolve(); await resume.promise; return commit })
    await appendFile(t.file, prompt('new'))
    const pending = t.live.pollSession(t.session.sessionId)
    await entered.promise; prepared.state.handle.closeTurn('cancel'); resume.resolve(); await pending
    expect(commit).not.toHaveBeenCalled()
    expect(t.frames).toEqual([])
    prepareFrames.mockResolvedValueOnce(() => false)
    await expect(t.live.pollSession(t.session.sessionId)).rejects.toThrow('ENGINE_STALE_REPLY')
    expect(t.frames).toEqual([])
    await t.live.pollSession(t.session.sessionId)
    expect(t.events().filter(e => e.type === 'turn_started')).toHaveLength(1)
  })

  it('awaits profile hydration per page and discards a candidate invalidated while that work runs', async () => {
    const t = await setup(prompt('history') + done)
    const observed = vi.fn(), page = vi.fn(async () => { expect(observed).not.toHaveBeenCalled(); t.unbind() })
    const hydrated = vi.fn(), hydratedPage = vi.fn(async () => { expect(hydrated).not.toHaveBeenCalled() })
    const candidate = await t.live.prepare(t.session, { live: false }, hydrated, hydratedPage)
    expect(hydratedPage).toHaveBeenCalledOnce()
    expect(hydrated).toHaveBeenCalled()
    t.live.discard(candidate)
    await expect(t.live.prepare(t.session, { live: false }, observed, page)).rejects.toThrow('ENGINE_STALE_REPLY')
    expect(page).toHaveBeenCalledOnce()
    expect(observed).not.toHaveBeenCalled()
    expect(t.frames).toEqual([])
  })

  it('remembers first-turn delivery when initial preparation fails and a normal retry follows', async () => {
    const t = await setup(prompt('born after the agent') + done)
    t.intercept(async (method, reply) => { if (method === LIVE_PREPARE) throw new Error('worker disconnected'); return reply })
    await expect(t.prepare(true)).rejects.toThrow('ENGINE_UNAVAILABLE')
    t.intercept(null)
    await t.attach()
    expect(t.events().filter(event => event.type === 'turn_started')).toHaveLength(1)
    expect(t.events().filter(event => event.type === 'turn_ended')).toHaveLength(1)
  })

  it('activates before emitting the first turn and streams it in bounded pages', async () => {
    const t = await setup(prompt('x'.repeat(700_000)) + done)
    const prepared = await t.prepare(true)
    expect(prepared.page.frames).toEqual([])
    expect(prepared.page.cursor.offset).toBe(0)
    expect(t.frames).toEqual([])
    expect(t.live.install(prepared)).toBe(true)
    await t.live.follow(t.session)
    expect(t.events().filter(event => event.type === 'turn_started')).toHaveLength(1)
    expect(t.events().filter(event => event.type === 'turn_ended')).toHaveLength(1)
    expect(prepared.state.handle.turnOpen).toBe(false)
    expect(t.live.current(t.session)).toBe(true)
    expect(t.watch).toHaveBeenCalledWith(t.file)
    await t.live.pollSession(t.session.sessionId)
    expect(t.events().filter(event => event.type === 'turn_started')).toHaveLength(1)
  })

  it('hydrates history silently and resumes from the accepted checkpoint after worker restart', async () => {
    const t = await setup(prompt('old') + done)
    const prepared = await t.attach()
    expect(t.events()).toEqual([])
    await appendFile(t.file, prompt('new'))
    await t.live.pollSession(t.session.sessionId)
    const turn = prepared.state.handle.snapshot()
    expect(turn.turnOpen).toBe(true)
    t.restart()
    await appendFile(t.file, done)
    await t.live.pollSession(t.session.sessionId)
    expect(t.events().map(event => event.type)).toEqual(['turn_started', 'text_delta', 'turn_ended'])
    expect(prepared.state.handle.snapshot()).toEqual({ ...turn, turnOpen: false })
  })

  it('discards a reply for a binding that changed while its worker was reading', async () => {
    const t = await setup()
    const prepared = await t.attach()
    const entered = deferred<void>(), release = deferred<void>()
    t.intercept(async (method, reply) => { if (method === LIVE_READ) { entered.resolve(); await release.promise }; return reply })
    await appendFile(t.file, prompt('late'))
    const read = t.live.pollSession(t.session.sessionId)
    await entered.promise
    t.unbind(); release.resolve(); await read
    expect(t.frames).toEqual([])
    expect(prepared.state.handle.turnOpen).toBe(false)
    expect(t.live.current({ ...t.session, boundAt: 2 })).toBe(false)
  })

  it('fences an in-flight page when cancel closes the observed turn, then accepts the newer turn', async () => {
    const t = await setup(prompt('one'))
    const prepared = await t.attach()
    const first = prepared.state.handle.snapshot()
    const entered = deferred<void>(), release = deferred<void>()
    t.intercept(async (method, reply) => { if (method === LIVE_READ) { entered.resolve(); await release.promise }; return reply })
    await appendFile(t.file, prompt('two'))
    const read = t.live.pollSession(t.session.sessionId)
    await entered.promise
    prepared.state.handle.closeTurn('cancel')
    expect(prepared.state.handle.turnOpen).toBe(false)
    release.resolve(); await read
    expect(t.frames).toEqual([])
    t.intercept(null)
    await t.live.pollSession(t.session.sessionId)
    expect(t.events().filter(event => event.type === 'turn_ended')).toHaveLength(0)
    expect(t.events().filter(event => event.type === 'turn_started')).toHaveLength(1)
    expect(prepared.state.handle.snapshot().identity).not.toBe(first.identity)
    expect(prepared.state.handle.turnOpen).toBe(true)
  })

  it('answers a caller only with a read that started after it asked, sharing one among callers waiting together', async () => {
    const t = await setup(prompt('one') + done)
    await t.attach()
    const entered = deferred<void>(), release = deferred<void>()
    let reads = 0
    t.intercept(async (method, reply) => {
      if (method !== LIVE_READ) return reply
      if (++reads === 1) { entered.resolve(); await release.promise }
      return reply
    })
    const earlier = t.live.pollSession(t.session.sessionId)
    await entered.promise // That read's page was taken before the next turn was written.
    await appendFile(t.file, prompt('two'))
    const drains = [t.live.pollSession(t.session.sessionId), t.live.pollSession(t.session.sessionId)]
    release.resolve()
    await earlier
    await Promise.all(drains)
    expect(t.events().filter(event => event.type === 'turn_started')).toHaveLength(1)
    expect(reads).toBe(2)
  })

  it('accepts a read across a Linux clock correction but rejects a changed process start tick', async () => {
    const t = await setup()
    t.session.processIdentity = { pid: 7, executable: 'claude', startMarker: 'one', startTicks: 42 }
    const prepared = await t.attach()
    let entered = deferred<void>(), release = deferred<void>()
    t.intercept(async (method, reply) => { if (method === LIVE_READ) { entered.resolve(); await release.promise }; return reply })
    await appendFile(t.file, prompt('current'))
    const read = t.live.pollSession(t.session.sessionId)
    await entered.promise
    t.session.processIdentity.startMarker = 'two'
    release.resolve(); await read
    expect(t.events().map(event => event.type)).toEqual(['turn_started'])
    expect(prepared.state.handle.turnOpen).toBe(true)
    entered = deferred<void>(); release = deferred<void>()
    await appendFile(t.file, done)
    const stale = t.live.pollSession(t.session.sessionId)
    await entered.promise
    t.session.processIdentity.startTicks = 43
    release.resolve(); await stale
    expect(t.events().map(event => event.type)).toEqual(['turn_started'])
    expect(prepared.state.handle.turnOpen).toBe(true)
  })

  it('holds delivery while a replacement parser hydrates, and cannot install a candidate after cancellation', async () => {
    const t = await setup(prompt('one'))
    const first = await t.attach()
    const hold = await t.live.hold(t.session.sessionId, t.file)
    expect(hold?.offset).toBe(Buffer.byteLength(prompt('one')))
    const candidate = await t.prepare()
    first.state.handle.closeTurn('cancel')
    expect(t.live.install(candidate)).toBe(false)
    t.live.discard(candidate)
    await appendFile(t.file, prompt('two'))
    let finished = false
    const drain = t.live.pollSession(t.session.sessionId).then(() => { finished = true })
    await Promise.resolve()
    expect(finished).toBe(false)
    hold!.release(); await drain
    expect(t.events().filter(event => event.type === 'turn_started')).toHaveLength(1)
    expect(first.state.handle.turnOpen).toBe(true)
  })

  it('preserves the checkpoint on rewrite, schedules recovery, and removes all watches when detached', async () => {
    const t = await setup(prompt('before'))
    const prepared = await t.attach()
    const before = prepared.state.handle.snapshot()
    await writeFile(t.file, prompt('after!'))
    await expect(t.live.pollSession(t.session.sessionId)).rejects.toThrow('ENGINE_TRANSCRIPT_CHANGED')
    expect(prepared.state.handle.snapshot()).toEqual(before)
    expect(t.frames).toEqual([])
    await t.live.removeSession(t.session.sessionId)
    expect(t.unwatch).toHaveBeenCalledWith(t.file)
    expect(t.live.tails(t.session.sessionId, t.file)).toBe(false)
  })

  it('delivers a turn written after the rewrite was found, before the re-attach, as fresh, not history', async () => {
    // e2e/bounded.e2e.ts since #1019: the re-attach comes a second after the rewrite is found, and the turn
    // the agent ran in that second was folded into history, so no client ever saw it start or end.
    const t = await setup(prompt('a much longer original turn'))
    const original = await t.attach()
    await writeFile(t.file, prompt('history') + done)
    await expect(t.live.pollSession(t.session.sessionId)).rejects.toThrow('ENGINE_TRANSCRIPT_CHANGED')
    await appendFile(t.file, prompt('fresh') + done)
    // Core pulls with the old cursor until it re-attaches; each pull finds the change again.
    await expect(t.live.pollSession(t.session.sessionId)).rejects.toThrow('ENGINE_TRANSCRIPT_CHANGED')
    const said = t.log.mock.calls.filter(([line]) => String(line).includes('transcript rewritten in place — attaching it again'))
    expect(said).toEqual([[`[engine] ${t.session.sessionId} transcript rewritten in place — attaching it again from where it was rewritten`]])
    const hold = await t.live.hold(t.session.sessionId, t.file)
    const replacement = await t.prepare()
    expect(replacement.state.ask).toMatchObject({ rewritten: true, rewrittenFrom: original.state.ask.token })
    expect(t.live.install(replacement)).toBe(true)
    hold!.release()
    await t.live.pollSession(t.session.sessionId)
    const turns = t.frames.flatMap(frame => frame.events.filter(event => event.type.startsWith('turn_'))
      .map(event => [event.type, (event.payload as { userMessage?: string } | undefined)?.userMessage ?? null, frame.replay]))
    expect(turns).toEqual([
      ['turn_started', 'history', true], ['turn_ended', null, true],
      ['turn_started', 'fresh', false], ['turn_ended', null, false],
    ])
  })

  it('activates a replacement under a hold and replays its history before delivering a fresh turn', async () => {
    const t = await setup(prompt('a much longer original turn'))
    await t.attach()
    await writeFile(t.file, prompt('history') + done)
    await expect(t.live.pollSession(t.session.sessionId)).rejects.toThrow('ENGINE_TRANSCRIPT_CHANGED')
    const hold = await t.live.hold(t.session.sessionId, t.file)
    const replacement = await t.prepare()
    expect(replacement.page.frames).toEqual([])
    expect(t.live.install(replacement)).toBe(true)
    hold!.release()
    await t.live.pollSession(t.session.sessionId)
    expect(t.events().map(event => event.type)).toEqual(['turn_started', 'text_delta', 'turn_ended'])
    expect(t.frames.every(frame => frame.replay)).toBe(true)
    await appendFile(t.file, prompt('fresh'))
    await t.live.pollSession(t.session.sessionId)
    expect(t.frames.at(-1)).toMatchObject({ replay: false, events: [{ type: 'turn_started', payload: { userMessage: 'fresh' } }] })
  })
})

it('does not accept a worker page from before a same-path evidence hold/recovery', async () => {
  const t = await setup(''), prepared = await t.attach()
  const cursor = prepared.state.ask.cursor
  const entered = deferred<void>(), release = deferred<void>()
  t.intercept(async (method, reply) => { if (method === LIVE_READ) { entered.resolve(); await release.promise }; return reply })
  await appendFile(t.file, prompt('unconfirmed'))
  const pending = t.live.pollSession(t.session.sessionId)
  await entered.promise
  t.session.identityHold = 'incomplete'; t.session.evidenceRevision = 1
  delete t.session.identityHold; t.session.evidenceRevision = 2
  release.resolve(); await pending
  expect(t.events()).toEqual([])
  expect(prepared.state.ask.cursor).toBe(cursor)
})

it('leaves newly followed worker bytes unread until interpretation recovery commits', async () => {
  const t = await setup('')
  t.session.evidenceRevision = 2; t.session.interpretationHold = 'replacement pending'
  const prepared = await t.prepare()
  expect(t.live.install(prepared)).toBe(true)
  await appendFile(t.file, prompt('arrived during installation'))
  await t.live.follow(t.session)
  expect(t.events()).toEqual([])
  expect(prepared.state.ask.cursor?.offset).toBe(0)
  delete t.session.interpretationHold
  await t.live.pollSession(t.session.sessionId)
  expect(t.events().filter(event => event.type === 'turn_started')).toHaveLength(1)
})

// Under harnessd's master, Claude Code and Codex are tailed here, in the engine worker's live tails: the restart follows the
// rollout through an account's `sessions` link and the SessionStart hook names its real path (Codex 0.177.4, #6088).
it('says whether a session\'s record is read to its end, which a hold, a lost worker or no tail leaves unknown (#6258)', async () => {
  const t = await setup(), id = t.session.sessionId
  expect(await t.live.pollSession(id)).toBe(false)
  await t.attach()
  await appendFile(t.file, prompt('go') + done)
  expect(await t.live.pollSession(id)).toBe(true)
  expect(t.events().map(event => event.type)).toContain('turn_ended')
  // A line still being written is not read.
  await appendFile(t.file, prompt('half').slice(0, 9))
  expect(await t.live.pollSession(id)).toBe(false)
  await appendFile(t.file, prompt('half').slice(9) + done)
  expect(await t.live.pollSession(id)).toBe(true)
  t.session.interpretationHold = 'replacement pending'
  expect(await t.live.pollSession(id)).toBe(false)
  delete t.session.interpretationHold
  // A hold that comes as it reads stops it before the end, though it went again since.
  await appendFile(t.file, prompt('more') + done)
  t.intercept(async (_method, reply) => {
    t.intercept(null)
    void t.live.hold(id, t.file).then(hold => hold!.release())
    return { ...reply, answer: { ...reply.answer as object, more: true } }
  })
  expect(await t.live.pollSession(id)).toBe(false)
  t.intercept(async () => { throw new Error('ENGINE_UNAVAILABLE') })
  await expect(t.live.pollSession(id)).rejects.toThrow('ENGINE_UNAVAILABLE')
  t.intercept(null)
  t.unbind()
  expect(await t.live.pollSession(id)).toBe(false)
})

describe('a transcript named another way (#6088)', () => {
  /** The transcript through a link to its own folder. */
  const linked = async (file: string): Promise<string> => {
    await symlink(dirname(file), join(dirname(file), 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    return join(dirname(file), 'link', basename(file))
  }
  const looks = vi.mocked(transcriptRealpath)
  afterEach(() => { looks.mockReset() })
  /** The look of [path] waits for [look]. */
  const heldBack = (path: string, look: { promise: Promise<void> }) => looks.mockImplementation(async (at) => {
    if (at === path) await look.promise
    return realpath(at)
  })
  const turnsStarted = (t: { events: () => Array<{ type: string; payload?: unknown }> }) =>
    t.events().filter(event => event.type === 'turn_started').map(event => (event.payload as { userMessage: string }).userMessage)

  it('holds a tail for its file named another way, and tails it so', async () => {
    const t = await setup(prompt('one') + done)
    await t.attach()
    const named = await linked(t.file)
    looks.mockClear()
    const hold = await t.live.hold(t.session.sessionId, named, HOLD_TIMEOUT_MS, true)
    expect(hold?.offset).toBe(Buffer.byteLength(prompt('one') + done))
    expect(t.live.tails(t.session.sessionId, named)).toBe(true)
    await appendFile(t.file, prompt('two') + done)
    hold!.release()
    await t.live.pollSession(t.session.sessionId)
    expect(turnsStarted(t)).toEqual(['two'])
    // Proved once: a hold and a follow by that spelling look no more.
    ;(await t.live.hold(t.session.sessionId, named, HOLD_TIMEOUT_MS, true))!.release()
    await t.live.follow(t.bind(named))
    // One look: each spelling's real path, once.
    expect(looks).toHaveBeenCalledTimes(2)
    expect(t.log.mock.calls.filter(([line]) => String(line).includes('named another way'))).toEqual([['[engine] session named another way · took over its tail']])
  })

  // The Codex resume repair's hold (core/engines/resumeRepairs.ts) names no row's spelling.
  it("holds for a hold that is not an attach's the file named another way, and names nothing for it", async () => {
    const t = await setup(prompt('one'))
    await t.attach()
    const named = await linked(t.file)
    const hold = await t.live.hold(t.session.sessionId, named, HOLD_TIMEOUT_MS)
    expect(hold?.offset).toBe(Buffer.byteLength(prompt('one')))
    hold!.release()
    expect([t.live.tails(t.session.sessionId, named), t.live.tails(t.session.sessionId, t.file)]).toEqual([false, true])
  })

  it('keeps the tail and its holds when it is followed under another spelling', async () => {
    const t = await setup(prompt('one'))
    await t.attach()
    const named = await linked(t.file)
    const hold = await t.live.hold(t.session.sessionId, t.file)
    await appendFile(t.file, prompt('two'))
    // The row took the other spelling, and its attach read up to the hold.
    const row = t.bind(named)
    expect(t.live.install(await t.live.prepare(row, { live: false, end: hold!.offset }, () => {}))).toBe(true)
    await t.live.follow(row)
    let drained = false
    const drain = t.live.pollSession(t.session.sessionId).then(() => { drained = true })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect({ drained, expired: hold!.expired, turns: turnsStarted(t) }).toEqual({ drained: false, expired: false, turns: [] })
    expect(t.watch).not.toHaveBeenCalledWith(named)
    expect([t.live.tails(t.session.sessionId, named), t.live.tails(t.session.sessionId, t.file)]).toEqual([true, true])
    hold!.release()
    await drain
    expect(turnsStarted(t)).toEqual(['two'])
  })

  it('never takes another file for its own, nor a spelling that cannot be resolved, and follows another file as today', async () => {
    const t = await setup(prompt('one'))
    await t.attach()
    // A copy in another home: the same name, its own file.
    const copy = join(dirname(t.file), 'other', basename(t.file))
    await mkdir(dirname(copy))
    await writeFile(copy, prompt('one'))
    for (const path of [copy, join(dirname(t.file), 'missing', basename(t.file))]) {
      expect(await t.live.hold(t.session.sessionId, path)).toBeNull()
      expect(t.live.tails(t.session.sessionId, path)).toBe(false)
    }
    await t.live.follow(t.bind(copy))
    expect([t.live.tails(t.session.sessionId, copy), t.live.tails(t.session.sessionId, t.file)]).toEqual([true, false])
    expect(t.unwatch).toHaveBeenCalledWith(t.file)
    expect(t.watch).toHaveBeenCalledWith(copy)
  })

  it.for(['removed', 'replaced'] as const)('a hold whose tail was %s while it looked holds nothing and learns nothing', async (end) => {
    const t = await setup(prompt('one'))
    await t.attach()
    const named = await linked(t.file), look = deferred<void>()
    heldBack(named, look)
    const held = t.live.hold(t.session.sessionId, named)
    if (end === 'removed') await t.live.removeSession(t.session.sessionId)
    else {
      await writeFile(join(dirname(t.file), 'next.jsonl'), '')
      await t.live.follow(t.bind(join(dirname(t.file), 'next.jsonl')))
    }
    look.resolve()
    expect(await held).toBeNull()
    expect(t.live.tails(t.session.sessionId, named)).toBe(false)
  })

  it('a follow whose tail went while it looked starts none', async () => {
    const t = await setup(prompt('one'))
    await t.attach()
    const named = await linked(t.file), look = deferred<void>()
    heldBack(named, look)
    const followed = t.live.follow(t.bind(named))
    await t.live.removeSession(t.session.sessionId)
    look.resolve()
    await followed
    expect(t.live.tails(t.session.sessionId, named)).toBe(false)
    expect(t.watch).not.toHaveBeenCalledWith(named)
  })

  // Two attaches follow the session in turn, and the first one's look answers last: the tail is the newest follow's.
  it('leaves the tail on the newest of two follows that overlap while they look', async () => {
    const t = await setup(prompt('one'))
    await t.attach()
    const [first, second] = [join(dirname(t.file), 'first.jsonl'), join(dirname(t.file), 'second.jsonl')]
    await writeFile(first, ''); await writeFile(second, '')
    const answers = new Map([[first, deferred<void>()], [second, deferred<void>()]])
    looks.mockImplementation(async (at) => { await answers.get(at)?.promise; return realpath(at) })
    const followed = [t.live.follow(t.bind(first)), t.live.follow(t.bind(second))]
    answers.get(first)!.resolve(); await followed[0]
    answers.get(second)!.resolve(); await followed[1]
    expect([t.live.tails(t.session.sessionId, second), t.live.tails(t.session.sessionId, first)]).toEqual([true, false])
    expect(t.watch).not.toHaveBeenCalledWith(first)
  })

  // The attach that read to here found no tail to hold: what it read is folded, and only what its hold proved keeps a tail,
  // with no second look that could answer otherwise.
  it("follows an attach's read to a tail of its own unless its hold proved the spelling, and looks no more", async () => {
    const t = await setup(prompt('one'))
    await t.attach()
    const named = await linked(t.file)
    looks.mockClear()
    looks.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    expect(await t.live.hold(t.session.sessionId, named, HOLD_TIMEOUT_MS, true)).toBeNull()
    await t.live.follow(t.bind(named), { fromOffset: Buffer.byteLength(prompt('one')) })
    expect(looks).toHaveBeenCalledTimes(2)
    expect(t.log.mock.calls.filter(([line]) => String(line).includes('named another way'))).toEqual([['[engine] session named another way · could not look it up: EBUSY']])
    expect([t.live.tails(t.session.sessionId, named), t.live.tails(t.session.sessionId, t.file)]).toEqual([true, false])
    expect(t.unwatch).toHaveBeenCalledWith(t.file)
  })
})
